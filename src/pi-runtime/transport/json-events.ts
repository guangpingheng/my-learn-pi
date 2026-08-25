import { isStreamEvent as isRuntimeStreamEvent } from "../protocol/events.js";
import type { StreamEvent } from "../../protocol/events.js";
import type { JsonValue } from "../../protocol/messages.js";

export type JsonEventSink = ((line: string) => void) | { write(line: string): unknown };

export interface ExtensionUIEvent {
  type: "extension-ui-request";
  request: { [key: string]: JsonValue };
}

export type JsonEvent = StreamEvent | ExtensionUIEvent;

export interface JsonEventWriterOptions {
  sink?: JsonEventSink;
}

/** Writes one complete, replayable event record per LF-terminated line. */
export class JsonEventWriter {
  private readonly sink: JsonEventSink | undefined;

  public constructor(options: JsonEventWriterOptions = {}) {
    this.sink = options.sink;
  }

  public write(event: unknown): string {
    const sanitized = sanitizeJsonEvent(event);
    if (sanitized === undefined)
      throw new TypeError("Event does not match the JSON event schema");
    const encoded = JSON.stringify(sanitized);
    if (encoded === undefined) throw new TypeError("Event must be JSON-safe");
    const line = `${encoded}\n`;
    if (typeof this.sink === "function") this.sink(line);
    else this.sink?.write(line);
    return line;
  }
}

export function parseJsonEvents(contents: string): JsonEvent[] {
  if (contents.includes("\r")) throw new Error("JSON events must use LF framing");
  if (!contents.endsWith("\n")) throw new Error("JSON events must end with LF");
  const lines = contents.slice(0, -1).split("\n");
  const events: JsonEvent[] = [];
  for (const [index, line] of lines.entries()) {
    if (!line) throw new Error(`Empty JSON event at line ${index + 1}`);
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      throw new Error(`Invalid JSON event at line ${index + 1}`, { cause: error });
    }
    if (!isJsonEvent(value))
      throw new Error(`Invalid stream event at line ${index + 1}`);
    events.push(value as JsonEvent);
  }
  return events;
}

export function redactJson(
  value: unknown,
  key?: string,
  active = new WeakSet<object>(),
): JsonValue | undefined {
  if (isSensitiveKey(key)) return "[REDACTED]";
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return redactText(value);
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    if (active.has(value)) return "[Circular]";
    active.add(value);
    const result = value.map((item) => redactJson(item, undefined, active));
    active.delete(value);
    return result.every((item) => item !== undefined) ? result : undefined;
  }
  if (!isPlainObject(value)) return undefined;
  if (active.has(value)) return "[Circular]";
  active.add(value);
  const result: { [key: string]: JsonValue } = {};
  for (const [childKey, childValue] of Object.entries(value)) {
    const redacted = redactJson(childValue, childKey, active);
    if (redacted !== undefined) result[childKey] = redacted;
  }
  active.delete(value);
  return result;
}

export function redactText(value: string): string {
  return value
    .replace(/\bBearer\s+[^\s,;]+/giu, "Bearer [REDACTED]")
    .replace(/\b(?:sk|pk)-[A-Za-z0-9_-]+\b/gu, "[REDACTED]")
    .replace(
      /(api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|auth(?:orization)?|token|secret|credential)\s*[:=]\s*(?!Bearer\s)[^\s,;]+/giu,
      "$1=[REDACTED]",
    );
}

export function isJsonEvent(value: unknown): value is JsonEvent {
  if (isRuntimeStreamEvent(value)) return true;
  return (
    isPlainObject(value) &&
    value.type === "extension-ui-request" &&
    isPlainObject(value.request) &&
    isJsonValue(value.request)
  );
}

export function sanitizeJsonEvent(value: unknown): JsonEvent | undefined {
  if (
    isPlainObject(value) &&
    value.type === "extension-ui-request" &&
    isPlainObject(value.request)
  ) {
    const request: { [key: string]: JsonValue } = {};
    for (const [key, child] of Object.entries(value.request)) {
      if (key === "id") {
        const redacted = redactJson(child, key);
        if (redacted !== undefined) request[key] = redacted;
      } else if (isPlainObject(child) || Array.isArray(child)) {
        const redacted = redactRequest(child);
        if (redacted !== undefined) request[key] = redacted;
      } else {
        request[key] = "[REDACTED]";
      }
    }
    const event = { type: "extension-ui-request", request };
    return isJsonEvent(event) ? event : undefined;
  }
  const redacted = redactJson(value);
  return isJsonEvent(redacted) ? redacted : undefined;
}

function redactRequest(
  value: unknown,
  active = new WeakSet<object>(),
): JsonValue | undefined {
  if (Array.isArray(value)) {
    if (active.has(value)) return "[Circular]";
    active.add(value);
    const result = value.map((item) => redactRequest(item, active));
    active.delete(value);
    return result.every((item) => item !== undefined) ? result : undefined;
  }
  if (!isPlainObject(value)) return "[REDACTED]";
  if (active.has(value)) return "[Circular]";
  active.add(value);
  const result: { [key: string]: JsonValue } = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === "id") {
      const redacted = redactJson(child, key);
      if (redacted !== undefined) result[key] = redacted;
    } else if (isPlainObject(child) || Array.isArray(child)) {
      const redacted = redactRequest(child, active);
      if (redacted !== undefined) result[key] = redacted;
    } else {
      result[key] = "[REDACTED]";
    }
  }
  active.delete(value);
  return result;
}

function isSensitiveKey(key: string | undefined): boolean {
  return (
    key !== undefined &&
    /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth(?:orization|header|token)?|bearer|token|secret|password|credential|private|prompt)/iu.test(
      key,
    )
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isJsonValue(value: unknown, seen = new Set<object>()): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || value === null) return false;
  if (seen.has(value)) return false;
  if (!Array.isArray(value)) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
  }
  seen.add(value);
  const valid = Array.isArray(value)
    ? value.every((item) => isJsonValue(item, seen))
    : Object.values(value).every((item) => isJsonValue(item, seen));
  seen.delete(value);
  return valid;
}
