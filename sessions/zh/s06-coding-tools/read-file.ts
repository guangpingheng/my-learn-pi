import { open, stat } from "node:fs/promises";

import type {
  ToolDefinition,
  ToolExecutionContext,
} from "../s03-tool-use/tool-registry.js";
import { WorkspaceGuard } from "./workspace-guard.js";

export const DEFAULT_MAX_READ_BYTES = 64 * 1024;
export const MAX_READ_BYTES = 1024 * 1024;

export interface ReadFileInput {
  path: string;
  maxBytes?: number;
}

export interface ReadFileResult {
  path: string;
  content: string;
  bytes: number;
  truncated: boolean;
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  maximum: number,
): number {
  const result = value ?? fallback;
  if (!Number.isInteger(result) || result < 0 || result > maximum) {
    throw new RangeError(`maxBytes must be an integer between 0 and ${maximum}`);
  }
  return result;
}

function decodeUtf8Prefix(buffer: Buffer, maxBytes: number): string {
  let end = Math.min(buffer.length, maxBytes);
  while (end > 0) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, end));
    } catch {
      end -= 1;
    }
  }
  return "";
}

export async function readFile(
  input: ReadFileInput,
  context: ToolExecutionContext,
): Promise<ReadFileResult> {
  const maxBytes = boundedInteger(
    input.maxBytes,
    DEFAULT_MAX_READ_BYTES,
    MAX_READ_BYTES,
  );
  const guard = new WorkspaceGuard(context.workspaceRoot);
  const resolved = await guard.assertReadable(input.path);
  const details = await stat(resolved);
  const handle = await open(resolved, "r");
  try {
    const buffer = Buffer.alloc(Math.min(details.size, maxBytes + 4));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const content = decodeUtf8Prefix(buffer.subarray(0, bytesRead), maxBytes);
    return {
      path: input.path,
      content,
      bytes: Buffer.byteLength(content, "utf8"),
      truncated: details.size > maxBytes,
    };
  } finally {
    await handle.close();
  }
}

export const readFileTool: ToolDefinition<ReadFileInput> = {
  name: "read_file",
  description: "Read bounded UTF-8 text from a file inside the workspace.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1 },
      maxBytes: { type: "integer", minimum: 0, maximum: MAX_READ_BYTES },
    },
    required: ["path"],
    additionalProperties: false,
  },
  execute: readFile,
};
