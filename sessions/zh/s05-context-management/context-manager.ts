import type { Message } from "../../../src/protocol/messages.js";
import { estimateTokens } from "./token-estimator.js";

export type ContextSummarizer = (messages: Message[]) => string | Promise<string>;

export interface ContextManagerOptions {
  summarizer?: ContextSummarizer;
}

export interface ContextResult {
  messages: Message[];
  estimatedTokens: number;
  compacted: boolean;
  removedMessageIds: string[];
}

export type ContextBudgetErrorReason =
  | "invalid-budget"
  | "system-prompt-too-large"
  | "protected-messages-too-large"
  | "uncompactable-tool-group"
  | "summary-too-large";

export class ContextBudgetError extends Error {
  public readonly code = "context-budget-exceeded" as const;

  public constructor(
    message: string,
    public readonly budget: number,
    public readonly requiredTokens: number,
    public readonly reason: ContextBudgetErrorReason,
  ) {
    super(message);
    this.name = "ContextBudgetError";
  }
}

interface RemovalCandidate {
  indices: number[];
  ids: string[];
}

interface RemovedEntry {
  index: number;
  message: Message;
}

function toolCallIds(message: Message): string[] {
  return message.role === "assistant" && message.toolCalls
    ? message.toolCalls.map((toolCall) => toolCall.id)
    : [];
}

function messageId(message: Message, index: number): string {
  const candidate = (message as Message & { id?: unknown }).id;
  if (typeof candidate === "string" && candidate.length > 0) {
    return candidate;
  }
  if (message.role === "tool") {
    return message.toolCallId;
  }
  return `${message.role}-${index}`;
}

function removeIndices(messages: Message[], indices: Set<number>): Message[] {
  return messages.filter((_, index) => !indices.has(index));
}

function findCompleteToolExchanges(
  messages: Message[],
  protectedIndices: Set<number>,
): RemovalCandidate[] {
  const candidates: RemovalCandidate[] = [];
  const claimedToolIndices = new Set<number>();

  for (const [assistantIndex, message] of messages.entries()) {
    const ids = toolCallIds(message);
    if (ids.length === 0 || protectedIndices.has(assistantIndex)) {
      continue;
    }

    const toolIndices: number[] = [];
    let complete = true;
    for (const id of ids) {
      const toolIndex = messages.findIndex(
        (candidate, index) =>
          index > assistantIndex &&
          !claimedToolIndices.has(index) &&
          candidate.role === "tool" &&
          candidate.toolCallId === id,
      );
      if (toolIndex < 0 || protectedIndices.has(toolIndex)) {
        complete = false;
        break;
      }
      toolIndices.push(toolIndex);
    }
    if (!complete) {
      continue;
    }

    const indices = [assistantIndex, ...toolIndices].sort(
      (left, right) => left - right,
    );
    for (const index of toolIndices) {
      claimedToolIndices.add(index);
    }
    candidates.push({ indices, ids });
  }

  return candidates;
}

function findOrdinaryMessages(
  messages: Message[],
  protectedIndices: Set<number>,
  alreadyCandidateIndices: Set<number>,
): RemovalCandidate[] {
  return messages.flatMap((message, index) => {
    if (
      protectedIndices.has(index) ||
      alreadyCandidateIndices.has(index) ||
      message.role === "tool" ||
      toolCallIds(message).length > 0
    ) {
      return [];
    }
    return [{ indices: [index], ids: [messageId(message, index)] }];
  });
}

function hasUncompactableToolGroup(messages: Message[]): boolean {
  const declaredToolCallIds = new Set(
    messages.flatMap((message) => toolCallIds(message)),
  );
  const resultToolCallIds = new Set(
    messages.flatMap((message) =>
      message.role === "tool" ? [message.toolCallId] : [],
    ),
  );

  return (
    [...declaredToolCallIds].some((id) => !resultToolCallIds.has(id)) ||
    [...resultToolCallIds].some((id) => !declaredToolCallIds.has(id))
  );
}

export class ContextManager {
  private readonly summarizer: ContextSummarizer | undefined;

  public constructor(options: ContextManagerOptions = {}) {
    this.summarizer = options.summarizer;
  }

