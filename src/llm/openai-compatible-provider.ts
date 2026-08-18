import type { Message, ToolDefinition } from "../protocol/messages.js";
import type { ModelStreamEvent } from "../protocol/events.js";
import { AuthenticationError, ProviderError, ProtocolError } from "./provider.js";
import type { ModelProvider, ModelRequest } from "./provider.js";
import { parseSseLines } from "./sse.js";

export { AuthenticationError, ProviderError, ProtocolError } from "./provider.js";

export interface OpenAICompatibleProviderOptions {
  apiKey: string;
  baseUrl: string;
  model: string;
  fetch?: typeof globalThis.fetch;
}

interface JsonObject {
  [key: string]: unknown;
}

interface ToolCallState {
  id: string;
  name: string;
  arguments: string;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function mapMessage(message: Message): JsonObject {
  switch (message.role) {
    case "system":
    case "user":
      return { role: message.role, content: message.content };
    case "assistant":
      return {
        role: "assistant",
        content: message.content,
        ...(message.toolCalls
          ? {
              tool_calls: message.toolCalls.map((toolCall) => ({
                id: toolCall.id,
                type: "function",
                function: {
                  name: toolCall.name,
                  arguments: toolCall.arguments,
                },
              })),
            }
          : {}),
      };
    case "tool":
      return {
        role: "tool",
        tool_call_id: message.toolCallId,
        content: message.content,
      };
  }
}

function mapTool(tool: ToolDefinition): JsonObject {
  return {
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
}

async function* responseChunks(
  body: ReadableStream<Uint8Array>,
): AsyncIterable<Uint8Array> {
  const reader = body.getReader();
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) {
        return;
      }
      yield result.value;
    }
  } finally {
    reader.releaseLock();
  }
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The operation was aborted", "AbortError");
}

function getChoice(data: JsonObject): JsonObject | undefined {
  const choices = data.choices;
  if (!Array.isArray(choices) || choices.length === 0 || !isObject(choices[0])) {
    return undefined;
  }
  return choices[0];
}

export class OpenAICompatibleProvider implements ModelProvider {
  private readonly fetch: typeof globalThis.fetch;

  public constructor(private readonly options: OpenAICompatibleProviderOptions) {
    this.fetch = options.fetch ?? globalThis.fetch;
  }

  public async *stream(
    request: ModelRequest,
    signal?: AbortSignal,
  ): AsyncIterable<ModelStreamEvent> {
    if (signal?.aborted) {
      throw abortError(signal);
    }

    let response: Response;
    try {
      response = await this.fetch(
        `${this.options.baseUrl.replace(/\/+$/, "")}/chat/completions`,
        {
          method: "POST",
          headers: {
            accept: "text/event-stream",
            authorization: `Bearer ${this.options.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: this.options.model,
            messages: request.messages.map(mapMessage),
            ...(request.tools ? { tools: request.tools.map(mapTool) } : {}),
            stream: true,
            stream_options: { include_usage: true },
          }),
          signal,
        },
      );
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw error;
      }
      throw new ProviderError("OpenAI-compatible request failed", "network", {
        cause: error,
      });
    }

    if (!response.ok) {
      const details = await response.text();
      const message = `OpenAI-compatible request failed with HTTP ${response.status}${
        details ? `: ${details}` : ""
      }`;
      if (response.status === 401 || response.status === 403) {
        throw new AuthenticationError(message, response.status);
      }
      throw new ProviderError(message, "http", { status: response.status });
    }

    if (!response.body) {
      throw new ProtocolError("OpenAI-compatible response has no body");
    }

    const toolCalls = new Map<number, ToolCallState>();
    let finishReason: string | undefined;

    for await (const record of parseSseLines(responseChunks(response.body))) {
      if (signal?.aborted) {
        throw abortError(signal);
      }
      if (!isObject(record.data)) {
        throw new ProtocolError("OpenAI-compatible SSE payload must be an object");
      }

      if (isObject(record.data.error)) {
        throw new ProtocolError(
          "OpenAI-compatible response contained an error",
          record.data.error,
        );
      }

      const choice = getChoice(record.data);
      const delta = choice && isObject(choice.delta) ? choice.delta : undefined;
      const text = delta && asString(delta.content);
      if (text) {
        yield { type: "text-delta", text };
      }

      const toolCallDeltas = delta?.tool_calls;
      if (Array.isArray(toolCallDeltas)) {
        for (const value of toolCallDeltas) {
          if (!isObject(value)) {
            throw new ProtocolError(
              "OpenAI-compatible tool call delta must be an object",
            );
          }
          const index = typeof value.index === "number" ? value.index : 0;
          const functionValue = isObject(value.function) ? value.function : {};
          const previous = toolCalls.get(index) ?? {
            id: "",
            name: "",
            arguments: "",
          };
          toolCalls.set(index, {
            id: asString(value.id) ?? previous.id,
            name: asString(functionValue.name) ?? previous.name,
            arguments: previous.arguments + (asString(functionValue.arguments) ?? ""),
          });
        }
      }

      if (choice && typeof choice.finish_reason === "string") {
        finishReason = choice.finish_reason;
        for (const [, toolCall] of [...toolCalls.entries()].sort(
          ([left], [right]) => left - right,
        )) {
          yield { type: "tool-call", ...toolCall };
        }
        toolCalls.clear();
      }

      if (isObject(record.data.usage)) {
        const inputTokens = record.data.usage.prompt_tokens;
        const outputTokens = record.data.usage.completion_tokens;
        if (typeof inputTokens === "number" || typeof outputTokens === "number") {
          yield {
            type: "usage",
            inputTokens: typeof inputTokens === "number" ? inputTokens : 0,
            outputTokens: typeof outputTokens === "number" ? outputTokens : 0,
          };
        }
      }
    }

    if (signal?.aborted) {
      throw abortError(signal);
    }
    if (toolCalls.size > 0 && finishReason === undefined) {
      finishReason = "tool_calls";
    }
    for (const [, toolCall] of [...toolCalls.entries()].sort(
      ([left], [right]) => left - right,
    )) {
      yield { type: "tool-call", ...toolCall };
    }
    yield { type: "done", reason: finishReason ?? "stop" };
  }
}
