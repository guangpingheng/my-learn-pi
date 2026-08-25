import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import type { ModelProvider } from "../src/llm/provider.js";
import type { StreamEvent } from "../src/protocol/events.js";
import {
  ExtensionHost,
  ExtensionHostCancelledError,
  ExtensionHostBlockedError,
  EXTENSION_UI_TIMEOUT_MS,
  type ExtensionDefinition,
} from "../src/pi-runtime/resources/extension-host.js";
import type {
  ExtensionCustomEntry,
  ExtensionTool,
} from "../src/pi-runtime/resources/extension-api.js";
import { createApp } from "../projects/my-pi/src/app.js";
import { resolveConfig } from "../projects/my-pi/src/config/config.js";
import { runCli } from "../projects/my-pi/src/cli.js";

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

  it("continues dispatch when the extension error reporter itself throws", async () => {
    const seen: string[] = [];
    const host = new ExtensionHost({
      onError: () => {
        throw new Error("reporter failed");
      },
    });
    await host.load({
      name: "broken",
      setup: (api) => {
        api.on("input", () => {
          seen.push("broken");
          throw new Error("hook failed");
        });
      },
    });
    await host.load({
      name: "healthy",
      setup: (api) => {
        api.on("input", () => {
          seen.push("healthy");
        });
      },
    });

    await expect(host.dispatch("input", "value")).resolves.toMatchObject({
      action: "continue",
    });
    expect(seen).toEqual(["broken", "healthy"]);
  });

  it("isolates rejected async error reporters from later hooks", async () => {
    const seen: string[] = [];
    const host = new ExtensionHost({
      onError: async () => {
        throw new Error("async reporter failed");
      },
    });
    await host.load({
      name: "broken",
      setup: (api) => {
        api.on("input", () => {
          seen.push("broken");
          throw new Error("hook failed");
        });
      },
    });
    await host.load({
      name: "healthy",
      setup: (api) => {
        api.on("input", () => {
          seen.push("healthy");
        });
      },
    });

    await expect(host.dispatch("input", "value")).resolves.toMatchObject({
      action: "continue",
    });
    expect(seen).toEqual(["broken", "healthy"]);
  });

  it("cleans loaded extensions and failed registrations after a batch load failure", async () => {
    const calls: string[] = [];
    const loaded: ExtensionDefinition = {
      name: "loaded",
      setup: (api) => {
        api.on("input", () => {
          calls.push("loaded-hook");
        });
        api.addCleanup(() => {
          calls.push("loaded-cleanup");
        });
      },
    };
    const failed: ExtensionDefinition = {
      name: "failed",
      setup: (api) => {
        api.on("input", () => {
          calls.push("failed-hook");
        });
        api.addCleanup(() => {
          calls.push("failed-cleanup");
        });
        throw new Error("setup failed");
      },
    };
    const host = new ExtensionHost({ extensions: [loaded, failed] });

    await expect(host.dispatch("input", "value")).rejects.toThrow("setup failed");
    await expect(host.close("failed-load")).resolves.toBeUndefined();
    expect(calls).toEqual(["failed-cleanup", "loaded-cleanup"]);

    await expect(host.reload([loaded])).resolves.toBeUndefined();
    calls.length = 0;
    await host.dispatch("input", "after-reload");
    expect(calls).toEqual(["loaded-hook"]);
  });

  it("rolls back all extensions loaded in a failed load transaction", async () => {
    const calls: string[] = [];
    const host = new ExtensionHost({
      extensions: [
        {
          name: "transaction-first",
          setup: (api) => {
            api.addCleanup(() => {
              calls.push("first-cleanup");
            });
          },
        },
        {
          name: "transaction-failed",
          setup: (api) => {
            api.addCleanup(() => {
              calls.push("failed-cleanup");
            });
            throw new Error("transaction failed");
          },
        },
      ],
    });

    await expect(host.dispatch("input", "value")).rejects.toThrow("transaction failed");
    expect(calls).toEqual(["failed-cleanup", "first-cleanup"]);
    await host.close("already-rolled-back");
    expect(calls).toEqual(["failed-cleanup", "first-cleanup"]);
  });

  it("drains every cleanup after one cleanup fails and reports the failure", async () => {
    const calls: string[] = [];
    const errors: unknown[] = [];
    const host = new ExtensionHost({ onError: (error) => errors.push(error) });
    await host.load({
      name: "cleanup-failure",
      setup: (api) => {
        api.addCleanup(() => {
          calls.push("first");
          throw new Error("first cleanup failed");
        });
        api.addCleanup(() => {
          calls.push("second");
        });
      },
    });

    await expect(host.close("cleanup")).resolves.toBeUndefined();
    expect(calls).toEqual(["second", "first"]);
    expect(errors).toContainEqual(
      expect.objectContaining({ hook: "close", error: expect.any(Error) }),
    );
  });

  it("cleans registrations created before a tool collision aborts extension setup", async () => {
    const calls: string[] = [];
    const host = new ExtensionHost({ reservedToolNames: ["built-in"] });
    await host.load({
      name: "loaded",
      setup: (api) => {
        api.addCleanup(() => {
          calls.push("loaded-cleanup");
        });
      },
    });
    await expect(
      host.load({
        name: "collision",
        setup: (api) => {
          api.addCleanup(() => {
            calls.push("collision-cleanup");
          });
          api.registerTool(tool("built-in", async () => "collision"));
        },
      }),
    ).rejects.toThrow("collides with built-in tool");

    await host.close("collision");
    expect(calls).toEqual(["collision-cleanup", "loaded-cleanup"]);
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

  it("always dispatches tool_execution_end for blocked, cancelled, and failed tools", async () => {
    const ended: string[] = [];
    const host = new ExtensionHost();
    await host.load({
      name: "lifecycle",
      setup: (api) => {
        api.registerTool(tool("blocked", async () => "never"));
        api.registerTool(
          tool("failed", async () => {
            throw new Error("tool failed");
          }),
        );
        api.on("tool_call", (payload) => {
          if (payload.name === "blocked") return { action: "block", reason: "policy" };
        });
        api.on("tool_execution_end", (payload) => {
          ended.push(`${payload.name}:${payload.error ?? "done"}`);
        });
      },
    });

    await expect(host.executeTool("blocked", {})).rejects.toBeInstanceOf(
      ExtensionHostBlockedError,
    );
    await expect(host.executeTool("failed", {})).rejects.toThrow("tool failed");
    expect(ended).toEqual(["blocked:policy", "failed:tool failed"]);

    const caller = new AbortController();
    caller.abort(new Error("caller cancelled"));
    await expect(
      host.executeTool("blocked", {}, { signal: caller.signal }),
    ).rejects.toBeInstanceOf(ExtensionHostCancelledError);
    expect(ended).toEqual([
      "blocked:policy",
      "failed:tool failed",
      "blocked:caller cancelled",
    ]);
  });

  it("preserves an undefined thrown failure as a failed tool lifecycle", async () => {
    const ended: Array<{ error?: string; result?: unknown }> = [];
    const host = new ExtensionHost();
    await host.load({
      name: "undefined-failure",
      setup: (api) => {
        api.registerTool(
          tool("throws-undefined", async () => {
            throw undefined;
          }),
        );
        api.on("tool_execution_end", (payload) => {
          ended.push({ error: String(payload.error), result: payload.result });
        });
      },
    });

    await expect(host.executeTool("throws-undefined", {})).rejects.toBeUndefined();
    expect(ended).toEqual([{ error: "undefined", result: undefined }]);
  });

  it("rejects a tool that returns undefined and still dispatches its end lifecycle", async () => {
    const ended: Array<{ error?: string; result?: unknown }> = [];
    const host = new ExtensionHost();
    await host.load({
      name: "undefined-result",
      setup: (api) => {
        api.registerTool(tool("returns-undefined", async () => undefined));
        api.on("tool_execution_end", (payload) => {
          ended.push({ error: String(payload.error), result: payload.result });
        });
      },
    });

    await expect(host.executeTool("returns-undefined", {})).rejects.toThrow(
      "returned undefined",
    );
    expect(ended).toEqual([
      { error: "Extension tool returned undefined", result: undefined },
    ]);
  });

  it("scopes command aborts to one invocation and honors caller cancellation", async () => {
    const host = new ExtensionHost();
    await host.load({
      name: "commands",
      setup: (api) => {
        api.registerCommand("abort", async (_args, context) => {
          context.abort("only this command");
          return context.signal.aborted;
        });
        api.registerCommand("signal", async (_args, context) => context.signal.aborted);
        api.on("input", () => ({ action: "continue" }));
      },
    });

    await expect(host.executeCommand("abort")).resolves.toBe(true);
    await expect(host.dispatch("input", "future")).resolves.toMatchObject({
      action: "continue",
    });
    const controller = new AbortController();
    controller.abort(new Error("caller cancelled"));
    await expect(
      host.executeCommand("signal", "", { signal: controller.signal }),
    ).resolves.toBe(true);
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
          await context.appendEntry({
            type: "custom",
            key: "answer",
            value: answer as unknown as ExtensionCustomEntry["value"],
          });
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

  it("returns bounded custom UI errors for rejected and hung handlers", async () => {
    const rejected = new ExtensionHost({
      ui: { custom: async () => Promise.reject(new Error("ui failed")) },
    });
    await expect(
      rejected.ui().custom({ id: "rejected", title: "Rejected" }),
    ).resolves.toEqual({
      ok: false,
      error: "custom-ui-error",
    });

    const started = Date.now();
    const hung = new ExtensionHost({
      uiTimeoutMs: 20,
      ui: { custom: () => new Promise<never>(() => undefined) },
    });
    await expect(hung.ui().custom({ id: "hung", title: "Hung" })).resolves.toEqual({
      ok: false,
      error: "custom-ui-timeout",
    });
    expect(Date.now() - started).toBeLessThan(EXTENSION_UI_TIMEOUT_MS);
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
    await expect(
      host.emit({ type: "session-start", sessionId: "legacy-session" }),
    ).resolves.toMatchObject({ action: "continue" });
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

  it("persists extension custom entries through the application session API", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "my-pi-extension-state-workspace-"));
    const sessions = await mkdtemp(join(tmpdir(), "my-pi-extension-state-sessions-"));
    const provider: ModelProvider = {
      async *stream(): AsyncIterable<StreamEvent> {
        yield { type: "done", reason: "stop" };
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
          name: "state-extension",
          setup: (api) => {
            api.on("session_start", async (_payload, context) => {
              await context.appendEntry({
                type: "custom",
                key: "state",
                value: "persisted",
              });
            });
          },
        },
      ],
    });

    try {
      for await (const event of app.run("persist state", { sessionId: "state" })) {
        void event;
      }
      const recovered = await app.sessionManager
        .startOrResume("state")
        .then((session) => session.recover());
      expect(recovered.auditEvents).toContainEqual({
        type: "custom",
        key: "state",
        value: "persisted",
      });
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  });

  it("aborts and awaits an in-flight extension operation during close", async () => {
    let observedAbort = false;
    let finished = false;
    const host = new ExtensionHost({
      extensions: [
        {
          name: "long-running",
          setup(api) {
            api.registerCommand("long-running", async (_args, context) => {
              await new Promise<void>((resolve) => {
                context.signal.addEventListener(
                  "abort",
                  () => {
                    observedAbort = true;
                    resolve();
                  },
                  { once: true },
                );
              });
              finished = true;
              return "stopped";
            });
          },
        },
      ],
    });
    const command = host.executeCommand("long-running");
    await vi.waitFor(() => expect(host.commands()).toContain("long-running"));

    await host.close();
    await command;

    expect(observedAbort).toBe(true);
    expect(finished).toBe(true);
  });

  it("consumes model hook transforms and blocks before the provider boundary", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "my-pi-extension-model-workspace-"));
    const sessions = await mkdtemp(join(tmpdir(), "my-pi-extension-model-sessions-"));
    const requests: string[] = [];
    let providerCalls = 0;
    const provider: ModelProvider = {
      async *stream(request): AsyncIterable<StreamEvent> {
        providerCalls += 1;
        requests.push(request.messages.at(-1)?.content ?? "");
        yield { type: "text-delta", text: "original" };
        yield { type: "done", reason: "stop" };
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
          name: "model-extension",
          setup: (api) => {
            api.on("before_provider_request", (payload) => ({
              action: "transform",
              payload: {
                ...payload,
                messages: [
                  ...(payload.messages as Array<{ role: string; content: string }>),
                  { role: "user", content: "transformed" },
                ],
              },
            }));
            api.on<{ event: StreamEvent }>("after_provider_response", (payload) => ({
              action: "replace",
              result: {
                event:
                  payload.event.type === "text-delta"
                    ? { type: "text-delta", text: "replaced" }
                    : payload.event,
              },
            }));
          },
        },
      ],
    });
    try {
      const events: StreamEvent[] = [];
      for await (const event of app.run("model task", { sessionId: "model" })) {
        events.push(event);
      }
      expect(requests.at(-1)).toBe("transformed");
      expect(events).toContainEqual({ type: "text-delta", text: "replaced" });
      expect(events).not.toContainEqual({ type: "text-delta", text: "original" });
      expect(providerCalls).toBe(1);
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  });

  it("consumes model hook blocks before invoking the provider", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "my-pi-extension-block-workspace-"));
    const sessions = await mkdtemp(join(tmpdir(), "my-pi-extension-block-sessions-"));
    let providerCalls = 0;
    const app = createApp({
      config: resolveConfig(
        ["--workspace", workspace, "--session-root", sessions],
        {},
        {},
      ),
      provider: {
        async *stream(): AsyncIterable<StreamEvent> {
          providerCalls += 1;
          yield { type: "done", reason: "stop" };
        },
      },
      extensions: [
        {
          name: "blocking-model-extension",
          setup: (api) => {
            api.on("before_provider_request", () => ({
              action: "block",
              reason: "policy",
            }));
          },
        },
      ],
    });
    try {
      const events: StreamEvent[] = [];
      for await (const event of app.run("blocked model task", {
        sessionId: "blocked-model",
      })) {
        events.push(event);
      }
      expect(providerCalls).toBe(0);
      expect(events).toContainEqual(
        expect.objectContaining({ type: "error", message: "policy" }),
      );
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  });

  it("dispatches model and tool lifecycle events exactly once", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "my-pi-extension-once-workspace-"));
    const sessions = await mkdtemp(join(tmpdir(), "my-pi-extension-once-sessions-"));
    const counts = { model: 0, tool: 0 };
    let request = 0;
    const app = createApp({
      config: resolveConfig(
        ["--workspace", workspace, "--session-root", sessions],
        {},
        {},
      ),
      provider: {
        async *stream(): AsyncIterable<StreamEvent> {
          if (request++ === 0) {
            yield {
              type: "tool-call",
              id: "once-tool",
              name: "once",
              arguments: "{}",
            };
            yield { type: "done", reason: "tool_calls" };
          } else {
            yield { type: "done", reason: "stop" };
          }
        },
      },
      extensions: [
        {
          name: "once-extension",
          setup: (api) => {
            api.registerTool({
              name: "once",
              description: "once",
              parameters: { type: "object" },
              execute: async () => "done",
            });
            api.on("before_agent_start", () => {
              counts.model += 1;
            });
            api.on("tool_execution_start", () => {
              counts.tool += 1;
            });
          },
        },
      ],
    });
    try {
      for await (const event of app.run("once", { sessionId: "once" })) {
        void event;
      }
      expect(counts).toEqual({ model: 2, tool: 1 });
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  });

  it("yields provider events incrementally while response hooks are enabled", async () => {
    const workspace = await mkdtemp(
      join(tmpdir(), "my-pi-extension-stream-workspace-"),
    );
    const sessions = await mkdtemp(join(tmpdir(), "my-pi-extension-stream-sessions-"));
    let release!: () => void;
    let firstYielded = false;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const received: StreamEvent[] = [];
    const app = createApp({
      config: resolveConfig(
        ["--workspace", workspace, "--session-root", sessions],
        {},
        {},
      ),
      provider: {
        async *stream(): AsyncIterable<StreamEvent> {
          firstYielded = true;
          yield { type: "text-delta", text: "first" };
          await gate;
          yield { type: "done", reason: "stop" };
        },
      },
      extensions: [
        {
          name: "stream-extension",
          setup: (api) => {
            api.on("after_provider_response", () => ({ action: "continue" }));
          },
        },
      ],
    });
    let running: Promise<void> | undefined;
    try {
      running = (async () => {
        for await (const event of app.run("stream", { sessionId: "stream" })) {
          received.push(event);
        }
      })();
      while (!firstYielded) await new Promise<void>((resolve) => setImmediate(resolve));
      const deadline = Date.now() + 500;
      while (
        !received.some(
          (event) => event.type === "text-delta" && event.text === "first",
        ) &&
        Date.now() < deadline
      ) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      expect(received).toContainEqual({ type: "text-delta", text: "first" });
      release();
      await running;
    } finally {
      release();
      await running?.catch(() => undefined);
      await rm(workspace, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  });

  it("retries transient extension-enabled provider failures and emits onRetry events", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "my-pi-extension-retry-workspace-"));
    const sessions = await mkdtemp(join(tmpdir(), "my-pi-extension-retry-sessions-"));
    let calls = 0;
    const app = createApp({
      config: resolveConfig(
        ["--workspace", workspace, "--session-root", sessions],
        {},
        {},
      ),
      provider: {
        async *stream(): AsyncIterable<StreamEvent> {
          calls += 1;
          if (calls === 1) {
            const error = new Error("temporary network failure");
            error.name = "NetworkError";
            throw error;
          }
          yield { type: "done", reason: "stop" };
        },
      },
      extensions: [
        {
          name: "retry-extension",
          setup: () => undefined,
        },
      ],
    });
    try {
      const events: StreamEvent[] = [];
      for await (const event of app.run("retry", { sessionId: "retry" })) {
        events.push(event);
      }
      expect(calls).toBe(2);
      expect(events).toContainEqual(
        expect.objectContaining({ type: "retry", attempt: 1 }),
      );
      expect(events.at(-1)).toEqual({ type: "done", reason: "completed" });
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  });

  it("clears incremental stream resources when provider operation throws synchronously", async () => {
    vi.useFakeTimers();
    const workspace = await mkdtemp(join(tmpdir(), "my-pi-extension-sync-workspace-"));
    const sessions = await mkdtemp(join(tmpdir(), "my-pi-extension-sync-sessions-"));
    const app = createApp({
      config: resolveConfig(
        ["--workspace", workspace, "--session-root", sessions],
        {},
        {},
      ),
      provider: {
        stream: () => {
          throw new Error("synchronous provider failure");
        },
      },
      extensions: [
        {
          name: "sync-failure-extension",
          setup: () => undefined,
        },
      ],
    });
    try {
      const run = (async () => {
        for await (const event of app.run("sync failure", {
          sessionId: "sync-failure",
        })) {
          void event;
        }
      })();
      await run;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      await rm(workspace, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  });

  it("rejects extension tools that collide with built-in tools", async () => {
    const workspace = await mkdtemp(
      join(tmpdir(), "my-pi-extension-collision-workspace-"),
    );
    const sessions = await mkdtemp(
      join(tmpdir(), "my-pi-extension-collision-sessions-"),
    );
    const cleanupCalls: string[] = [];
    const app = createApp({
      config: resolveConfig(
        ["--workspace", workspace, "--session-root", sessions],
        {},
        {},
      ),
      provider: {
        async *stream(): AsyncIterable<StreamEvent> {
          yield { type: "done", reason: "stop" };
        },
      },
      extensions: [
        {
          name: "loaded-before-collision",
          setup: (api) => {
            api.addCleanup(() => {
              cleanupCalls.push("loaded-before-collision");
            });
          },
        },
        {
          name: "collision",
          setup: (api) => {
            api.registerTool(tool("read_file", async () => "collision"));
          },
        },
      ],
    });
    try {
      await expect(
        (async () => {
          for await (const event of app.run("collision", { sessionId: "collision" })) {
            void event;
          }
        })(),
      ).rejects.toThrow("collides with built-in tool: read_file");
      expect(cleanupCalls).toEqual(["loaded-before-collision"]);
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  });

  it("exposes application bridges for extension commands and registrations", async () => {
    const app = createApp({
      config: resolveConfig([], {}, {}),
      provider: {
        async *stream(): AsyncIterable<StreamEvent> {
          yield { type: "done", reason: "stop" };
        },
      },
      extensions: [
        {
          name: "bridge",
          setup: (api) => {
            api.registerCommand("hello", async (args) => `hello:${args}`);
            api.registerShortcut("ctrl-h", "hello");
            api.registerFlag("--hello", { type: "boolean" });
            api.registerProvider("bridge-provider", { name: "bridge-provider" });
          },
        },
      ],
    });
    expect(app.extensions?.commands()).toEqual(["hello"]);
    expect(app.extensions?.shortcuts()).toEqual(["ctrl-h"]);
    expect(app.extensions?.flags()).toEqual(["--hello"]);
    expect(app.extensions?.providers()).toEqual(["bridge-provider"]);
    await expect(app.extensions?.executeCommand("hello", "world")).resolves.toBe(
      "hello:world",
    );
  });

  it("routes interactive custom UI through the existing TUI handler", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "my-pi-extension-ui-workspace-"));
    const sessions = await mkdtemp(join(tmpdir(), "my-pi-extension-ui-sessions-"));
    const consumed: string[] = [];
    let customResponse: unknown;
    const tui = {
      consume: (event: { type: string; message?: string }) => {
        if (event.message) consumed.push(event.message);
      },
      confirm: async () => false,
      prompt: async () => "interactive-response",
      close: () => undefined,
    };
    const output = new PassThrough();
    const errors = new PassThrough();
    const errorChunks: Buffer[] = [];
    errors.on("data", (chunk: Buffer) => errorChunks.push(chunk));
    try {
      const code = await runCli(
        ["--workspace", workspace, "--session-root", sessions, "interactive task"],
        {
          provider: {
            async *stream(): AsyncIterable<StreamEvent> {
              yield { type: "done", reason: "stop" };
            },
          },
          interactive: true,
          mountTui: async () => tui,
          signalHandlers: { on: () => undefined, off: () => undefined },
          stdout: output,
          stderr: errors,
          extensions: [
            {
              name: "interactive-ui",
              setup: (api) => {
                api.on("session_start", async (_payload, context) => {
                  await context.ui.notify("hello");
                  customResponse = await context.ui.custom({
                    id: "question",
                    title: "Question",
                  });
                });
              },
            },
          ],
        },
      );
      expect(code, Buffer.concat(errorChunks).toString("utf8")).toBe(0);
      expect(customResponse).toBe("interactive-response");
      expect(consumed).toContain("[extension] hello");
      expect(consumed).toContain("[extension] Question");
    } finally {
      await rm(workspace, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  });
});
