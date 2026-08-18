import { mkdir, open, readdir, readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

import type {
  RecoveredSession,
  SessionEvent,
  SessionSummary,
} from "./session-types.js";
import type { Message, ToolCall } from "../../../src/protocol/messages.js";
import { recoverMessages } from "./session-types.js";

const pendingAppends = new Map<string, Promise<void>>();

export interface SessionStore {
  append(event: SessionEvent): Promise<void>;
  read(sessionId: string): Promise<SessionEvent[]>;
  list(): Promise<SessionSummary[]>;
  recover(sessionId: string): Promise<RecoveredSession>;
}

interface ParsedEvents {
  events: SessionEvent[];
  truncated: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isMessage(value: unknown): value is Message {
  if (
    !isRecord(value) ||
    typeof value.role !== "string" ||
    typeof value.content !== "string"
  ) {
    return false;
  }
  if (value.role === "user" || value.role === "system") {
    return true;
  }
  if (value.role === "tool") {
    return typeof value.toolCallId === "string";
  }
  if (value.role !== "assistant") {
    return false;
  }
  return (
    value.toolCalls === undefined ||
    (Array.isArray(value.toolCalls) &&
      value.toolCalls.every((toolCall) => isToolCall(toolCall)))
  );
}

function isToolCall(value: unknown): value is ToolCall {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.arguments === "string"
  );
}

function isSessionEvent(value: unknown): value is SessionEvent {
  if (!isRecord(value) || typeof value.sessionId !== "string") {
    return false;
  }
  if (typeof value.timestamp !== "string" || typeof value.type !== "string") {
    return false;
  }
  switch (value.type) {
    case "user-message":
    case "assistant-message":
      return (
        isMessage(value.message) &&
        value.message.role === value.type.replace("-message", "")
      );
    case "tool-call":
      return isToolCall(value.toolCall);
    case "tool-result":
      return typeof value.toolCallId === "string" && typeof value.result === "string";
    case "status":
      return typeof value.status === "string";
    case "error":
      return typeof value.message === "string";
    default:
      return false;
  }
}

function sessionIdFromFile(fileName: string): string | undefined {
  if (!fileName.endsWith(".jsonl")) {
    return undefined;
  }
  return basename(fileName, ".jsonl");
}

export class JsonlSessionStore implements SessionStore {
  public constructor(private readonly dataRoot: string) {}

  public async append(event: SessionEvent): Promise<void> {
    this.assertSessionId(event.sessionId);
    const sessionPath = this.sessionPath(event.sessionId);
    const previous = pendingAppends.get(sessionPath) ?? Promise.resolve();
    const operation = previous.then(() => this.writeEvent(event));
    const settled = operation.catch(() => undefined);
    pendingAppends.set(sessionPath, settled);
    try {
      await operation;
    } finally {
      if (pendingAppends.get(sessionPath) === settled) {
        pendingAppends.delete(sessionPath);
      }
    }
  }

  public async read(sessionId: string): Promise<SessionEvent[]> {
    return (await this.parseSession(sessionId, false)).events;
  }

  public async list(): Promise<SessionSummary[]> {
    let entries;
    try {
      entries = await readdir(this.dataRoot, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw error;
    }

    const summaries: SessionSummary[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) {
        continue;
      }
      const sessionId = sessionIdFromFile(entry.name);
      if (!sessionId) {
        continue;
      }
      const { events } = await this.parseSession(sessionId, true);
      const lastEvent = events[events.length - 1];
      if (lastEvent) {
        summaries.push({
          sessionId,
          eventCount: events.length,
          lastEventAt: lastEvent.timestamp,
        });
      }
    }

    return summaries.sort((left, right) => {
      const timestampOrder = right.lastEventAt.localeCompare(left.lastEventAt);
      return timestampOrder || left.sessionId.localeCompare(right.sessionId);
    });
  }

  public async recover(sessionId: string): Promise<RecoveredSession> {
    const parsed = await this.parseSession(sessionId, true);
    return {
      sessionId,
      events: parsed.events,
      messages: recoverMessages(parsed.events),
      truncated: parsed.truncated,
    };
  }

  private async writeEvent(event: SessionEvent): Promise<void> {
    await mkdir(this.dataRoot, { recursive: true });
    const file = await open(this.sessionPath(event.sessionId), "a");
    try {
      await file.write(`${JSON.stringify(event)}\n`, undefined, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
  }

  private async parseSession(
    sessionId: string,
    tolerateTail: boolean,
  ): Promise<ParsedEvents> {
    this.assertSessionId(sessionId);
    let contents: string;
    try {
      contents = await readFile(this.sessionPath(sessionId), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { events: [], truncated: false };
      }
      throw error;
    }
    if (contents.length === 0) {
      return { events: [], truncated: false };
    }

    const hasTrailingNewline = contents.endsWith("\n");
    const lines = contents.split("\n");
    if (hasTrailingNewline) {
      lines.pop();
    }
    const events: SessionEvent[] = [];
    let truncated = false;
    for (const [index, line] of lines.entries()) {
      if (line.length === 0) {
        throw new Error(
          `Invalid JSONL event in session "${sessionId}" at line ${index + 1}`,
        );
      }
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch (error) {
        const isFinalPartialLine =
          tolerateTail && !hasTrailingNewline && index === lines.length - 1;
        if (isFinalPartialLine) {
          truncated = true;
          break;
        }
        throw new Error(
          `Invalid JSONL event in session "${sessionId}" at line ${index + 1}`,
          { cause: error },
        );
      }
      if (!isSessionEvent(value) || value.sessionId !== sessionId) {
        throw new Error(
          `Invalid JSONL event in session "${sessionId}" at line ${index + 1}`,
        );
      }
      events.push(value);
    }
    return { events, truncated };
  }

  private sessionPath(sessionId: string): string {
    return resolve(this.dataRoot, `${sessionId}.jsonl`);
  }

  private assertSessionId(sessionId: string): void {
    if (
      !sessionId ||
      sessionId === "." ||
      sessionId === ".." ||
      /[\\/]/u.test(sessionId)
    ) {
      throw new Error("sessionId must be a non-empty file name");
    }
  }
}
