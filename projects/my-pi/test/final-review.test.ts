import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { promisify } from "node:util";

import { describe, expect, it, vi } from "vitest";

import type { ModelProvider } from "../../../src/llm/provider.js";
import type { StreamEvent } from "../../../src/protocol/events.js";
import { createApp } from "../src/app.js";
import { resolveConfig } from "../src/config/config.js";
import { runCli } from "../src/cli.js";
import type { ToolExecutionResult } from "../src/agent/task-loop.js";
import { SessionManager } from "../src/session/session-manager.js";
import { applyPatch } from "../src/tools/apply-patch.js";
import { FinalToolRegistry } from "../src/tools/tool-registry.js";
import { runCommand } from "../src/tools/run-command.js";
import { createFinalToolRegistry } from "../src/tools/tool-registry.js";
import { writeFileTool } from "../src/tools/write-file.js";
import { WorkspaceGuard } from "../src/workspace/workspace-guard.js";

const execFileAsync = promisify(execFile);

function response(...events: StreamEvent[]): StreamEvent[] {
  return events;
}

class ScriptedProvider implements ModelProvider {
  public readonly requests: Array<{ messages: unknown[] }> = [];
  private attempt = 0;

  public constructor(private readonly responses: Array<StreamEvent[] | Error>) {}

  public async *stream(request: { messages: unknown[] }): AsyncIterable<StreamEvent> {
    this.requests.push({ messages: structuredClone(request.messages) });
    const item = this.responses[this.attempt++];
    if (item instanceof Error) throw item;
    yield* item ?? [];
  }
}

function config(root: string, sessions: string, extra: Record<string, unknown> = {}) {
  return {
    ...resolveConfig(["--workspace", root, "--session-root", sessions], {}, {}),
    ...extra,
  } as ReturnType<typeof resolveConfig>;
}

function toolContext(root: string, signal: AbortSignal) {
  return {
    workspaceRoot: root,
    signal,
    requestId: "review-call",
    sessionId: "review-session",
    guard: new WorkspaceGuard(root),
    approval: { approve: async () => true },
  };
}

