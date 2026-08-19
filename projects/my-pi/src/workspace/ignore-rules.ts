import { readdir, stat } from "node:fs/promises";
import type { WorkspaceGuard } from "./workspace-guard.js";

export const DEFAULT_IGNORED_NAMES = [
  ".git",
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".next",
  ".turbo",
  ".cache",
  ".my-pi",
] as const;

export class IgnoreRules {
  public constructor(
    private readonly ignoredNames: readonly string[] = DEFAULT_IGNORED_NAMES,
  ) {}

  public isIgnored(path: string): boolean {
    const parts = path.replaceAll("\\", "/").split("/").filter(Boolean);
    return parts.some((part) => {
      const lower = part.toLowerCase();
      return (
        this.ignoredNames.includes(part) ||
        lower === ".env" ||
        lower.startsWith(".env.") ||
        lower === "config.env" ||
        lower === ".npmrc" ||
        ["openai.json", "anthropic.json", "gemini.json", "claude.json"].includes(
          lower,
        ) ||
        lower === "credentials" ||
        lower.startsWith("credentials.") ||
        lower.includes("credential") ||
        lower.includes("service-account") ||
        lower.includes("service_account") ||
        lower === "secrets" ||
        lower.startsWith("secrets.") ||
        lower.endsWith(".pem") ||
        lower.endsWith(".key") ||
        lower.endsWith(".p12") ||
        lower.endsWith(".pfx") ||
        lower.endsWith(".crt")
      );
    });
  }
}

export interface WorkspaceFile {
  path: string;
  absolutePath: string;
  size: number;
}

export async function listWorkspaceFiles(
  root: string,
  guard: WorkspaceGuard,
  rules: IgnoreRules = new IgnoreRules(),
  startPath = ".",
  maxFiles = 10_000,
  signal?: AbortSignal,
): Promise<WorkspaceFile[]> {
  const files: WorkspaceFile[] = [];
  const start =
    startPath === "." ? "" : startPath.replaceAll("\\", "/").replace(/\/$/u, "");

  async function visit(relativePath: string, isRoot = false): Promise<void> {
    if (signal?.aborted) throw signal.reason ?? new Error("Workspace listing aborted");
    if (files.length >= maxFiles || (!isRoot && rules.isIgnored(relativePath))) {
      return;
    }
    // Revalidate on every descent; the directory entry may have changed since
    // the parent was listed, so this is deliberately not just lexical joining.
    const absolutePath = await guard.revalidate(relativePath || ".");
    const details = await stat(absolutePath);
    if (details.isFile()) {
      files.push({ path: relativePath || ".", absolutePath, size: details.size });
      return;
    }
    if (!details.isDirectory()) {
      return;
    }
    const entries = await readdir(absolutePath, { withFileTypes: true });
    for (const entry of entries.sort((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      if (files.length >= maxFiles) {
        return;
      }
      const child = relativePath ? `${relativePath}/${entry.name}` : entry.name;
      if (rules.isIgnored(child)) {
        continue;
      }
      if (entry.isSymbolicLink()) {
        continue;
      }
      await visit(child);
    }
  }

  await visit(start, true);
  void root;
  return files;
}
