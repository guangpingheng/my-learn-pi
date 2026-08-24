import { randomUUID } from "node:crypto";
import { mkdir, open, readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

import type { StreamEvent } from "../../../../src/protocol/events.js";
import type { Message } from "../../../../src/protocol/messages.js";
import type { ApplicationEvent } from "../tui/events.js";
import {
  SessionManager as RuntimeSessionManager,
  type CompactionAppendInput,
} from "../../../../src/pi-runtime/session/session-manager.js";
import type { CompactionEntry } from "../../../../src/pi-runtime/protocol/entries.js";

export interface PersistedEvent {
  timestamp: string;
  event: StreamEvent;
}

export interface SessionState {
  id: string;
  events: StreamEvent[];
  messages: Message[];
  auditEvents: ApplicationEvent[];
}

export interface SessionHandle {
  readonly id: string;
  append(event: StreamEvent): Promise<void>;
  appendMessage(message: Message): Promise<void>;
  appendAudit(event: ApplicationEvent): Promise<void>;
  events(): Promise<StreamEvent[]>;
  recover(): Promise<SessionState>;
}

export interface SessionManagerOptions {
  root: string;
  now?: () => string;
  cwd?: string;
}

type SessionRecord =
  | { kind: "event"; timestamp: string; event: StreamEvent }
  | { kind: "message"; timestamp: string; message: Message }
  | { kind: "audit"; timestamp: string; event: ApplicationEvent };

const pendingWrites = new Map<string, Promise<void>>();

function validId(id: string): boolean {
  return id.length > 0 && id !== "." && id !== ".." && !/[\\/]/u.test(id);
}

function isStreamEvent(value: unknown): value is StreamEvent {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { type?: unknown }).type === "string"
  );
}

function isMessage(value: unknown): value is Message {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { role?: unknown }).role === "string" &&
    typeof (value as { content?: unknown }).content === "string"
  );
}

export class SessionManager {
  private readonly now: () => string;
  private readonly runtimeSessions = new Map<string, RuntimeSessionManager>();

  public constructor(private readonly options: SessionManagerOptions) {
    this.now = options.now ?? (() => new Date().toISOString());
  }

  public runtime(id = "runtime"): RuntimeSessionManager {
    const existing = this.runtimeSessions.get(id);
    if (existing) return existing;
    const cwd = resolve(this.options.cwd ?? process.cwd());
    const persisted = RuntimeSessionManager.list(cwd, this.options.root).find(
      (candidate) => candidate.id === id,
    );
    const session = persisted
      ? RuntimeSessionManager.open(persisted.path)
      : RuntimeSessionManager.create(cwd, this.options.root, { id });
    this.runtimeSessions.set(id, session);
    return session;
  }

  public forkRuntime(id: string, entryId?: string): RuntimeSessionManager {
    return this.runtime(id).createBranchedSession(entryId);
  }

  public compactRuntime(id: string, input: CompactionAppendInput): CompactionEntry {
    return this.runtime(id).appendCompaction(input);
  }

  public async startOrResume(id?: string): Promise<SessionHandle> {
    const sessionId = id ?? `session-${Date.now()}-${randomUUID()}`;
    if (!validId(sessionId)) {
      throw new Error("session id must be a safe file name");
    }
    await mkdir(this.options.root, { recursive: true });
    return new ManagedSession(this.options.root, sessionId, this.now);
  }
}

class ManagedSession implements SessionHandle {
  public constructor(
    private readonly root: string,
    public readonly id: string,
    private readonly now: () => string,
  ) {}

  public append(event: StreamEvent): Promise<void> {
    return this.write({ kind: "event", timestamp: this.now(), event });
  }

  public appendMessage(message: Message): Promise<void> {
    return this.write({ kind: "message", timestamp: this.now(), message });
  }

  public appendAudit(event: ApplicationEvent): Promise<void> {
    return this.write({ kind: "audit", timestamp: this.now(), event });
  }

  public async events(): Promise<StreamEvent[]> {
    const records = await this.readRecords();
    return records.flatMap((record) => (record.kind === "event" ? [record.event] : []));
  }

  public async recover(): Promise<SessionState> {
    const records = await this.readRecords();
    return {
      id: this.id,
      events: records.flatMap((record) =>
        record.kind === "event" ? [record.event] : [],
      ),
      messages: records.flatMap((record) =>
        record.kind === "message" ? [record.message] : [],
      ),
      auditEvents: records.flatMap((record) =>
        record.kind === "audit" ? [record.event] : [],
      ),
    };
  }

  private async write(record: SessionRecord): Promise<void> {
    const path = this.path();
    const previous = pendingWrites.get(path) ?? Promise.resolve();
    const operation = previous.then(async () => {
      await mkdir(this.root, { recursive: true });
      const file = await open(path, "a");
      try {
        await file.write(`${JSON.stringify(record)}\n`, undefined, "utf8");
        await file.sync();
      } finally {
        await file.close();
      }
    });
    const settled = operation.catch(() => undefined);
    pendingWrites.set(path, settled);
    try {
      await operation;
    } finally {
      if (pendingWrites.get(path) === settled) {
        pendingWrites.delete(path);
      }
    }
  }

  private async readRecords(): Promise<SessionRecord[]> {
    let contents: string;
    try {
      contents = await readFile(this.path(), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }
      throw error;
    }
    const lines = contents.endsWith("\n")
      ? contents.slice(0, -1).split("\n")
      : contents.split("\n");
    const records: SessionRecord[] = [];
    for (const [index, line] of lines.entries()) {
      if (!line) {
        continue;
      }
      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch (error) {
        if (index === lines.length - 1 && !contents.endsWith("\n")) {
          break;
        }
        throw new Error(`Invalid session record at line ${index + 1}`, {
          cause: error,
        });
      }
      if (!this.isRecord(value)) {
        throw new Error(`Invalid session record at line ${index + 1}`);
      }
      if (
        value.kind === "event" &&
        typeof value.timestamp === "string" &&
        isStreamEvent(value.event)
      ) {
        records.push(value as SessionRecord);
      } else if (
        value.kind === "audit" &&
        typeof value.timestamp === "string" &&
        isApplicationEvent(value.event)
      ) {
        records.push(value as SessionRecord);
      } else if (
        value.kind === "message" &&
        typeof value.timestamp === "string" &&
        isMessage(value.message)
      ) {
        records.push(value as SessionRecord);
      } else {
        throw new Error(`Invalid session record at line ${index + 1}`);
      }
    }
    return records;
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
  }

  private path(): string {
    return resolve(this.root, `${basename(this.id)}.jsonl`);
  }
}

function isApplicationEvent(value: unknown): value is ApplicationEvent {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { type?: unknown }).type === "string"
  );
}
