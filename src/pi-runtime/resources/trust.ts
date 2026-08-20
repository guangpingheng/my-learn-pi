import { mkdir, writeFile } from "node:fs/promises";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

export type TrustLevel = "ask" | "always" | "never";

export interface TrustDecision {
  cwd: string;
  decision: TrustLevel;
  source?: "default" | "stored" | "session" | "noninteractive" | "invalid";
}

export interface TrustStoreOptions {
  homeDir?: string;
  filePath?: string;
  nonInteractive?: boolean;
  defaultDecision?: TrustLevel;
}

interface TrustFile {
  projects?: Record<string, TrustLevel>;
}

export interface ResourceVisibility {
  settings: boolean;
  skills: boolean;
  extensions: boolean;
  packages: boolean;
}

export class TrustStore {
  private readonly filePath: string;
  private readonly nonInteractive: boolean;
  private readonly defaultDecision: TrustLevel;
  private readonly sessionDecisions = new Map<string, TrustLevel>();

  constructor(options: TrustStoreOptions = {}) {
    const home = resolve(options.homeDir ?? homedir());
    this.filePath = resolve(
      options.filePath ?? join(home, ".pi", "agent", "trust.json"),
    );
    this.nonInteractive = options.nonInteractive ?? false;
    this.defaultDecision = options.defaultDecision ?? "ask";
  }

  get(cwd: string): TrustDecision {
    const project = canonicalPath(cwd);
    const sessionDecision = this.sessionDecisions.get(project);
    if (sessionDecision !== undefined) {
      return { cwd: project, decision: sessionDecision, source: "session" };
    }

    const storedFile = this.readStored();
    if (storedFile === undefined) {
      return { cwd: project, decision: "never", source: "invalid" };
    }
    const stored = storedFile.projects?.[project];
    if (stored !== undefined) {
      return { cwd: project, decision: stored, source: "stored" };
    }

    if (this.nonInteractive) {
      return { cwd: project, decision: "never", source: "noninteractive" };
    }
    return { cwd: project, decision: this.defaultDecision, source: "default" };
  }

  async set(cwd: string, decision: TrustLevel, remember: boolean): Promise<void> {
    const project = canonicalPath(cwd);
    if (!isTrustLevel(decision)) {
      throw new Error(`Invalid trust decision: ${String(decision)}`);
    }

    if (!remember) {
      this.sessionDecisions.set(project, decision);
      return;
    }

    const current = this.readStored() ?? {};
    current.projects ??= {};
    current.projects[project] = decision;
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify(current, null, 2)}\n`, "utf8");
    this.sessionDecisions.delete(project);
  }

  getPath(): string {
    return this.filePath;
  }

  private readStored(): TrustFile | undefined {
    return readStoredFile(this.filePath);
  }
}

export function resolveProjectResources(
  cwd: string,
  trust: TrustDecision | TrustLevel,
): ResourceVisibility {
  const decision = typeof trust === "string" ? trust : trust.decision;
  const trustedProject = trustAppliesToCwd(cwd, trust);
  const visible = decision === "always" && trustedProject;
  return {
    settings: visible,
    skills: visible,
    extensions: visible,
    packages: visible,
  };
}

export function trustDecisionValue(trust: TrustDecision | TrustLevel): TrustLevel {
  return typeof trust === "string" ? trust : trust.decision;
}

export function trustAppliesToCwd(
  cwd: string,
  trust: TrustDecision | TrustLevel,
): boolean {
  return typeof trust === "string" || canonicalPath(cwd) === canonicalPath(trust.cwd);
}

export function canonicalPath(path: string): string {
  try {
    const canonical = realpathSync(path);
    return process.platform === "darwin" && canonical.startsWith("/private/var/")
      ? canonical.slice("/private".length)
      : canonical;
  } catch {
    return resolve(path);
  }
}

export function isPathInside(root: string, candidate: string): boolean {
  const base = canonicalPath(root);
  const target = canonicalPath(candidate);
  return target === base || target.startsWith(`${base}${sep}`);
}

function isTrustLevel(value: unknown): value is TrustLevel {
  return value === "ask" || value === "always" || value === "never";
}

function parseTrustFile(value: string): TrustFile | undefined {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return undefined;
    }
    const projects = (parsed as { projects?: unknown }).projects;
    if (projects === undefined) {
      return {};
    }
    if (projects === null || typeof projects !== "object" || Array.isArray(projects)) {
      return undefined;
    }
    const validProjects: Record<string, TrustLevel> = {};
    for (const [cwd, decision] of Object.entries(projects)) {
      if (isTrustLevel(decision)) {
        validProjects[canonicalPath(cwd)] = decision;
      }
    }
    return { projects: validProjects };
  } catch {
    return undefined;
  }
}

// A malformed trust file is treated as invalid rather than granting project access.
// The sync read keeps get() side-effect free and matches its synchronous contract.
function readStoredFile(filePath: string): TrustFile | undefined {
  let stat;
  try {
    stat = lstatSync(filePath);
  } catch (error: unknown) {
    if (isMissingPathError(error)) {
      return {};
    }
    return undefined;
  }
  if (stat.isSymbolicLink()) {
    try {
      realpathSync(filePath);
    } catch {
      return undefined;
    }
  }
  try {
    return parseTrustFile(readFileSync(filePath, "utf8"));
  } catch {
    return undefined;
  }
}

function isMissingPathError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}
