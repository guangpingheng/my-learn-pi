import {
  chmod,
  mkdir,
  rename,
  stat,
  unlink,
  writeFile as writeTempFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

import {
  audit,
  assertNotAborted,
  authorize,
  objectInput,
  requiredString,
  type FinalTool,
  type FinalToolContext,
  type FinalToolResult,
} from "./tool-types.js";
import { WorkspaceGuard } from "../workspace/workspace-guard.js";
import { readFileNoFollow } from "../workspace/workspace-guard.js";

export interface WriteFileInput {
  path: string;
  content: string;
  expectedContent?: string;
}

export async function writeFileAtomic(
  resolved: string,
  content: string,
  signal?: AbortSignal,
): Promise<void> {
  // The caller revalidates immediately before this compound operation. Atomic
  // rename prevents partial files, but only an OS sandbox can close every
  // concurrent parent-directory rename race around mkdir/stat/rename.
  assertNotAborted(signal ?? new AbortController().signal);
  const parent = dirname(resolved);
  await mkdir(parent, { recursive: true });
  assertNotAborted(signal ?? new AbortController().signal);
  let mode: number | undefined;
  try {
    mode = (await stat(resolved)).mode;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temporary = join(parent, `.${randomUUID()}.tmp`);
  try {
    await writeTempFile(temporary, content, { encoding: "utf8", flag: "wx" });
    if (mode !== undefined) await chmod(temporary, mode);
    assertNotAborted(signal ?? new AbortController().signal);
    await rename(temporary, resolved);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

export async function writeFileTool(
  rawInput: unknown,
  context: FinalToolContext,
): Promise<FinalToolResult> {
  const input = objectInput(rawInput, "write-file");
  const path = requiredString(input, "path");
  const content = input.content;
  if (typeof content !== "string") {
    throw new TypeError("content must be a string");
  }
  if (
    input.expectedContent !== undefined &&
    typeof input.expectedContent !== "string"
  ) {
    throw new TypeError("expectedContent must be a string");
  }
  if (Buffer.byteLength(content, "utf8") > 1024 * 1024) {
    throw new RangeError("content exceeds the 1 MiB write limit");
  }
  const guard = context.guard ?? new WorkspaceGuard(context.workspaceRoot);
  await guard.assertWritable(path);
  let resolved = await guard.revalidate(path);
  const existed = await stat(resolved)
    .then(() => true)
    .catch(() => false);
  if (input.expectedContent !== undefined) {
    const current = await stat(resolved).then(
      async () => readFileNoFollow(resolved),
      () => undefined,
    );
    if (current !== input.expectedContent) {
      throw new Error("Write rejected because the file changed since it was inspected");
    }
  }
  await authorize(context, `write:${path}`);
  resolved = await guard.revalidate(path);
  await writeFileAtomic(resolved, content, context.signal);
  return {
    path,
    content: `Wrote ${path}`,
    bytes: Buffer.byteLength(content),
    created: !existed,
    isError: false,
    metadata: audit(context, "write-file", { path, bytes: Buffer.byteLength(content) }),
  };
}

export function createWriteFileTool(): FinalTool<WriteFileInput> {
  return {
    name: "write_file",
    description: "Atomically replace a UTF-8 text file inside the workspace.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        expectedContent: { type: "string" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
    execute: writeFileTool,
  };
}

export const writeFile = writeFileTool;
export const writeFileAtomically = writeFileTool;
