import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, rename, stat, unlink } from "node:fs/promises";
import { dirname, join, basename } from "node:path";

import type {
  ToolDefinition,
  ToolExecutionContext,
} from "../s03-tool-use/tool-registry.js";
import { DEFAULT_MAX_READ_BYTES } from "./read-file.js";
import { WorkspaceGuard } from "./workspace-guard.js";

export const MAX_WRITE_BYTES = 1024 * 1024;

export interface WriteFileInput {
  path: string;
  content: string;
  expectedContent?: string;
  createDirectories?: boolean;
}

export interface WriteFileResult {
  path: string;
  bytes: number;
  created: boolean;
}

export type WriteFileErrorCode = "write-conflict" | "comparison-too-large";

export class WriteFileError extends Error {
  public constructor(
    message: string,
    public readonly code: WriteFileErrorCode,
  ) {
    super(message);
    this.name = "WriteFileError";
  }
}

async function readExpectedContent(path: string, maxBytes: number): Promise<string> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > maxBytes) {
      throw new WriteFileError(
        `expected-content comparison exceeds the ${maxBytes}-byte read limit`,
        "comparison-too-large",
      );
    }
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(
        buffer.subarray(0, bytesRead),
      );
    } catch {
      throw new WriteFileError(
        "existing file is not valid UTF-8 for expected-content comparison",
        "write-conflict",
      );
    }
  } finally {
    await handle.close();
  }
}

export async function writeFileAtomically(
  input: WriteFileInput,
  context: ToolExecutionContext,
): Promise<WriteFileResult> {
  const bytes = Buffer.byteLength(input.content, "utf8");
  if (bytes > MAX_WRITE_BYTES) {
    throw new RangeError(`content exceeds the ${MAX_WRITE_BYTES}-byte write limit`);
  }

  const guard = new WorkspaceGuard(context.workspaceRoot);
  const resolved = await guard.assertWritable(input.path);
  const parent = dirname(resolved);
  if (input.createDirectories) {
    await mkdir(parent, { recursive: true });
  }
  const existing = await stat(resolved).then(
    () => true,
    () => false,
  );
  if (input.expectedContent !== undefined) {
    if (!existing) {
      throw new WriteFileError(
        "write conflict: expected existing content",
        "write-conflict",
      );
    }
    const details = await stat(resolved);
    if (
      details.size > DEFAULT_MAX_READ_BYTES ||
      Buffer.byteLength(input.expectedContent, "utf8") > DEFAULT_MAX_READ_BYTES
    ) {
      throw new WriteFileError(
        `expected-content comparison exceeds the ${DEFAULT_MAX_READ_BYTES}-byte read limit`,
        "comparison-too-large",
      );
    }
    const current = await readExpectedContent(resolved, DEFAULT_MAX_READ_BYTES);
    if (current !== input.expectedContent) {
      throw new WriteFileError(
        "write conflict: file changed since it was read",
        "write-conflict",
      );
    }
  }

  const temporary = join(parent, `.${basename(resolved)}.${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(input.content, "utf8");
    await handle.sync();
    await handle.close();
    if (existing) {
      const mode = (await stat(resolved)).mode & 0o777;
      await chmod(temporary, mode);
    }
    await rename(temporary, resolved);
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
  return { path: input.path, bytes, created: !existing };
}

export const writeFile = writeFileAtomically;

export const writeFileTool: ToolDefinition<WriteFileInput> = {
  name: "write_file",
  description: "Atomically replace UTF-8 text inside the workspace.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1 },
      content: { type: "string", maxLength: MAX_WRITE_BYTES },
      expectedContent: { type: "string" },
      createDirectories: { type: "boolean" },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
  execute: writeFileAtomically,
};
