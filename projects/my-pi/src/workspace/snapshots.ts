import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import { IgnoreRules, listWorkspaceFiles } from "./ignore-rules.js";
import { WorkspaceGuard } from "./workspace-guard.js";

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
}

export interface SnapshotStoreOptions {
  root: string;
  guard?: WorkspaceGuard;
  maxFiles?: number;
}

export class SnapshotStore {
  private readonly guard: WorkspaceGuard;
  private readonly snapshots = new Map<SnapshotId, SnapshotState>();

  public constructor(private readonly options: SnapshotStoreOptions) {
    this.guard = options.guard ?? new WorkspaceGuard(options.root);
  }

  public async capture(paths: string[]): Promise<SnapshotId> {
    const files = await this.filesFor(paths);
    const state: SnapshotState = { files: new Map(), paths: [...paths] };
    for (const file of files) {
      const content = await readFile(file.absolutePath);
      state.files.set(file.path, {
        path: file.path,
        sha256: createHash("sha256").update(content).digest("hex"),
        size: content.length,
      });
    }
    const id = `snapshot-${randomUUID()}`;
    this.snapshots.set(id, state);
    return id;
  }

  public async diff(snapshot: SnapshotId): Promise<Diff> {
    const state = this.snapshots.get(snapshot);
    if (!state) throw new Error(`Unknown snapshot: ${snapshot}`);
    const current = await this.filesFor(state.paths);
    const after = new Map<string, SnapshotFile>();
    for (const file of current) {
      const content = await readFile(file.absolutePath);
      after.set(file.path, {
        path: file.path,
        sha256: createHash("sha256").update(content).digest("hex"),
        size: content.length,
      });
    }
    const files: SnapshotDiffFile[] = [];
    for (const path of [...new Set([...state.files.keys(), ...after.keys()])].sort()) {
      const before = state.files.get(path);
      const currentFile = after.get(path);
      if (!before && currentFile)
        files.push({ path, status: "added", after: currentFile });
      else if (before && !currentFile) files.push({ path, status: "deleted", before });
      else if (before && currentFile && before.sha256 !== currentFile.sha256) {
        files.push({ path, status: "modified", before, after: currentFile });
      }
    }
    return {
      files,
      summary:
        files.length === 0 ? "No files changed" : `${files.length} file(s) changed`,
    };
  }

  private async filesFor(
    paths: string[],
  ): Promise<Awaited<ReturnType<typeof listWorkspaceFiles>>> {
    if (paths.length === 0) {
      return listWorkspaceFiles(
        this.options.root,
        this.guard,
        new IgnoreRules(),
        ".",
        this.options.maxFiles ?? 10_000,
      );
    }
    const result = [] as Awaited<ReturnType<typeof listWorkspaceFiles>>;
    for (const path of paths) {
      result.push(
        ...(await listWorkspaceFiles(
          this.options.root,
          this.guard,
          new IgnoreRules(),
          path,
          this.options.maxFiles ?? 10_000,
        )),
      );
    }
    return result;
  }
}
