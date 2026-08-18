import type {
  ToolDefinition,
  ToolExecutionContext,
} from "../s03-tool-use/tool-registry.js";
import { listFiles } from "./list-files.js";
import { readFile } from "./read-file.js";

export const DEFAULT_MAX_SEARCH_RESULTS = 100;
export const MAX_SEARCH_RESULTS = 2000;
export const DEFAULT_MAX_SEARCH_FILE_BYTES = 128 * 1024;

export interface SearchFilesInput {
  query: string;
  path?: string;
  maxResults?: number;
  maxBytesPerFile?: number;
  caseSensitive?: boolean;
}

export interface SearchMatch {
  path: string;
  line: number;
  column: number;
  text: string;
}

export type SearchTruncationReason = "max-results" | "traversal";

export interface SearchFilesResult {
  matches: SearchMatch[];
  truncated: boolean;
  truncationReason?: SearchTruncationReason;
}

export async function searchFiles(
  input: SearchFilesInput,
  context: ToolExecutionContext,
): Promise<SearchFilesResult> {
  if (input.query.length === 0) {
    throw new Error("query must not be empty");
  }
  const maxResults = input.maxResults ?? DEFAULT_MAX_SEARCH_RESULTS;
  if (
    !Number.isInteger(maxResults) ||
    maxResults < 0 ||
    maxResults > MAX_SEARCH_RESULTS
  ) {
    throw new RangeError(
      `maxResults must be an integer between 0 and ${MAX_SEARCH_RESULTS}`,
    );
  }
  const listed = await listFiles(
    { path: input.path, maxResults: MAX_SEARCH_RESULTS },
    context,
  );
  const matches: SearchMatch[] = [];
  const needle =
    input.caseSensitive === false ? input.query.toLocaleLowerCase() : input.query;

  for (const path of listed.files) {
    const result = await readFile(
      { path, maxBytes: input.maxBytesPerFile ?? DEFAULT_MAX_SEARCH_FILE_BYTES },
      context,
    );
    const lines = result.content.split("\n");
    for (const [lineIndex, text] of lines.entries()) {
      const haystack = input.caseSensitive === false ? text.toLocaleLowerCase() : text;
      let offset = 0;
      while (true) {
        const found = haystack.indexOf(needle, offset);
        if (found < 0) {
          break;
        }
        if (matches.length < maxResults) {
          matches.push({ path, line: lineIndex + 1, column: found + 1, text });
        } else {
          return {
            matches,
            truncated: true,
            truncationReason: "max-results",
          };
        }
        offset = found + Math.max(needle.length, 1);
      }
    }
  }
  if (listed.truncated) {
    return {
      matches,
      truncated: true,
      truncationReason: "traversal",
    };
  }
  return { matches, truncated: false };
}

export const searchFilesTool: ToolDefinition<SearchFilesInput> = {
  name: "search_files",
  description: "Search literal text in bounded workspace files.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1 },
      path: { type: "string", minLength: 1 },
      maxResults: { type: "integer", minimum: 0, maximum: MAX_SEARCH_RESULTS },
      maxBytesPerFile: { type: "integer", minimum: 0, maximum: 1024 * 1024 },
      caseSensitive: { type: "boolean" },
    },
    required: ["query"],
    additionalProperties: false,
  },
  execute: searchFiles,
};
