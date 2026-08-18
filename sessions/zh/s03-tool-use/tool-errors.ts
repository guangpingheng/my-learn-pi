export type ToolErrorCode =
  | "unknown-tool"
  | "duplicate-tool"
  | "invalid-arguments"
  | "invalid-schema"
  | "execution-failed";

export class ToolError extends Error {
  public constructor(
    message: string,
    public readonly code: ToolErrorCode,
    options: { cause?: unknown } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ToolError";
  }
}

export class UnknownToolError extends ToolError {
  public constructor(name: string) {
    super(`Unknown tool: ${name}`, "unknown-tool");
    this.name = "UnknownToolError";
  }
}

export class DuplicateToolError extends ToolError {
  public constructor(name: string) {
    super(`Tool already registered: ${name}`, "duplicate-tool");
    this.name = "DuplicateToolError";
  }
}

export class InvalidToolArgumentsError extends ToolError {
  public constructor(toolName: string, detail: string, cause?: unknown) {
    super(`Invalid arguments for tool "${toolName}"${detail}`, "invalid-arguments", {
      cause,
    });
    this.name = "InvalidToolArgumentsError";
  }
}

export class InvalidToolSchemaError extends ToolError {
  public constructor(toolName: string, detail: string) {
    super(`Invalid schema for tool "${toolName}": ${detail}`, "invalid-schema");
    this.name = "InvalidToolSchemaError";
  }
}

export class ToolExecutionError extends ToolError {
  public constructor(toolName: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Tool "${toolName}" failed: ${detail}`, "execution-failed", { cause });
    this.name = "ToolExecutionError";
  }
}
