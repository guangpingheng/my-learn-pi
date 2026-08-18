import type { ModelStreamEvent } from "../protocol/events.js";
import type { Message, ToolDefinition } from "../protocol/messages.js";

export interface ModelRequest {
  messages: Message[];
  tools?: ToolDefinition[];
}

export interface ModelProvider {
  stream(request: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelStreamEvent>;
}

export type ProviderErrorKind = "authentication" | "http" | "protocol" | "network";

export class ProviderError extends Error {
  public constructor(
    message: string,
    public readonly kind: ProviderErrorKind,
    options: { cause?: unknown; status?: number } = {},
  ) {
    super(message, { cause: options.cause });
    this.name = "ProviderError";
    this.status = options.status;
  }

  public readonly status: number | undefined;
}

export class AuthenticationError extends ProviderError {
  public constructor(message: string, status: number, cause?: unknown) {
    super(message, "authentication", { cause, status });
    this.name = "AuthenticationError";
  }
}

export class ProtocolError extends ProviderError {
  public constructor(message: string, cause?: unknown) {
    super(message, "protocol", { cause });
    this.name = "ProtocolError";
  }
}
