import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { dirname, join, basename } from "node:path";

import type {
  ToolDefinition,
  ToolExecutionContext,
} from "../s03-tool-use/tool-registry.js";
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
      throw new Error("write conflict: expected existing content");
    }
    const current = await readFile(resolved, "utf8");
    if (current !== input.expectedContent) {
      throw new Error("write conflict: file changed since it was read");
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
