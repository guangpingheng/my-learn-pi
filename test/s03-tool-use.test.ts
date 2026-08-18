import { describe, expect, it } from "vitest";

import type { ModelProvider, ModelRequest } from "../src/llm/provider.js";
import type { StreamEvent } from "../src/protocol/events.js";
import {
  DuplicateToolError,
  InvalidToolArgumentsError,
  InvalidToolSchemaError,
  UnknownToolError,
} from "../sessions/zh/s03-tool-use/tool-errors.js";
import {
  ToolRegistry,
  type ToolDefinition,
  type ToolExecutionContext,
} from "../sessions/zh/s03-tool-use/tool-registry.js";
import {
  calculatorTool,
  createDefaultToolRegistry,
  runToolAgentLoop,
  weatherTool,
} from "../sessions/zh/s03-tool-use/main.js";

const context: ToolExecutionContext = {
  workspaceRoot: "/tmp/lesson",
  signal: new AbortController().signal,
  requestId: "request-1",
};

function definition(
  overrides: Partial<ToolDefinition<{ value: number }>> = {},
): ToolDefinition<{ value: number }> {
  return {
    name: "double",
    description: "Double a value",
    parameters: {
      type: "object",
      properties: { value: { type: "number" } },
      required: ["value"],
      additionalProperties: false,
    },
    execute: ({ value }) => String(value * 2),
    ...overrides,
  };
}

describe("S03 ToolRegistry", () => {
  it("exports schemas without executable handlers", () => {
    const registry = new ToolRegistry();
    registry.register(definition());

    expect(registry.schemas()).toEqual([
      {
        name: "double",
        description: "Double a value",
        parameters: {
          type: "object",
          properties: { value: { type: "number" } },
          required: ["value"],
          additionalProperties: false,
        },
      },
    ]);
  });

  it("does not treat inherited names as declared properties", async () => {
    const registry = new ToolRegistry();
    registry.register(definition());

    for (const property of ["toString", "constructor"]) {
      await expect(
        registry.execute(
          "double",
          JSON.stringify({ value: 1, [property]: 1 }),
          context,
        ),
      ).rejects.toThrow(
        `Invalid arguments for tool "double" at $.${property}: is not allowed`,
      );
    }
  });

  it("returns an independent deep copy from schemas", async () => {
    const registry = new ToolRegistry();
    registry.register(definition());
    const schema = registry.schemas()[0];
    if (!schema) {
      throw new Error("expected a registered schema");
    }

    const properties = schema.parameters.properties as { value: { type: string } };
    properties.value.type = "string";

    await expect(registry.execute("double", '{"value":3}', context)).resolves.toEqual({
      content: "6",
      isError: false,
    });
    expect(registry.schemas()[0]?.parameters).toEqual({
      type: "object",
      properties: { value: { type: "number" } },
      required: ["value"],
      additionalProperties: false,
    });
  });

  it("supports an explicit empty object schema", async () => {
    const registry = new ToolRegistry();
    registry.register(
      definition({
        parameters: { type: "object", additionalProperties: false },
        execute: () => "empty",
      }),
    );

    await expect(registry.execute("double", "{}", context)).resolves.toEqual({
      content: "empty",
      isError: false,
    });
  });

  it("rejects malformed and unsupported schemas before handlers can run", () => {
    const invalidSchemas: unknown[] = [
      [],
      { type: "mystery" },
      { type: "object", properties: null },
      { type: "object", properties: { value: { type: "mystery" } } },
    ];

    for (const parameters of invalidSchemas) {
      const registry = new ToolRegistry();
      expect(() =>
        registry.register(
          definition({
            parameters: parameters as ToolDefinition<{ value: number }>["parameters"],
            execute: () => {
              throw new Error("handler must not run");
            },
          }),
        ),
      ).toThrow(InvalidToolSchemaError);
    }
  });

  it("rejects schemas whose type is inherited instead of own", () => {
    const inheritedParameters = Object.create({ type: "object" }) as ToolDefinition<{
      value: number;
    }>["parameters"];
    const registry = new ToolRegistry();

    expect(() =>
      registry.register(definition({ parameters: inheritedParameters })),
    ).toThrow(InvalidToolSchemaError);
  });

  it("rejects an unknown tool with a typed error", async () => {
    const registry = new ToolRegistry();

    await expect(registry.execute("missing", "{}", context)).rejects.toBeInstanceOf(
      UnknownToolError,
    );
  });

  it("rejects malformed and schema-invalid JSON deterministically", async () => {
    const registry = new ToolRegistry();
    registry.register(definition());

    await expect(registry.execute("double", "{", context)).rejects.toBeInstanceOf(
      InvalidToolArgumentsError,
    );
    await expect(registry.execute("double", "{", context)).rejects.toMatchObject({
      code: "invalid-arguments",
      message: 'Invalid arguments for tool "double": malformed JSON',
    });
    await expect(registry.execute("double", '{"value":"2"}', context)).rejects.toThrow(
      'Invalid arguments for tool "double" at $.value: expected number',
    );
    await expect(registry.execute("double", "{}", context)).rejects.toThrow(
      'Invalid arguments for tool "double" at $.value: is required',
    );
  });

  it("validates arguments before invoking the handler and passes context", async () => {
    const registry = new ToolRegistry();
    let receivedContext: ToolExecutionContext | undefined;
    registry.register(
      definition({
        execute: (input, received) => {
          receivedContext = received;
          return { doubled: input.value * 2 };
        },
      }),
    );

    await expect(registry.execute("double", '{"value":3}', context)).resolves.toEqual({
      content: '{"doubled":6}',
      isError: false,
    });
    expect(receivedContext).toBe(context);
  });

  it("converts handler failures into typed tool results", async () => {
    const registry = new ToolRegistry();
    registry.register(
      definition({
        execute: () => {
          throw new Error("backend unavailable");
        },
      }),
    );

    const result = await registry.execute("double", '{"value":3}', context);

    expect(result.isError).toBe(true);
    expect(result.content).toBe('Tool "double" failed: backend unavailable');
    expect(result.error).toMatchObject({
      name: "ToolExecutionError",
      code: "execution-failed",
    });
  });

  it("rejects duplicate tool names", () => {
    const registry = new ToolRegistry();
    registry.register(definition());

    expect(() => registry.register(definition())).toThrow(DuplicateToolError);
  });
});

