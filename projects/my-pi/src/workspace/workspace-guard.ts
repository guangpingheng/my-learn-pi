import { constants } from "node:fs";
import { lstat, open, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, win32 } from "node:path";

export type WorkspaceOperation = "read" | "write" | "command-cwd";

export class WorkspaceSecurityError extends Error {
  public constructor(
    message: string,
    public readonly code:
      "invalid-path" | "outside-workspace" | "sensitive-path" | "invalid-target",
  ) {
    super(message);
    this.name = "WorkspaceSecurityError";
  }
}

function isWithin(root: string, candidate: string): boolean {
  const remainder = relative(root, candidate);
  return remainder === "" || (!remainder.startsWith("..") && !isAbsolute(remainder));
}

function isSensitiveName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower === ".git" ||
    lower === ".gitmodules" ||
    lower === ".gitconfig" ||
    lower === ".git-credentials" ||
    lower === ".npmrc" ||
    lower === ".env" ||
    lower.startsWith(".env.") ||
    lower === "config.env" ||
    lower === ".aws" ||
    lower === ".ssh" ||
    lower === "credentials" ||
    lower.startsWith("credentials.") ||
    lower.includes("credential") ||
    lower.includes("service-account") ||
    lower.includes("service_account") ||
    lower === "secrets" ||
    lower.startsWith("secrets.") ||
    lower === "id_rsa" ||
    lower === "id_ed25519" ||
    lower.includes("secret") ||
    lower.includes("token") ||
    lower.endsWith(".pem") ||
    lower.endsWith(".key") ||
    lower.endsWith(".p12") ||
    lower.endsWith(".pfx") ||
    lower.endsWith(".crt") ||
    ["openai.json", "anthropic.json", "gemini.json", "claude.json"].includes(lower)
  );
}

function assertNotSensitive(root: string, candidate: string): void {
  const names = relative(root, candidate).split(/[\\/]/u).filter(Boolean);
  if (names.some(isSensitiveName)) {
    throw new WorkspaceSecurityError(
      `Refusing sensitive or credential path: ${candidate}`,
      "sensitive-path",
    );
  }
}

async function realPathOrNearestExisting(candidate: string): Promise<string> {
  const missing: string[] = [];
  let current = candidate;
  while (true) {
    try {
      const existing = await realpath(current);
      return missing.reduceRight((path, name) => join(path, name), existing);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
      const parent = resolve(current, "..");
      if (parent === current) {
        throw error;
      }
      missing.push(current.slice(parent.length + 1));
      current = parent;
    }
  }
}

async function assertNoSymlinkComponents(root: string, lexical: string): Promise<void> {
  const remainder = relative(root, lexical);
  let current = root;
  for (const part of remainder.split(/[\\/]/u).filter(Boolean)) {
    current = join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        throw new WorkspaceSecurityError(
          `Symbolic links are not allowed in workspace paths: ${remainder}`,
          "outside-workspace",
        );
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return;
      }
      throw error;
    }
  }
}

function assertRelativePath(relativePath: string): void {
  if (typeof relativePath !== "string" || relativePath.length === 0) {
    throw new WorkspaceSecurityError(
      "A non-empty relative path is required",
      "invalid-path",
    );
  }
  if (isAbsolute(relativePath) || win32.isAbsolute(relativePath)) {
    throw new WorkspaceSecurityError(
      `Absolute paths are not allowed: ${relativePath}`,
      "invalid-path",
    );
  }
}

export class WorkspaceGuard {
  private readonly rootPromise: Promise<string>;

  public constructor(root: string) {
    this.rootPromise = realpath(resolve(root));
  }

  public async root(): Promise<string> {
    return this.rootPromise;
  }

  public async resolve(relativePath: string): Promise<string> {
    assertRelativePath(relativePath);

    const root = await this.rootPromise;
    const lexical = resolve(root, relativePath);
    if (!isWithin(root, lexical)) {
      throw new WorkspaceSecurityError(
        `Path is outside the workspace: ${relativePath}`,
        "outside-workspace",
      );
    }
    await assertNoSymlinkComponents(root, lexical);
    const candidate = await realPathOrNearestExisting(lexical);
    if (!isWithin(root, candidate)) {
      throw new WorkspaceSecurityError(
        `Resolved path is outside the workspace: ${relativePath}`,
        "outside-workspace",
      );
    }
    assertNotSensitive(root, lexical);
    assertNotSensitive(root, candidate);
    return candidate;
  }

  /**
   * Re-check a path immediately before opening or spawning. This closes the
   * normal symlink-swap window, but cannot replace an OS sandbox against a
   * concurrent attacker who can rename parent directories after this check.
   */
  public async revalidate(relativePath: string): Promise<string> {
    assertRelativePath(relativePath);
    const root = await this.rootPromise;
    const lexical = resolve(root, relativePath);
    if (!isWithin(root, lexical)) {
      throw new WorkspaceSecurityError(
        `Path is outside the workspace: ${relativePath}`,
        "outside-workspace",
      );
    }
    await assertNoSymlinkComponents(root, lexical);
    const candidate = await realPathOrNearestExisting(lexical);
    if (!isWithin(root, candidate)) {
      throw new WorkspaceSecurityError(
        `Resolved path is outside the workspace: ${relativePath}`,
        "outside-workspace",
      );
    }
    assertNotSensitive(root, lexical);
    assertNotSensitive(root, candidate);
    return candidate;
  }

  public async assertReadable(path: string): Promise<string> {
    const resolved = await this.revalidate(path);
    const details = await stat(resolved);
    if (!details.isFile()) {
      throw new WorkspaceSecurityError(
        `Readable target must be a file: ${path}`,
        "invalid-target",
      );
    }
    return resolved;
  }

  public async assertWritable(path: string): Promise<string> {
    const resolved = await this.revalidate(path);
    try {
      const details = await lstat(resolved);
      if (details.isDirectory() || details.isSymbolicLink()) {
        throw new WorkspaceSecurityError(
          `Writable target must be a regular file: ${path}`,
          "invalid-target",
        );
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
    return resolved;
  }

  public async assertCommandCwd(path = "."): Promise<string> {
    const resolved = await this.revalidate(path);
    const details = await stat(resolved);
    if (!details.isDirectory()) {
      throw new WorkspaceSecurityError(
        `Command cwd must be a directory: ${path}`,
        "invalid-target",
      );
    }
    return resolved;
  }
}

export async function readFileNoFollow(path: string): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await handle.readFile({ encoding: "utf8" });
  } finally {
    await handle.close();
  }
}

export async function readFileBytesNoFollow(path: string): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}
