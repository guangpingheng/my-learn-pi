import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  canonicalPath,
  isPathInside,
  trustDecisionValue,
  type TrustDecision,
  type TrustLevel,
} from "./trust.js";

export type ThemeSource = "global" | "user" | "project" | "package" | "cli";
export interface ThemeSearchPath {
  path: string;
  source: ThemeSource;
}
export interface KeybindingSearchPath {
  path: string;
  source: ThemeSource;
}

export interface ThemeDescriptor {
  name: string;
  path: string;
  source: ThemeSource;
  trust: "trusted" | "untrusted";
  colors: Record<string, string>;
  contentHash: string;
}

export interface KeybindingDescriptor {
  name: string;
  path: string;
  source: ThemeSource;
  trust: "trusted" | "untrusted";
  bindings: Record<string, string>;
  conflicts: string[];
  contentHash: string;
}

export type ThemeDiagnostic =
  | { type: "duplicate"; name: string; kept: string; ignored: string }
  | { type: "trust"; path: string; message: string }
  | { type: "invalid"; path: string; message: string }
  | { type: "conflict"; path: string; key: string; commands: string[] };

const sourcePriority: Record<ThemeSource, number> = {
  global: 10,
  user: 20,
  package: 30,
  project: 40,
  cli: 50,
};

export class ThemeRegistry {
  readonly diagnostics: ThemeDiagnostic[] = [];
  private readonly themes = new Map<string, ThemeDescriptor>();

  async discover(
    paths: readonly (string | ThemeSearchPath)[],
    trust: TrustDecision | TrustLevel,
  ): Promise<ThemeDescriptor[]> {
    const result = await discoverJson(
      paths,
      trust,
      "theme",
      parseTheme,
      this.diagnostics,
    );
    this.themes.clear();
    for (const theme of result) {
      const current = this.themes.get(theme.name);
      if (current === undefined) this.themes.set(theme.name, theme);
      else
        this.diagnostics.push({
          type: "duplicate",
          name: theme.name,
          kept: current.path,
          ignored: theme.path,
        });
    }
    return [...this.themes.values()].sort((left, right) =>
      left.name.localeCompare(right.name),
    );
  }
}

export class KeybindingRegistry {
  readonly diagnostics: ThemeDiagnostic[] = [];
  private readonly keybindings = new Map<string, KeybindingDescriptor>();

  async discover(
    paths: readonly (string | KeybindingSearchPath)[],
    trust: TrustDecision | TrustLevel,
  ): Promise<KeybindingDescriptor[]> {
    const result = await discoverJson(
      paths,
      trust,
      "keybinding",
      parseKeybindings,
      this.diagnostics,
    );
    this.keybindings.clear();
    for (const keybinding of result) {
      const current = this.keybindings.get(keybinding.name);
      if (current === undefined) this.keybindings.set(keybinding.name, keybinding);
      else
        this.diagnostics.push({
          type: "duplicate",
          name: keybinding.name,
          kept: current.path,
          ignored: keybinding.path,
        });
      for (const key of keybinding.conflicts) {
        this.diagnostics.push({
          type: "conflict",
          path: keybinding.path,
          key,
          commands: [keybinding.bindings[key] ?? ""],
        });
      }
    }
    return [...this.keybindings.values()].sort((left, right) =>
      left.name.localeCompare(right.name),
    );
  }
}

interface ParsedResource {
  name: string;
  contentHash: string;
}

