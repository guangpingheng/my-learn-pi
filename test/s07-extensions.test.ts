import { describe, expect, it } from "vitest";

import type { StreamEvent } from "../src/protocol/events.js";
import type { ModelProvider } from "../src/llm/provider.js";
import { runAgentLoop } from "../sessions/zh/s01-agent-loop/main.js";
import type {
  Extension,
  ExtensionEvent,
  ExtensionErrorEvent,
} from "../sessions/zh/s07-extensions/extension.js";
import { ExtensionHost } from "../sessions/zh/s07-extensions/extension-host.js";
import {
  createCommandExtension,
  createStructuredLogger,
  LocalCommandRegistry,
} from "../sessions/zh/s07-extensions/main.js";

describe("S07 extension host", () => {
  it("dispatches typed lifecycle payloads to each hook in registration order", async () => {
    const events: string[] = [];
    const seen: ExtensionEvent[] = [];
    const modelEvent: StreamEvent = { type: "text-delta", text: "你好" };
    const first: Extension = {
      name: "first",
      onSessionStart: (event) => {
        events.push("first:start");
        seen.push(event);
      },
      onBeforeModel: async (event) => {
        await Promise.resolve();
        events.push("first:before-model");
        seen.push(event);
      },
      onAfterModel: (event) => {
        events.push("first:after-model");
        seen.push(event);
      },
      onBeforeTool: (event) => {
        events.push("first:before-tool");
        seen.push(event);
      },
      onAfterTool: (event) => {
        events.push("first:after-tool");
        seen.push(event);
      },
      onSessionEnd: (event) => {
        events.push("first:end");
        seen.push(event);
      },
    };
    const second: Extension = {
      name: "second",
      onSessionStart: () => events.push("second:start"),
      onBeforeModel: () => events.push("second:before-model"),
      onAfterModel: () => events.push("second:after-model"),
      onBeforeTool: () => events.push("second:before-tool"),
      onAfterTool: () => events.push("second:after-tool"),
      onSessionEnd: () => events.push("second:end"),
    };
    const host = new ExtensionHost();
    host.register(first);
    host.register(second);

    await host.emit({ type: "session-start", sessionId: "session-1" });
    await host.emit({
      type: "before-model",
      messages: [{ role: "user", content: "你好" }],
    });
    await host.emit({ type: "after-model", event: modelEvent });
    await host.emit({
      type: "before-tool",
      toolCall: { type: "tool-call", id: "call-1", name: "clock", arguments: "{}" },
    });
    await host.emit({
      type: "after-tool",
      toolCall: { type: "tool-call", id: "call-1", name: "clock", arguments: "{}" },
      result: { type: "tool-result", id: "call-1", result: "12:00" },
    });
    await host.emit({ type: "session-end", reason: "stop" });

    expect(events).toEqual([
      "first:start",
      "second:start",
      "first:before-model",
      "second:before-model",
      "first:after-model",
      "second:after-model",
      "first:before-tool",
      "second:before-tool",
      "first:after-tool",
      "second:after-tool",
      "first:end",
      "second:end",
    ]);
    expect(seen).toEqual([
      { type: "session-start", sessionId: "session-1" },
      { type: "before-model", messages: [{ role: "user", content: "你好" }] },
      { type: "after-model", event: modelEvent },
      {
        type: "before-tool",
        toolCall: { type: "tool-call", id: "call-1", name: "clock", arguments: "{}" },
      },
      {
        type: "after-tool",
        toolCall: { type: "tool-call", id: "call-1", name: "clock", arguments: "{}" },
        result: { type: "tool-result", id: "call-1", result: "12:00" },
      },
      { type: "session-end", reason: "stop" },
    ]);
  });

  it("isolates a failed extension and reports a structured extension error", async () => {
    const errors: ExtensionErrorEvent[] = [];
    const events: string[] = [];
    const host = new ExtensionHost({ onError: (error) => errors.push(error) });
    host.register({
      name: "broken",
      onAfterModel: () => {
        events.push("broken");
        throw new Error("extension failed");
      },
    });
    host.register({
      name: "healthy",
      onAfterModel: (event) => {
        events.push(`healthy:${event.event.type}`);
      },
    });

    const primaryError = { type: "error", message: "model failed" } as const;
    await expect(
      host.emit({ type: "after-model", event: primaryError }),
    ).resolves.toBeUndefined();

    expect(events).toEqual(["broken", "healthy:error"]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      type: "extension-error",
      extension: "broken",
      hook: "onAfterModel",
      event: { type: "after-model", event: primaryError },
    });
    expect(errors[0]?.error).toBeInstanceOf(Error);
  });

  it("closes once, emits session-end, and rejects later registration or emission", async () => {
    const events: string[] = [];
    const host = new ExtensionHost();
    host.register({
      name: "lifecycle",
      onSessionEnd: (event) => events.push(event.reason),
    });

    await host.close("finished");
    await host.close("ignored");

    expect(events).toEqual(["finished"]);
    expect(() => host.register({})).toThrow("ExtensionHost is closed");
    await expect(
      host.emit({ type: "session-start", sessionId: "late" }),
    ).resolves.toBeUndefined();
  });

  it("registers a local command from an extension before the loop starts", async () => {
    const commands = new LocalCommandRegistry();
    const host = new ExtensionHost();
    host.register(createCommandExtension(commands, "/hello", () => "来自扩展"));

    await host.emit({ type: "session-start", sessionId: "session-2" });

    await expect(commands.run("/hello")).resolves.toBe("来自扩展");
  });

  it("writes structured lifecycle records without changing the event payload", async () => {
    const lines: string[] = [];
    const host = new ExtensionHost();
    host.register(createStructuredLogger((line) => lines.push(line)));

    await host.emit({ type: "session-start", sessionId: "session-3" });
    await host.emit({ type: "after-model", event: { type: "done", reason: "stop" } });

    expect(lines.map((line) => JSON.parse(line))).toEqual([
      { level: "info", event: "session-start", sessionId: "session-3" },
      { level: "info", event: "after-model", streamEvent: "done" },
    ]);
  });

  it("serializes extension Error values with name, message, and stack", () => {
    const lines: string[] = [];
    const logger = createStructuredLogger((line) => lines.push(line));
    const error = new Error("extension exploded");

    logger.onError({
      type: "extension-error",
      extension: "broken",
      hook: "onAfterModel",
      event: { type: "after-model", event: { type: "done", reason: "stop" } },
      error,
    });

    const record = JSON.parse(lines[0] ?? "null") as {
      error?: { name?: string; message?: string; stack?: string };
    };
    expect(record).toMatchObject({
      error: {
        name: "Error",
        message: "extension exploded",
      },
    });
    expect(record.error?.stack).toContain("Error: extension exploded");
  });

  it("does not hide a primary provider error when an extension hook also fails", async () => {
    const extensionErrors: ExtensionErrorEvent[] = [];
    const host = new ExtensionHost({
      onError: (event) => extensionErrors.push(event),
    });
    host.register({
      name: "broken",
      onAfterModel: () => {
        throw new Error("extension exploded");
      },
    });

    const provider: ModelProvider = {
      async *stream(): AsyncIterable<StreamEvent> {
        yield { type: "text-delta", text: "partial" };
        throw new Error("provider exploded");
      },
    };

    await expect(runAgentLoopWithHost(provider, host)).rejects.toThrow(
      "provider exploded",
    );
    expect(extensionErrors).toHaveLength(1);
    expect(extensionErrors[0]?.error).toMatchObject({
      message: "extension exploded",
    });
  });
});

async function runAgentLoopWithHost(
  provider: ModelProvider,
  host: ExtensionHost,
): Promise<void> {
  await runAgentLoop(provider, [{ role: "user", content: "继续" }], {
    onEvent: (event) => host.emit({ type: "after-model", event }),
  });
}
