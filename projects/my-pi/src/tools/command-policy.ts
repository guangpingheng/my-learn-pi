import { basename, isAbsolute, win32 } from "node:path";

export class CommandPolicyError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "CommandPolicyError";
  }
}

const safeNpmScripts = new Set([
  "test",
  "check",
  "typecheck",
  "lint",
  "format:check",
  "smoke",
]);
const safeGitCommands = new Set(["status", "diff", "log"]);

function executableName(value: string): string {
  return basename(value)
    .toLowerCase()
    .replace(/\.exe$/u, "");
}

function hasExecutablePath(value: string): boolean {
  return isAbsolute(value) || win32.isAbsolute(value) || /[\\/]/u.test(value);
}

function containsPathEscape(value: string): boolean {
  return (
    isAbsolute(value) ||
    win32.isAbsolute(value) ||
    value === "~" ||
    value.startsWith("~/") ||
    value.split(/[\\/]/u).includes("..")
  );
}

function rejectUnsafeArguments(args: string[]): void {
  for (const argument of args) {
    if (argument.includes("\0") || /[;&|<>`$()]/u.test(argument)) {
      throw new CommandPolicyError("Command arguments contain shell syntax");
    }
    if (containsPathEscape(argument)) {
      throw new CommandPolicyError("Command arguments may not escape the workspace");
    }
  }
}

/**
 * This is an argv policy, not a sandbox. It permits only exact local project
 * checks (`npm test` and allowlisted `npm run` scripts) and exact read-only
 * Git argv shapes. Interpreters, absolute paths, shell syntax, extra npm
 * arguments, and alternate Git roots are rejected before spawn. The caller
 * still needs an approval, and the workspace is guarded separately.
 */
export function assertSafeCommand(argv: readonly string[]): void {
  if (argv.length === 0 || argv.some((argument) => !argument)) {
    throw new CommandPolicyError("Command must contain non-empty argv entries");
  }
  const executable = executableName(argv[0]!);
  if (hasExecutablePath(argv[0]!)) {
    throw new CommandPolicyError(
      "Absolute and alternate executable paths are not allowed",
    );
  }
  if (!new Set(["npm", "git"]).has(executable)) {
    throw new CommandPolicyError(
      `Executable is not in the safe command allowlist: ${executable}`,
    );
  }
  rejectUnsafeArguments(argv.slice(1));

  if (executable === "npm") {
    const command = argv[1];
    const script =
      command === "run" ? argv[2] : command === "test" ? "test" : undefined;
    if (
      script === undefined ||
      !safeNpmScripts.has(script) ||
      (command === "run" ? argv.length !== 3 : argv.length !== 2)
    ) {
      throw new CommandPolicyError("Only allowlisted npm checks may run");
    }
  }

  if (executable === "git") {
    if (
      argv.some(
        (argument) =>
          argument === "-C" ||
          argument.startsWith("-C") ||
          argument.startsWith("--git-dir") ||
          argument.startsWith("--work-tree") ||
          argument.startsWith("--exec-path"),
      )
    ) {
      throw new CommandPolicyError("Alternate Git roots are not allowed");
    }
    const command = argv[1];
    if (!command || !safeGitCommands.has(command)) {
      throw new CommandPolicyError("Only read-only Git commands are allowed");
    }
    const allowedArguments =
      command === "status"
        ? [[], ["--short"]]
        : command === "diff"
          ? [[], ["--no-ext-diff", "--no-color"], ["--exit-code"]]
          : [["-10", "--oneline", "--no-decorate"]];
    if (
      !allowedArguments.some(
        (allowed) =>
          argv.slice(2).every((arg, i) => arg === allowed[i]) &&
          argv.length === allowed.length + 2,
      )
    ) {
      throw new CommandPolicyError("Git arguments are not in the read-only allowlist");
    }
  }
}
