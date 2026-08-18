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

export interface GitToolOptions {
  maxOutputBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

async function readOnlyGit(
  args: string[],
  context: FinalToolContext,
  operation: string,
  options: GitToolOptions = {},
): Promise<FinalToolResult> {
  const maxBytes = options.maxOutputBytes ?? 64 * 1024;
  const timeoutMs = options.timeoutMs ?? 120_000;
  if (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 1024 * 1024) {
    throw new RangeError("maxOutputBytes must be between 1 and 1048576");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new RangeError("timeoutMs must be between 1 and 120000");
  }
  const signal = options.signal ?? context.signal;
  if (signal.aborted) throw signal.reason ?? new Error("Git operation aborted");
  const guard = workspaceGuard(context);
  await guard.assertCommandCwd(".");
  const cwd = await guard.revalidate(".");
  return await new Promise<FinalToolResult>((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let forceKill: NodeJS.Timeout | undefined;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      forceKill = setTimeout(() => child.kill("SIGKILL"), 250);
    }, timeoutMs);
    const abort = (): void => {
      cancelled = true;
      child.kill("SIGTERM");
      forceKill = setTimeout(() => child.kill("SIGKILL"), 250);
    };
    signal.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      const remaining = Math.max(0, maxBytes - Buffer.byteLength(output));
      output += chunk.subarray(0, remaining).toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const remaining = Math.max(0, maxBytes - Buffer.byteLength(output));
      output += chunk.subarray(0, remaining).toString("utf8");
    });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (forceKill) clearTimeout(forceKill);
      signal.removeEventListener("abort", abort);
      reject(error);
    });
    child.once("close", (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (forceKill) clearTimeout(forceKill);
      signal.removeEventListener("abort", abort);
      resolve({
        content: output,
        isError: false,
        metadata: audit(context, operation, {
          exitCode: exitCode ?? -1,
          readOnly: true,
          timedOut,
          cancelled,
        }),
      });
    });
  });
}

export function gitStatus(
  context: FinalToolContext,
  options: GitToolOptions = {},
): Promise<FinalToolResult> {
  return readOnlyGit(["status", "--short"], context, "git-status", options);
}

export function gitDiff(
  context: FinalToolContext,
  options: GitToolOptions = {},
): Promise<FinalToolResult> {
  return readOnlyGit(
    ["diff", "--no-ext-diff", "--no-color"],
    context,
    "git-diff",
    options,
  );
}

export function gitLog(
  context: FinalToolContext,
  options: GitToolOptions = {},
): Promise<FinalToolResult> {
  return readOnlyGit(
    ["log", "-10", "--oneline", "--no-decorate"],
    context,
    "git-log",
    options,
  );
}

function gitTool(
  name: string,
  description: string,
  execute: (
    context: FinalToolContext,
    options: GitToolOptions,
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
      return execute(context, { maxOutputBytes });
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