describe("S03 example tools", () => {
  it("calculates arithmetic without evaluating model-generated JavaScript", async () => {
    const registry = new ToolRegistry();
    registry.register(calculatorTool);

    await expect(
      registry.execute("calculator", '{"expression":"(2 + 3) * 4"}', context),
    ).resolves.toEqual({ content: "20", isError: false });
    await expect(
      registry.execute("calculator", '{"expression":"process.exit()"}', context),
    ).resolves.toMatchObject({ isError: true });
  });

  it("returns deterministic weather data", async () => {
    const registry = new ToolRegistry();
    registry.register(weatherTool);

    await expect(
      registry.execute("weather", '{"city":"北京"}', context),
    ).resolves.toEqual({
      content: '{"city":"北京","condition":"晴","temperatureC":26}',
      isError: false,
    });
  });
});

class ScriptedProvider implements ModelProvider {
  public readonly requests: ModelRequest[] = [];

  public constructor(private readonly responses: StreamEvent[][]) {}

  public async *stream(request: ModelRequest): AsyncIterable<StreamEvent> {
    this.requests.push(structuredClone(request));
    const response =
      this.responses[Math.min(this.requests.length - 1, this.responses.length - 1)];
    if (response) {
      yield* response;
    }
  }
}

describe("S03 tool loop", () => {
  it("dispatches tool calls, preserves ids, and continues to the final text", async () => {
    const provider = new ScriptedProvider([
      [
        {
          type: "tool-call",
          id: "call-stable-42",
          name: "calculator",
          arguments: '{"expression":"2 + 2"}',
        },
        { type: "done", reason: "tool_calls" },
      ],
      [
        { type: "text-delta", text: "答案是 4" },
        { type: "done", reason: "stop" },
      ],
    ]);

    const result = await runToolAgentLoop(
      provider,
      [{ role: "user", content: "算一下" }],
      { requestId: "request-1" },
    );

    expect(result.stopReason).toBe("stop");
    expect(result.messages).toEqual([
      { role: "user", content: "算一下" },
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call-stable-42",
            name: "calculator",
            arguments: '{"expression":"2 + 2"}',
          },
        ],
      },
      { role: "tool", toolCallId: "call-stable-42", content: "4" },
      { role: "assistant", content: "答案是 4" },
    ]);
    expect(provider.requests[0]?.tools).toEqual(createDefaultToolRegistry().schemas());
  });

  it("returns malformed arguments as an id-preserving tool error and continues", async () => {
    const provider = new ScriptedProvider([
      [
        {
          type: "tool-call",
          id: "call-invalid-7",
          name: "calculator",
          arguments: "{",
        },
        { type: "done", reason: "tool_calls" },
      ],
      [
        { type: "text-delta", text: "参数需要修正" },
        { type: "done", reason: "stop" },
      ],
    ]);

    const result = await runToolAgentLoop(
      provider,
      [{ role: "user", content: "算一下" }],
      { requestId: "request-1" },
    );

    expect(result.messages[2]).toEqual({
      role: "tool",
      toolCallId: "call-invalid-7",
      content: 'Invalid arguments for tool "calculator": malformed JSON',
    });
    expect(result.messages[3]).toEqual({ role: "assistant", content: "参数需要修正" });
    expect(result.stopReason).toBe("stop");
  });
});
