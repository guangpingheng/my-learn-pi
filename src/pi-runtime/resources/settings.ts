import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import {
  isPathInside,
  trustAppliesToCwd,
  trustDecisionValue,
  type TrustDecision,
  type TrustLevel,
} from "./trust.js";

export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}
export type AppSettings = JsonObject;

export interface SettingsStoreOptions {
  homeDir?: string;
  globalPath?: string;
  projectPath?: string;
  defaults?: AppSettings;
  trust?: TrustDecision | TrustLevel;
}

export interface SettingsDiagnostic {
  source: "global" | "project" | "cli";
  path: string;
  message: string;
}

export class SettingsStore {
  readonly diagnostics: SettingsDiagnostic[] = [];
  private readonly globalPath: string;
  private readonly projectPath?: string;
  private readonly defaults: AppSettings;
  private readonly trust?: TrustDecision | TrustLevel;

  constructor(options: SettingsStoreOptions = {}) {
    const home = resolve(options.homeDir ?? homedir());
    this.globalPath = resolve(
      options.globalPath ?? join(home, ".pi", "agent", "settings.json"),
    );
    this.projectPath =
      options.projectPath === undefined ? undefined : resolve(options.projectPath);
    this.defaults =
      options.defaults === undefined ? {} : cloneSettings(options.defaults);
    this.trust = options.trust;
  }

  resolve(
    cwd: string,
    cli: AppSettings,
    trust: TrustDecision | TrustLevel = this.trust ?? "never",
  ): AppSettings {
    this.diagnostics.length = 0;
    const result = mergeSettings(
      {},
      this.defaults,
      this.readLayer(this.globalPath, "global"),
    );
    const projectPath = this.projectPath ?? join(resolve(cwd), ".pi", "settings.json");
    if (
      trustDecisionValue(trust) === "always" &&
      trustAppliesToCwd(cwd, trust) &&
      isPathInside(cwd, projectPath)
    ) {
      mergeSettings(result, this.readLayer(projectPath, "project"));
    }
    if (isRecord(cli) && isJsonValue(cli)) {
      mergeSettings(result, cli);
    } else {
      this.diagnostics.push({
        source: "cli",
        path: "<cli>",
        message: "CLI settings must be a JSON object",
      });
    }
    return result;
  }

  private readLayer(path: string, source: "global" | "project"): AppSettings {
    try {
      return readSettings(path);
    } catch (error: unknown) {
      this.diagnostics.push({
        source,
        path,
        message: error instanceof Error ? error.message : String(error),
      });
      return {};
    }
  }
}

export function loadSettingsFile(path: string): AppSettings {
  return readSettings(path);
}

export function mergeAppSettings(...sources: AppSettings[]): AppSettings {
  return mergeSettings({}, ...sources);
}

function readSettings(path: string): AppSettings {
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error: unknown) {
    if (isMissing(error)) return {};
    throw new Error(`Unable to read settings ${path}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(`Invalid settings JSON: ${path}`);
  }
  assertSettings(parsed, `Settings in ${path}`);
  return parsed;
}

function assertSettings(value: unknown, label: string): asserts value is AppSettings {
  if (!isRecord(value) || !isJsonValue(value))
    throw new Error(`${label} must be a JSON object`);
}

function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (Array.isArray(value)) return value.every((item) => isJsonValue(item));
  return isRecord(value) && Object.values(value).every((item) => isJsonValue(item));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function mergeSettings(target: AppSettings, ...sources: AppSettings[]): AppSettings {
  for (const source of sources) {
    for (const [key, value] of Object.entries(source)) {
      if (isRecord(target[key]) && isRecord(value)) {
        mergeSettings(target[key] as AppSettings, value as AppSettings);
      } else {
        target[key] = cloneValue(value);
      }
    }
  }
  return target;
}

function cloneSettings(value: AppSettings): AppSettings {
  return mergeSettings({}, value);
}

function cloneValue(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map((item) => cloneValue(item));
  if (isRecord(value)) return cloneSettings(value as AppSettings);
  return value;
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}
