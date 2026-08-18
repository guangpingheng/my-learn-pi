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

export function recoverMessages(events: SessionEvent[]): Message[] {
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
