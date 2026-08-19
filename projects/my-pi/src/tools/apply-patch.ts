import { createHash } from "node:crypto";
import {
  audit,
  assertNotAborted,
  authorize,
  objectInput,
  requiredString,
  workspaceGuard,
  type FinalTool,
  type FinalToolContext,
  type FinalToolResult,
} from "./tool-types.js";
import { writeFileAtomic } from "./write-file.js";
import { readFileNoFollow } from "../workspace/workspace-guard.js";

export interface PatchOperation {
  startLine: number;
  endLine?: number;
  replacement: string;
}

export interface ApplyPatchInput {
  path: string;
  operations: PatchOperation[];
  expectedSha256?: string;
}

const MAX_OPERATIONS = 100;
const MAX_REPLACEMENT_BYTES = 256 * 1024;
const MAX_PATCH_BYTES = 1024 * 1024;

export async function applyPatch(
  rawInput: unknown,
  context: FinalToolContext,
): Promise<FinalToolResult> {
  const input = objectInput(rawInput, "apply-patch");
  assertNotAborted(context.signal);
  const path = requiredString(input, "path");
  const operations = input.operations;
  if (!Array.isArray(operations) || operations.length === 0) {
    throw new TypeError("operations must be a non-empty array");
  }
  if (operations.length > MAX_OPERATIONS) {
    throw new RangeError(`Patch operation limit is ${MAX_OPERATIONS}`);
  }
  const guard = workspaceGuard(context);
  await guard.assertWritable(path);
  const stablePath = await guard.revalidate(path);
  const before = await readFileNoFollow(stablePath);
  if (
    input.expectedSha256 !== undefined &&
    (typeof input.expectedSha256 !== "string" ||
      createHash("sha256").update(before).digest("hex") !== input.expectedSha256)
  ) {
    throw new Error("Patch rejected because the file changed since it was inspected");
  }
  const lines = before.split("\n");
  const normalized = operations.map((operation) => {
    if (
      typeof operation !== "object" ||
      operation === null ||
      typeof operation.startLine !== "number" ||
      !Number.isInteger(operation.startLine) ||
      operation.startLine < 1 ||
      (operation.endLine !== undefined &&
        (!Number.isInteger(operation.endLine) ||
          operation.endLine < operation.startLine)) ||
      typeof operation.replacement !== "string"
    ) {
      throw new TypeError(
        "Each patch operation must specify valid line bounds and replacement",
      );
    }
    const replacementBytes = Buffer.byteLength(operation.replacement, "utf8");
    if (replacementBytes > MAX_REPLACEMENT_BYTES) {
      throw new RangeError(`Patch replacement limit is ${MAX_REPLACEMENT_BYTES} bytes`);
    }
    return {
      startLine: operation.startLine,
      endLine: operation.endLine ?? operation.startLine,
      replacement: operation.replacement,
    };
  });
  normalized.sort((left, right) => right.startLine - left.startLine);
  for (const operation of normalized) {
    if (operation.endLine > lines.length) {
      throw new RangeError(`Patch line ${operation.endLine} is outside ${path}`);
    }
    lines.splice(
      operation.startLine - 1,
      operation.endLine - operation.startLine + 1,
      ...operation.replacement.split("\n"),
    );
  }
  const patchBytes = Buffer.byteLength(lines.join("\n"), "utf8");
  const replacementBytes = normalized.reduce(
    (total, operation) => total + Buffer.byteLength(operation.replacement, "utf8"),
    0,
  );
  if (replacementBytes > MAX_PATCH_BYTES || patchBytes > MAX_PATCH_BYTES) {
    throw new RangeError(`Patch aggregate byte limit is ${MAX_PATCH_BYTES}`);
  }
  await authorize(context, `patch:${path}`);
  assertNotAborted(context.signal);
  await writeFileAtomic(await guard.revalidate(path), lines.join("\n"), context.signal);
  return {
    path,
    content: `Patched ${path}`,
    isError: false,
    metadata: audit(context, "apply-patch", { path, operations: normalized.length }),
  };
}

export function createApplyPatchTool(): FinalTool<ApplyPatchInput> {
  return {
    name: "apply_patch",
    description: "Apply bounded, line-addressed edits atomically to a text file.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string" },
        operations: { type: "array" },
        expectedSha256: { type: "string" },
      },
      required: ["path", "operations"],
      additionalProperties: false,
    },
    execute: applyPatch,
  };
}
