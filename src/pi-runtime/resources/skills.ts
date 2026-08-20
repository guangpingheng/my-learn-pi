import { lstat, open, readdir, readFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, sep } from "node:path";

import {
  canonicalPath,
  isPathInside,
  trustDecisionValue,
  type TrustDecision,
  type TrustLevel,
} from "./trust.js";

export type SkillSource = "global" | "user" | "project" | "package" | "cli";

export interface SkillSearchPath {
  path: string;
  source: SkillSource;
}

export interface SkillDescriptor {
  name: string;
  description: string;
  path: string;
  source: SkillSource;
  trust: "trusted" | "untrusted";
  contentHash: string;
}

export interface SkillRegistryOptions {
  cwd?: string;
  isolateErrors?: boolean;
}

export interface ExpandedSkill {
  name: string;
  path: string;
  args: string[] | Record<string, string>;
  content: string;
  contentHash: string;
}

export type SkillDiagnostic =
  | {
      type: "duplicate";
      name: string;
      kept: string;
      ignored: string;
    }
  | {
      type: "trust";
      path: string;
      message: string;
    }
  | {
      type: "invalid";
      path: string;
      message: string;
    };

interface SkillFrontmatter {
  name: string;
  description: string;
  body: string;
  contentHash: string;
}

const skillNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const sourcePriority: Record<SkillSource, number> = {
  global: 10,
  user: 20,
  package: 30,
  project: 40,
  cli: 50,
};

export class SkillRegistry {
  readonly diagnostics: SkillDiagnostic[] = [];
  private readonly descriptors = new Map<string, SkillDescriptor>();
  private readonly cwd?: string;
  private readonly isolateErrors: boolean;

  constructor(options: SkillRegistryOptions = {}) {
    this.cwd = options.cwd === undefined ? undefined : resolve(options.cwd);
    this.isolateErrors = options.isolateErrors ?? false;
  }

  async discover(
    paths: readonly (string | SkillSearchPath)[],
    trust: TrustDecision | TrustLevel,
  ): Promise<SkillDescriptor[]> {
    this.diagnostics.length = 0;
    this.descriptors.clear();
    const candidates: SkillDescriptor[] = [];
    const trustValue = trustDecisionValue(trust);
    const trustCwd = typeof trust === "string" ? this.cwd : resolve(trust.cwd);
    const trustRoot = trustCwd === undefined ? undefined : canonicalPath(trustCwd);

    for (const input of paths) {
      const searchPath = normalizeSearchPath(input, trustCwd);
      if (searchPath.source === "project" && trustValue !== "always") {
        continue;
      }
      if (searchPath.source === "project" && trustRoot === undefined) {
        this.diagnostics.push({
          type: "trust",
          path: searchPath.path,
          message: "Project skills require a trusted project cwd",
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
          message: "Project skill path is outside the trusted project cwd",
        });
        continue;
      }
      const files = await findSkillFiles(searchPath.path);
      for (const path of files) {
        try {
          const frontmatter = await readSkillMetadata(path);
          candidates.push({
            name: frontmatter.name,
            description: frontmatter.description,
            path,
            source: searchPath.source,
            trust: searchPath.source === "project" ? "trusted" : "trusted",
            contentHash: frontmatter.contentHash,
          });
        } catch (error: unknown) {
          if (!this.isolateErrors) throw error;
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
        continue;
      }
      this.descriptors.set(descriptor.name, descriptor);
    }
    return [...this.descriptors.values()].sort((left, right) =>
      left.name.localeCompare(right.name),
    );
  }

  async expand(
    name: string,
    args: string | readonly string[] | Record<string, string> = [],
  ): Promise<ExpandedSkill> {
    const descriptor = this.descriptors.get(name);
    if (descriptor === undefined) {
      throw new Error(`Unknown skill: ${name}`);
    }
    const parsed = await readSkill(descriptor.path);
    const normalizedArgs = normalizeArguments(args);
    const content = expandArguments(parsed.body, normalizedArgs);
    return {
      name,
      path: descriptor.path,
      args: normalizedArgs,
      content,
      contentHash: parsed.contentHash,
    };
  }
}

function normalizeSearchPath(
  input: string | SkillSearchPath,
  trustCwd?: string,
): SkillSearchPath {
  if (typeof input !== "string") {
    return { path: resolve(input.path), source: input.source };
  }
  const path = resolve(input);
  const isProject =
    trustCwd !== undefined &&
    (isLexicallyInside(trustCwd, path) || isPathInside(trustCwd, path));
  return { path, source: isProject ? "project" : "global" };
}

async function findSkillFiles(root: string): Promise<string[]> {
  const resolvedRoot = canonicalPath(root);
  const files: string[] = [];
  const pending: Array<{ path: string; depth: number }> = [
    { path: resolvedRoot, depth: 0 },
  ];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === undefined || current.depth > 32) continue;
    let stat;
    try {
      stat = await lstat(current.path);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isFile()) {
      if (current.path.endsWith(`${sep}SKILL.md`)) files.push(current.path);
      continue;
    }
    if (!stat.isDirectory()) continue;
    let entries;
    try {
      entries = await readdir(current.path, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((left, right) => right.name.localeCompare(left.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      pending.push({
        path: resolve(current.path, entry.name),
        depth: current.depth + 1,
      });
    }
  }
  return files.sort((left, right) => left.localeCompare(right));
}

function isLexicallyInside(root: string, candidate: string): boolean {
  const base = resolve(root);
  const target = resolve(candidate);
  return target === base || target.startsWith(`${base}${sep}`);
}

async function readSkill(path: string): Promise<SkillFrontmatter> {
  const content = await readFile(path, "utf8");
  return parseSkill(content, path, await hash(content));
}

async function readSkillMetadata(path: string): Promise<SkillFrontmatter> {
  const handle = await open(path, "r");
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (totalBytes < 1024 * 1024) {
      const chunk = Buffer.alloc(4096);
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, totalBytes);
      if (bytesRead === 0) break;
      chunks.push(chunk.subarray(0, bytesRead));
      totalBytes += bytesRead;
      const prefix = Buffer.concat(chunks).toString("utf8");
      const end = frontmatterEnd(prefix);
      if (end !== undefined) {
        const metadataText = prefix.slice(0, end);
        const metadata = parseSkill(metadataText, path, "");
        return { ...metadata, contentHash: await hashFile(path) };
      }
    }
  } finally {
    await handle.close();
  }
  throw new Error(`SKILL.md has unterminated frontmatter: ${path}`);
}

