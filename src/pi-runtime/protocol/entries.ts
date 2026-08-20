import { randomUUID } from "node:crypto";

import {
  isAgentMessage,
  isJsonValue,
  type AgentMessage,
  type JsonValue,
  type UserContent,
  type Usage,
} from "./messages.js";

export interface SessionHeader {
  type: "session";
  version?: 1 | 2 | 3;
  id: string;
  timestamp: string;
  cwd: string;
  parentSession?: string;
}

export interface SessionHeaderOptions {
  id?: string;
  parentSession?: string;
  timestamp?: string;
}

export interface SessionEntryBase {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
}

export interface SessionMessageEntry extends SessionEntryBase {
  type: "message";
  message: AgentMessage;
}

export interface CompactionEntry extends SessionEntryBase {
  type: "compaction";
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  retainedTail?: AgentMessage[];
  details?: JsonValue;
  usage?: Usage;
  fromHook?: boolean;
}

export interface BranchSummaryEntry extends SessionEntryBase {
  type: "branch_summary";
  fromId: string;
  summary: string;
  details?: JsonValue;
  usage?: Usage;
  fromHook?: boolean;
}

export interface ModelChangeEntry extends SessionEntryBase {
  type: "model_change";
  provider: string;
  modelId: string;
}

export interface ThinkingLevelChangeEntry extends SessionEntryBase {
  type: "thinking_level_change";
  thinkingLevel: string;
}

export interface CustomEntry extends SessionEntryBase {
  type: "custom";
  customType: string;
  data?: JsonValue;
}

export interface CustomMessageEntry extends SessionEntryBase {
  type: "custom_message";
  customType: string;
  content: string | UserContent[];
  display: boolean;
  details?: JsonValue;
}

export interface LabelEntry extends SessionEntryBase {
  type: "label";
  targetId: string;
  label: string | undefined;
}

export type SessionEntry =
  | SessionHeader
  | SessionMessageEntry
  | CompactionEntry
  | BranchSummaryEntry
  | ModelChangeEntry
  | ThinkingLevelChangeEntry
  | CustomEntry
  | CustomMessageEntry
  | LabelEntry;

export function createSessionHeader(
  cwd: string,
  options: SessionHeaderOptions = {},
): SessionHeader {
  return {
    type: "session",
    version: 3,
    id: options.id ?? randomUUID(),
    timestamp: options.timestamp ?? new Date().toISOString(),
    cwd,
    ...(options.parentSession === undefined
      ? {}
      : { parentSession: options.parentSession }),
  };
}

export function isSessionEntry(value: unknown): value is SessionEntry {
  if (!isPlainObject(value) || typeof value.type !== "string") return false;
  if (value.type === "session") return isSessionHeader(value);
  if (!isBaseEntry(value)) return false;

  switch (value.type) {
    case "message":
      return isAgentMessage(value.message);
    case "compaction":
      return (
        hasStrings(value, ["summary", "firstKeptEntryId"]) &&
        hasFiniteNumber(value, "tokensBefore") &&
        isOptionalAgentMessageArray(value, "retainedTail") &&
        isOptionalJsonValue(value, "details") &&
        isOptionalUsage(value, "usage") &&
        isOptionalBoolean(value, "fromHook")
      );
    case "branch_summary":
      return (
        hasStrings(value, ["fromId", "summary"]) &&
        isOptionalJsonValue(value, "details") &&
        isOptionalUsage(value, "usage") &&
        isOptionalBoolean(value, "fromHook")
      );
    case "model_change":
      return hasStrings(value, ["provider", "modelId"]);
    case "thinking_level_change":
      return hasString(value, "thinkingLevel");
    case "custom":
      return hasString(value, "customType") && isOptionalJsonValue(value, "data");
    case "custom_message":
      return (
        hasString(value, "customType") &&
        isCustomMessageContent(value.content) &&
        isBoolean(value.display) &&
        isOptionalJsonValue(value, "details")
      );
    case "label":
      return (
        hasString(value, "targetId") &&
        (!hasOwn(value, "label") ||
          value.label === undefined ||
          typeof value.label === "string")
      );
    default:
      return false;
  }
}

function isSessionHeader(value: Record<string, unknown>): boolean {
  return (
    hasString(value, "id") &&
    hasString(value, "timestamp") &&
    hasString(value, "cwd") &&
    (!hasOwn(value, "version") ||
      value.version === 1 ||
      value.version === 2 ||
      value.version === 3) &&
    isOptionalString(value, "parentSession")
  );
}

function isBaseEntry(value: Record<string, unknown>): boolean {
  return (
    hasStrings(value, ["id", "timestamp"]) &&
    hasOwn(value, "parentId") &&
    (value.parentId === null || typeof value.parentId === "string")
  );
}

function isCustomMessageContent(value: unknown): boolean {
  return (
    typeof value === "string" ||
    (Array.isArray(value) && value.every((item) => isTextOrImage(item)))
  );
}

function isTextOrImage(value: unknown): boolean {
  if (!isPlainObject(value) || typeof value.type !== "string") return false;
  if (value.type === "text") return hasString(value, "text");
  return value.type === "image" && hasStrings(value, ["data", "mimeType"]);
}

function isOptionalAgentMessageArray(
  value: Record<string, unknown>,
  key: string,
): boolean {
  return (
    !hasOwn(value, key) ||
    (Array.isArray(value[key]) && value[key].every((item) => isAgentMessage(item)))
  );
}

function isUsage(value: unknown): value is Usage {
  if (!isPlainObject(value)) return false;
  const cost = value.cost;
  return (
    ["input", "output", "cacheRead", "cacheWrite", "totalTokens"].every((key) =>
      hasFiniteNumber(value, key),
    ) &&
    isPlainObject(cost) &&
    ["input", "output", "cacheRead", "cacheWrite", "total"].every((key) =>
      hasFiniteNumber(cost, key),
    )
  );
}

function isOptionalUsage(value: Record<string, unknown>, key: string): boolean {
  return !hasOwn(value, key) || isUsage(value[key]);
}

function isOptionalJsonValue(value: Record<string, unknown>, key: string): boolean {
  return !hasOwn(value, key) || isJsonValue(value[key]);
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

function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function isOptionalBoolean(value: Record<string, unknown>, key: string): boolean {
  return !hasOwn(value, key) || isBoolean(value[key]);
}

function isOptionalString(value: Record<string, unknown>, key: string): boolean {
  return !hasOwn(value, key) || typeof value[key] === "string";
}
