import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { closeSync, fsyncSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import {
  createSessionHeader,
  isSessionEntry,
  type BranchSummaryEntry,
  type CompactionEntry,
  type SessionHeader,
} from "../protocol/entries.js";
import type {
  AgentMessage,
  JsonValue,
  Usage,
  UserContent,
} from "../protocol/messages.js";
import { isAgentMessage } from "../protocol/messages.js";
import {
  SessionCodecError,
  encodeEntry,
  type SessionDocument,
  type SessionDocumentEntry,
} from "./jsonl-codec.js";
import { migrateSession } from "./migrations.js";
import {
  SessionTree,
  type SessionRecord,
  type SessionTreeNode,
} from "./session-tree.js";
import {
  buildContextEntries as buildContextEntriesFromEntries,
  buildSessionContext as buildSessionContextFromEntries,
  type ContextEntry,
  type ModelSelection,
  type SessionContext,
  type ThinkingLevel,
} from "./context-builder.js";

export interface SessionManagerOptions {
  id?: string;
  parentSession?: string;
  now?: () => string;
  name?: string;
}

export interface SessionInfo {
  path: string;
  id: string;
  cwd: string;
  name?: string;
  parentSessionPath?: string;
  created: Date;
  modified: Date;
  messageCount: number;
  firstMessage: string;
}

export interface CompactionAppendInput {
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  retainedTail?: AgentMessage[];
  details?: JsonValue;
  usage?: Usage;
  fromHook?: boolean;
  id?: string;
  timestamp?: string;
}

export interface BranchSummaryAppendInput {
  fromId: string;
  summary: string;
  details?: JsonValue;
  usage?: Usage;
  fromHook?: boolean;
  id?: string;
  timestamp?: string;
}

export {
  type ContextEntry,
  type ModelSelection,
  type SessionContext,
  type ThinkingLevel,
};

export class SessionManager {
  private readonly now: () => string;
  private readonly tree: SessionTree;

  private constructor(
    private readonly cwd: string,
    private readonly sessionDir: string | undefined,
    private readonly sessionFile: string | undefined,
    private readonly header: SessionHeader,
    entries: SessionRecord[],
    now: () => string,
  ) {
    this.now = now;
    this.tree = new SessionTree(entries);
  }

  public static create(
    cwd: string,
    sessionDir?: string,
    options: SessionManagerOptions = {},
  ): SessionManager {
    const normalizedCwd = resolve(cwd);
    const dir = sessionDir === undefined ? undefined : resolve(sessionDir);
    const now = options.now ?? defaultNow;
    const id = options.id ?? randomUUID();
    assertSessionId(id);
    const header = createSessionHeader(normalizedCwd, {
      id,
      parentSession: options.parentSession,
      timestamp: now(),
    });
    const file =
      dir === undefined
        ? undefined
        : join(dir, `${fileTimestamp(header.timestamp)}_${id}.jsonl`);
    const manager = new SessionManager(normalizedCwd, dir, file, header, [], now);
    if (file !== undefined) manager.writeAll();
    if (options.name !== undefined) manager.setSessionName(options.name);
    return manager;
  }

  public static open(
    path: string,
    options: { now?: () => string } = {},
  ): SessionManager {
    const file = resolve(path);
    const parsed = readSessionFile(file);
    const migrated = migrateSession(parsed);
    const now = options.now ?? defaultNow;
    const manager = new SessionManager(
      migrated.document.header.cwd,
      dirname(file),
      file,
      migrated.document.header,
      migrated.document.entries.filter(isSessionRecord),
      now,
    );
    if (migrated.migratedFrom !== undefined || parsed.recovered) manager.writeAll();
    return manager;
  }

  public static continueRecent(cwd: string, sessionDir?: string): SessionManager {
    const recent = SessionManager.list(cwd, sessionDir)[0];
    return recent === undefined
      ? SessionManager.create(cwd, sessionDir)
      : SessionManager.open(recent.path);
  }

  public static inMemory(
    cwd: string = process.cwd(),
    options: SessionManagerOptions = {},
  ): SessionManager {
    return SessionManager.create(cwd, undefined, options);
  }

  public static list(cwd: string, sessionDir?: string): SessionInfo[] {
    const dir = sessionDir === undefined ? undefined : resolve(sessionDir);
    if (dir === undefined) return [];
    return listFiles(dir)
      .map((path) => sessionInfo(path))
      .filter((info): info is SessionInfo => info !== undefined)
      .filter((info) => info.cwd === resolve(cwd))
      .sort((left, right) => right.modified.getTime() - left.modified.getTime());
  }

  public static listAll(sessionDir?: string): SessionInfo[] {
    if (sessionDir === undefined) return [];
    return listFiles(resolve(sessionDir))
      .map((path) => sessionInfo(path))
      .filter((info): info is SessionInfo => info !== undefined)
      .sort((left, right) => right.modified.getTime() - left.modified.getTime());
  }

  public getCwd(): string {
    return this.cwd;
  }

  public getSessionDir(): string | undefined {
    return this.sessionDir;
  }

  public getSessionId(): string {
    return this.header.id;
  }

  public getSessionFile(): string | undefined {
    return this.sessionFile;
  }

  public isPersisted(): boolean {
    return this.sessionFile !== undefined;
  }

  public getHeader(): SessionHeader {
    return { ...this.header };
  }

  public getEntries(): SessionRecord[] {
    return this.tree.getEntries();
  }

  public getEntry(id: string): SessionRecord | undefined {
    return this.tree.getEntry(id);
  }

  public getLeafId(): string | null {
    return this.tree.getLeafId();
  }

  public getLeafEntry(): SessionRecord | undefined {
    return this.tree.getLeafEntry();
  }

  public getBranch(fromId?: string): SessionRecord[] {
    return this.tree.getBranch(fromId);
  }

  public getChildren(parentId: string): SessionRecord[] {
    return this.tree.getChildren(parentId);
  }

  public getTree(): SessionTreeNode[] {
    return this.tree.getTree();
  }

  public getLabel(id: string): string | undefined {
    return this.tree.getLabel(id);
  }

  public getSessionName(): string | undefined {
    const entries = this.getEntries().slice().reverse();
    for (const entry of entries) {
      if (entry.type !== "custom" || entry.customType !== SESSION_NAME_TYPE) continue;
      const data = entry.data;
      if (isNameData(data)) return data.name || undefined;
    }
    return undefined;
  }

  public appendMessage(message: AgentMessage): string {
    return this.append({ type: "message", message }).id;
  }

  public appendModelChange(provider: string, modelId: string): string {
    return this.append({ type: "model_change", provider, modelId }).id;
  }

  public appendThinkingLevelChange(thinkingLevel: string): string {
    return this.append({ type: "thinking_level_change", thinkingLevel }).id;
  }

  public appendCompaction(input: CompactionAppendInput): CompactionEntry;
  public appendCompaction(
    summary: string,
    firstKeptEntryId: string,
    tokensBefore: number,
    details?: JsonValue,
    fromHook?: boolean,
    usage?: Usage,
  ): string;
  public appendCompaction(
    inputOrSummary: CompactionAppendInput | string,
    firstKeptEntryId?: string,
    tokensBefore?: number,
    details?: JsonValue,
    fromHook?: boolean,
    usage?: Usage,
  ): CompactionEntry | string {
    const input: CompactionAppendInput =
      typeof inputOrSummary === "string"
        ? {
            summary: inputOrSummary,
            firstKeptEntryId: firstKeptEntryId ?? "",
            tokensBefore: tokensBefore ?? 0,
            ...(details === undefined ? {} : { details }),
            ...(fromHook === undefined ? {} : { fromHook }),
            ...(usage === undefined ? {} : { usage }),
          }
        : inputOrSummary;
    if (!input.firstKeptEntryId)
      throw new Error("Compaction requires firstKeptEntryId");
    if (!this.getBranch().some((entry) => entry.id === input.firstKeptEntryId)) {
      throw new Error(
        `Compaction firstKeptEntryId ${input.firstKeptEntryId} is not on the active branch`,
      );
    }
    const entry = this.append({
      type: "compaction",
      summary: input.summary,
      firstKeptEntryId: input.firstKeptEntryId,
      tokensBefore: input.tokensBefore,
      ...(input.retainedTail === undefined ? {} : { retainedTail: input.retainedTail }),
      ...(input.details === undefined ? {} : { details: input.details }),
      ...(input.usage === undefined ? {} : { usage: input.usage }),
      ...(input.fromHook === undefined ? {} : { fromHook: input.fromHook }),
      ...(input.id === undefined ? {} : { id: input.id }),
      ...(input.timestamp === undefined ? {} : { timestamp: input.timestamp }),
    }) as CompactionEntry;
    return typeof inputOrSummary === "string" ? entry.id : entry;
  }

  public appendCustomEntry(customType: string, data?: JsonValue): string {
    return this.append({
      type: "custom",
      customType,
      ...(data === undefined ? {} : { data }),
    }).id;
  }

  public appendCustomMessageEntry(
    customType: string,
    content: string | UserContent[],
    display: boolean,
    details?: JsonValue,
  ): string {
    return this.append({
      type: "custom_message",
      customType,
      content,
      display,
      ...(details === undefined ? {} : { details }),
    }).id;
  }

  public appendLabelChange(targetId: string, label: string | undefined): string {
    if (this.getEntry(targetId) === undefined)
      throw new Error(`Entry ${targetId} not found`);
    const persistedLabel =
      this.sessionFile === undefined && label === undefined ? label : (label ?? "");
    return this.append({ type: "label", targetId, label: persistedLabel }).id;
  }

  public setSessionName(name: string): string {
    return this.appendCustomEntry(SESSION_NAME_TYPE, {
      name: name.replace(/[\r\n]+/gu, " ").trim(),
    });
  }

  public appendSessionInfo(name: string): string {
    return this.setSessionName(name);
  }

  public branch(entryId: string): void {
    this.tree.branch(entryId);
  }

  public resetLeaf(): void {
    this.tree.resetLeaf();
  }

  public appendBranchSummary(
    input: BranchSummaryAppendInput,
    parentId: string | null = this.getLeafId(),
  ): string {
    const entry = this.append(
      {
        type: "branch_summary",
        fromId: input.fromId,
        summary: input.summary,
        ...(input.details === undefined ? {} : { details: input.details }),
        ...(input.usage === undefined ? {} : { usage: input.usage }),
        ...(input.fromHook === undefined ? {} : { fromHook: input.fromHook }),
        ...(input.id === undefined ? {} : { id: input.id }),
        ...(input.timestamp === undefined ? {} : { timestamp: input.timestamp }),
      },
      parentId,
    ) as BranchSummaryEntry;
    return entry.id;
  }

  public branchWithSummary(
    branchFromId: string | null,
    summary: string,
    details?: JsonValue,
    fromHook?: boolean,
    usage?: Usage,
  ): string {
    const fromId = this.getLeafId() ?? "root";
    return this.appendBranchSummary(
      {
        fromId,
        summary,
        ...(details === undefined ? {} : { details }),
        ...(fromHook === undefined ? {} : { fromHook }),
        ...(usage === undefined ? {} : { usage }),
      },
      branchFromId,
    );
  }

  public buildContextEntries(): ContextEntry[] {
    return buildContextEntriesFromEntries(this.getEntries(), this.getLeafId());
  }

  public buildSessionContext(): SessionContext {
    return buildSessionContextFromEntries(this.getEntries(), this.getLeafId());
  }

  public fork(entryId?: string, sessionDir?: string): SessionManager {
    const branch = this.getBranch(entryId ?? this.findLatestUserId());
    if (branch.length === 0) throw new Error("Cannot fork an empty session");
    return this.derive(branch, sessionDir);
  }

  public clone(sessionDir?: string): SessionManager {
    const branch = this.getBranch();
    if (branch.length === 0) throw new Error("Cannot clone an empty session");
    return this.derive(branch, sessionDir);
  }

  public createBranchedSession(
    leafId: string = this.getLeafId() ?? "",
    sessionDir?: string,
  ): SessionManager {
    const branch = this.getBranch(leafId);
    if (branch.length === 0) throw new Error(`Entry ${leafId} not found`);
    return this.derive(branch, sessionDir);
  }

  private findLatestUserId(): string | undefined {
    return this.getBranch()
      .slice()
      .reverse()
      .find((entry) => entry.type === "message" && entry.message.role === "user")?.id;
  }

  private derive(branch: SessionRecord[], requestedDir?: string): SessionManager {
    const id = randomUUID();
    const now = this.now;
    const dir = requestedDir === undefined ? this.sessionDir : resolve(requestedDir);
    const timestamp = now();
    const header = createSessionHeader(this.cwd, {
      id,
      timestamp,
      parentSession: this.sessionFile,
    });
    const file =
      dir === undefined
        ? undefined
        : join(dir, `${fileTimestamp(timestamp)}_${id}.jsonl`);
    const derived = new SessionManager(this.cwd, dir, file, header, branch, now);
    if (file !== undefined) derived.writeAll();
    return derived;
  }

  private append(
    values: Partial<SessionRecord> & Pick<SessionRecord, "type">,
    parentId: string | null = this.getLeafId(),
  ): SessionRecord {
    if (parentId !== null && this.getEntry(parentId) === undefined) {
      throw new Error(`Parent entry ${parentId} not found`);
    }
    const entry = {
      ...values,
      id:
        "id" in values && typeof values.id === "string"
          ? values.id
          : randomUUID().slice(0, 8),
      parentId,
      timestamp:
        "timestamp" in values && typeof values.timestamp === "string"
          ? values.timestamp
          : this.now(),
    } as SessionRecord;
    if (this.getEntry(entry.id) !== undefined)
      throw new Error(`Entry ${entry.id} already exists`);
    if (this.sessionFile !== undefined) this.writeEntry(entry);
    this.tree.append(entry);
    return entry;
  }

  private writeAll(): void {
    if (this.sessionFile === undefined) return;
    mkdirSync(dirname(this.sessionFile), { recursive: true });
    const fd = openSync(this.sessionFile, "w");
    try {
      writeFileSync(fd, `${encodeEntry(this.header)}\n`, "utf8");
      for (const entry of this.tree.getEntries())
        writeFileSync(fd, `${encodeEntry(entry)}\n`, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  private writeEntry(entry: SessionRecord): void {
    if (this.sessionFile === undefined) return;
    mkdirSync(dirname(this.sessionFile), { recursive: true });
    const fd = openSync(this.sessionFile, "a");
    try {
      writeFileSync(fd, `${encodeEntry(entry)}\n`, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}

const SESSION_NAME_TYPE = "pi.session.name";

function readSessionFile(path: string): SessionDocument & { recovered: boolean } {
  const contents = readFileSync(path, "utf8");
  const lines = contents.split("\n");
  let header: SessionHeader | undefined;
  const entries: SessionDocumentEntry[] = [];
  let recovered = false;
  for (const [index, line] of lines.entries()) {
    if (line === "") continue;
    let value: unknown;
    try {
      value = JSON.parse(line) as unknown;
    } catch (error) {
      if (
        index === lines.length - 1 &&
        !contents.endsWith("\n") &&
        isIncompleteTail(line)
      ) {
        if (header === undefined) {
          throw new SessionCodecError(
            `Invalid session record at line ${index + 1}`,
            index + 1,
            undefined,
            { cause: error },
          );
        }
        recovered = true;
        return { header, entries, invalidTail: [line], recovered };
      }
      throw new SessionCodecError(
        `Invalid session record at line ${index + 1}`,
        index + 1,
        header === undefined ? undefined : { header, entries: entries.slice() },
        { cause: error },
      );
    }
    if (header === undefined) {
      if (!isSessionEntry(value) || value.type !== "session") {
        throw new SessionCodecError(
          `Invalid session record at line ${index + 1}: invalid session header`,
          index + 1,
        );
      }
      header = value;
    } else if (
      isSessionRecord(value) ||
      isLegacySessionMessage(value, header.version)
    ) {
      entries.push(value as SessionDocumentEntry);
    } else {
      throw new SessionCodecError(
        `Invalid session record at line ${index + 1}: invalid session entry`,
        index + 1,
        { header, entries: entries.slice() },
      );
    }
  }
  if (header === undefined) {
    throw new SessionCodecError("Session is missing its header", 1);
  }
  return {
    header,
    entries,
    recovered,
  };
}

function sessionInfo(path: string): SessionInfo | undefined {
  try {
    const parsed = readSessionFile(path);
    const migrated = migrateSession({
      header: parsed.header,
      entries: parsed.entries,
    });
    let name: string | undefined;
    let firstMessage = "(no messages)";
    let messageCount = 0;
    for (const entry of migrated.document.entries) {
      if (
        entry.type === "custom" &&
        entry.customType === SESSION_NAME_TYPE &&
        isNameData(entry.data)
      ) {
        name = entry.data.name || undefined;
      }
      if (entry.type === "message") {
        messageCount += 1;
        if (firstMessage === "(no messages)" && entry.message.role === "user") {
          firstMessage =
            typeof entry.message.content === "string"
              ? entry.message.content
              : "(user message)";
        }
      }
    }
    const stats = statSync(path);
    return {
      path,
      id: migrated.document.header.id,
      cwd: migrated.document.header.cwd,
      ...(name === undefined ? {} : { name }),
      ...(migrated.document.header.parentSession === undefined
        ? {}
        : { parentSessionPath: migrated.document.header.parentSession }),
      created: new Date(migrated.document.header.timestamp),
      modified: stats.mtime,
      messageCount,
      firstMessage,
    };
  } catch {
    return undefined;
  }
}

function listFiles(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => join(dir, name));
  } catch {
    return [];
  }
}

function isIncompleteTail(value: string): boolean {
  const trimmed = value.trimStart();
  if (!/^[{"[]/u.test(trimmed)) return false;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (const character of trimmed) {
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === "{" || character === "[") depth += 1;
    else if (character === "}" || character === "]") depth -= 1;
  }
  return quoted || depth > 0;
}

function assertSessionId(id: string): void {
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/u.test(id)) {
    throw new Error("Session id must be a safe file name");
  }
}

function defaultNow(): string {
  return new Date().toISOString();
}

function fileTimestamp(timestamp: string): string {
  return timestamp.replace(/[:.]/gu, "-");
}

function isNameData(value: JsonValue | undefined): value is { name: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof value.name === "string"
  );
}

function isSessionRecord(value: unknown): value is SessionRecord {
  return isSessionEntry(value) && value.type !== "session";
}

function isLegacySessionMessage(
  value: unknown,
  version: SessionHeader["version"],
): boolean {
  if (
    version !== 1 ||
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value)
  ) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record.type === "message" &&
    typeof record.timestamp === "string" &&
    !Object.hasOwn(record, "id") &&
    !Object.hasOwn(record, "parentId") &&
    isAgentMessage(record.message)
  );
}
