import { spawn } from "node:child_process";

import {
  audit,
  assertNotAborted,
  authorize,
  boundedInteger,
  objectInput,
  requiredString,
  workspaceGuard,
  type FinalTool,
  type FinalToolContext,
  type FinalToolResult,
} from "./tool-types.js";
import { assertSafeCommand } from "./command-policy.js";

export interface RunCommandInput {
  command: string | string[];
  cwd?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export class DangerousCommandError extends Error {
  public constructor(command: string) {
    super(`Dangerous command is not allowed: ${command}`);
    this.name = "DangerousCommandError";
  }
}

function parseCommand(command: string | string[]): string[] {
  if (Array.isArray(command)) {
    if (
      command.length === 0 ||
      command.some((part) => typeof part !== "string" || !part)
    ) {
      throw new TypeError("command array must contain at least one non-empty string");
    }
    return [...command];
  }
  if (typeof command !== "string" || !command.trim()) {
    throw new TypeError("command must be a non-empty string or argv array");
  }
  if (/[;&|<>`$()]/u.test(command)) {
    throw new DangerousCommandError(command);
  }
  const parts: string[] = [];
  const pattern = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|(\S+)/gu;
  let match: RegExpExecArray | null;
  let consumed = 0;
  while ((match = pattern.exec(command)) !== null) {
    if (command.slice(consumed, match.index).trim()) {
      throw new TypeError("command contains unsupported quoting");
    }
    parts.push(match[1] ?? match[2] ?? match[3] ?? "");
    consumed = pattern.lastIndex;
  }
  if (command.slice(consumed).trim() || parts.length === 0) {
    throw new TypeError("command contains unsupported quoting");
  }
  return parts;
}

function isDangerous(argv: string[]): boolean {
  const command = argv.join(" ").toLowerCase();
  return (
    /(^|\s)(sudo|mkfs(?:\.|\s)|shutdown|reboot)(\s|$)/u.test(command) ||
    /(^|\s)rm\s+(-[^\s]*r[^\s]*\s+)?(-[^\s]*f[^\s]*\s+)?[./~]/u.test(command) ||
    /git\s+(reset|clean|push|commit|checkout\s+--|restore\s+--|stash\s+(drop|clear))/u.test(
      command,
    ) ||
    /(^|\s)(dd|chmod\s+777)(\s|$)/u.test(command)
  );
}

function appendOutput(
  current: string,
  chunk: Buffer,
  maxBytes: number,
): [string, boolean] {
  const remaining = Math.max(0, maxBytes - Buffer.byteLength(current));
  if (chunk.byteLength <= remaining) return [current + chunk.toString("utf8"), false];
  return [current + chunk.subarray(0, remaining).toString("utf8"), true];
}

export async function runCommand(
  rawInput: unknown,
  context: FinalToolContext,
): Promise<FinalToolResult> {
  const input = objectInput(rawInput, "run-command");
  const rawCommand = input.command;
  const argv = parseCommand(rawCommand as string | string[]);
  if (
    Array.isArray(input.args) &&
    input.args.every((value): value is string => typeof value === "string")
  ) {
    argv.push(...input.args);
  } else if (input.args !== undefined)
    throw new TypeError("args must be an array of strings");
  if (isDangerous(argv)) throw new DangerousCommandError(argv.join(" "));
  assertSafeCommand(argv);
  const cwd = typeof input.cwd === "string" ? input.cwd : ".";
  const timeoutMs = boundedInteger(input, "timeoutMs", 120_000, 1, 120_000);
  const maxOutputBytes = boundedInteger(
    input,
    "maxOutputBytes",
    64 * 1024,
    1,
    1024 * 1024,
  );
  if (context.signal.aborted) {
    throw context.signal.reason ?? new Error("Command operation aborted");
  }
  await authorize(context, `command:${argv.join(" ")}`);
  assertNotAborted(context.signal);
  const guard = workspaceGuard(context);
  await guard.assertCommandCwd(cwd);
  const resolvedCwd = await guard.revalidate(cwd);
  assertNotAborted(context.signal);
  const started = Date.now();

  return await new Promise<FinalToolResult>((resolve, reject) => {
    assertNotAborted(context.signal);
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd: resolvedCwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let timedOut = false;
    let cancelled = false;
    let settled = false;
    let outputBytes = 0;
    let killTimer: NodeJS.Timeout | undefined;
    const timeout = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 250);
    }, timeoutMs);
    const onAbort = (): void => {
      cancelled = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), 250);
    };
    context.signal.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      const [value, wasTruncated] = appendOutput(
        stdout,
        chunk,
        maxOutputBytes - outputBytes,
      );
      outputBytes += Buffer.byteLength(value) - Buffer.byteLength(stdout);
      stdout = value;
      truncated ||= wasTruncated;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      const [value, wasTruncated] = appendOutput(
        stderr,
        chunk,
        maxOutputBytes - outputBytes,
      );
      outputBytes += Buffer.byteLength(value) - Buffer.byteLength(stderr);
      stderr = value;
      truncated ||= wasTruncated;
    });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      context.signal.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.once("close", (exitCode, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      context.signal.removeEventListener("abort", onAbort);
      const metadata = audit(context, "run-command", {
        command: argv.join(" "),
        cwd,
        exitCode,
        signal: signal ?? "",
        timedOut,
        cancelled,
        truncated,
        durationMs: Date.now() - started,
        kind: /(^|\s)(npm\s+run\s+)?(test|check|lint|typecheck)\b/iu.test(
          argv.join(" "),
        )
          ? exitCode === 0
            ? "test-success"
            : "test-failure"
          : "command",
      });
      resolve({
        content: `${stdout}${stderr}`,
        stdout,
        stderr,
        exitCode: exitCode ?? -1,
        timedOut,
        durationMs: Date.now() - started,
        isError: false,
        metadata,
      });
    });
  });
}

export function createRunCommandTool(): FinalTool<RunCommandInput> {
  return {
    name: "run_command",
    description: "Run a non-shell command in a guarded workspace directory.",
    parameters: {
      type: "object",
      properties: {
        command: { type: ["string", "array"] },
        cwd: { type: "string" },
        timeoutMs: { type: "integer" },
        maxOutputBytes: { type: "integer" },
      },
      required: ["command"],
      additionalProperties: false,
    },
    execute: runCommand,
  };
}

void requiredString;
