import type {
  AgentMessage,
  AssistantMessage,
  CustomMessage,
  UserContent,
} from "../protocol/messages.js";
import type {
  CompactionEntry,
  SessionEntry,
  SessionHeader,
} from "../protocol/entries.js";

type SessionRecord = Exclude<SessionEntry, SessionHeader>;

export type ContextEntry = SessionRecord;
export type ModelSelection = { provider: string; modelId: string };
export type ThinkingLevel = string;

export interface SessionContext {
  messages: AgentMessage[];
  model?: ModelSelection;
  thinkingLevel?: ThinkingLevel;
}

export function buildContextEntries(
  entries: SessionRecord[],
  leafId: string | null | undefined,
): ContextEntry[] {
  const path = buildPath(entries, leafId);
  const compaction = [...path].reverse().find(isCompaction);
  if (compaction === undefined) return path.filter((entry) => entry.type !== "custom");

  const compactionIndex = path.findIndex((entry) => entry.id === compaction.id);
  const keptIndex = path.findIndex((entry) => entry.id === compaction.firstKeptEntryId);
  if (keptIndex < 0 || keptIndex >= compactionIndex) {
    throw new Error(
      `Compaction firstKeptEntryId ${compaction.firstKeptEntryId} is not on the active branch`,
    );
  }
  const selected: SessionRecord[] = [compaction];
  if (compaction.retainedTail === undefined) {
    selected.push(...path.slice(keptIndex, compactionIndex));
  }
  selected.push(...path.slice(compactionIndex + 1));
  return selected.filter((entry) => entry.type !== "custom");
}

export function buildSessionContext(
  entries: SessionRecord[],
  leafId: string | null | undefined,
): SessionContext {
  const path = buildPath(entries, leafId);
  const selected = buildContextEntries(entries, leafId);
  const context: AgentMessage[] = [];
  for (const entry of selected) {
    if (entry.type === "compaction") {
      context.push({
        role: "compactionSummary",
        summary: entry.summary,
        tokensBefore: entry.tokensBefore,
        timestamp: toMessageTimestamp(entry.timestamp),
      });
      if (entry.retainedTail !== undefined) context.push(...entry.retainedTail);
      continue;
    }
    context.push(...entryToMessages(entry));
  }

  const settings = getSettings(path);
  const candidates = path.flatMap(entryToMessages);
  return {
    messages: preserveToolPairs(context, candidates),
    ...(settings.model === undefined ? {} : { model: settings.model }),
    ...(settings.thinkingLevel === undefined
      ? {}
      : { thinkingLevel: settings.thinkingLevel }),
  };
}

function buildPath(
  entries: SessionRecord[],
  leafId: string | null | undefined,
): SessionRecord[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  let current = byId.get(leafId ?? entries.at(-1)?.id ?? "");
  const path: SessionRecord[] = [];
  const visited = new Set<string>();
  while (current !== undefined && !visited.has(current.id)) {
    visited.add(current.id);
    path.push(current);
    current = current.parentId === null ? undefined : byId.get(current.parentId);
  }
  path.reverse();
  return path;
}

function entryToMessages(entry: SessionRecord): AgentMessage[] {
  if (entry.type === "message") return [entry.message];
  if (entry.type === "custom_message") {
    const message: CustomMessage = {
      role: "custom",
      customType: entry.customType,
      content: entry.content,
      display: entry.display,
      timestamp: toMessageTimestamp(entry.timestamp),
      ...(entry.details === undefined ? {} : { details: entry.details }),
    };
    return [message];
  }
  if (entry.type === "branch_summary") {
    return [
      {
        role: "branchSummary",
        summary: entry.summary,
        fromId: entry.fromId,
        timestamp: toMessageTimestamp(entry.timestamp),
      },
    ];
  }
  return [];
}

function getSettings(path: SessionRecord[]): {
  model?: ModelSelection;
  thinkingLevel?: ThinkingLevel;
} {
  let model: ModelSelection | undefined;
  let thinkingLevel: ThinkingLevel | undefined;
  for (const entry of path) {
    if (entry.type === "model_change")
      model = { provider: entry.provider, modelId: entry.modelId };
    if (entry.type === "thinking_level_change") thinkingLevel = entry.thinkingLevel;
    if (entry.type === "message" && entry.message.role === "assistant") {
      model = { provider: entry.message.provider, modelId: entry.message.model };
    }
  }
  return { model, thinkingLevel };
}

function preserveToolPairs(
  messages: AgentMessage[],
  candidates: AgentMessage[],
): AgentMessage[] {
  const toolCalls = new Set<string>();
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const block of message.content) {
        if (block.type === "toolCall") toolCalls.add(block.id);
      }
    }
  }
  const resultIds = new Set(
    messages.flatMap((message) =>
      message.role === "toolResult" ? [message.toolCallId] : [],
    ),
  );
  const additions = candidates.filter(
    (message): message is AgentMessage & { role: "assistant" } =>
      message.role === "assistant" &&
      message.content.some(
        (block) => block.type === "toolCall" && resultIds.has(block.id),
      ) &&
      message.content.some(
        (block) => block.type === "toolCall" && !toolCalls.has(block.id),
      ),
  );
  if (additions.length === 0) return messages;
  const resultIndex = messages.findIndex((message) => message.role === "toolResult");
  return resultIndex < 0
    ? messages
    : [...messages.slice(0, resultIndex), ...additions, ...messages.slice(resultIndex)];
}

function isCompaction(entry: SessionRecord): entry is CompactionEntry {
  return entry.type === "compaction";
}

function toMessageTimestamp(timestamp: string): number {
  const value = Date.parse(timestamp);
  return Number.isNaN(value) ? 0 : value;
}

export function createCustomMessage(
  customType: string,
  content: string | UserContent[],
  display: boolean,
  timestamp: string,
): CustomMessage {
  return {
    role: "custom",
    customType,
    content,
    display,
    timestamp: toMessageTimestamp(timestamp),
  };
}

export function isAssistantMessage(message: AgentMessage): message is AssistantMessage {
  return message.role === "assistant";
}
