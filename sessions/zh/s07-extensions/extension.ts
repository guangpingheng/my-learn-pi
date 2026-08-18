import type {
  StreamEvent,
  ToolCallEvent,
  ToolResultEvent,
} from "../../../src/protocol/events.js";
import type { Message } from "../../../src/protocol/messages.js";

export interface SessionStartEvent {
  type: "session-start";
  sessionId: string;
}

export interface BeforeModelEvent {
  type: "before-model";
  messages: Message[];
}

export interface AfterModelEvent {
  type: "after-model";
  event: StreamEvent;
}

export interface BeforeToolEvent {
  type: "before-tool";
  toolCall: ToolCallEvent;
}

export interface AfterToolEvent {
  type: "after-tool";
  toolCall: ToolCallEvent;
  result: ToolResultEvent;
}

export interface SessionEndEvent {
  type: "session-end";
  reason: string;
}

export type ExtensionEvent =
  | SessionStartEvent
  | BeforeModelEvent
  | AfterModelEvent
  | BeforeToolEvent
  | AfterToolEvent
  | SessionEndEvent;

export type ExtensionHookName =
  | "onSessionStart"
  | "onBeforeModel"
  | "onAfterModel"
  | "onBeforeTool"
  | "onAfterTool"
  | "onSessionEnd";

export interface ExtensionErrorEvent {
  type: "extension-error";
  extension: string;
  hook: ExtensionHookName;
  event: ExtensionEvent;
  error: unknown;
}

type Hook<Event> = (event: Event) => unknown | Promise<unknown>;

export interface Extension {
  name?: string;
  onSessionStart?: Hook<SessionStartEvent>;
  onBeforeModel?: Hook<BeforeModelEvent>;
  onAfterModel?: Hook<AfterModelEvent>;
  onBeforeTool?: Hook<BeforeToolEvent>;
  onAfterTool?: Hook<AfterToolEvent>;
  onSessionEnd?: Hook<SessionEndEvent>;
}
