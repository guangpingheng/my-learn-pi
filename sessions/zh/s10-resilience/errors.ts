export type AgentErrorKind =
  | "configuration"
  | "authentication"
  | "rate-limit"
  | "transient-network"
  | "protocol"
  | "tool"
  | "permission"
  | "context"
  | "cancelled"
  | "unknown";

export type AgentErrorMetadata = Record<string, unknown>;

export class AgentError extends Error {
  public constructor(
    message: string,
    public readonly kind: AgentErrorKind,
    options: {
      cause?: unknown;
      metadata?: AgentErrorMetadata;
      retryable?: boolean;
    } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "AgentError";
    this.retryable = options.retryable ?? isRetryableKind(kind);
    this.metadata = options.metadata;
  }

  public readonly retryable: boolean;

  public readonly metadata?: AgentErrorMetadata;
}

export class BudgetError extends AgentError {
  public constructor(
    public readonly budgetKind: string,
    public readonly requested: number,
    public readonly available: number,
  ) {
    super(
      `Budget exhausted for ${budgetKind}: requested ${requested}, available ${available}`,
      "context",
      {
        metadata: { budgetKind, requested, available },
      },
    );
    this.name = "BudgetError";
  }
}

export function classifyError(error: unknown): AgentError {
  if (error instanceof AgentError) {
    return error;
  }

  const source = asRecord(error);
  const status = readStatus(source);
  const metadata = readMetadata(source, status);
  const message = error instanceof Error ? error.message : String(error);

  if (isAbortError(error, source)) {
    return new AgentError(message || "Operation cancelled", "cancelled", {
      cause: error,
      metadata,
      retryable: false,
    });
  }

  const kind = classifyKind(source, status, message);
  return new AgentError(message, kind, {
    cause: error,
    metadata,
  });
}

function classifyKind(
  source: Record<string, unknown>,
  status: number | undefined,
  message: string,
): AgentErrorKind {
  if (status === 401) {
    return "authentication";
  }
  if (status === 403) {
    return "permission";
  }
  if (status === 408) {
    return "transient-network";
  }
  if (status === 429) {
    return "rate-limit";
  }
  if (status === 425) {
    return "unknown";
  }
  if (status !== undefined && status >= 500 && status <= 599) {
    return "transient-network";
  }

  const name = typeof source.name === "string" ? source.name : "";
  const code = typeof source.code === "string" ? source.code : "";
  const marker = `${name} ${code} ${message}`.toLowerCase();

  if (
    matches(marker, [
      "configurationerror",
      "configuration_error",
      "invalid configuration",
    ])
  ) {
    return "configuration";
  }
  if (
    matches(marker, ["authenticationerror", "authentication_error", "unauthorized"])
  ) {
    return "authentication";
  }
  if (matches(marker, ["ratelimiterror", "rate_limit", "too many requests"])) {
    return "rate-limit";
  }
  if (
    name === "TimeoutError" ||
    matches(marker, [
      "networkerror",
      "fetcherror",
      "econnreset",
      "etimedout",
      "enotfound",
    ])
  ) {
    return "transient-network";
  }
  if (matches(marker, ["protocolerror", "protocol_error"])) {
    return "protocol";
  }
  if (matches(marker, ["toolerror", "tool_error", "execution-failed"])) {
    return "tool";
  }
  if (matches(marker, ["permissionerror", "permission denied", "eperm", "eacces"])) {
    return "permission";
  }
  if (matches(marker, ["contextbudgeterror", "context_error", "context budget"])) {
    return "context";
  }
  return "unknown";
}

function isRetryableKind(kind: AgentErrorKind): boolean {
  return kind === "rate-limit" || kind === "transient-network";
}

function isAbortError(error: unknown, source: Record<string, unknown>): boolean {
  return (
    source.name === "AbortError" ||
    source.code === "ABORT_ERR" ||
    (typeof DOMException !== "undefined" &&
      error instanceof DOMException &&
      error.name === "AbortError")
  );
}

function readStatus(source: Record<string, unknown>): number | undefined {
  const direct = source.status ?? source.statusCode;
  if (typeof direct === "number") {
    return direct;
  }
  const response = asRecord(source.response);
  return typeof response.status === "number" ? response.status : undefined;
}

function readMetadata(
  source: Record<string, unknown>,
  status: number | undefined,
): AgentErrorMetadata | undefined {
  const metadata =
    typeof source.metadata === "object" && source.metadata !== null
      ? (source.metadata as AgentErrorMetadata)
      : undefined;
  if (status === undefined && metadata === undefined) {
    return undefined;
  }
  return {
    ...metadata,
    ...(status === undefined ? {} : { status }),
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function matches(value: string, needles: string[]): boolean {
  return needles.some((needle) => value.includes(needle));
}
