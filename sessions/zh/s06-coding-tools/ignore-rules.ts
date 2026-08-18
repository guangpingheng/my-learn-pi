import { normalize, sep } from "node:path";

export const DEFAULT_IGNORED_DIRECTORIES = [
  ".git",
  "node_modules",
  "coverage",
  "dist",
] as const;
export const DEFAULT_IGNORE_DIRECTORIES = DEFAULT_IGNORED_DIRECTORIES;

function pathParts(relativePath: string): string[] {
  return normalize(relativePath)
    .split(sep)
    .filter((part) => part.length > 0 && part !== ".");
}

export class IgnoreRules {
  private readonly directories: ReadonlySet<string>;

  public constructor(directories: readonly string[] = DEFAULT_IGNORED_DIRECTORIES) {
    this.directories = new Set(directories);
  }

  public isIgnored(relativePath: string): boolean {
    return pathParts(relativePath).some((part) => this.directories.has(part));
  }
}

export function shouldIgnore(
  relativePath: string,
  directories: readonly string[] = DEFAULT_IGNORED_DIRECTORIES,
): boolean {
  return new IgnoreRules(directories).isIgnored(relativePath);
}
