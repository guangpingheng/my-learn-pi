import { createHash, randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";

import { IgnoreRules, listWorkspaceFiles } from "./ignore-rules.js";
import { readFileNoFollow, WorkspaceGuard } from "./workspace-guard.js";

export type SnapshotId = string;

export interface SnapshotFile {
  path: string;
  sha256: string;
  size: number;
}

export interface SnapshotDiffFile {
  path: string;
  status: "added" | "modified" | "deleted";
  before?: SnapshotFile;
  after?: SnapshotFile;
}

export interface Diff {
  files: SnapshotDiffFile[];
  summary: string;
}

interface SnapshotState {
  files: Map<string, SnapshotFile>;
  paths: string[];
  missingPaths: string[];
}

interface ListedFiles {
  files: Awaited<ReturnType<typeof listWorkspaceFiles>>;
  missingPaths: string[];
}

export class SnapshotLimitError extends Error {
  public readonly code = "snapshot-limit";

  public constructor(maxBytes: number) {
    super(`Snapshot byte limit exceeded (${maxBytes} bytes)`);
    this.name = "SnapshotLimitError";
  }
}

export interface SnapshotStoreOptions {
  root: string;
  guard?: WorkspaceGuard;
  maxFiles?: number;
  maxBytes?: number;
}

export class SnapshotStore {
  private readonly guard: WorkspaceGuard;
  private readonly snapshots = new Map<SnapshotId, SnapshotState>();

  public constructor(private readonly options: SnapshotStoreOptions) {
    this.guard = options.guard ?? new WorkspaceGuard(options.root);
  }

  public async capture(paths: string[], signal?: AbortSignal): Promise<SnapshotId> {
    const listed = await this.filesFor(paths, signal);
    const state: SnapshotState = {
      files: new Map(),
      paths: [...paths],
      missingPaths: listed.missingPaths,
    };
    let bytes = 0;
    for (const file of listed.files) {
      checkAbort(signal);
      const stablePath = await this.guard.revalidate(file.path);
      const details = await stat(stablePath);
      bytes += details.size;
      this.assertByteLimit(bytes);
      const content = await readFileNoFollow(stablePath);
      state.files.set(file.path, {
        path: file.path,
        sha256: createHash("sha256").update(content).digest("hex"),
        size: Buffer.byteLength(content),
      });
    }
    const id = `snapshot-${randomUUID()}`;
    this.snapshots.set(id, state);
    return id;
  }

  public async diff(snapshot: SnapshotId, signal?: AbortSignal): Promise<Diff> {
    const state = this.snapshots.get(snapshot);
    if (!state) throw new Error(`Unknown snapshot: ${snapshot}`);
    const listed = await this.filesFor(state.paths, signal);
    const current = listed.files;
    const after = new Map<string, SnapshotFile>();
    let bytes = 0;
    for (const file of current) {
      checkAbort(signal);
      const stablePath = await this.guard.revalidate(file.path);
      const details = await stat(stablePath);
      bytes += details.size;
      this.assertByteLimit(bytes);
      const content = await readFileNoFollow(stablePath);
      after.set(file.path, {
        path: file.path,
        sha256: createHash("sha256").update(content).digest("hex"),
        size: Buffer.byteLength(content),
      });
    }
    const files: SnapshotDiffFile[] = [];
    for (const path of [
      ...new Set([...state.files.keys(), ...after.keys(), ...state.paths]),
    ].sort()) {
      const before = state.files.get(path);
      const currentFile = after.get(path);
      if (!before && currentFile)
        files.push({ path, status: "added", after: currentFile });
      else if (before && !currentFile) files.push({ path, status: "deleted", before });
      else if (before && currentFile && before.sha256 !== currentFile.sha256) {
        files.push({ path, status: "modified", before, after: currentFile });
      } else if (!before && !currentFile && state.missingPaths.includes(path)) {
        files.push({ path, status: "deleted" });
      }
    }
    return {
      files,
      summary:
        files.length === 0 ? "No files changed" : `${files.length} file(s) changed`,
    };
  }

  private async filesFor(paths: string[], signal?: AbortSignal): Promise<ListedFiles> {
    if (paths.length === 0) {
      return {
        files: await listWorkspaceFiles(
          this.options.root,
          this.guard,
          new IgnoreRules(),
          ".",
          this.options.maxFiles ?? 10_000,
          signal,
        ),
        missingPaths: [],
      };
    }
    const result = [] as Awaited<ReturnType<typeof listWorkspaceFiles>>;
    const missingPaths: string[] = [];
    for (const path of paths) {
      try {
        result.push(
          ...(await listWorkspaceFiles(
            this.options.root,
            this.guard,
            new IgnoreRules(),
            path,
            this.options.maxFiles ?? 10_000,
            signal,
          )),
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          missingPaths.push(path);
        } else {
          throw error;
        }
      }
    }
    return { files: result, missingPaths };
  }

  private assertByteLimit(bytes: number): void {
    const maxBytes = this.options.maxBytes ?? 8 * 1024 * 1024;
    if (bytes > maxBytes) throw new SnapshotLimitError(maxBytes);
  }
}

function checkAbort(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw signal.reason ?? new Error("Snapshot operation aborted");
  }
}
