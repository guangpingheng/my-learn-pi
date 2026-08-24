import { isStreamEvent as isRuntimeStreamEvent } from "../protocol/events.js";
import type { StreamEvent } from "../../protocol/events.js";
import type { JsonValue } from "../../protocol/messages.js";

export type JsonEventSink = ((line: string) => void) | { write(line: string): unknown };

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
    if (!isJsonValue(event)) throw new TypeError("Event must be JSON-safe");
    const encoded = JSON.stringify(event);
    if (encoded === undefined) throw new TypeError("Event must be JSON-safe");
    const line = `${encoded}\n`;
    if (typeof this.sink === "function") this.sink(line);
    else this.sink?.write(line);
    return line;
  }
}

export function parseJsonEvents(contents: string): StreamEvent[] {
  if (contents.includes("\r")) throw new Error("JSON events must use LF framing");
  if (!contents.endsWith("\n")) throw new Error("JSON events must end with LF");
  const lines = contents.slice(0, -1).split("\n");
  const events: StreamEvent[] = [];
  for (const [index, line] of lines.entries()) {
    if (!line) throw new Error(`Empty JSON event at line ${index + 1}`);
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch (error) {
      throw new Error(`Invalid JSON event at line ${index + 1}`, { cause: error });
    }
    if (!isRuntimeStreamEvent(value))
      throw new Error(`Invalid stream event at line ${index + 1}`);
    events.push(value);
  }
  return events;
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
