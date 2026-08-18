import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";

import type {
  ToolDefinition,
  ToolExecutionContext,
} from "../s03-tool-use/tool-registry.js";
import { WorkspaceGuard } from "./workspace-guard.js";

export const DEFAULT_COMMAND_TIMEOUT_MS = 10_000;
export const MAX_COMMAND_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;
export const MAX_OUTPUT_BYTES = 1024 * 1024;
export const FORCE_KILL_DELAY_MS = 100;

export interface RunCommandInput {
  command: string | string[];
  args?: string[];
  cwd?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  shell?: boolean;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
}

function bounded(
  value: number | undefined,
  fallback: number,
  maximum: number,
  name: string,
): number {
  const result = value ?? fallback;
  if (!Number.isInteger(result) || result < 1 || result > maximum) {
    throw new RangeError(`${name} must be an integer between 1 and ${maximum}`);
  }
  return result;
}

function commandParts(input: RunCommandInput): { command: string; args: string[] } {
  if (Array.isArray(input.command)) {
    const [command, ...commandArgs] = input.command;
    if (!command) {
      throw new Error("command must not be empty");
    }
    return { command, args: [...commandArgs, ...(input.args ?? [])] };
  }
  if (input.command.length === 0) {
    throw new Error("command must not be empty");
  }
  return { command: input.command, args: input.args ?? [] };
}

function decodeOutput(chunks: Buffer[], maxBytes: number): string {
  const buffer = Buffer.concat(chunks).subarray(0, maxBytes);
  let end = buffer.length;
  while (end > 0) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, end));
    } catch {
      end -= 1;
    }
  }
  return "";
}

export async function runCommand(
  input: RunCommandInput,
  context: ToolExecutionContext,
): Promise<CommandResult> {
  const timeoutMs = bounded(
    input.timeoutMs,
    DEFAULT_COMMAND_TIMEOUT_MS,
    MAX_COMMAND_TIMEOUT_MS,
    "timeoutMs",
  );
  const maxOutputBytes = bounded(
    input.maxOutputBytes,
    DEFAULT_MAX_OUTPUT_BYTES,
    MAX_OUTPUT_BYTES,
    "maxOutputBytes",
  );
  const parts = commandParts(input);
  const guard = new WorkspaceGuard(context.workspaceRoot);
  const cwd = await guard.assertCommandCwd(input.cwd ?? ".");
  const started = performance.now();

  if (context.signal.aborted) {
    return { stdout: "", stderr: "", exitCode: null, timedOut: false, durationMs: 0 };
  }

  return new Promise<CommandResult>((resolveResult) => {
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let settled = false;
    const timers: { timeout?: NodeJS.Timeout; forceKill?: NodeJS.Timeout } = {};

    const finish = (exitCode: number | null): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timers.timeout) {
        clearTimeout(timers.timeout);
      }
      if (timers.forceKill) {
        clearTimeout(timers.forceKill);
      }
      context.signal.removeEventListener("abort", abort);
      resolveResult({
        stdout: decodeOutput(stdoutChunks, maxOutputBytes),
        stderr: decodeOutput(stderrChunks, maxOutputBytes),
        exitCode,
        timedOut,
        durationMs: Math.max(0, Math.round(performance.now() - started)),
      });
    };

    const child = spawn(parts.command, parts.args, {
      cwd,
      shell: input.shell ?? false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const terminate = (): void => {
      child.kill("SIGTERM");
      if (!timers.forceKill) {
        timers.forceKill = setTimeout(() => {
          child.kill("SIGKILL");
        }, FORCE_KILL_DELAY_MS);
      }
    };
    const abort = (): void => terminate();
    context.signal.addEventListener("abort", abort, { once: true });
    timers.timeout = setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBytes < maxOutputBytes) {
        const remaining = maxOutputBytes - stdoutBytes;
        const value = Buffer.from(chunk).subarray(0, remaining);
        stdoutChunks.push(value);
        stdoutBytes += value.length;
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes < maxOutputBytes) {
        const remaining = maxOutputBytes - stderrBytes;
        const value = Buffer.from(chunk).subarray(0, remaining);
        stderrChunks.push(value);
        stderrBytes += value.length;
      }
    });
    child.once("error", (error: Error) => {
      if (!context.signal.aborted) {
        stderrChunks.push(
          Buffer.from(error.message, "utf8").subarray(0, maxOutputBytes),
        );
      }
    });
    child.once("close", (code: number | null) => {
      finish(code);
    });
    if (context.signal.aborted) {
      abort();
    }
  });
}

export const runCommandTool: ToolDefinition<RunCommandInput> = {
  name: "run_command",
  description: "Run a bounded command in a guarded workspace directory.",
  parameters: {
    type: "object",
    properties: {
      command: {
        type: ["string", "array"],
        items: { type: "string" },
        minLength: 1,
      },
      args: { type: "array", items: { type: "string" } },
      cwd: { type: "string", minLength: 1 },
      timeoutMs: { type: "integer", minimum: 1, maximum: MAX_COMMAND_TIMEOUT_MS },
      maxOutputBytes: { type: "integer", minimum: 1, maximum: MAX_OUTPUT_BYTES },
      shell: { type: "boolean" },
    },
    required: ["command"],
    additionalProperties: false,
  },
  execute: runCommand,
};
