import { spawn } from "node:child_process";

import {
  audit,
  boundedInteger,
  objectInput,
  workspaceGuard,
  type FinalTool,
  type FinalToolContext,
  type FinalToolResult,
} from "./tool-types.js";

interface GitInput {
  maxOutputBytes?: number;
}

async function readOnlyGit(
  args: string[],
  context: FinalToolContext,
  operation: string,
  maxBytes = 64 * 1024,
): Promise<FinalToolResult> {
  const cwd = await workspaceGuard(context).assertCommandCwd(".");
  return await new Promise<FinalToolResult>((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      const remaining = Math.max(0, maxBytes - Buffer.byteLength(output));
      output += chunk.subarray(0, remaining).toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const remaining = Math.max(0, maxBytes - Buffer.byteLength(output));
      output += chunk.subarray(0, remaining).toString("utf8");
    });
    child.once("error", reject);
    child.once("close", (exitCode) => {
      resolve({
        content: output,
        isError: false,
        metadata: audit(context, operation, {
          exitCode: exitCode ?? -1,
          readOnly: true,
        }),
      });
    });
  });
}

export function gitStatus(
  context: FinalToolContext,
  maxOutputBytes = 64 * 1024,
): Promise<FinalToolResult> {
  return readOnlyGit(["status", "--short"], context, "git-status", maxOutputBytes);
}

export function gitDiff(
  context: FinalToolContext,
  maxOutputBytes = 64 * 1024,
): Promise<FinalToolResult> {
  return readOnlyGit(
    ["diff", "--no-ext-diff", "--no-color"],
    context,
    "git-diff",
    maxOutputBytes,
  );
}

export function gitLog(
  context: FinalToolContext,
  maxOutputBytes = 64 * 1024,
): Promise<FinalToolResult> {
  return readOnlyGit(
    ["log", "-10", "--oneline", "--no-decorate"],
    context,
    "git-log",
    maxOutputBytes,
  );
}

function gitTool(
  name: string,
  description: string,
  execute: (
    context: FinalToolContext,
    maxOutputBytes: number,
  ) => Promise<FinalToolResult>,
): FinalTool<GitInput> {
  return {
    name,
    description,
    parameters: {
      type: "object",
      properties: { maxOutputBytes: { type: "integer" } },
      additionalProperties: false,
    },
    execute: async (rawInput, context) => {
      const input = objectInput(rawInput, name);
      const maxOutputBytes = boundedInteger(
        input,
        "maxOutputBytes",
        64 * 1024,
        1,
        1024 * 1024,
      );
      return execute(context, maxOutputBytes);
    },
  };
}

export function createGitTools(): FinalTool[] {
  return [
    gitTool("git_status", "Read Git working-tree status.", gitStatus),
    gitTool("git_diff", "Read the current Git diff.", gitDiff),
    gitTool("git_log", "Read recent Git history.", gitLog),
  ];
}
