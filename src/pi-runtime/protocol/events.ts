import { isJsonValue, type JsonValue } from "./messages.js";

export type StreamEvent =
  | { type: "text-delta"; text: string }
  | { type: "tool-call"; id: string; name: string; arguments: string }
  | {
      type: "tool-result";
      id: string;
      result: string;
      isError?: boolean;
      metadata?: Record<string, JsonValue>;
    }
  | { type: "usage"; inputTokens: number; outputTokens: number }
  | { type: "status"; status: string }
  | {
      type: "retry";
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      errorKind: string;
      message: string;
      elapsedMs?: number;
    }
  | { type: "error"; message: string; retryable?: boolean }
  | { type: "done"; reason: string };

export interface SnapshotFile {
  path: string;
  sha256: string;
  size: number;
}

export interface SnapshotDiffFile {
  path: string;
  status: "added" | "modified" | "deleted";
  before?: SnapshotFile;
  after?: SnapshotFile;
}

export type ApplicationEvent =
  | { type: "approval-request"; operation: string }
  | { type: "approval-result"; operation: string; approved: boolean }
  | { type: "tool-progress"; message: string }
  | { type: "diff-summary"; summary: string; files?: SnapshotDiffFile[] }
  | {
      type: "audit";
      operation: string;
      outcome: "started" | "completed" | "failed" | "cancelled";
      requestId?: string;
      sessionId?: string;
    }
  | { type: "final-result"; summary: string };

export function isStreamEvent(value: unknown): value is StreamEvent {
  if (!isPlainObject(value) || !hasString(value, "type")) return false;
  switch (value.type) {
    case "text-delta":
      return hasString(value, "text");
    case "tool-call":
      return hasStrings(value, ["id", "name", "arguments"]);
    case "tool-result":
      return (
        hasStrings(value, ["id", "result"]) &&
        isOptionalBoolean(value, "isError") &&
        isOptionalJsonObject(value, "metadata")
      );
    case "usage":
      return hasFiniteNumbers(value, ["inputTokens", "outputTokens"]);
    case "status":
      return hasString(value, "status");
    case "retry":
      return (
        hasFiniteNumbers(value, ["attempt", "maxAttempts", "delayMs"]) &&
        hasStrings(value, ["errorKind", "message"]) &&
        isOptionalFiniteNumber(value, "elapsedMs")
      );
    case "error":
      return hasString(value, "message") && isOptionalBoolean(value, "retryable");
    case "done":
      return hasString(value, "reason");
    default:
      return false;
  }
}

export function isApplicationEvent(value: unknown): value is ApplicationEvent {
  if (!isPlainObject(value) || !hasString(value, "type")) return false;
  switch (value.type) {
    case "approval-request":
      return hasString(value, "operation");
    case "approval-result":
      return (
        hasString(value, "operation") &&
        hasOwn(value, "approved") &&
        typeof value.approved === "boolean"
      );
    case "tool-progress":
      return hasString(value, "message");
    case "diff-summary":
      return (
        hasString(value, "summary") &&
        (!hasOwn(value, "files") ||
          (Array.isArray(value.files) &&
            value.files.every((file) => isSnapshotDiffFile(file))))
      );
    case "audit":
      return (
        hasStrings(value, ["operation", "outcome"]) &&
        isAuditOutcome(value.outcome) &&
        isOptionalString(value, "requestId") &&
        isOptionalString(value, "sessionId")
      );
    case "final-result":
      return hasString(value, "summary");
    default:
      return false;
  }
}

function isSnapshotDiffFile(value: unknown): value is SnapshotDiffFile {
  if (
    !isPlainObject(value) ||
    !hasString(value, "path") ||
    !hasString(value, "status") ||
    !isDiffStatus(value.status)
  )
    return false;
  return isOptionalSnapshot(value, "before") && isOptionalSnapshot(value, "after");
}

function isOptionalSnapshot(value: Record<string, unknown>, key: string): boolean {
  return !hasOwn(value, key) || isSnapshotFile(value[key]);
}

function isSnapshotFile(value: unknown): value is SnapshotFile {
  return (
    isPlainObject(value) &&
    hasString(value, "path") &&
    hasString(value, "sha256") &&
    hasFiniteNumber(value, "size")
  );
}

function isDiffStatus(value: unknown): value is SnapshotDiffFile["status"] {
  return value === "added" || value === "modified" || value === "deleted";
}

function isAuditOutcome(
  value: unknown,
): value is "started" | "completed" | "failed" | "cancelled" {
  return (
    value === "started" ||
    value === "completed" ||
    value === "failed" ||
    value === "cancelled"
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function hasString(value: Record<string, unknown>, key: string): boolean {
  return hasOwn(value, key) && typeof value[key] === "string";
}

function hasStrings(value: Record<string, unknown>, keys: string[]): boolean {
  return keys.every((key) => hasString(value, key));
}

function hasFiniteNumber(value: Record<string, unknown>, key: string): boolean {
  return (
    hasOwn(value, key) && typeof value[key] === "number" && Number.isFinite(value[key])
  );
}

function hasFiniteNumbers(value: Record<string, unknown>, keys: string[]): boolean {
  return keys.every((key) => hasFiniteNumber(value, key));
}

function isOptionalString(value: Record<string, unknown>, key: string): boolean {
  return !hasOwn(value, key) || typeof value[key] === "string";
}

function isOptionalBoolean(value: Record<string, unknown>, key: string): boolean {
  return !hasOwn(value, key) || typeof value[key] === "boolean";
}

function isOptionalFiniteNumber(value: Record<string, unknown>, key: string): boolean {
  return !hasOwn(value, key) || hasFiniteNumber(value, key);
}

function isOptionalJsonObject(value: Record<string, unknown>, key: string): boolean {
  return !hasOwn(value, key) || (isPlainObject(value[key]) && isJsonValue(value[key]));
}
