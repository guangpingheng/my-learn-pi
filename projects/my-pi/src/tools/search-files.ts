import { readFile } from "node:fs/promises";

import {
  audit,
  boundedInteger,
  objectInput,
  requiredString,
  type FinalTool,
  type FinalToolContext,
  type FinalToolResult,
  workspaceGuard,
} from "./tool-types.js";
import { IgnoreRules, listWorkspaceFiles } from "../workspace/ignore-rules.js";

export interface SearchFilesInput {
  query: string;
  path?: string;
  maxResults?: number;
}

export async function searchFiles(
  rawInput: unknown,
  context: FinalToolContext,
): Promise<FinalToolResult> {
  const input = objectInput(rawInput, "search-files");
  const query = requiredString(input, "query");
  const path = typeof input.path === "string" ? input.path : ".";
  const maxResults = boundedInteger(input, "maxResults", 100, 1, 1_000);
  const files = await listWorkspaceFiles(
    context.workspaceRoot,
    workspaceGuard(context),
    new IgnoreRules(),
    path,
    10_000,
  );
  const results: string[] = [];
  let scannedMatches = 0;
  for (const file of files) {
    if (file.size > 256 * 1024) continue;
    const content = await readFile(file.absolutePath, "utf8");
    for (const [index, line] of content.split("\n").entries()) {
      if (!line.includes(query)) continue;
      scannedMatches += 1;
      if (results.length < maxResults) {
        results.push(`${file.path}:${index + 1}:${line.slice(0, 500)}`);
      }
    }
  }
  return {
    content: results.join("\n"),
    matches: results.map((result) => {
      const separator = result.indexOf(":");
      const lineSeparator = result.indexOf(":", separator + 1);
      return {
        path: result.slice(0, separator),
        line: Number(result.slice(separator + 1, lineSeparator)),
        text: result.slice(lineSeparator + 1),
      };
    }),
    truncated: scannedMatches > maxResults,
    isError: false,
    metadata: audit(context, "search-files", {
      query,
      resultCount: results.length,
      truncated: scannedMatches > maxResults,
    }),
  };
}

export function createSearchFilesTool(): FinalTool<SearchFilesInput> {
  return {
    name: "search_files",
    description: "Search bounded UTF-8 workspace files with a literal query.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        path: { type: "string" },
        maxResults: { type: "integer" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    execute: searchFiles,
  };
}
