export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export interface TextContent {
  type: "text";
  text: string;
}

export interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export interface ThinkingContent {
  type: "thinking";
  thinking: string;
  thinkingSignature?: string;
  redacted?: boolean;
}

export interface ToolCall {
  type: "toolCall";
  id: string;
  name: string;
  arguments: JsonObject;
  thoughtSignature?: string;
  namespace?: string;
}

export type UserContent = TextContent | ImageContent;
export type AssistantContent = TextContent | ThinkingContent | ToolCall;

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
}

export type StopReason =
  "pending" | "stop" | "length" | "toolUse" | "error" | "aborted" | "deferred";

export interface UserMessage {
  role: "user";
  content: string | UserContent[];
  timestamp: number;
}

export interface AssistantMessage {
  role: "assistant";
  content: AssistantContent[];
  api: string;
  provider: string;
  model: string;
  responseModel?: string;
  responseId?: string;
  diagnostics?: JsonValue;
  usage: Usage;
  stopReason: StopReason;
  deferred?: JsonValue;
  errorMessage?: string;
  rawStopReason?: string;
  endTurn?: boolean;
  timestamp: number;
}

export interface ToolResultMessage {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: UserContent[];
  details?: JsonValue;
  usage?: Usage;
  addedToolNames?: string[];
  isError: boolean;
  timestamp: number;
}

export interface BashExecutionMessage {
  role: "bashExecution";
  command: string;
  output: string;
  exitCode: number | undefined;
  cancelled: boolean;
  truncated: boolean;
  fullOutputPath?: string;
  excludeFromContext?: boolean;
  timestamp: number;
}

export interface CustomMessage {
  role: "custom";
  customType: string;
  content: string | UserContent[];
  display: boolean;
  details?: JsonValue;
  timestamp: number;
}

export interface BranchSummaryMessage {
  role: "branchSummary";
  summary: string;
  fromId: string;
  timestamp: number;
}

export interface CompactionSummaryMessage {
  role: "compactionSummary";
  summary: string;
  tokensBefore: number;
  timestamp: number;
}

export type AgentMessage =
  | UserMessage
  | AssistantMessage
  | ToolResultMessage
  | BashExecutionMessage
  | CustomMessage
  | BranchSummaryMessage
  | CompactionSummaryMessage;

export function isAgentMessage(value: unknown): value is AgentMessage {
  if (!isPlainObject(value) || !hasString(value, "role")) return false;

  switch (value.role) {
    case "user":
      return (
        hasStringOrUserContent(value, "content") && hasFiniteNumber(value, "timestamp")
      );
    case "assistant":
      return (
        isAssistantContentArray(value.content) &&
        hasStrings(value, ["api", "provider", "model"]) &&
        isUsage(value.usage) &&
        isStopReason(value.stopReason) &&
        hasFiniteNumber(value, "timestamp") &&
        isOptionalString(value, "responseModel") &&
        isOptionalString(value, "responseId") &&
        isOptionalJsonValue(value, "diagnostics") &&
        isOptionalJsonValue(value, "deferred") &&
        isOptionalString(value, "errorMessage") &&
        isOptionalString(value, "rawStopReason") &&
        isOptionalBoolean(value, "endTurn")
      );
    case "toolResult":
      return (
        hasStrings(value, ["toolCallId", "toolName"]) &&
        isUserContentArray(value.content) &&
        isBoolean(value.isError) &&
        hasFiniteNumber(value, "timestamp") &&
        isOptionalJsonValue(value, "details") &&
        isOptionalUsage(value, "usage") &&
        isOptionalStringArray(value, "addedToolNames")
      );
    case "bashExecution":
      return (
        hasStrings(value, ["command", "output"]) &&
        isFiniteNumberOrUndefined(value, "exitCode") &&
        isBoolean(value.cancelled) &&
        isBoolean(value.truncated) &&
        hasFiniteNumber(value, "timestamp") &&
        isOptionalString(value, "fullOutputPath") &&
        isOptionalBoolean(value, "excludeFromContext")
      );
    case "custom":
      return (
        hasStringOrUserContent(value, "content") &&
        hasStrings(value, ["customType"]) &&
        isBoolean(value.display) &&
        hasFiniteNumber(value, "timestamp") &&
        isOptionalJsonValue(value, "details")
      );
    case "branchSummary":
      return (
        hasStrings(value, ["summary", "fromId"]) && hasFiniteNumber(value, "timestamp")
      );
    case "compactionSummary":
      return (
        hasString(value, "summary") &&
        hasFiniteNumber(value, "tokensBefore") &&
        hasFiniteNumber(value, "timestamp")
      );
    default:
      return false;
  }
}