describe("final review regression coverage", () => {
  it("retries a transient provider failure and compacts long task history", async () => {
    const root = await mkdtemp(join(tmpdir(), "my-pi-review-resilience-"));
    const sessions = await mkdtemp(join(tmpdir(), "my-pi-review-resilience-sessions-"));
    try {
      const provider = new ScriptedProvider([
        Object.assign(new Error("ECONNRESET"), { code: "ECONNRESET" }),
        response({ type: "text-delta", text: "ok" }, { type: "done", reason: "stop" }),
      ]);
      const app = createApp({
        config: config(root, sessions),
        provider,
      });
      const events: StreamEvent[] = [];
      for await (const event of app.agent.run("a long task")) events.push(event);
      expect(provider.requests).toHaveLength(2);
      expect(events).toContainEqual(expect.objectContaining({ type: "retry" }));

      const resumed = new SessionManager({ root: sessions });
      const handle = await resumed.startOrResume("history");
      for (let index = 0; index < 8; index += 1) {
        await handle.appendMessage({
          role: "user",
          content: `old context ${index} `.repeat(20),
        });
      }
      const compactionProvider = new ScriptedProvider([
        response(
          { type: "text-delta", text: "compacted" },
          { type: "done", reason: "stop" },
        ),
      ]);
      const compactionApp = createApp({
        config: config(root, sessions, { contextBudgetTokens: 80 }),
        provider: compactionProvider,
        sessionManager: resumed,
        planner: {
          buildInitialContext: async () => (await handle.recover()).messages,
        } as never,
      });
      for await (const event of compactionApp.agent.run("latest", {
        sessionId: "history",
      })) {
        void event;
      }
      expect(compactionProvider.requests[0]?.messages.length).toBeLessThan(10);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  });

  it("does not write, patch, or spawn after cancellation wins approval", async () => {
    const root = await mkdtemp(join(tmpdir(), "my-pi-review-cancel-"));
    try {
      await writeFile(join(root, "source.txt"), "before\n", "utf8");
      const controller = new AbortController();
      let approve!: () => void;
      const approval = {
        approve: () =>
          new Promise<boolean>((resolve) => (approve = () => resolve(true))),
      };
      const context = { ...toolContext(root, controller.signal), approval };
      const write = writeFileTool({ path: "new.txt", content: "written" }, context);
      await vi.waitFor(() => expect(approve).toBeTypeOf("function"));
      controller.abort(new Error("cancelled"));
      approve();
      await expect(write).rejects.toThrow(/abort|cancel/i);
      await expect(readFile(join(root, "new.txt"), "utf8")).rejects.toThrow();

      const patchController = new AbortController();
      let patchApprove!: () => void;
      const patch = applyPatch(
        { path: "source.txt", operations: [{ startLine: 1, replacement: "after" }] },
        {
          ...toolContext(root, patchController.signal),
          approval: {
            approve: () =>
              new Promise<boolean>((resolve) => (patchApprove = () => resolve(true))),
          },
        },
      );
      await vi.waitFor(() => expect(patchApprove).toBeTypeOf("function"));
      patchController.abort(new Error("cancelled"));
      patchApprove();
      await expect(patch).rejects.toThrow(/abort|cancel/i);
      expect(await readFile(join(root, "source.txt"), "utf8")).toBe("before\n");

      const commandController = new AbortController();
      let commandApprove!: () => void;
      const command = runCommand(
        { command: ["npm", "test"] },
        {
          ...toolContext(root, commandController.signal),
          approval: {
            approve: () =>
              new Promise<boolean>((resolve) => (commandApprove = () => resolve(true))),
          },
        },
      );
      await vi.waitFor(() => expect(commandApprove).toBeTypeOf("function"));
      commandController.abort(new Error("cancelled"));
      commandApprove();
      await expect(command).rejects.toThrow(/abort|cancel/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("persists approval and audit application events for resumed sessions", async () => {
    const root = await mkdtemp(join(tmpdir(), "my-pi-review-audit-"));
    const sessions = await mkdtemp(join(tmpdir(), "my-pi-review-audit-sessions-"));
    try {
      let turn = 0;
      const provider: ModelProvider = {
        async *stream(): AsyncIterable<StreamEvent> {
          if (turn++ === 0) {
            yield {
              type: "tool-call",
              id: "audit-tool",
              name: "write_file",
              arguments: JSON.stringify({ path: "audit.txt", content: "audit" }),
            };
            yield { type: "done", reason: "tool_calls" };
          } else {
            yield { type: "text-delta", text: "done" };
            yield { type: "done", reason: "stop" };
          }
        },
      };
      const app = createApp({
        config: config(root, sessions, { runMode: "edit" }),
        provider,
        registry: createFinalToolRegistry(root),
        approvalPrompter: { confirm: async () => true },
        uiEventSinkFactory: () => async () => undefined,
      });
      for await (const event of app.agent.run("audit me", { sessionId: "audit" }))
        void event;
      const session = await app.sessionManager.startOrResume("audit");
      const recovered = await session.recover();
      expect(recovered.auditEvents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "approval-request" }),
          expect.objectContaining({ type: "approval-result", approved: true }),
          expect.objectContaining({ type: "audit" }),
        ]),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  });

  it("emits actual snapshot added, modified, and deleted paths", async () => {
    const root = await mkdtemp(join(tmpdir(), "my-pi-review-snapshot-"));
    const sessions = await mkdtemp(join(tmpdir(), "my-pi-review-snapshot-sessions-"));
    try {
      await writeFile(join(root, "modified.txt"), "before", "utf8");
      await writeFile(join(root, "deleted.txt"), "gone", "utf8");
      const uiEvents: unknown[] = [];
      const provider: ModelProvider = {
        async *stream(): AsyncIterable<StreamEvent> {
          yield {
            type: "tool-call",
            id: "mutate",
            name: "mutate",
            arguments: "{}",
          };
          yield { type: "done", reason: "tool_calls" };
        },
      };
      const app = createApp({
        config: config(root, sessions),
        provider,
        registry: {
          schemas: () => [],
          execute: async (): Promise<ToolExecutionResult> => {
            await writeFile(join(root, "modified.txt"), "after", "utf8");
            await writeFile(join(root, "added.txt"), "new", "utf8");
            await rm(join(root, "deleted.txt"));
            return { content: "changed", isError: false };
          },
        },
        uiEventSinkFactory: () => async (event) => {
          uiEvents.push(event);
        },
      });
      for await (const event of app.agent.run("mutate", { sessionId: "snapshot" }))
        void event;
      expect(uiEvents).toContainEqual(
        expect.objectContaining({
          type: "diff-summary",
          files: expect.arrayContaining([
            expect.objectContaining({ path: "added.txt", status: "added" }),
            expect.objectContaining({ path: "modified.txt", status: "modified" }),
            expect.objectContaining({ path: "deleted.txt", status: "deleted" }),
          ]),
        }),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(sessions, { recursive: true, force: true });
    }
  });

  it("runs multiple interactive prompt rounds and resumes the same session", async () => {
    const calls: Array<{ task: string; resume?: boolean; sessionId?: string }> = [];
    const prompts = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce("first task")
      .mockResolvedValueOnce("second task")
      .mockResolvedValueOnce(null);
    const handle = {
      consume: () => undefined,
      confirm: async () => true,
      prompt: prompts,
      close: () => undefined,
    };
    const io = { stdout: new PassThrough(), stderr: new PassThrough() };
    const code = await runCli([], {
      cwd: process.cwd(),
      env: { OPENAI_API_KEY: "test", OPENAI_MODEL: "test" },
      interactive: true,
      provider: {
        async *stream(): AsyncIterable<StreamEvent> {
          yield { type: "done", reason: "stop" };
        },
      },
      mountTui: async () => handle,
      createApp: () =>
        ({
          run: (task: string, options?: { resume?: boolean; sessionId?: string }) => {
            calls.push({ task, ...options });
            return (async function* (): AsyncIterable<StreamEvent> {
              yield { type: "done", reason: "stop" };
            })();
          },
        }) as never,
      stdout: io.stdout,
      stderr: io.stderr,
    });
    expect(code).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.resume).toBe(false);
    expect(calls[1]?.resume).toBe(true);
    expect(calls[1]?.sessionId).toBe(calls[0]?.sessionId);
  });

  it("loads my-pi.config.json below environment and CLI values", async () => {
    const root = await mkdtemp(join(tmpdir(), "my-pi-review-config-"));
    try {
      await writeFile(
        join(root, "my-pi.config.json"),
        JSON.stringify({ model: "project-model", maxTurns: 4, runMode: "edit" }),
        "utf8",
      );
      let received: unknown;
      await runCli(["--workspace", root, "--max-turns", "7", "task"], {
        env: {
          OPENAI_API_KEY: "test",
          OPENAI_MODEL: "env-model",
          MY_PI_MODE: "implement",
        },
        providerFactory: (value) => {
          received = value;
          return { stream: async function* () {} };
        },
        createApp: () => ({ run: () => (async function* () {})() }) as never,
        interactive: false,
        ...output(),
      });
      expect(received).toMatchObject({
        model: "env-model",
        maxTurns: 7,
        runMode: "implement",
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("enforces patch operation and byte limits", async () => {
    const root = await mkdtemp(join(tmpdir(), "my-pi-review-patch-limits-"));
    try {
      await writeFile(join(root, "source.txt"), "one\ntwo\n", "utf8");
      const ctx = toolContext(root, new AbortController().signal);
      await expect(
        applyPatch(
          {
            path: "source.txt",
            operations: Array.from({ length: 101 }, () => ({
              startLine: 1,
              replacement: "x",
            })),
          },
          ctx,
        ),
      ).rejects.toThrow(/operation|limit/i);
      await expect(
        applyPatch(
          {
            path: "source.txt",
            operations: [{ startLine: 1, replacement: "x".repeat(300_000) }],
          },
          ctx,
        ),
      ).rejects.toThrow(/byte|limit/i);
      await writeFile(join(root, "aggregate.txt"), "1\n2\n3\n4\n5\n", "utf8");
      await expect(
        applyPatch(
          {
            path: "aggregate.txt",
            operations: Array.from({ length: 5 }, (_, index) => ({
              startLine: index + 1,
              replacement: "x".repeat(220_000),
            })),
          },
          ctx,
        ),
      ).rejects.toThrow(/aggregate|byte|limit/i);
      expect(await readFile(join(root, "source.txt"), "utf8")).toBe("one\ntwo\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("validates final tool schemas and rejects duplicate or malformed calls", async () => {
    const tool = {
      name: "required_tool",
      description: "test",
      parameters: {
        type: "object",
        properties: { value: { type: "string" } },
        required: ["value"],
        additionalProperties: false,
      },
      execute: async () => ({ content: "ok", isError: false }),
    } as never;
    expect(
      () => new FinalToolRegistry(new WorkspaceGuard(process.cwd()), [tool, tool]),
    ).toThrow(/duplicate/i);
    expect(
      () =>
        new FinalToolRegistry(new WorkspaceGuard(process.cwd()), [
          {
            name: "unsupported",
            description: "test",
            execute: async () => ({ content: "ok", isError: false }),
            parameters: { type: "object", oneOf: [] },
          } as never,
        ]),
    ).toThrow(/unsupported schema/i);
    const registry = new FinalToolRegistry(new WorkspaceGuard(process.cwd()), [tool]);
    const context = toolContext(process.cwd(), new AbortController().signal);
    await expect(registry.execute("required_tool", "{}", context)).rejects.toThrow(
      /required/i,
    );
    await expect(
      registry.execute(
        "required_tool",
        JSON.stringify({ value: "x", extra: 1 }),
        context,
      ),
    ).rejects.toThrow(/not allowed|additional/i);
    await expect(registry.execute("required_tool", "{", context)).rejects.toThrow(
      /malformed|json/i,
    );
  });

  it("runs credential-free S01, S04, and S11 defaults while preserving help", async () => {
    for (const script of ["s01", "s04", "s11"]) {
      const result = await execFileAsync("npm", ["run", script], {
        cwd: process.cwd(),
        env: { ...process.env, OPENAI_API_KEY: "", OPENAI_MODEL: "" },
      });
      expect(result.stdout).toMatch(/example|示例|完成|loop|session|coding agent/i);
      const help = await execFileAsync("npm", ["run", script, "--", "--help"], {
        cwd: process.cwd(),
      });
      expect(help.stdout).toMatch(/用法|Usage|help/i);
    }
  }, 20_000);
});

function output(): { stdout: PassThrough; stderr: PassThrough } {
  return { stdout: new PassThrough(), stderr: new PassThrough() };
}
