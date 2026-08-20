import { mkdir, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export type TrustLevel = "ask" | "always" | "never";

export interface TrustDecision {
  cwd: string;
  decision: TrustLevel;
  source?: "default" | "stored" | "session" | "noninteractive";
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
    const project = resolve(cwd);
    const sessionDecision = this.sessionDecisions.get(project);
    if (sessionDecision !== undefined) {
      return { cwd: project, decision: sessionDecision, source: "session" };
    }

    const stored = this.readStored().projects?.[project];
    if (stored !== undefined) {
      return { cwd: project, decision: stored, source: "stored" };
    }

    if (this.nonInteractive) {
      return { cwd: project, decision: "never", source: "noninteractive" };
    }
    return { cwd: project, decision: this.defaultDecision, source: "default" };
  }

  async set(cwd: string, decision: TrustLevel, remember: boolean): Promise<void> {
    const project = resolve(cwd);
    if (!isTrustLevel(decision)) {
      throw new Error(`Invalid trust decision: ${String(decision)}`);
    }

    if (!remember) {
      this.sessionDecisions.set(project, decision);
      return;
    }

    const current = this.readStored();
    current.projects ??= {};
    current.projects[project] = decision;
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, `${JSON.stringify(current, null, 2)}\n`, "utf8");
    this.sessionDecisions.delete(project);
  }

  getPath(): string {
    return this.filePath;
  }

  private readStored(): TrustFile {
    return readStoredFile(this.filePath);
  }
}

export function resolveProjectResources(
  _cwd: string,
  trust: TrustDecision | TrustLevel,
): ResourceVisibility {
  const decision = typeof trust === "string" ? trust : trust.decision;
  const visible = decision === "always";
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

function isTrustLevel(value: unknown): value is TrustLevel {
  return value === "ask" || value === "always" || value === "never";
}

function parseTrustFile(value: string): TrustFile {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const projects = (parsed as { projects?: unknown }).projects;
    if (projects === null || typeof projects !== "object" || Array.isArray(projects)) {
      return {};
    }
    const validProjects: Record<string, TrustLevel> = {};
    for (const [cwd, decision] of Object.entries(projects)) {
      if (isTrustLevel(decision)) {
        validProjects[resolve(cwd)] = decision;
      }
    }
    return { projects: validProjects };
  } catch {
    return {};
  }
}

// A malformed trust file is treated as empty rather than granting project access.
// The sync read keeps get() side-effect free and matches its synchronous contract.
function readStoredFile(filePath: string): TrustFile {
  if (!existsSync(filePath)) {
    return {};
  }
  return parseTrustFile(readFileSync(filePath, "utf8"));
}
