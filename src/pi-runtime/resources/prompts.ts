import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";

import {
  canonicalPath,
  isPathInside,
  trustDecisionValue,
  type TrustDecision,
  type TrustLevel,
} from "./trust.js";

export type PromptSource = "global" | "user" | "project" | "package" | "cli";

export interface PromptSearchPath {
  path: string;
  source: PromptSource;
}

export interface PromptDescriptor {
  name: string;
  description: string;
  path: string;
  source: PromptSource;
  trust: "trusted" | "untrusted";
  contentHash: string;
}

export interface ExpandedPrompt {
  name: string;
  path: string;
  args: string[] | Record<string, string>;
  content: string;
  contentHash: string;
}

export type PromptDiagnostic =
  | { type: "duplicate"; name: string; kept: string; ignored: string }
  | { type: "trust"; path: string; message: string }
  | { type: "invalid"; path: string; message: string };

const sourcePriority: Record<PromptSource, number> = {
  global: 10,
  user: 20,
  package: 30,
  project: 40,
  cli: 50,
};

export class PromptRegistry {
  readonly diagnostics: PromptDiagnostic[] = [];
  private readonly descriptors = new Map<string, PromptDescriptor>();
  private readonly cwd?: string;

  constructor(options: { cwd?: string } = {}) {
    this.cwd = options.cwd === undefined ? undefined : resolve(options.cwd);
  }

  async discover(
    paths: readonly (string | PromptSearchPath)[],
    trust: TrustDecision | TrustLevel,
  ): Promise<PromptDescriptor[]> {
    this.diagnostics.length = 0;
    this.descriptors.clear();
    const candidates: PromptDescriptor[] = [];
    const trustValue = trustDecisionValue(trust);
    const trustCwd = typeof trust === "string" ? this.cwd : resolve(trust.cwd);
    const trustRoot = trustCwd === undefined ? undefined : canonicalPath(trustCwd);

    for (const input of paths) {
      const searchPath = normalizeSearchPath(input, trustCwd);
      if (searchPath.source === "project" && trustValue !== "always") {
        this.diagnostics.push({
          type: "trust",
          path: searchPath.path,
          message: "Project prompts require an always trust decision",
        });
        continue;
      }
      if (searchPath.source === "project" && trustRoot === undefined) {
        this.diagnostics.push({
          type: "trust",
          path: searchPath.path,
          message: "Project prompts require a trusted project cwd",
        });
        continue;
      }
      if (
        searchPath.source === "project" &&
        trustRoot !== undefined &&
        !isPathInside(trustRoot, searchPath.path)
      ) {
        this.diagnostics.push({
          type: "trust",
          path: searchPath.path,
          message: "Project prompt path is outside the trusted project cwd",
        });
        continue;
      }
      for (const path of await findPromptFiles(searchPath.path)) {
        try {
          const prompt = await readPrompt(path);
          candidates.push({
            ...prompt,
            path,
            source: searchPath.source,
            trust: searchPath.source === "project" ? "trusted" : "trusted",
          });
        } catch (error: unknown) {
          this.diagnostics.push({
            type: "invalid",
            path,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }

    candidates.sort((left, right) => {
      const byName = left.name.localeCompare(right.name);
      if (byName !== 0) return byName;
      const byPriority = sourcePriority[right.source] - sourcePriority[left.source];
      return byPriority || left.path.localeCompare(right.path);
    });
    for (const descriptor of candidates) {
      const existing = this.descriptors.get(descriptor.name);
      if (existing !== undefined) {
        this.diagnostics.push({
          type: "duplicate",
          name: descriptor.name,
          kept: existing.path,
          ignored: descriptor.path,
        });
      } else {
        this.descriptors.set(descriptor.name, descriptor);
      }
    }
    return [...this.descriptors.values()].sort((left, right) =>
      left.name.localeCompare(right.name),
    );
  }

  async expand(
    name: string,
    args: string | readonly string[] | Record<string, string> = [],
  ): Promise<ExpandedPrompt> {
    const descriptor = this.descriptors.get(name);
    if (descriptor === undefined) throw new Error(`Unknown prompt: ${name}`);
    const parsed = await readPrompt(descriptor.path);
    const normalizedArgs = normalizeArguments(args);
    return {
      name,
      path: descriptor.path,
      args: normalizedArgs,
      content: expandArguments(parsed.body, normalizedArgs),
      contentHash: parsed.contentHash,
    };
  }
}

interface ParsedPrompt {
  name: string;
  description: string;
  body: string;
  contentHash: string;
}

function normalizeSearchPath(
  input: string | PromptSearchPath,
  trustCwd?: string,
): PromptSearchPath {
  if (typeof input !== "string")
    return { path: resolve(input.path), source: input.source };
  const path = resolve(input);
  const isProject =
    trustCwd !== undefined &&
    (resolve(trustCwd) === path || path.startsWith(`${resolve(trustCwd)}${sep}`));
  return { path, source: isProject ? "project" : "global" };
}

async function findPromptFiles(root: string): Promise<string[]> {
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
      if (current.endsWith(".md")) files.push(current);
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

async function readPrompt(path: string): Promise<ParsedPrompt> {
  const content = await readFile(path, "utf8");
  const lines = content.split(/\r?\n/u);
  if (lines[0] !== "---") throw new Error(`Prompt is missing frontmatter: ${path}`);
  const end = lines.indexOf("---", 1);
  if (end < 0) throw new Error(`Prompt has unterminated frontmatter: ${path}`);
  const values = new Map<string, string>();
  for (const line of lines.slice(1, end)) {
    if (line.trim().length === 0) continue;
    const separator = line.indexOf(":");
    if (separator <= 0) throw new Error(`Malformed prompt frontmatter: ${path}`);
    values.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }
  const name = values.get("name")?.trim() ?? "";
  const description = values.get("description")?.trim() ?? "";
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name)) {
    throw new Error(`Invalid prompt name in ${path}`);
  }
  if (description.length === 0)
    throw new Error(`Prompt description is required: ${path}`);
  return {
    name,
    description,
    body: lines
      .slice(end + 1)
      .join("\n")
      .replace(/^\n/u, ""),
    contentHash: createHash("sha256").update(content).digest("hex"),
  };
}

function normalizeArguments(
  args: string | readonly string[] | Record<string, string>,
): string[] | Record<string, string> {
  if (typeof args === "string") return args.length === 0 ? [] : [args];
  if (Array.isArray(args)) return Array.from(args);
  return Object.fromEntries(Object.entries(args));
}

function expandArguments(
  content: string,
  args: string[] | Record<string, string>,
): string {
  const values = Array.isArray(args)
    ? args
    : args.input === undefined
      ? Object.values(args)
      : [args.input];
  let expanded = content
    .replace(/\$ARGUMENTS\b/gu, () => values.join(" "))
    .replace(/\{\{args\}\}/gu, () => values.join(" "));
  if (!Array.isArray(args)) {
    for (const [key, value] of Object.entries(args)) {
      expanded = expanded.replace(
        new RegExp(`\\{\\{${escapeRegExp(key)}\\}\\}`, "gu"),
        () => value,
      );
    }
  }
  const referencedPositions = [...content.matchAll(/\$(\d+)\b/gu)].map((match) =>
    Number(match[1]),
  );
  const maxPosition = Math.max(values.length, ...referencedPositions, 0);
  for (let index = maxPosition; index >= 1; index -= 1) {
    expanded = expanded.replace(
      new RegExp(`\\$${index}\\b`, "gu"),
      () => values[index - 1] ?? "",
    );
  }
  return expanded;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