function parseSkill(
  content: string,
  path: string,
  contentHash: string,
): SkillFrontmatter {
  const lines = content.split(/\r?\n/u);
  if (lines[0] !== "---") {
    throw new Error(`SKILL.md is missing frontmatter: ${path}`);
  }
  const end = lines.indexOf("---", 1);
  if (end < 0) {
    throw new Error(`SKILL.md has unterminated frontmatter: ${path}`);
  }
  const values = new Map<string, string>();
  for (const line of lines.slice(1, end)) {
    if (line.trim().length === 0) continue;
    const separator = line.indexOf(":");
    if (separator <= 0) {
      throw new Error(`Malformed frontmatter line in ${path}: ${line}`);
    }
    const key = line.slice(0, separator).trim();
    const value = line
      .slice(separator + 1)
      .trim()
      .replace(/^(["'])(.*)\1$/u, "$2");
    values.set(key, value);
  }
  const name = values.get("name") ?? "";
  const description = values.get("description")?.trim() ?? "";
  if (!skillNamePattern.test(name) || name.length > 64) {
    throw new Error(`Invalid skill name in ${path}: ${name || "<missing>"}`);
  }
  if (description.length === 0) {
    throw new Error(`Skill description is required: ${path}`);
  }
  return {
    name,
    description,
    body: lines
      .slice(end + 1)
      .join("\n")
      .replace(/^\n/u, ""),
    contentHash,
  };
}

function normalizeArguments(
  args: string | readonly string[] | Record<string, string>,
): string[] | Record<string, string> {
  if (typeof args === "string") return args.length === 0 ? [] : [args];
  if (Array.isArray(args)) return [...(args as readonly string[])];
  return { ...(args as Record<string, string>) };
}

function expandArguments(
  content: string,
  args: string[] | Record<string, string>,
): string {
  const values = Array.isArray(args) ? args : Object.values(args);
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
  for (let index = values.length; index >= 1; index -= 1) {
    expanded = expanded.replace(
      new RegExp(`\\$${index}\\b`, "gu"),
      () => values[index - 1] ?? "",
    );
  }
  return expanded;
}

function frontmatterEnd(content: string): number | undefined {
  if (!content.startsWith("---\n") && !content.startsWith("---\r\n")) {
    return undefined;
  }
  const match = /\r?\n---(?:\r?\n|$)/u.exec(content.slice(3));
  return match === null ? undefined : 3 + match.index + match[0].length;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

async function hash(value: string): Promise<string> {
  return createHash("sha256").update(value).digest("hex");
}

async function hashFile(path: string): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) {
    digest.update(chunk);
  }
  return digest.digest("hex");
}
