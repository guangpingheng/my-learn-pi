import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  canonicalPath,
  isPathInside as isTrustedPathInside,
  trustAppliesToCwd,
  trustDecisionValue,
  type TrustDecision,
  type TrustLevel,
} from "../resources/trust.js";

export type ContextFileSource = "global" | "project";
export type ContextFileTrust = "trusted" | "untrusted";

export interface ContextFile {
  path: string;
  source: ContextFileSource;
  trust: ContextFileTrust;
  content: string;
  contentHash: string;
  hash: string;
  summary: string;
}

export interface ContextFileLoaderOptions {
  homeDir?: string;
  allowHomeContext?: boolean;
  maxDepth?: number;
  trust?: TrustDecision | TrustLevel;
}

export interface ContextFileLoadOptions {
  noContextFiles?: boolean;
  trust?: TrustDecision | TrustLevel;
}

export class ContextFileLoader {
  private readonly homeDir: string;
  private readonly maxDepth: number;
  private readonly trust?: TrustDecision | TrustLevel;

  constructor(options: ContextFileLoaderOptions = {}) {
    this.homeDir = resolve(
      options.homeDir ??
        (options.allowHomeContext
          ? homedir()
          : join(process.cwd(), ".pi-global-context")),
    );
    this.maxDepth = Math.max(1, Math.floor(options.maxDepth ?? 64));
    this.trust = options.trust;
  }

  async load(
    cwd: string,
    options: ContextFileLoadOptions = {},
  ): Promise<ContextFile[]> {
    if (options.noContextFiles) {
      return [];
    }

    let current: string;
    try {
      await realpath(cwd);
      current = canonicalPath(cwd);
    } catch {
      return [];
    }
    const trust = options.trust ?? this.trust;
    const projectTrust: ContextFileTrust =
      trust !== undefined &&
      trustDecisionValue(trust) === "always" &&
      trustAppliesToCwd(current, trust)
        ? "trusted"
        : "untrusted";
    const files: ContextFile[] = [];

    for (const path of [join(this.homeDir, ".pi", "agent", "AGENTS.md")]) {
      const file = await loadFile(path, "global", "trusted");
      if (file !== undefined) {
        files.push(file);
      }
    }

    const ancestors = (await boundedAncestors(current, this.maxDepth)).reverse();
    for (const directory of ancestors) {
      for (const path of await instructionPathsForDirectory(directory)) {
        const file = await loadFile(path, "project", projectTrust);
        if (file !== undefined) {
          files.push(file);
        }
      }
    }
    for (const path of globalSystemPaths(this.homeDir)) {
      const file = await loadFile(path, "global", "trusted");
      if (file !== undefined) {
        files.push(file);
      }
    }
    for (const directory of ancestors) {
      for (const path of systemPathsForDirectory(directory)) {
        const file = await loadFile(path, "project", projectTrust);
        if (file !== undefined) {
          files.push(file);
        }
      }
    }
    return files;
  }
}

function globalSystemPaths(homeDir: string): string[] {
  const directory = join(homeDir, ".pi", "agent");
  return ["SYSTEM.md", "APPEND_SYSTEM.md"].map((name) => join(directory, name));
}

async function instructionPathsForDirectory(directory: string): Promise<string[]> {
  const agents = join(directory, "AGENTS.md");
  const override = join(directory, "AGENTS.override.md");
  const instructions = (await isRegularFile(override)) ? [override] : [agents];
  return [...instructions, join(directory, "CLAUDE.md")];
}

function systemPathsForDirectory(directory: string): string[] {
  return [
    join(directory, "SYSTEM.md"),
    join(directory, "APPEND_SYSTEM.md"),
    join(directory, ".pi", "SYSTEM.md"),
    join(directory, ".pi", "APPEND_SYSTEM.md"),
  ];
}

async function boundedAncestors(cwd: string, maxDepth: number): Promise<string[]> {
  const directories: string[] = [];
  let directory = cwd;
  for (let depth = 0; depth < maxDepth; depth += 1) {
    directories.push(directory);
    const parent = dirname(directory);
    if (parent === directory) {
      break;
    }
    directory = parent;
  }
  return directories;
}

async function loadFile(
  path: string,
  source: ContextFileSource,
  trust: ContextFileTrust,
): Promise<ContextFile | undefined> {
  if (!(await isRegularFile(path))) {
    return undefined;
  }
  let content: string;
  try {
    content = await readFile(path, "utf8");
  } catch {
    return undefined;
  }
  const contentHash = createHash("sha256").update(content).digest("hex");
  return {
    path: resolve(path),
    source,
    trust,
    content,
    contentHash,
    hash: contentHash,
    summary: content.split(/\r?\n/u, 1)[0] ?? "",
  };
}

async function isRegularFile(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}

// Kept as a small path guard for callers that pass a symlinked cwd. Resource files
// themselves are checked with lstat, so loading never follows a file symlink.
export function isPathInside(root: string, candidate: string): boolean {
  return isTrustedPathInside(root, candidate);
}
