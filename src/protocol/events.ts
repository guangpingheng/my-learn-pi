export type StreamEvent =
  | TextDeltaEvent
  | ToolCallEvent
  | ToolResultEvent
  | UsageEvent
  | StatusEvent
  | ErrorEvent
  | DoneEvent;

export type ModelStreamEvent = StreamEvent;

export interface TextDeltaEvent {
  type: "text-delta";
  text: string;
}

export interface ToolCallEvent {
  type: "tool-call";
  id: string;
  name: string;
  arguments: string;
}

export interface ToolResultEvent {
  type: "tool-result";
  id: string;
  result: string;
  isError?: boolean;
}

export interface UsageEvent {
  type: "usage";
  inputTokens: number;
  outputTokens: number;
}

export interface StatusEvent {
  type: "status";
  status: string;
}

export interface ErrorEvent {
  type: "error";
  message: string;
  retryable?: boolean;
}

export interface DoneEvent {
  type: "done";
  reason: string;
}
