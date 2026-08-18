import { stat } from "node:fs/promises";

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
import { readFileNoFollow } from "../workspace/workspace-guard.js";

export interface SearchFilesInput {
  query: string;
  path?: string;
  maxResults?: number;
  maxTotalBytes?: number;
  maxFileBytes?: number;
}

export async function searchFiles(
  rawInput: unknown,
  context: FinalToolContext,
): Promise<FinalToolResult> {
  const input = objectInput(rawInput, "search-files");
  const query = requiredString(input, "query");
  const path = typeof input.path === "string" ? input.path : ".";
  const maxResults = boundedInteger(input, "maxResults", 100, 1, 1_000);
  const maxTotalBytes = boundedInteger(
    input,
    "maxTotalBytes",
    2 * 1024 * 1024,
    1,
    16 * 1024 * 1024,
  );
  const maxFileBytes = boundedInteger(
    input,
    "maxFileBytes",
    256 * 1024,
    1,
    1024 * 1024,
  );
  const guard = workspaceGuard(context);
  const files = await listWorkspaceFiles(
    context.workspaceRoot,
    guard,
    new IgnoreRules(),
    path,
    10_000,
    context.signal,
  );
  const results: string[] = [];
  let scannedMatches = 0;
  let bytesScanned = 0;
  let truncated = false;
  for (const file of files) {
    if (context.signal.aborted) {
      throw context.signal.reason ?? new Error("Search operation aborted");
    }
    const stablePath = await guard.revalidate(file.path);
    const details = await stat(stablePath);
    const bytesForFile = Math.min(details.size, maxFileBytes);
    const remainingBytes = maxTotalBytes - bytesScanned;
    if (bytesForFile > remainingBytes) {
      bytesScanned += remainingBytes;
      truncated = true;
      break;
    }
    bytesScanned += bytesForFile;
    if (details.size > maxFileBytes) {
      truncated = true;
      continue;
    }
    const content = await readFileNoFollow(stablePath);
    for (const [index, line] of content.split("\n").entries()) {
      if (!line.includes(query)) continue;
      scannedMatches += 1;
      if (results.length < maxResults) {
        results.push(`${file.path}:${index + 1}:${line.slice(0, 500)}`);
      } else {
        truncated = true;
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
    truncated: truncated || scannedMatches > maxResults,
    isError: false,
    metadata: audit(context, "search-files", {
      query,
      resultCount: results.length,
      truncated: truncated || scannedMatches > maxResults,
      bytesScanned,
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
        maxTotalBytes: { type: "integer" },
        maxFileBytes: { type: "integer" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    execute: searchFiles,
  };
}
