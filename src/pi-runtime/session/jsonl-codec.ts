import { isAgentMessage, type AgentMessage } from "../protocol/messages.js";
import {
  isSessionEntry,
  type SessionEntry,
  type SessionHeader,
} from "../protocol/entries.js";

export interface LegacySessionMessageEntry {
  type: "message";
  timestamp: string;
  message: AgentMessage;
}

export type SessionDocumentEntry =
  Exclude<SessionEntry, SessionHeader> | LegacySessionMessageEntry;

export interface SessionDocument {
  header: SessionHeader;
  entries: SessionDocumentEntry[];
  invalidTail?: string[];
}

export class SessionCodecError extends Error {
  public constructor(
    message: string,
    public readonly line: number,
    public readonly validPrefix?: SessionDocument,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "SessionCodecError";
  }
}

export function encodeEntry(entry: SessionEntry): string {
  if (!isSessionEntry(entry)) {
    throw new TypeError("Cannot encode an invalid session entry");
  }
  return JSON.stringify(entry);
}

export function decodeLine(line: string): SessionEntry {
  try {
    assertSingleRecord(line);
  } catch (error) {
    throw new SessionCodecError(
      error instanceof Error ? error.message : "Invalid LF framing",
      1,
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(line) as unknown;
  } catch (error) {
    throw new SyntaxError("Invalid JSON session record", { cause: error });
  }
  assertKnownEntry(value);
  return value;
}

export async function readSession(
  input: AsyncIterable<string>,
): Promise<SessionDocument> {
  let contents = "";
  for await (const chunk of input) {
    contents += chunk;
  }
  return decodeSessionText(contents);
}

export function decodeSessionText(contents: string): SessionDocument {
  let document: SessionDocument | undefined;
  const lines = contents.split("\n");
  for (const [index, line] of lines.entries()) {
    const isTerminalEmptyLine = index === lines.length - 1 && line === "";
    if (isTerminalEmptyLine) continue;
    try {
      document = parseCompleteLine(line, index + 1, document);
    } catch (error) {
      if (
        index === lines.length - 1 &&
        !contents.endsWith("\n") &&
        isIncompleteJsonError(line, error)
      ) {
        if (!document) {
          throw error;
        }
        return { ...document, invalidTail: [line] };
      }
      throw error;
    }
  }
  if (!document) {
    throw new SessionCodecError("Session is missing its header", 1);
  }
  return document;
}

function parseCompleteLine(
  line: string,
  lineNumber: number,
  document: SessionDocument | undefined,
): SessionDocument {
  try {
    assertSingleRecord(line);
  } catch (error) {
    throw malformedLine(
      lineNumber,
      document,
      error instanceof Error ? error.message : "Invalid LF framing",
    );
  }

  if (line.length === 0) {
    throw malformedLine(lineNumber, document, "empty session record");
  }

  let value: unknown;
  try {
    value = JSON.parse(line) as unknown;
  } catch (error) {
    throw new SessionCodecError(
      `Invalid JSON session record at line ${lineNumber}`,
      lineNumber,
      document,
      { cause: error },
    );
  }

  if (!document) {
    if (!isSessionEntry(value) || value.type !== "session") {
      throw malformedLine(lineNumber, undefined, "invalid session header");
    }
    return { header: value, entries: [] };
  }

  const entry = document.header.version === 1 ? parseV1Entry(value) : value;
  if (document.header.version === 1 && isLegacySessionEntry(entry)) {
    return { ...document, entries: [...document.entries, entry] };
  }
  if (!isSessionEntry(entry) || entry.type === "session") {
    throw malformedLine(lineNumber, document, describeInvalidEntry(value));
  }
  return { ...document, entries: [...document.entries, entry] };
}

function parseV1Entry(value: unknown): unknown {
  if (isLegacySessionEntry(value)) return value;
  return value;
}

function assertSingleRecord(line: string): void {
  let inString = false;
  let escaped = false;
  for (const character of line) {
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      } else if (character === "\n" || character === "\r") {
        throw new TypeError("Expected a single LF-delimited record");
      }
      continue;
    }
    if (character === '"') {
      inString = true;
    } else if (/[\n\r\u2028\u2029]/u.test(character)) {
      throw new TypeError("Expected a single LF-delimited record");
    }
  }
}

function isIncompleteJsonError(line: string, error: unknown): boolean {
  const syntaxError =
    error instanceof SessionCodecError && error.cause instanceof SyntaxError
      ? error.cause
      : error instanceof SyntaxError
        ? error
        : undefined;
  if (!syntaxError) return false;
  if (!hasUnclosedJsonStructure(line)) return false;
  if (/unexpected end/iu.test(syntaxError.message)) return true;
  const position = /position (\d+)/u.exec(syntaxError.message)?.[1];
  return position !== undefined && Number(position) >= line.length;
}

function hasUnclosedJsonStructure(line: string): boolean {
  const first = line.trimStart()[0];
  if (first !== "{" && first !== "[" && first !== '"') return false;

  const stack: string[] = [];
  let inString = false;
  let escaped = false;

  for (const character of line) {
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      continue;
    }
    if (character === '"') {
      inString = true;
    } else if (character === "{" || character === "[") {
      stack.push(character);
    } else if (character === "}" || character === "]") {
      const opening = stack.pop();
      if (
        (character === "}" && opening !== "{") ||
        (character === "]" && opening !== "[")
      ) {
        return false;
      }
    }
  }
  return inString || stack.length > 0;
}

function assertKnownEntry(value: unknown): asserts value is SessionEntry {
  if (!isRecord(value)) {
    throw new TypeError("Session record must be a JSON object");
  }
  if (value.type === "session" && !isSessionEntry(value)) {
    throw new TypeError("Invalid session header");
  }
  if (typeof value.type === "string" && !isKnownEntryType(value.type)) {
    throw new TypeError(`unknown session entry type: ${value.type}`);
  }
  if (!isSessionEntry(value)) {
    throw new TypeError("Invalid session entry");
  }
}

function isKnownEntryType(type: string): boolean {
  return [
    "session",
    "message",
    "compaction",
    "branch_summary",
    "model_change",
    "thinking_level_change",
    "custom",
    "custom_message",
    "label",
  ].includes(type);
}

function isLegacySessionEntry(value: unknown): value is LegacySessionMessageEntry {
  return (
    isRecord(value) &&
    value.type === "message" &&
    typeof value.timestamp === "string" &&
    isAgentMessage(value.message) &&
    !Object.hasOwn(value, "id") &&
    !Object.hasOwn(value, "parentId")
  );
}

function malformedLine(
  lineNumber: number,
  document: SessionDocument | undefined,
  reason: string,
): SessionCodecError {
  return new SessionCodecError(
    `Invalid session record at line ${lineNumber}: ${reason}`,
    lineNumber,
    document,
  );
}

function describeInvalidEntry(value: unknown): string {
  if (isRecord(value) && typeof value.type === "string") {
    return isKnownEntryType(value.type)
      ? "invalid session entry"
      : `unknown session entry type: ${value.type}`;
  }
  return "invalid session entry";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
