import { constants } from "node:fs";
import { open, stat } from "node:fs/promises";

import type { JsonValue } from "../../../../src/protocol/messages.js";
import {
  audit,
  boundedInteger,
  objectInput,
  requiredString,
  workspaceGuard,
  type FinalTool,
  type FinalToolContext,
  type FinalToolResult,
} from "./tool-types.js";

export interface ReadFileInput {
  path: string;
  maxBytes?: number;
}

export async function readFileTool(
  rawInput: unknown,
  context: FinalToolContext,
): Promise<FinalToolResult> {
  const input = objectInput(rawInput, "read-file");
  const path = requiredString(input, "path");
  const maxBytes = boundedInteger(input, "maxBytes", 64 * 1024, 1, 256 * 1024);
  const guard = workspaceGuard(context);
  await guard.assertReadable(path);
  const stablePath = await guard.revalidate(path);
  const details = await stat(stablePath);
  const handle = await open(stablePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  let bytes: Buffer;
  try {
    const buffer = Buffer.alloc(Math.min(details.size, maxBytes + 4));
    const result = await handle.read(buffer, 0, buffer.length, 0);
    bytes = buffer.subarray(0, result.bytesRead);
  } finally {
    await handle.close();
  }
  let end = Math.min(bytes.length, maxBytes);
  while (end > 0) {
    try {
      const content = new TextDecoder("utf-8", { fatal: true }).decode(
        bytes.subarray(0, end),
      );
      const metadata: Record<string, JsonValue> = audit(context, "read-file", {
        path,
        bytes: Buffer.byteLength(content),
        truncated: details.size > maxBytes,
      });
      return {
        path,
        content,
        bytes: Buffer.byteLength(content),
        truncated: details.size > maxBytes,
        isError: false,
        metadata,
      };
    } catch {
      end -= 1;
    }
  }
  const metadata: Record<string, JsonValue> = audit(context, "read-file", {
    path,
    bytes: 0,
    truncated: details.size > maxBytes,
  });
  return {
    path,
    content: "",
    bytes: 0,
    truncated: details.size > maxBytes,
    isError: false,
    metadata,
  };
}

export const readFile = readFileTool;

export function createReadFileTool(): FinalTool<ReadFileInput> {
  return {
    name: "read_file",
    description: "Read a bounded UTF-8 text file inside the workspace.",
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, maxBytes: { type: "integer" } },
      required: ["path"],
      additionalProperties: false,
    },
    execute: readFileTool,
  };
}