  public async prepare(messages: Message[], budget: number): Promise<ContextResult> {
    if (!Number.isFinite(budget) || budget <= 0) {
      throw new ContextBudgetError(
        "Context budget must be a positive finite number",
        budget,
        estimateTokens(messages),
        "invalid-budget",
      );
    }

    const systemIndices = new Set(
      messages.flatMap((message, index) => (message.role === "system" ? [index] : [])),
    );
    const newestUserIndex = messages.findLastIndex(
      (message) => message.role === "user",
    );
    const protectedIndices = new Set(systemIndices);
    if (newestUserIndex >= 0) {
      protectedIndices.add(newestUserIndex);
    }

    const systemTokens = estimateTokens(
      messages.filter((message) => message.role === "system"),
    );
    if (systemTokens > budget) {
      throw new ContextBudgetError(
        "System instructions cannot fit within the context budget",
        budget,
        systemTokens,
        "system-prompt-too-large",
      );
    }

    const protectedTokens = estimateTokens(
      messages.filter((_, index) => protectedIndices.has(index)),
    );
    if (protectedTokens > budget) {
      throw new ContextBudgetError(
        "Protected context messages cannot fit within the context budget",
        budget,
        protectedTokens,
        "protected-messages-too-large",
      );
    }

    const originalTokens = estimateTokens(messages);
    if (originalTokens <= budget) {
      return {
        messages,
        estimatedTokens: originalTokens,
        compacted: false,
        removedMessageIds: [],
      };
    }

    const removedIndices = new Set<number>();
    const removedEntries: RemovedEntry[] = [];
    const completeExchanges = findCompleteToolExchanges(messages, protectedIndices);
    const completeExchangeIndices = new Set(
      completeExchanges.flatMap((candidate) => candidate.indices),
    );
    const ordinaryMessages = findOrdinaryMessages(
      messages,
      protectedIndices,
      completeExchangeIndices,
    );
    const candidates = [...completeExchanges, ...ordinaryMessages];
    const removedIds: string[] = [];
    const selectedCandidates = new Set<RemovalCandidate>();

    const removeNextCandidate = (): boolean => {
      const candidate = candidates.find((entry) => !selectedCandidates.has(entry));
      if (!candidate) {
        return false;
      }
      selectedCandidates.add(candidate);
      removedIds.push(...candidate.ids);
      for (const index of candidate.indices) {
        if (!removedIndices.has(index)) {
          removedIndices.add(index);
          removedEntries.push({ index, message: messages[index] as Message });
        }
      }
      return true;
    };

    while (
      estimateTokens(removeIndices(messages, removedIndices)) > budget &&
      removeNextCandidate()
    ) {
      // Keep selecting complete exchanges until the unsummarized history fits.
    }

    let compactedMessages: Message[];
    let compactedTokens: number;
    let summary: string | undefined;
    while (true) {
      compactedMessages = removeIndices(messages, removedIndices);
      summary = undefined;
      if (removedEntries.length > 0 && this.summarizer) {
        summary = (
          await this.summarizer(
            removedEntries
              .sort((left, right) => left.index - right.index)
              .map(({ message }) => message),
          )
        ).trim();
        if (summary.length > 0) {
          const summaryMessage: Message = { role: "system", content: summary };
          const withSummary = [...compactedMessages];
          const lastSystemIndex = withSummary.findLastIndex(
            (message) => message.role === "system",
          );
          withSummary.splice(lastSystemIndex + 1, 0, summaryMessage);
          compactedMessages = withSummary;
        }
      }
      compactedTokens = estimateTokens(compactedMessages);

      if (compactedTokens <= budget || !removeNextCandidate()) {
        break;
      }
    }

    if (compactedTokens > budget) {
      const reason = hasUncompactableToolGroup(compactedMessages)
        ? "uncompactable-tool-group"
        : summary
          ? "summary-too-large"
          : "protected-messages-too-large";
      throw new ContextBudgetError(
        "Context remains too large after compaction",
        budget,
        compactedTokens,
        reason,
      );
    }

    const removedMessageIds = removedIds.filter(
      (id, index, ids) => ids.indexOf(id) === index,
    );

    return {
      messages: compactedMessages,
      estimatedTokens: compactedTokens,
      compacted: true,
      removedMessageIds,
    };
  }
}