async function discoverJson<T extends ParsedResource>(
  paths: readonly (string | { path: string; source: ThemeSource })[],
  trust: TrustDecision | TrustLevel,
  kind: "theme" | "keybinding",
  parse: (value: unknown, path: string, contentHash: string) => T,
  diagnostics: ThemeDiagnostic[],
): Promise<T[]> {
  diagnostics.length = 0;
  const candidates: Array<T & { path: string; source: ThemeSource; trust: "trusted" }> =
    [];
  const trustValue = trustDecisionValue(trust);
  const trustCwd = typeof trust === "string" ? undefined : resolve(trust.cwd);
  const trustRoot = trustCwd === undefined ? undefined : canonicalPath(trustCwd);
  for (const input of paths) {
    const item =
      typeof input === "string" ? { path: input, source: "global" as const } : input;
    const path = resolve(item.path);
    if (item.source === "project" && trustValue !== "always") {
      diagnostics.push({
        type: "trust",
        path,
        message: `Project ${kind}s require an always trust decision`,
      });
      continue;
    }
    if (item.source === "project" && trustRoot === undefined) {
      diagnostics.push({
        type: "trust",
        path,
        message: `Project ${kind}s require a trusted project cwd`,
      });
      continue;
    }
    if (
      item.source === "project" &&
      trustRoot !== undefined &&
      !isPathInside(trustRoot, path)
    ) {
      diagnostics.push({
        type: "trust",
        path,
        message: `Project ${kind} path is outside the trusted project cwd`,
      });
      continue;
    }
    for (const file of await findJsonFiles(path)) {
      try {
        const content = await readFile(file, "utf8");
        const parsed = JSON.parse(content) as unknown;
        candidates.push({
          ...parse(parsed, file, createHash("sha256").update(content).digest("hex")),
          path: file,
          source: item.source,
          trust: "trusted",
        });
      } catch (error: unknown) {
        diagnostics.push({
          type: "invalid",
          path: file,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  candidates.sort((left, right) => {
    const byName = left.name.localeCompare(right.name);
    if (byName !== 0) return byName;
    return (
      sourcePriority[right.source] - sourcePriority[left.source] ||
      left.path.localeCompare(right.path)
    );
  });
  return candidates;
}

function parseTheme(
  value: unknown,
  path: string,
  contentHash: string,
): ThemeDescriptor {
  if (
    !isRecord(value) ||
    typeof value.name !== "string" ||
    value.name.trim().length === 0 ||
    !isRecord(value.colors) ||
    Object.keys(value.colors).length === 0
  ) {
    throw new Error(`Invalid theme schema: ${path}`);
  }
  const colors: Record<string, string> = {};
  for (const [key, color] of Object.entries(value.colors)) {
    if (typeof color !== "string" || color.length === 0)
      throw new Error(`Invalid theme color ${key}: ${path}`);
    colors[key] = color;
  }
  return {
    name: value.name,
    path,
    source: "global",
    trust: "trusted",
    colors,
    contentHash,
  };
}

function parseKeybindings(
  value: unknown,
  path: string,
  contentHash: string,
): KeybindingDescriptor {
  if (
    !isRecord(value) ||
    typeof value.name !== "string" ||
    value.name.trim().length === 0
  )
    throw new Error(`Invalid keybinding schema: ${path}`);
  const raw = value.bindings;
  const bindings: Record<string, string> = {};
  const conflicts: string[] = [];
  if (isRecord(raw)) {
    for (const [key, command] of Object.entries(raw)) {
      if (
        key.trim().length === 0 ||
        typeof command !== "string" ||
        command.trim().length === 0
      )
        throw new Error(`Invalid keybinding ${key}: ${path}`);
      bindings[key] = command;
    }
  } else if (Array.isArray(raw)) {
    for (const item of raw) {
      if (
        !isRecord(item) ||
        typeof item.key !== "string" ||
        item.key.trim().length === 0 ||
        typeof item.command !== "string" ||
        item.command.trim().length === 0
      ) {
        throw new Error(`Invalid keybinding entry: ${path}`);
      }
      if (bindings[item.key] !== undefined && bindings[item.key] !== item.command) {
        conflicts.push(item.key);
      }
      bindings[item.key] = item.command;
    }
  } else {
    throw new Error(`Invalid keybinding schema: ${path}`);
  }
  return {
    name: value.name,
    path,
    source: "global",
    trust: "trusted",
    bindings,
    conflicts,
    contentHash,
  };
}

async function findJsonFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const pending = [canonicalPath(root)];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined) continue;
    let stat;
    try {
      stat = await lstat(current);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isFile()) {
      if (current.endsWith(".json")) files.push(current);
      continue;
    }
    if (!stat.isDirectory()) continue;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((left, right) => right.name.localeCompare(left.name));
    for (const entry of entries) {
      if (!entry.isSymbolicLink()) pending.push(resolve(current, entry.name));
    }
  }
  return files.sort((left, right) => left.localeCompare(right));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
