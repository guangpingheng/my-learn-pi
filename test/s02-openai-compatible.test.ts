import { describe, expect, it, vi } from "vitest";

import {
  AuthenticationError,
  OpenAICompatibleProvider,
} from "../src/llm/openai-compatible-provider.js";
import { parseSseLines, SseProtocolError } from "../src/llm/sse.js";
import type { ModelRequest } from "../src/llm/provider.js";
import type { ToolCall } from "../src/protocol/messages.js";
import { runAgentLoop } from "../sessions/zh/s01-agent-loop/main.js";

async function* chunks(values: Array<Uint8Array | string>) {
  yield* values;
}

function splitUtf8(input: string, splitAt: number): Uint8Array[] {
  const bytes = new TextEncoder().encode(input);
  return [bytes.slice(0, splitAt), bytes.slice(splitAt)];
}

async function collect<T>(input: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of input) {
    values.push(value);
  }
  return values;
}

function responseFromSse(records: string[], status = 200): Response {
  const body = new TextEncoder().encode(records.join(""));
  return new Response(body, {
    status,
    headers: { "content-type": "text/event-stream" },
  });
}

const request: ModelRequest = {
  messages: [
    { role: "system", content: "Be concise" },
    { role: "user", content: "你好" },
  ],
  tools: [
    {
      name: "calculator",
      description: "Calculate an expression",
      parameters: { type: "object", properties: {} },
    },
  ],
};

describe("SSE parser", () => {
  it("reassembles split UTF-8 chunks and yields records at blank lines", async () => {
    const input = 'comment\n: ignored\ndata: {"text":"你好"}\r\n\r\ndata: [DONE]\n\n';
    const records = await collect(parseSseLines(chunks(splitUtf8(input, 29))));

    expect(records).toEqual([{ data: { text: "你好" } }]);
  });

  it("does not treat a CRLF split across chunks as a record boundary", async () => {
    const records = await collect(
      parseSseLines(
        chunks([new TextEncoder().encode('data: {"text":\r'), '\ndata: "ok"}\r\n\r\n']),
      ),
    );

    expect(records).toEqual([{ data: { text: "ok" } }]);
  });

  it("throws a typed error for malformed JSON", async () => {
    const input = chunks(["data: {not-json}\n\n"]);

    await expect(collect(parseSseLines(input))).rejects.toBeInstanceOf(
      SseProtocolError,
    );
  });

  it("discards a data record that has no blank-line terminator", async () => {
    const records = await collect(
      parseSseLines(chunks(['data: {"text":"unterminated"}'])),
    );

    expect(records).toEqual([]);
  });
});

describe("OpenAI-compatible provider", () => {
  it("maps requests and normalizes text, complete tool, usage, and done events", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        responseFromSse([
          'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-1","function":{"name":"calculator","arguments":"{\\"a\\":"}}]}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":3,"completion_tokens":4}}\n\n',
          "data: [DONE]\n\n",
        ]),
      );
    const provider = new OpenAICompatibleProvider({
      apiKey: "fixture-value-a",
      baseUrl: "https://example.test/v1/",
      model: "test-model",
      fetch: fetchMock,
    });

    const events = await collect(provider.stream(request));

    expect(events).toEqual([
      { type: "text-delta", text: "你好" },
      {
        type: "tool-call",
        id: "call-1",
        name: "calculator",
        arguments: '{"a":1}',
      },
      { type: "usage", inputTokens: 3, outputTokens: 4 },
      { type: "done", reason: "tool_calls" },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.test/v1/chat/completions",
      expect.objectContaining({
        method: "POST",
        headers: {
          accept: "text/event-stream",
          authorization: "Bearer fixture-value-a",
          "content-type": "application/json",
        },
      }),
    );
    const [, init] = fetchMock.mock.calls[0] ?? [];
    expect(JSON.parse(String(init?.body))).toEqual({
      model: "test-model",
      messages: [
        { role: "system", content: "Be concise" },
        { role: "user", content: "你好" },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: "calculator",
            description: "Calculate an expression",
            parameters: { type: "object", properties: {} },
          },
        },
      ],
      stream: true,
      stream_options: { include_usage: true },
    });
  });

  it("lets S01 execute a complete tool call when DONE has no finish reason", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        responseFromSse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call-2","function":{"name":"calculator","arguments":"{\\"a\\":1}"}}]}}]}\n\n',
          "data: [DONE]\n\n",
        ]),
      )
      .mockResolvedValueOnce(
        responseFromSse([
          'data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]}\n\n',
          "data: [DONE]\n\n",
        ]),
      );
    const provider = new OpenAICompatibleProvider({
      apiKey: "fixture-value-a",
      baseUrl: "https://example.test/v1",
      model: "test-model",
      fetch: fetchMock,
    });
    const handled: ToolCall[] = [];

    const result = await runAgentLoop(provider, [{ role: "user", content: "算一下" }], {
      onToolCall: (toolCall) => {
        handled.push(toolCall);
        return "2";
      },
    });

    expect(handled).toEqual([
      { id: "call-2", name: "calculator", arguments: '{"a":1}' },
    ]);
    expect(result).toEqual({
      messages: [
        { role: "user", content: "算一下" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "call-2", name: "calculator", arguments: '{"a":1}' }],
        },
        { role: "tool", toolCallId: "call-2", content: "2" },
        { role: "assistant", content: "完成" },
      ],
      turns: 2,
      stopReason: "stop",
    });
  });

  it("classifies authentication responses without retrying", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("unauthorized", { status: 401 }));
    const provider = new OpenAICompatibleProvider({
      apiKey: "fixture-value-invalid",
      baseUrl: "https://example.test/v1",
      model: "test-model",
      fetch: fetchMock,
    });

    await expect(collect(provider.stream(request))).rejects.toBeInstanceOf(
      AuthenticationError,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("passes the caller abort signal to native fetch", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      expect(init?.signal).toBe(controller.signal);
      throw new DOMException("The operation was aborted", "AbortError");
    });
    const provider = new OpenAICompatibleProvider({
      apiKey: "fixture-value-a",
      baseUrl: "https://example.test/v1",
      model: "test-model",
      fetch: fetchMock,
    });

    await expect(
      collect(provider.stream(request, controller.signal)),
    ).rejects.toMatchObject({
      name: "AbortError",
    });
  });
});
