import { lstat, readdir } from "node:fs/promises";
import { relative, sep } from "node:path";

import type {
  ToolDefinition,
  ToolExecutionContext,
} from "../s03-tool-use/tool-registry.js";
import { IgnoreRules } from "./ignore-rules.js";
import { WorkspaceGuard } from "./workspace-guard.js";

export const DEFAULT_MAX_LIST_RESULTS = 1000;
export const MAX_LIST_RESULTS = 10_000;

export interface ListFilesInput {
  path?: string;
  maxResults?: number;
  maxDepth?: number;
}

export interface ListFilesResult {
  files: string[];
  truncated: boolean;
}

function limit(
  value: number | undefined,
  fallback: number,
  maximum: number,
  name: string,
): number {
  const result = value ?? fallback;
  if (!Number.isInteger(result) || result < 0 || result > maximum) {
    throw new RangeError(`${name} must be an integer between 0 and ${maximum}`);
  }
  return result;
}

function relativePath(root: string, file: string): string {
  return relative(root, file).split(sep).join("/");
}

export async function listFiles(
  input: ListFilesInput,
  context: ToolExecutionContext,
): Promise<ListFilesResult> {
  const maxResults = limit(
    input.maxResults,
    DEFAULT_MAX_LIST_RESULTS,
    MAX_LIST_RESULTS,
    "maxResults",
  );
  const maxDepth = limit(input.maxDepth, 25, 100, "maxDepth");
  const guard = new WorkspaceGuard(context.workspaceRoot);
  const root = await guard.root();
  const start = await guard.assertCommandCwd(input.path ?? ".");
  const ignores = new IgnoreRules();
  const files: string[] = [];

  const walk = async (directory: string, depth: number): Promise<boolean> => {
    const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      const absolute = `${directory}/${entry.name}`;
      const relativeName = relativePath(root, absolute);
      if (ignores.isIgnored(relativeName)) {
        continue;
      }
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        if (depth < maxDepth) {
          const foundAdditional = await walk(absolute, depth + 1);
          if (foundAdditional) {
            return true;
          }
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      try {
        await guard.assertReadable(relativeName);
      } catch {
        continue;
      }
      if (files.length < maxResults) {
        files.push(relativeName);
      } else {
        return true;
      }
    }
    return false;
  };

  await lstat(start);
  const truncated = await walk(start, 0);
  return { files, truncated };
}

export const listFilesTool: ToolDefinition<ListFilesInput> = {
  name: "list_files",
  description: "List workspace files without traversing ignored directories.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1 },
      maxResults: { type: "integer", minimum: 0, maximum: MAX_LIST_RESULTS },
      maxDepth: { type: "integer", minimum: 0, maximum: 100 },
    },
    additionalProperties: false,
  },
  execute: listFiles,
};
