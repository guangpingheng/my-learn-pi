import type { ApprovalMode, RunMode } from "../config/config.js";
import type { ToolExecutionContext } from "../agent/task-loop.js";

export type ApprovalOperationKind =
  "read" | "write" | "patch" | "command" | "git-read" | "snapshot" | "unknown";

export interface ApprovalOperation {
  kind: ApprovalOperationKind;
  path?: string;
  command?: string;
  description?: string;
}

export interface ApprovalPrompter {
  confirm(operation: ApprovalOperation): Promise<boolean>;
}

export interface ApprovalPolicyOptions {
  mode: ApprovalMode;
  runMode: RunMode;
  prompter?: ApprovalPrompter;
  onWarning?: (message: string) => void;
}

const readOnlyKinds = new Set<ApprovalOperationKind>(["read", "git-read", "snapshot"]);
const knownKinds = new Set<ApprovalOperationKind>([
  "read",
  "write",
  "patch",
  "command",
  "git-read",
  "snapshot",
]);

function operationFromString(value: string): ApprovalOperation {
  const separator = value.indexOf(":");
  const prefix = separator >= 0 ? value.slice(0, separator) : value;
  const detail = separator >= 0 ? value.slice(separator + 1) : value;
  const kind: ApprovalOperationKind =
    prefix === "write" ||
    prefix === "patch" ||
    prefix === "command" ||
    prefix === "read"
      ? prefix
      : prefix === "git-status" || prefix === "git-diff" || prefix === "git-log"
        ? "git-read"
        : "unknown";
  return {
    kind,
    ...(kind === "command" ? { command: detail } : { path: detail }),
    description: value,
  };
}

function dangerousCommand(command: string | undefined): boolean {
  if (!command) return false;
  return (
    /(^|\s)(sudo|mkfs(?:\.|\s)|shutdown|reboot)(\s|$)/iu.test(command) ||
    /(^|\s)rm\s+(-[^\s]*r[^\s]*\s+)?(-[^\s]*f[^\s]*\s+)?[./~]/iu.test(command) ||
    /git\s+(reset|clean|push|commit|checkout\s+--|restore\s+--|stash\s+(drop|clear))/iu.test(
      command,
    )
  );
}

export class ApprovalPolicy {
  private warned = false;

  public constructor(private readonly options: ApprovalPolicyOptions) {}

  public canAutoApprove(
    operation: ApprovalOperation | string,
    mode: ApprovalMode = this.options.mode,
  ): boolean {
    const normalized =
      typeof operation === "string" ? operationFromString(operation) : operation;
    if (
      typeof normalized !== "object" ||
      normalized === null ||
      !knownKinds.has(normalized.kind)
    ) {
      return false;
    }
    if (this.options.runMode === "explain" && !readOnlyKinds.has(normalized.kind))
      return false;
    if (this.options.runMode === "edit" && normalized.kind === "command") return false;
    if (normalized.kind === "command" && dangerousCommand(normalized.command))
      return false;
    if (readOnlyKinds.has(normalized.kind)) return true;
    if (mode === "safe") return false;
    if (mode === "auto-edit")
      return normalized.kind === "write" || normalized.kind === "patch";
    if (mode === "full-auto") {
      this.warnOnce();
      return true;
    }
    return false;
  }

  public async approve(
    operation: string,
    context: ToolExecutionContext,
  ): Promise<boolean> {
    void context;
    const normalized = operationFromString(operation);
    if (normalized.kind === "unknown") return false;
    if (this.canAutoApprove(normalized, this.options.mode)) return true;
    if (
      (this.options.runMode === "explain" && !readOnlyKinds.has(normalized.kind)) ||
      (this.options.runMode === "edit" && normalized.kind === "command") ||
      (normalized.kind === "command" && dangerousCommand(normalized.command))
    ) {
      return false;
    }
    return this.options.prompter?.confirm(normalized) ?? false;
  }

  private warnOnce(): void {
    if (this.warned) return;
    this.warned = true;
    this.options.onWarning?.(
      "full-auto enables workspace operations; dangerous commands remain blocked",
    );
  }
}
