import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ModelProvider, ModelRequest } from "../../../src/llm/provider.js";
import type { StreamEvent } from "../../../src/protocol/events.js";
import { createApp } from "../src/app.js";
import { resolveConfig } from "../src/config/config.js";
import { ResiliencePolicy } from "../src/resilience/policy.js";
import type {
  ApprovalPolicy,
  ExtensionHost,
  ToolExecutionContext,
  ToolExecutionResult,
  ToolRegistry,
} from "../src/agent/task-loop.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

class ScriptedProvider implements ModelProvider {
  public readonly requests: ModelRequest[] = [];

  public constructor(private readonly responses: StreamEvent[][]) {}

  public async *stream(request: ModelRequest): AsyncIterable<StreamEvent> {
    this.requests.push(structuredClone(request));
    yield* this.responses[this.requests.length - 1] ?? [];
  }
}

function response(...events: StreamEvent[]): StreamEvent[] {
  return events;
}

describe("my-pi configuration", () => {
  it("resolves command line over environment, project config, and defaults", () => {
    const config = resolveConfig(
      ["--workspace", "/cli/workspace", "--mode", "implement", "--max-turns", "7"],
      {
        MY_PI_WORKSPACE: "/env/workspace",
        MY_PI_MODE: "edit",
        MY_PI_MAX_TURNS: "9",
        OPENAI_MODEL: "env-model",
      },
      {
        workspaceRoot: "/project/workspace",
        runMode: "explain",
        model: "project-model",
        maxTurns: 11,
      },
    );

    expect(config).toMatchObject({
      workspaceRoot: "/cli/workspace",
      runMode: "implement",
      maxTurns: 7,
      model: "env-model",
      approvalMode: "safe",
      outputMode: "text",
    });
  });
});

