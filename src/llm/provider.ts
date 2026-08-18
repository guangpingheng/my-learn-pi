import type { ModelStreamEvent } from "../protocol/events.js";
import type { Message, ToolDefinition } from "../protocol/messages.js";

export interface ModelRequest {
  messages: Message[];
  tools?: ToolDefinition[];
}

export interface ModelProvider {
  stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelStreamEvent>;
}