export function isJsonValue(value: unknown): value is JsonValue {
  return isJsonValueInternal(value, new Set<object>());
}

function isJsonValueInternal(value: unknown, seen: Set<object>): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || !isPlainObjectOrArray(value)) return false;
  if (seen.has(value)) return false;
  seen.add(value);
  const valid = Array.isArray(value)
    ? value.every((item) => isJsonValueInternal(item, seen))
    : Object.values(value).every((item) => isJsonValueInternal(item, seen));
  seen.delete(value);
  return valid;
}

function isUsage(value: unknown): value is Usage {
  if (!isPlainObject(value)) return false;
  const cost = value.cost;
  return (
    hasFiniteNumber(value, "input") &&
    hasFiniteNumber(value, "output") &&
    hasFiniteNumber(value, "cacheRead") &&
    hasFiniteNumber(value, "cacheWrite") &&
    hasFiniteNumber(value, "totalTokens") &&
    hasOwn(value, "cost") &&
    isPlainObject(cost) &&
    ["input", "output", "cacheRead", "cacheWrite", "total"].every((key) =>
      hasFiniteNumber(cost, key),
    )
  );
}

function isAssistantContentArray(value: unknown): value is AssistantContent[] {
  return Array.isArray(value) && value.every((item) => isAssistantContent(item));
}

function isAssistantContent(value: unknown): value is AssistantContent {
  if (!isPlainObject(value) || !hasString(value, "type")) return false;
  if (value.type === "text") return hasString(value, "text");
  if (value.type === "thinking") {
    return (
      hasString(value, "thinking") &&
      isOptionalString(value, "thinkingSignature") &&
      isOptionalBoolean(value, "redacted")
    );
  }
  if (value.type === "toolCall") {
    return (
      hasStrings(value, ["id", "name"]) &&
      isPlainObject(value.arguments) &&
      isJsonValue(value.arguments) &&
      isOptionalString(value, "thoughtSignature") &&
      isOptionalString(value, "namespace")
    );
  }
  return false;
}

function isUserContentArray(value: unknown): value is UserContent[] {
  return Array.isArray(value) && value.every((item) => isUserContent(item));
}

function isUserContent(value: unknown): value is UserContent {
  if (!isPlainObject(value) || !hasString(value, "type")) return false;
  if (value.type === "text") return hasString(value, "text");
  return value.type === "image" && hasStrings(value, ["data", "mimeType"]);
}

function isStopReason(value: unknown): value is StopReason {
  return (
    value === "pending" ||
    value === "stop" ||
    value === "length" ||
    value === "toolUse" ||
    value === "error" ||
    value === "aborted" ||
    value === "deferred"
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return isPlainObjectOrArray(value) && !Array.isArray(value);
}

function isPlainObjectOrArray(value: unknown): value is object {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null || Array.isArray(value);
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function hasString(
  value: Record<string, unknown>,
  key: string,
): value is Record<string, string> {
  return hasOwn(value, key) && typeof value[key] === "string";
}

function hasStringOrUserContent(value: Record<string, unknown>, key: string): boolean {
  return (
    hasString(value, key) || (hasOwn(value, key) && isUserContentArray(value[key]))
  );
}

function hasStrings(value: Record<string, unknown>, keys: string[]): boolean {
  return keys.every((key) => hasString(value, key));
}

function hasFiniteNumber(value: Record<string, unknown>, key: string): boolean {
  return hasOwn(value, key) && isFiniteNumber(value[key]);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function isOptionalString(value: Record<string, unknown>, key: string): boolean {
  return !hasOwn(value, key) || typeof value[key] === "string";
}

function isOptionalBoolean(value: Record<string, unknown>, key: string): boolean {
  return !hasOwn(value, key) || isBoolean(value[key]);
}

function isOptionalJsonValue(value: Record<string, unknown>, key: string): boolean {
  return !hasOwn(value, key) || isJsonValue(value[key]);
}

function isOptionalUsage(value: Record<string, unknown>, key: string): boolean {
  return !hasOwn(value, key) || isUsage(value[key]);
}

function isOptionalStringArray(value: Record<string, unknown>, key: string): boolean {
  return (
    !hasOwn(value, key) ||
    (Array.isArray(value[key]) && value[key].every((item) => typeof item === "string"))
  );
}

function isFiniteNumberOrUndefined(
  value: Record<string, unknown>,
  key: string,
): boolean {
  return hasOwn(value, key) && (value[key] === undefined || isFiniteNumber(value[key]));
}