describe("my-pi coding agent", () => {
  it("appends a resumed task to provider context and persisted session history", async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "my-pi-resume-task-"));
    const sessionRoot = await mkdtemp(join(tmpdir(), "my-pi-resume-task-sessions-"));
    roots.push(workspaceRoot, sessionRoot);
    const provider = new ScriptedProvider([
      response({ type: "done", reason: "stop" }),
      response({ type: "done", reason: "stop" }),
      response({ type: "done", reason: "stop" }),
    ]);
    const app = createApp({
      config: resolveConfig(
        ["--workspace", workspaceRoot, "--session-root", sessionRoot],
        {},
        {},
      ),
      provider,
    });

    for await (const event of app.agent.run("first task", {
      sessionId: "resume-task",
    })) {
      void event;
    }
    for await (const event of app.agent.run("second task", {
      sessionId: "resume-task",
      resume: true,
    })) {
      void event;
    }
    for await (const event of app.agent.run("", {
      sessionId: "resume-task",
      resume: true,
    })) {
      void event;
    }

    expect(provider.requests[0]?.messages.at(-1)).toEqual({
      role: "user",
      content: "first task",
    });
    expect(provider.requests[1]?.messages.at(-1)).toEqual({
      role: "user",
      content: "second task",
    });
    expect(provider.requests[2]?.messages.at(-1)).toEqual({
      role: "user",
      content: "second task",
    });

    const session = await app.sessionManager.startOrResume("resume-task");
    const recovered = await session.recover();
    expect(recovered.messages.filter((message) => message.role === "user")).toEqual([
      { role: "user", content: "first task" },
      { role: "user", content: "second task" },
    ]);
  });

  it("keeps approval and lifecycle composition injectable", async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "my-pi-injection-"));
    const sessionRoot = await mkdtemp(join(tmpdir(), "my-pi-injection-sessions-"));
    roots.push(workspaceRoot, sessionRoot);
    const provider = new ScriptedProvider([
      response(
        { type: "tool-call", id: "injected-1", name: "injected", arguments: "{}" },
        { type: "done", reason: "tool_calls" },
      ),
      response({ type: "text-delta", text: "ok" }, { type: "done", reason: "stop" }),
    ]);
    const approval: ApprovalPolicy = { approve: async () => true };
    const lifecycle: string[] = [];
    const extensionHost: ExtensionHost = {
      emit: async (event) => {
        lifecycle.push(event.type);
      },
      close: async (reason) => {
        lifecycle.push(`close:${reason}`);
      },
    };
    const sinkEvents: StreamEvent[] = [];
    let receivedApproval: ApprovalPolicy | undefined;
    const registry: ToolRegistry = {
      schemas: () => [],
      execute: async (_name, _arguments, context) => {
        receivedApproval = context.approval;
        return { content: "injected result", isError: false };
      },
    };

    const app = createApp({
      config: resolveConfig(
        ["--workspace", workspaceRoot, "--session-root", sessionRoot],
        {},
        {},
      ),
      provider,
      registry,
      approval,
      extensionHostFactory: () => extensionHost,
      eventSinkFactory: () => async (event) => {
        sinkEvents.push(event);
      },
    });

    for await (const event of app.agent.run("use injected boundaries", {
      sessionId: "injected",
    })) {
      void event;
    }

    expect(receivedApproval).toBe(approval);
    expect(lifecycle).toEqual([
      "session-start",
      "before-model",
      "after-model",
      "before-tool",
      "after-tool",
      "before-model",
      "after-model",
      "session-end",
      "close:completed",
    ]);
    expect(sinkEvents.at(-1)).toEqual({ type: "done", reason: "completed" });
  });

  it("closes the inspect-edit-test-repair loop and persists every published event", async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "my-pi-workspace-"));
    const sessionRoot = await mkdtemp(join(tmpdir(), "my-pi-sessions-"));
    roots.push(workspaceRoot, sessionRoot);
    await writeFile(join(workspaceRoot, "fixture.txt"), "before\n", "utf8");

    const provider = new ScriptedProvider([
      response(
        { type: "status", status: "inspecting" },
        {
          type: "tool-call",
          id: "read-1",
          name: "read_file",
          arguments: JSON.stringify({ path: "fixture.txt" }),
        },
        { type: "done", reason: "tool_calls" },
      ),
      response(
        {
          type: "tool-call",
          id: "write-1",
          name: "write_file",
          arguments: JSON.stringify({ path: "fixture.txt", content: "after\n" }),
        },
        { type: "done", reason: "tool_calls" },
      ),
      response(
        {
          type: "tool-call",
          id: "test-1",
          name: "run_command",
          arguments: JSON.stringify({ command: "npm test" }),
        },
        { type: "done", reason: "tool_calls" },
      ),
      response(
        {
          type: "tool-call",
          id: "repair-1",
          name: "write_file",
          arguments: JSON.stringify({ path: "fixture.txt", content: "fixed\n" }),
        },
        { type: "done", reason: "tool_calls" },
      ),
      response(
        {
          type: "tool-call",
          id: "test-2",
          name: "run_command",
          arguments: JSON.stringify({ command: "npm test" }),
        },
        { type: "done", reason: "tool_calls" },
      ),
      response(
        { type: "text-delta", text: "任务已完成。" },
        { type: "done", reason: "stop" },
      ),
    ]);

    const registry: ToolRegistry = {
      schemas: () => [
        { name: "read_file", description: "read", parameters: { type: "object" } },
        { name: "write_file", description: "write", parameters: { type: "object" } },
        { name: "run_command", description: "test", parameters: { type: "object" } },
      ],
      execute: async (
        name: string,
        rawArguments: string,
        context: ToolExecutionContext,
      ): Promise<ToolExecutionResult> => {
        const input = JSON.parse(rawArguments) as { path?: string; content?: string };
        if (name === "read_file") {
          return {
            content: await readFile(
              join(context.workspaceRoot, input.path ?? ""),
              "utf8",
            ),
            isError: false,
          };
        }
        if (name === "write_file") {
          await writeFile(
            join(context.workspaceRoot, input.path ?? ""),
            input.content ?? "",
            "utf8",
          );
          return { content: "written", isError: false };
        }
        if (name === "run_command" && context.requestId === "test-1") {
          return {
            content: "Expected fixed output, received after",
            isError: true,
            metadata: { kind: "test-failure", exitCode: 1 },
          };
        }
        return {
          content: "2 tests passed",
          isError: false,
          metadata: { kind: "test-success", exitCode: 0 },
        };
      },
    };

    const app = createApp({
      config: resolveConfig(
        [
          "--workspace",
          workspaceRoot,
          "--session-root",
          sessionRoot,
          "--mode",
          "implement",
        ],
        { OPENAI_MODEL: "fake-model" },
        {},
      ),
      provider,
      registry,
    });

    const published: StreamEvent[] = [];
    for await (const event of app.agent.run("Fix fixture and verify it", {
      sessionId: "e2e",
    })) {
      published.push(event);
    }

    expect(await readFile(join(workspaceRoot, "fixture.txt"), "utf8")).toBe("fixed\n");
    expect(provider.requests).toHaveLength(6);
    expect(provider.requests[2]?.messages.at(-1)).toMatchObject({
      role: "tool",
      toolCallId: "write-1",
    });
    expect(
      published.some((event) => event.type === "tool-result" && event.isError),
    ).toBe(true);
    expect(
      published.some(
        (event) =>
          event.type === "text-delta" && event.text.includes('"status":"completed"'),
      ),
    ).toBe(true);
    expect(
      published.some(
        (event) =>
          event.type === "text-delta" && event.text.includes('"remainingFailures":[]'),
      ),
    ).toBe(true);
    expect(published).toContainEqual(
      expect.objectContaining({
        type: "tool-result",
        id: "test-1",
        metadata: { kind: "test-failure", exitCode: 1 },
      }),
    );
    expect(provider.requests[5]?.messages.at(-1)).toMatchObject({
      role: "tool",
      toolCallId: "test-2",
      metadata: { kind: "test-success", exitCode: 0 },
    });
    expect(published.at(-1)).toEqual({ type: "done", reason: "completed" });

    const session = await app.sessionManager.startOrResume("e2e");
    const persisted = await session.events();
    expect(persisted).toEqual(published);
    expect(persisted).toContainEqual(
      expect.objectContaining({
        type: "tool-result",
        id: "test-1",
        metadata: { kind: "test-failure", exitCode: 1 },
      }),
    );
  });

  it("reports unrepaired test diagnostics as a failed terminal result", async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "my-pi-failed-test-"));
    const sessionRoot = await mkdtemp(join(tmpdir(), "my-pi-failed-test-sessions-"));
    roots.push(workspaceRoot, sessionRoot);
    const provider = new ScriptedProvider([
      response(
        {
          type: "tool-call",
          id: "test-failure",
          name: "run_command",
          arguments: JSON.stringify({ command: "npm test" }),
        },
        { type: "done", reason: "tool_calls" },
      ),
      response(
        { type: "text-delta", text: "无法修复" },
        { type: "done", reason: "stop" },
      ),
    ]);
    const registry: ToolRegistry = {
      schemas: () => [],
      execute: async (): Promise<ToolExecutionResult> => ({
        content: "expected value did not match",
        isError: true,
        metadata: { kind: "test-failure", exitCode: 1 },
      }),
    };
    const app = createApp({
      config: resolveConfig(
        [
          "--workspace",
          workspaceRoot,
          "--session-root",
          sessionRoot,
          "--repair-budget",
          "1",
        ],
        {},
        {},
      ),
      provider,
      registry,
    });

    const events: StreamEvent[] = [];
    for await (const event of app.agent.run("run and report", {
      sessionId: "failed",
    })) {
      events.push(event);
    }

    const summary = events.find(
      (event) => event.type === "text-delta" && event.text.startsWith("{"),
    );
    expect(summary).toMatchObject({
      type: "text-delta",
      text: expect.stringContaining('"status":"failed"'),
    });
    expect(events.at(-1)).toEqual({ type: "done", reason: "failed" });
  });

  it("does not start another failing test call after the repair budget is consumed", async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "my-pi-repair-budget-"));
    const sessionRoot = await mkdtemp(join(tmpdir(), "my-pi-repair-budget-sessions-"));
    roots.push(workspaceRoot, sessionRoot);
    const provider = new ScriptedProvider([
      response(
        {
          type: "tool-call",
          id: "test-1",
          name: "run_command",
          arguments: JSON.stringify({ command: "npm test" }),
        },
        {
          type: "tool-call",
          id: "test-2",
          name: "run_command",
          arguments: JSON.stringify({ command: "npm test" }),
        },
        { type: "done", reason: "tool_calls" },
      ),
    ]);
    let testCalls = 0;
    const registry: ToolRegistry = {
      schemas: () => [],
      execute: async (): Promise<ToolExecutionResult> => {
        testCalls += 1;
        return {
          content: `failure-${testCalls}`,
          isError: true,
          metadata: { kind: "test-failure", exitCode: 1 },
        };
      },
    };
    const app = createApp({
      config: resolveConfig(
        [
          "--workspace",
          workspaceRoot,
          "--session-root",
          sessionRoot,
          "--repair-budget",
          "1",
        ],
        {},
        {},
      ),
      provider,
      registry,
    });

    const events: StreamEvent[] = [];
    for await (const event of app.agent.run("run one bounded test", {
      sessionId: "budget",
    })) {
      events.push(event);
    }

    expect(testCalls).toBe(1);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "text-delta",
        text: expect.stringContaining('"status":"failed"'),
      }),
    );
    expect(events.at(-1)).toEqual({ type: "done", reason: "repair-budget-exhausted" });
  });

  it("enforces the repair budget before test calls on later turns", async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "my-pi-cross-turn-budget-"));
    const sessionRoot = await mkdtemp(
      join(tmpdir(), "my-pi-cross-turn-budget-sessions-"),
    );
    roots.push(workspaceRoot, sessionRoot);
    const provider = new ScriptedProvider([
      response(
        {
          type: "tool-call",
          id: "initial-test",
          name: "run_command",
          arguments: JSON.stringify({ command: "npm test" }),
        },
        { type: "done", reason: "tool_calls" },
      ),
      response(
        {
          type: "tool-call",
          id: "later-test",
          name: "run_command",
          arguments: JSON.stringify({ command: "npm test" }),
        },
        { type: "done", reason: "tool_calls" },
      ),
    ]);
    let testCalls = 0;
    const app = createApp({
      config: resolveConfig(
        [
          "--workspace",
          workspaceRoot,
          "--session-root",
          sessionRoot,
          "--repair-budget",
          "1",
        ],
        {},
        {},
      ),
      provider,
      registry: {
        schemas: () => [],
        execute: async (): Promise<ToolExecutionResult> => {
          testCalls += 1;
          return {
            content: `failure-${testCalls}`,
            isError: true,
            metadata: { kind: "test-failure", exitCode: 1 },
          };
        },
      },
    });

    const events: StreamEvent[] = [];
    for await (const event of app.agent.run("do not rerun after budget", {
      sessionId: "cross-turn",
    })) {
      events.push(event);
    }

    expect(provider.requests).toHaveLength(2);
    expect(testCalls).toBe(1);
    expect(events.at(-1)).toEqual({ type: "done", reason: "repair-budget-exhausted" });
  });

  it("stops later tool calls after caller cancellation and skips pre-aborted operations", async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "my-pi-cancel-tools-"));
    const sessionRoot = await mkdtemp(join(tmpdir(), "my-pi-cancel-tools-sessions-"));
    roots.push(workspaceRoot, sessionRoot);
    const controller = new AbortController();
    const provider = new ScriptedProvider([
      response(
        { type: "tool-call", id: "first-tool", name: "first", arguments: "{}" },
        { type: "tool-call", id: "second-tool", name: "second", arguments: "{}" },
        { type: "done", reason: "tool_calls" },
      ),
    ]);
    const executed: string[] = [];
    const app = createApp({
      config: resolveConfig(
        ["--workspace", workspaceRoot, "--session-root", sessionRoot],
        {},
        {},
      ),
      provider,
      registry: {
        schemas: () => [],
        execute: async (name): Promise<ToolExecutionResult> => {
          executed.push(name);
          controller.abort();
          return { content: "cancelled", isError: false };
        },
      },
    });

    const events: StreamEvent[] = [];
    for await (const event of app.agent.run("cancel between tools", {
      sessionId: "cancel-tools",
      signal: controller.signal,
    })) {
      events.push(event);
    }

    expect(executed).toEqual(["first"]);
    expect(events.at(-1)).toEqual({ type: "done", reason: "aborted" });

    const policy = new ResiliencePolicy();
    const preAborted = new AbortController();
    preAborted.abort(new Error("already cancelled"));
    let invoked = false;
    await expect(
      policy.run(() => {
        invoked = true;
        return "unexpected";
      }, preAborted.signal),
    ).rejects.toThrow("already cancelled");
    expect(invoked).toBe(false);
  });

  it("falls back safely when tool metadata contains circular and non-JSON values", async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), "my-pi-metadata-fallback-"));
    const sessionRoot = await mkdtemp(
      join(tmpdir(), "my-pi-metadata-fallback-sessions-"),
    );
    roots.push(workspaceRoot, sessionRoot);
    const provider = new ScriptedProvider([
      response(
        { type: "tool-call", id: "metadata-tool", name: "run_test", arguments: "{}" },
        { type: "done", reason: "tool_calls" },
      ),
      response(
        { type: "text-delta", text: "stopped" },
        { type: "done", reason: "stop" },
      ),
    ]);
    const metadata: Record<string, unknown> = {
      kind: "test-failure",
      exitCode: 1,
      bigint: 7n,
    };
    metadata.circular = metadata;
    const app = createApp({
      config: resolveConfig(
        ["--workspace", workspaceRoot, "--session-root", sessionRoot],
        {},
        {},
      ),
      provider,
      registry: {
        schemas: () => [],
        execute: async (): Promise<ToolExecutionResult> => ({
          content: "diagnostics",
          isError: true,
          metadata,
        }),
      },
    });

    const events: StreamEvent[] = [];
    for await (const event of app.agent.run("preserve diagnostics", {
      sessionId: "metadata",
    })) {
      events.push(event);
    }

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool-result",
        metadata: {
          kind: "test-failure",
          exitCode: 1,
          bigint: "7n",
          circular: "[Circular]",
        },
      }),
    );
    expect(events.at(-1)).toEqual({ type: "done", reason: "failed" });
    expect(
      events.some(
        (event) =>
          event.type === "text-delta" && event.text.includes('"status":"failed"'),
      ),
    ).toBe(true);
  });

  it("times out non-cooperative provider and tool operations", async () => {
    let releaseProvider!: () => void;
    const providerNever = new Promise<void>((resolve) => {
      releaseProvider = resolve;
    });
    const provider: ModelProvider = {
      async *stream(): AsyncIterable<StreamEvent> {
        await providerNever;
        yield* [] as StreamEvent[];
      },
    };
    const workspaceRoot = await mkdtemp(join(tmpdir(), "my-pi-timeout-"));
    const sessionRoot = await mkdtemp(join(tmpdir(), "my-pi-timeout-sessions-"));
    roots.push(workspaceRoot, sessionRoot);
    const app = createApp({
      config: resolveConfig(
        [
          "--workspace",
          workspaceRoot,
          "--session-root",
          sessionRoot,
          "--request-timeout-ms",
          "50",
        ],
        {},
        {},
      ),
      provider,
      registry: {
        schemas: () => [],
        execute: async () => ({ content: "unused", isError: false }),
      },
    });

    const providerEvents: StreamEvent[] = [];
    let providerFailure: unknown;
    try {
      await Promise.race([
        (async () => {
          for await (const event of app.agent.run("hang at provider", {
            sessionId: "provider-timeout",
          })) {
            providerEvents.push(event);
          }
        })(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("provider test hung")), 200),
        ),
      ]);
    } catch (error) {
      providerFailure = error;
    } finally {
      releaseProvider();
    }
    if (providerFailure) {
      throw providerFailure;
    }
    expect(providerEvents).toContainEqual(
      expect.objectContaining({
        type: "error",
        message: expect.stringContaining("timed out"),
      }),
    );

    const toolProvider = new ScriptedProvider([
      response(
        { type: "tool-call", id: "hanging-tool", name: "hang", arguments: "{}" },
        { type: "done", reason: "tool_calls" },
      ),
    ]);
    let releaseTool!: () => void;
    const toolNever = new Promise<void>((resolve) => {
      releaseTool = resolve;
    });
    const toolApp = createApp({
      config: resolveConfig(
        [
          "--workspace",
          workspaceRoot,
          "--session-root",
          sessionRoot,
          "--request-timeout-ms",
          "50",
        ],
        {},
        {},
      ),
      provider: toolProvider,
      registry: {
        schemas: () => [],
        execute: async () => {
          await toolNever;
          return { content: "released", isError: false };
        },
      },
    });
    const toolEvents: StreamEvent[] = [];
    let toolFailure: unknown;
    try {
      await Promise.race([
        (async () => {
          for await (const event of toolApp.agent.run("hang at tool", {
            sessionId: "tool-timeout",
          })) {
            toolEvents.push(event);
          }
        })(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("tool test hung")), 200),
        ),
      ]);
    } catch (error) {
      toolFailure = error;
    } finally {
      releaseTool();
    }
    if (toolFailure) {
      throw toolFailure;
    }
    expect(toolEvents).toContainEqual(
      expect.objectContaining({
        type: "tool-result",
        id: "hanging-tool",
        isError: true,
        result: expect.stringContaining("timed out"),
      }),
    );
  });
});
