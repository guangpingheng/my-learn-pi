import {
  audit,
  boundedInteger,
  objectInput,
  type FinalTool,
  type FinalToolContext,
  type FinalToolResult,
  workspaceGuard,
} from "./tool-types.js";
import { IgnoreRules, listWorkspaceFiles } from "../workspace/ignore-rules.js";

export interface ListFilesInput {
  path?: string;
  maxResults?: number;
}

export async function listFiles(
  rawInput: unknown,
  context: FinalToolContext,
): Promise<FinalToolResult> {
  const input = objectInput(rawInput, "list-files");
  const path = typeof input.path === "string" ? input.path : ".";
  const maxResults = boundedInteger(input, "maxResults", 500, 1, 2_000);
  const files = await listWorkspaceFiles(
    context.workspaceRoot,
    workspaceGuard(context),
    new IgnoreRules(),
    path,
    maxResults + 1,
  );
  const truncated = files.length > maxResults;
  const shown = files.slice(0, maxResults);
  return {
    content: shown.map((file) => file.path).join("\n"),
    files: shown.map((file) => file.path),
    truncated,
    isError: false,
    metadata: audit(context, "list-files", {
      path,
      resultCount: shown.length,
      truncated,
    }),
  };
}

export function createListFilesTool(): FinalTool<ListFilesInput> {
  return {
    name: "list_files",
    description: "List bounded workspace files while skipping ignored directories.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, maxResults: { type: "integer" } },
      additionalProperties: false,
    },
    execute: listFiles,
  };
}
