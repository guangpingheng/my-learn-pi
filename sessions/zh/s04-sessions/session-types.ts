import type {
  AssistantMessage,
  Message,
  ToolCall,
  ToolMessage,
  UserMessage,
} from "../../../src/protocol/messages.js";

export interface SessionEventBase {
  sessionId: string;
  timestamp: string;
}

export interface UserMessageEvent extends SessionEventBase {
  type: "user-message";
  message: UserMessage;
}

export interface AssistantMessageEvent extends SessionEventBase {
  type: "assistant-message";
  message: AssistantMessage;
}

export interface ToolCallEvent extends SessionEventBase {
  type: "tool-call";
  toolCall: ToolCall;
}

export interface ToolResultEvent extends SessionEventBase {
  type: "tool-result";
  toolCallId: string;
  result: string;
  isError?: boolean;
}

export interface StatusEvent extends SessionEventBase {
  type: "status";
  status: string;
}

export interface ErrorEvent extends SessionEventBase {
  type: "error";
  message: string;
  retryable?: boolean;
}

export type SessionEvent =
  | UserMessageEvent
  | AssistantMessageEvent
  | ToolCallEvent
  | ToolResultEvent
  | StatusEvent
  | ErrorEvent;

export interface SessionSummary {
  sessionId: string;
  eventCount: number;
  lastEventAt: string;
}

export interface RecoveredSession {
  sessionId: string;
  events: SessionEvent[];
  messages: Message[];
  truncated: boolean;
}

export class SessionRecoveryError extends Error {
  public readonly code = "invalid-history" as const;

  public constructor(
    message: string,
    public readonly sessionId: string,
    public readonly eventIndex: number,
  ) {
    super(message);
    this.name = "SessionRecoveryError";
  }
}

export function validateSessionEvents(events: SessionEvent[]): void {
  const toolCalls = new Set<string>();
  const assistantToolCalls = new Set<string>();
  const completedToolCalls = new Set<string>();
  for (const [eventIndex, event] of events.entries()) {
    if (event.type === "tool-call") {
      if (toolCalls.has(event.toolCall.id)) {
        throw new SessionRecoveryError(
          `Duplicate tool call "${event.toolCall.id}"`,
          event.sessionId,
          eventIndex,
        );
      }
      toolCalls.add(event.toolCall.id);
    } else if (event.type === "assistant-message" && event.message.toolCalls) {
      for (const toolCall of event.message.toolCalls) {
        if (!toolCalls.has(toolCall.id)) {
          throw new SessionRecoveryError(
            `Assistant message references unknown tool call "${toolCall.id}"`,
            event.sessionId,
            eventIndex,
          );
        }
        assistantToolCalls.add(toolCall.id);
      }
    } else if (event.type === "tool-result") {
      if (!toolCalls.has(event.toolCallId)) {
        throw new SessionRecoveryError(
          `Tool result references unknown tool call "${event.toolCallId}"`,
          event.sessionId,
          eventIndex,
        );
      }
      if (!assistantToolCalls.has(event.toolCallId)) {
        throw new SessionRecoveryError(
          `Tool result has no assistant message for tool call "${event.toolCallId}"`,
          event.sessionId,
          eventIndex,
        );
      }
      if (completedToolCalls.has(event.toolCallId)) {
        throw new SessionRecoveryError(
          `Duplicate tool result for "${event.toolCallId}"`,
          event.sessionId,
          eventIndex,
        );
      }
      completedToolCalls.add(event.toolCallId);
    }
  }
}

export function recoverMessages(events: SessionEvent[]): Message[] {
  validateSessionEvents(events);
  const messages: Message[] = [];
  for (const event of events) {
    if (event.type === "user-message" || event.type === "assistant-message") {
      messages.push(event.message);
    } else if (event.type === "tool-result") {
      const toolMessage: ToolMessage = {
        role: "tool",
        toolCallId: event.toolCallId,
        content: event.result,
      };
      messages.push(toolMessage);
    }
  }
  return messages;
}
