import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ModelProvider, ModelRequest } from "../../../src/llm/provider.js";
import type { StreamEvent } from "../../../src/protocol/events.js";
import { createApp } from "../src/app.js";
import { resolveConfig } from "../src/config/config.js";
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
    expect(lifecycle).toEqual(["session-start", "session-end", "close:completed"]);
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
    expect(published.at(-1)).toEqual({ type: "done", reason: "completed" });

    const session = await app.sessionManager.startOrResume("e2e");
    const persisted = await session.events();
    expect(persisted).toEqual(published);
  });
});
