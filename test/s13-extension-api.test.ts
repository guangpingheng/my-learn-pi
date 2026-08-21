import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ModelProvider } from "../src/llm/provider.js";
import type { StreamEvent } from "../src/protocol/events.js";
import {
  ExtensionHost,
  ExtensionHostCancelledError,
  ExtensionHostBlockedError,
  type ExtensionDefinition,
} from "../src/pi-runtime/resources/extension-host.js";
import type {
  ExtensionCustomEntry,
  ExtensionTool,
} from "../src/pi-runtime/resources/extension-api.js";
import { createApp } from "../projects/my-pi/src/app.js";
import { resolveConfig } from "../projects/my-pi/src/config/config.js";

function tool<Input = Record<string, unknown>, Result = unknown>(
  name: string,
  execute: ExtensionTool<Input, Result>["execute"],
): ExtensionTool<Input, Result> {
  return {
    name,
    description: `${name} tool`,
    parameters: { type: "object" },
    execute,
  };
}

describe("Task 6 extension API", () => {
  it("registers deterministic hooks and folds transforms in registration order", async () => {
    const order: string[] = [];
    const host = new ExtensionHost();
    await host.load({
      name: "first",
      setup: (api) => {
        api.on<{ request: string; first?: boolean; second?: boolean }>(
          "before_provider_request",
          (payload) => {
            order.push("first");
            return { action: "transform", payload: { ...payload, first: true } };
          },
        );
      },
    });
    await host.load({
      name: "second",
      setup: (api) => {
        api.on<{ request: string; first?: boolean; second?: boolean }>(
          "before_provider_request",
          (payload) => {
            order.push("second");
            return {
              action: "transform",
              payload: { ...payload, second: payload.first },
            };
          },
        );
      },
    });

    await expect(
      host.dispatch("before_provider_request", { request: "original" }),
    ).resolves.toEqual({
      action: "continue",
      payload: { request: "original", first: true, second: true },
    });
    expect(order).toEqual(["first", "second"]);
  });

  it("supports blocking, replacement, cancellation, and isolated extension errors", async () => {
    const errors: unknown[] = [];
    const seen: string[] = [];
    const host = new ExtensionHost({ onError: (error) => errors.push(error) });
    await host.load({
      name: "broken",
      setup: (api) => {
        api.on("after_provider_response", () => {
          seen.push("broken");
          throw new Error("broken hook");
        });
      },
    });
    await host.load({
      name: "healthy",
      setup: (api) => {
        api.on("after_provider_response", () => {
          seen.push("healthy");
          return { action: "replace", result: { answer: "extension result" } };
        });
      },
    });

    await expect(
      host.dispatch("after_provider_response", { answer: "agent result" }),
    ).resolves.toEqual({ action: "replace", result: { answer: "extension result" } });
    expect(seen).toEqual(["broken", "healthy"]);
    expect(errors).toHaveLength(1);

    await host.load({
      name: "blocker",
      setup: (api) => {
        api.on("before_agent_start", () => ({ action: "block", reason: "policy" }));
      },
    });
    await expect(host.dispatch("before_agent_start", {})).resolves.toEqual({
      action: "block",
      reason: "policy",
    });

    await host.load({
      name: "canceller",
      setup: (api) => {
        api.on("input", () => ({ action: "cancel", reason: "user" }));
      },
    });
    await expect(host.dispatch("input", "hello")).resolves.toEqual({
      action: "cancel",
      reason: "user",
    });
  });

  it("lets a hook abort its current dispatch through the context boundary", async () => {
    const host = new ExtensionHost();
    await host.load({
      name: "aborter",
      setup: (api) => {
        api.on("input", (_payload, context) => {
          context.abort("stop now");
          return { action: "continue" };
        });
      },
    });

    await expect(host.dispatch("input", "hello")).resolves.toEqual({
      action: "cancel",
      reason: "aborted",
    });
  });

  it("rejects duplicate tool, command, shortcut, flag, and provider registrations", async () => {
    const host = new ExtensionHost();
    await host.load({
      name: "first",
      setup: (api) => {
        api.registerTool(tool("lookup", async () => "one"));
        api.registerCommand("inspect", async () => "one");
        api.registerShortcut("ctrl-i", "inspect");
        api.registerFlag("--inspect", { type: "boolean" });
        api.registerProvider("fake", { name: "fake" });
      },
    });
    await expect(
      host.load({
        name: "second",
        setup: (api) => {
          api.registerTool(tool("lookup", async () => "two"));
        },
      }),
    ).rejects.toThrow("Duplicate extension tool: lookup");
    expect(() => host.registerCommand("inspect", async () => "two")).toThrow(
      "Duplicate extension command: inspect",
    );
    expect(host.tools()).toHaveLength(1);
    expect(host.commands()).toEqual(["inspect"]);
    expect(host.shortcuts()).toEqual(["ctrl-i"]);
    expect(host.flags()).toEqual(["--inspect"]);
    expect(host.providers()).toEqual(["fake"]);
  });

  it("executes tools behind a host boundary and dispatches the tool lifecycle", async () => {
    const events: string[] = [];
    const host = new ExtensionHost();
    await host.load({
      name: "tool-extension",
      setup: (api) => {
        api.on<{ name: string }>("tool_execution_start", (payload) => {
          events.push(`start:${payload.name}`);
          return { action: "continue" };
        });
        api.on<{ name: string; input: { value: number } }>("tool_call", (payload) => ({
          action: "transform",
          payload: { ...payload, input: { value: payload.input.value + 1 } },
        }));
        api.registerTool(
          tool<{ value: number }>("increment", async (input, context) => {
            events.push(`execute:${input.value}:${context.sessionId}`);
            return { value: input.value + 1 };
          }),
        );
        api.on<{ result: { value: number } }>("tool_result", (payload) => {
          events.push("result");
          return { action: "replace", result: { value: payload.result.value * 10 } };
        });
        api.on("tool_execution_end", () => {
          events.push("end");
          return { action: "continue" };
        });
      },
    });

    await expect(
      host.executeTool("increment", { value: 1 }, { sessionId: "session-1" }),
    ).resolves.toEqual({ value: 30 });
    expect(events).toEqual(["start:increment", "execute:2:session-1", "result", "end"]);
  });

  it("blocks and cancels tool execution before invoking the extension tool", async () => {
    let invoked = 0;
    const host = new ExtensionHost();
    await host.load({
      name: "guard",
      setup: (api) => {
        api.registerTool(
          tool("blocked", async () => {
            invoked += 1;
            return "unexpected";
          }),
        );
        api.on("tool_call", () => ({ action: "block", reason: "denied" }));
      },
    });
    await expect(host.executeTool("blocked", {}, {})).rejects.toBeInstanceOf(
      ExtensionHostBlockedError,
    );
    expect(invoked).toBe(0);

    const cancelled = new ExtensionHost();
    await cancelled.load({
      name: "cancel",
      setup: (api) => {
        api.registerTool(tool("cancelled", async () => "unexpected"));
        api.on("tool_execution_start", () => ({ action: "cancel", reason: "abort" }));
      },
    });
    await expect(cancelled.executeTool("cancelled", {}, {})).rejects.toBeInstanceOf(
      ExtensionHostCancelledError,
    );
  });

  it("registers commands and events, handles custom UI, and persists custom entries", async () => {
    const entries: ExtensionCustomEntry[] = [];
    const notifications: string[] = [];
    const host = new ExtensionHost({
      persistEntry: async (entry) => entries.push(entry),
      ui: {
        notify: async (message) => {
          notifications.push(message);
        },
        custom: async (request) => ({ accepted: request.id === "confirm-change" }),
      },
    });
    let started = 0;
    await host.load({
      name: "interactive",
      setup: (api) => {
        api.on("session_start", async (_payload, context) => {
          started += 1;
          await context.ui.notify("started");
          const answer = await context.ui.custom<{ accepted: boolean }>({
            id: "confirm-change",
            title: "Confirm",
          });
          await context.appendEntry({ type: "custom", key: "answer", value: answer });
        });
        api.registerCommand("hello", async (args) => `hello ${args}`);
      },
    });

    await host.dispatch("session_start", { sessionId: "session-1" });
    await expect(host.executeCommand("hello", "world")).resolves.toBe("hello world");
    expect(started).toBe(1);
    expect(notifications).toEqual(["started"]);
    expect(entries).toEqual([
      { type: "custom", key: "answer", value: { accepted: true } },
    ]);
  });

  it("uses an explicit no-UI fallback and cleans all registrations on reload and close", async () => {
    const calls: string[] = [];
    const requests: string[] = [];
    const host = new ExtensionHost({
      uiRequestSink: async (request) => {
        requests.push(request.id);
      },
    });
    const extension: ExtensionDefinition = {
      name: "tracked",
      setup: (api) => {
        const remove = api.on("input", () => {
          calls.push("input");
        });
        api.addCleanup(() => {
          calls.push("cleanup");
          remove();
        });
      },
    };
    await host.load(extension);
    await host.dispatch("input", "value");
    expect(calls).toEqual(["input"]);
    await expect(
      host.ui().custom({ id: "missing", title: "Missing" }),
    ).resolves.toBeUndefined();
    expect(requests).toEqual(["missing"]);

    await host.reload([extension]);
    await host.dispatch("input", "reloaded");
    expect(calls).toEqual(["input", "cleanup", "input"]);

    await host.close("finished");
    await host.close("ignored");
    expect(() => host.registerCommand("late", async () => undefined)).toThrow(
      "ExtensionHost is closed",
    );
  });

  it("keeps the legacy application lifecycle boundary available", async () => {
    const events: string[] = [];
    const host = new ExtensionHost();
    await host.load({
      name: "legacy",
      setup: (api) => {
        api.on("session_start", () => {
          events.push("start");
        });
        api.on("session_shutdown", () => {
          events.push("shutdown");
        });
      },
    });
    await host.emit({ type: "session-start", sessionId: "legacy-session" });
    await host.close("done");
    expect(events).toEqual(["start", "shutdown"]);
  });

  it("composes trusted extension tools into the application tool registry", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "my-pi-extension-workspace-"));
    const sessions = await mkdtemp(join(tmpdir(), "my-pi-extension-sessions-"));
    const responses: StreamEvent[][] = [
      [
        {
          type: "tool-call",
          id: "extension-1",
          name: "extension_echo",
          arguments: JSON.stringify({ value: "from extension" }),
        },
        { type: "done", reason: "tool_calls" },
      ],
      [
        { type: "text-delta", text: "finished" },
        { type: "done", reason: "stop" },
      ],
    ];
    let request = 0;
    const provider: ModelProvider = {
      async *stream(): AsyncIterable<StreamEvent> {
        yield* responses[request++] ?? [];
      },
    };
    const app = createApp({
      config: resolveConfig(
        ["--workspace", workspace, "--session-root", sessions],
        {},
        {},
      ),
      provider,
      extensions: [
        {
          name: "echo-extension",
          setup: (api) => {
            api.registerTool({
              name: "extension_echo",
              description: "echo extension input",
              parameters: { type: "object" },
              execute: async (input) => ({
                content: String(input.value),
                isError: false,
              }),
            });
          },
        },
      ],
    });

    const events: StreamEvent[] = [];
    try {
      for await (const event of app.run("use the extension", {
        sessionId: "extension-app",
      })) {
        events.push(event);
      }
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "tool-result",
          id: "extension-1",
          result: "from extension",
        }),
      );
      expect(events.at(-1)).toEqual({ type: "done", reason: "completed" });
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  });
});
