import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ModelProvider } from "../../../src/llm/provider.js";
import type { StreamEvent } from "../../../src/protocol/events.js";
import { CompactionManager } from "../../../src/pi-runtime/context/compaction.js";
import { ResourceLoader } from "../../../src/pi-runtime/resources/resource-loader.js";
import {
  JsonEventWriter,
  parseJsonEvents,
} from "../../../src/pi-runtime/transport/json-events.js";
import { RpcServer } from "../../../src/pi-runtime/transport/rpc-server.js";
import { createAgentSession } from "../../../src/pi-runtime/transport/sdk.js";
import { SessionManager as RuntimeSessionManager } from "../../../src/pi-runtime/session/session-manager.js";
import { ToolExecutor, type ToolCall } from "../../../src/pi-runtime/tools/executor.js";
import { UsageTracker } from "../../../src/pi-runtime/providers/usage.js";
import { createRuntimeApp } from "../src/app.js";
import { resolveConfig } from "../src/config/config.js";
import { SessionManager as ProjectSessionManager } from "../src/session/session-manager.js";
import { runProductionExample } from "../../../sessions/zh/s11-production-coding-agent/main.js";
import { runIntegrationRuntimeExample } from "../../../sessions/zh/s14-integration-runtime/main.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

class DeterministicProvider implements ModelProvider {
  public readonly requests: Array<{ messages: unknown[] }> = [];

  public async *stream(request: { messages: unknown[] }): AsyncIterable<StreamEvent> {
    this.requests.push(structuredClone(request));
    yield { type: "text-delta", text: "runtime-ok" };
    yield { type: "usage", inputTokens: 3, outputTokens: 2 };
    yield { type: "done", reason: "stop" };
  }
}

async function createFixture(): Promise<{
  workspaceRoot: string;
  homeRoot: string;
  sessionRoot: string;
}> {
  const workspaceRoot = await mkdtemp(join(tmpdir(), "my-pi-runtime-workspace-"));
  const homeRoot = await mkdtemp(join(tmpdir(), "my-pi-runtime-home-"));
  const sessionRoot = await mkdtemp(join(tmpdir(), "my-pi-runtime-sessions-"));
  roots.push(workspaceRoot, homeRoot, sessionRoot);
  await mkdir(join(workspaceRoot, ".pi", "skills", "test-repair"), { recursive: true });
  await mkdir(join(workspaceRoot, ".pi", "extensions"), { recursive: true });
  await mkdir(join(homeRoot, ".pi", "agent"), { recursive: true });
  await writeFile(
    join(workspaceRoot, "AGENTS.md"),
    "Project rule: inspect first.\n",
    "utf8",
  );
  await writeFile(
    join(workspaceRoot, ".pi", "SYSTEM.md"),
    "Project system rule.\n",
    "utf8",
  );
  await writeFile(
    join(workspaceRoot, ".pi", "skills", "test-repair", "SKILL.md"),
    "---\nname: test-repair\ndescription: Repair failing tests deterministically\n---\nUse the bounded repair loop.\n",
    "utf8",
  );
  await writeFile(
    join(workspaceRoot, ".pi", "extensions", "ask-question.ts"),
    "export default { name: 'ask-question', setup(api) { api.registerCommand('ask-question', async (args) => `fixture:${args}`); } };\n",
    "utf8",
  );
  await writeFile(
    join(homeRoot, ".pi", "agent", "AGENTS.md"),
    "Global rule: keep output deterministic.\n",
    "utf8",
  );
  return { workspaceRoot, homeRoot, sessionRoot };
}

async function collect<T>(values: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const value of values) result.push(value);
  return result;
}

describe("runtime-integrated coding agent", () => {
  it("runs the S11 deterministic walkthrough through public runtime interfaces", async () => {
    const lines: string[] = [];
    const result = await runProductionExample((...values) => {
      lines.push(values.map(String).join(" "));
    });

    expect(result).toMatchObject({
      blockedSkills: 0,
      trustedSkills: 1,
      forkChildren: 2,
      retainedTail: "retained tail",
      parallelReads: ["A", "B"],
    });
    expect(lines.join("\n")).toContain("Final diff: files=0 Usage: input=8 output=4");
  });

  it("runs the S14 offline integration matrix with synthetic auth", async () => {
    const lines: string[] = [];
    const result = await runIntegrationRuntimeExample((...values) => {
      lines.push(values.map(String).join(" "));
    });

    expect(result).toEqual(
      expect.objectContaining({
        provider: "offline/fixture-model",
        authProfileId: "offline-fixture-profile",
        usageTotalTokens: 7,
        redactedTelemetry: { apiKey: "[REDACTED]", label: "fixture" },
        jsonEventCount: 2,
        mcpTool: "mcp-ok",
        containerNetwork: "none",
        credentialsRequired: true,
      }),
    );
    expect(JSON.stringify(result.redactedTelemetry)).not.toContain("s14-");
    expect(lines.join("\n")).not.toContain("s14-");
    expect(result.rpcResponseCount).toBeGreaterThanOrEqual(2);
    expect(result.sdkEventCount).toBeGreaterThan(0);
    expect(result.parallelReadResults.slice(-2)).toEqual(["A", "B"]);
  });

  it("uses context files and skill source metadata in the initial prompt", async () => {
    const fixture = await createFixture();
    const provider = new DeterministicProvider();
    const app = await createRuntimeApp({
      config: resolveConfig([
        "--workspace",
        fixture.workspaceRoot,
        "--session-root",
        fixture.sessionRoot,
      ]),
      provider,
      resourceOptions: {
        globalRoot: join(fixture.homeRoot, ".pi", "agent"),
        projectRoot: fixture.workspaceRoot,
        trust: { cwd: fixture.workspaceRoot, decision: "always" },
      },
      contextOptions: {
        homeDir: fixture.homeRoot,
        trust: { cwd: fixture.workspaceRoot, decision: "always" },
      },
    });

    await collect(app.run("repair the fixture"));

    const system = provider.requests[0]?.messages[0];
    expect(system).toMatchObject({ role: "system" });
    expect(JSON.stringify(system)).toContain("Project rule: inspect first.");
    expect(JSON.stringify(system)).toContain("Global rule: keep output deterministic.");
    expect(JSON.stringify(system)).toContain("test-repair");
    expect(JSON.stringify(system)).toContain("source=project");
    await app.close();
  });

  it("blocks project resources when trust is not granted", async () => {
    const fixture = await createFixture();
    const app = await createRuntimeApp({
      config: resolveConfig(["--workspace", fixture.workspaceRoot]),
      provider: new DeterministicProvider(),
      resourceOptions: {
        globalRoot: join(fixture.homeRoot, ".pi", "agent"),
        projectRoot: fixture.workspaceRoot,
        trust: { cwd: fixture.workspaceRoot, decision: "never" },
      },
    });

    expect(app.resourceLoader.getIndex()?.skills).toEqual([]);
    expect(app.resourceLoader.getIndex()?.extensions).toEqual([]);
    expect(app.extensionHost.commands()).not.toContain("ask-question");
    expect(app.resourceLoader.getIndex()?.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "trust" })]),
    );
    await app.close();
  });

  it("persists runtime tree and compaction state across close and reopen", async () => {
    const fixture = await createFixture();
    const app = await createRuntimeApp({
      config: resolveConfig([
        "--workspace",
        fixture.workspaceRoot,
        "--session-root",
        fixture.sessionRoot,
      ]),
      provider: new DeterministicProvider(),
      resourceOptions: { trust: "never" },
    });
    const runtime = app.sessionManager.runtime("persisted-tree");
    const root = runtime.appendMessage({
      role: "user",
      content: "persisted root",
      timestamp: 1,
    });
    new CompactionManager(runtime).compact(
      {
        summary: "persisted summary",
        firstKeptEntryId: root,
        tokensBefore: 10,
        retainedTail: [{ role: "user", content: "persisted tail", timestamp: 2 }],
      },
      { id: "persisted-compaction", timestamp: "2026-01-01T00:00:00.000Z" },
    );
    await app.close();

    const reopenedManager = new ProjectSessionManager({
      root: fixture.sessionRoot,
      cwd: fixture.workspaceRoot,
    });
    const reopened = reopenedManager.runtime("persisted-tree");
    expect(reopened.getEntry("persisted-compaction")).toMatchObject({
      type: "compaction",
      summary: "persisted summary",
    });
    expect(reopened.buildSessionContext().messages).toContainEqual(
      expect.objectContaining({ role: "user", content: "persisted tail" }),
    );
  });

  it("uses the runtime session tree as the application run source of truth", async () => {
    const fixture = await createFixture();
    const app = await createRuntimeApp({
      config: resolveConfig([
        "--workspace",
        fixture.workspaceRoot,
        "--session-root",
        fixture.sessionRoot,
      ]),
      provider: new DeterministicProvider(),
      resourceOptions: { trust: "never" },
    });

    await collect(app.run("runtime-owned", { sessionId: "runtime-owned" }));

    expect(app.sessionManager.runtime("runtime-owned").getEntries()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "message",
          message: expect.objectContaining({ content: "runtime-owned" }),
        }),
      ]),
    );
    expect(
      await app.sessionManager.startOrResume("runtime-owned").then((s) => s.recover()),
    ).toEqual(expect.objectContaining({ messages: [] }));
    await app.close();
  });

  it("records provider usage in the runtime app and SDK state", async () => {
    const fixture = await createFixture();
    const usageTracker = new UsageTracker();
    const app = await createRuntimeApp({
      config: resolveConfig(["--workspace", fixture.workspaceRoot]),
      provider: new DeterministicProvider(),
      usageTracker,
      resourceOptions: { trust: "never" },
    });

    await collect(app.run("usage-owned", { sessionId: "usage-owned" }));

    expect(usageTracker.summary("usage-owned")).toMatchObject({
      inputTokens: 3,
      outputTokens: 2,
      totalTokens: 5,
    });
    const session = await createAgentSession({
      app,
      sessionManager: app.sessionManager,
      resourceLoader: app.resourceLoader,
      sessionId: "usage-sdk",
      workspaceRoot: fixture.workspaceRoot,
      inMemory: true,
    });
    await session.prompt("sdk usage");
    expect(session.getState().usage).toMatchObject({ totalTokens: 5 });
    await session.close();
    await app.close();
  });

  it("runs eligible application read tools concurrently through ToolExecutor", async () => {
    const fixture = await createFixture();
    let active = 0;
    let peak = 0;
    const app = await createRuntimeApp({
      config: resolveConfig(["--workspace", fixture.workspaceRoot]),
      provider: new TwoReadProvider(),
      toolExecutor: new ToolExecutor({ readConcurrency: 2 }),
      registry: {
        schemas: () => [
          { name: "read_one", description: "read", parameters: {} },
          { name: "read_two", description: "read", parameters: {} },
        ],
        execute: async (name) => {
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((resolve) => setTimeout(resolve, 5));
          active -= 1;
          return { content: name, isError: false };
        },
      },
      resourceOptions: { trust: "never" },
    });

    await collect(app.run("parallel reads", { sessionId: "parallel-reads" }));

    expect(peak).toBe(2);
    await app.close();
  });

  it("loads trusted discovered extensions and cleans them up with the runtime host", async () => {
    const fixture = await createFixture();
    const app = await createRuntimeApp({
      config: resolveConfig(["--workspace", fixture.workspaceRoot]),
      provider: new DeterministicProvider(),
      resourceOptions: {
        projectRoot: fixture.workspaceRoot,
        trust: { cwd: fixture.workspaceRoot, decision: "always" },
      },
    });

    expect(app.resourceLoader.getIndex()?.extensions).toHaveLength(1);
    expect(app.extensionHost.commands()).toContain("ask-question");
    await expect(app.extensionHost.executeCommand("ask-question", "ok")).resolves.toBe(
      "fixture:ok",
    );
    await app.close();
    expect(app.extensionHost.commands()).not.toContain("ask-question");
  });

  it("atomically rebuilds the application extension host on trust reload", async () => {
    const fixture = await createFixture();
    const app = await createRuntimeApp({
      config: resolveConfig(["--workspace", fixture.workspaceRoot]),
      provider: new DeterministicProvider(),
      resourceOptions: {
        projectRoot: fixture.workspaceRoot,
        trust: { cwd: fixture.workspaceRoot, decision: "always" },
      },
    });

    expect(app.extensionHost.commands()).toContain("ask-question");
    await app.resourceLoader.reload({
      trust: { cwd: fixture.workspaceRoot, decision: "never" },
    });

    expect(app.resourceLoader.getIndex()?.extensions).toEqual([]);
    expect(app.extensionHost.commands()).not.toContain("ask-question");
    await expect(app.extensionHost.executeCommand("ask-question")).rejects.toThrow();
    await app.close();
  });

  it("closes discovered resources when runtime composition fails", async () => {
    const fixture = await createFixture();
    let closed = false;
    const resourceLoader = new ResourceLoader({
      cwd: fixture.workspaceRoot,
      runtimeResources: [
        {
          close: () => {
            closed = true;
          },
        },
      ],
    });

    await expect(
      createRuntimeApp({
        config: resolveConfig(["--workspace", fixture.workspaceRoot]),
        resourceLoader,
        providerId: "missing-provider",
        resourceOptions: { trust: "never" },
      }),
    ).rejects.toThrow("Provider is not registered");
    expect(closed).toBe(true);
  });

  it("forks a tree session and restores a retained compaction tail", () => {
    const session = RuntimeSessionManager.inMemory("/tmp/runtime-session", {
      id: "tree",
      now: () => "2026-01-01T00:00:00.000Z",
    });
    const root = session.appendMessage({
      role: "user",
      content: "root",
      timestamp: 1,
    });
    const child = session.appendMessage({
      role: "user",
      content: "child",
      timestamp: 2,
    });
    session.branch(root);
    const branch = session.appendMessage({
      role: "user",
      content: "branch",
      timestamp: 3,
    });
    expect(session.getChildren(root).map((entry) => entry.id)).toEqual([child, branch]);

    const compaction = new CompactionManager(session);
    compaction.compact(
      {
        summary: "retained summary",
        firstKeptEntryId: root,
        tokensBefore: 42,
        retainedTail: [{ role: "user", content: "tail", timestamp: 4 }],
      },
      { id: "compact", timestamp: "2026-01-01T00:00:00.000Z" },
    );
    expect(
      session.buildSessionContext().messages.map((message) => {
        if (message.role === "compactionSummary") return message.summary;
        if (message.role === "user") return message.content;
        return message.role;
      }),
    ).toEqual(["retained summary", "tail"]);
    expect(
      session
        .createBranchedSession(branch)
        .getBranch()
        .map((entry) => entry.id),
    ).toEqual([root, branch]);
  });

  it("drives the same runtime through SDK, RPC, and JSON events", async () => {
    const fixture = await createFixture();
    const provider = new DeterministicProvider();
    const app = await createRuntimeApp({
      config: resolveConfig([
        "--workspace",
        fixture.workspaceRoot,
        "--session-root",
        fixture.sessionRoot,
      ]),
      provider,
      resourceOptions: { trust: "never" },
    });
    const session = await createAgentSession({
      app,
      sessionManager: app.sessionManager,
      resourceLoader: app.resourceLoader,
      workspaceRoot: fixture.workspaceRoot,
      sessionRoot: fixture.sessionRoot,
      sessionId: "transport",
    });
    const subscribed: StreamEvent[] = [];
    const unsubscribe = session.subscribe((event) => {
      subscribed.push(event);
    });
    const sdkEvents = await session.prompt("sdk request");
    const rpcEvents = await collect(
      new RpcServer({ session }).handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "prompt",
          params: { task: "rpc request" },
        }),
      ),
    );
    const jsonLines: string[] = [];
    const writer = new JsonEventWriter({ sink: (line) => jsonLines.push(line) });
    for (const event of sdkEvents) {
      if (event.type !== "usage") writer.write(event);
    }

    expect(sdkEvents).toContainEqual({ type: "text-delta", text: "runtime-ok" });
    expect(subscribed.slice(0, sdkEvents.length)).toEqual(sdkEvents);
    expect(subscribed.length).toBeGreaterThan(sdkEvents.length);
    expect(rpcEvents).toContainEqual(
      expect.objectContaining({ jsonrpc: "2.0", id: 1 }),
    );
    expect(parseJsonEvents(jsonLines.join(""))).toEqual(
      sdkEvents.filter((event) => event.type !== "usage"),
    );
    expect(provider.requests).toHaveLength(2);
    unsubscribe();
    await session.close();
  });

  it("runs read tools concurrently while serializing writes", async () => {
    const activeReads: string[] = [];
    const writes: string[] = [];
    const executor = new ToolExecutor({ readConcurrency: 2 });
    const calls: ToolCall[] = [
      {
        id: "read-a",
        name: "read-a",
        kind: "read",
        execute: async () => {
          activeReads.push("a");
          await new Promise((resolve) => setTimeout(resolve, 5));
          activeReads.push("a-done");
          return "A";
        },
      },
      {
        id: "read-b",
        name: "read-b",
        kind: "read",
        execute: async () => {
          activeReads.push("b");
          await new Promise((resolve) => setTimeout(resolve, 5));
          activeReads.push("b-done");
          return "B";
        },
      },
      {
        id: "write",
        name: "write",
        kind: "write",
        execute: async () => {
          writes.push(activeReads.at(-1) ?? "none");
          return "W";
        },
      },
    ];
    const events = await collect(executor.executeBatch(calls));

    expect(activeReads.slice(0, 2).sort()).toEqual(["a", "b"]);
    expect(writes).toEqual(["b-done"]);
    expect(
      events.filter((event) => event.type === "end").map((event) => event.id),
    ).toEqual(["read-a", "read-b", "write"]);
  });

  it("reports provider and tool failures through the composed runtime", async () => {
    const fixture = await createFixture();
    const providerErrorApp = await createRuntimeApp({
      config: resolveConfig(["--workspace", fixture.workspaceRoot]),
      provider: {
        async *stream(): AsyncIterable<StreamEvent> {
          throw new Error("provider boom");
          yield* [] as StreamEvent[];
        },
      },
      resourceOptions: { trust: "never" },
    });
    const providerEvents = await collect(providerErrorApp.run("provider failure"));
    expect(providerEvents).toContainEqual(
      expect.objectContaining({ type: "error", message: "provider boom" }),
    );
    await providerErrorApp.close();

    const toolErrorApp = await createRuntimeApp({
      config: resolveConfig(["--workspace", fixture.workspaceRoot]),
      provider: new ScriptedToolProvider(),
      registry: {
        schemas: () => [],
        execute: async () => {
          throw new Error("tool boom");
        },
      },
      resourceOptions: { trust: "never" },
    });
    const toolEvents = await collect(toolErrorApp.run("tool failure"));
    expect(toolEvents).toContainEqual(
      expect.objectContaining({
        type: "tool-result",
        isError: true,
        result: "tool boom",
      }),
    );
    await toolErrorApp.close();
  });

  it("aborts an active composed runtime prompt through RPC", async () => {
    const fixture = await createFixture();
    const provider = new BlockingProvider();
    const app = await createRuntimeApp({
      config: resolveConfig(["--workspace", fixture.workspaceRoot]),
      provider,
      resourceOptions: { trust: "never" },
    });
    const session = await createAgentSession({
      app,
      sessionManager: app.sessionManager,
      resourceLoader: app.resourceLoader,
      workspaceRoot: fixture.workspaceRoot,
      sessionRoot: fixture.sessionRoot,
      sessionId: "rpc-abort",
    });
    const rpc = new RpcServer({ session });
    const prompt = collect(
      rpc.handleLine(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "prompt",
          params: { task: "wait" },
        }),
      ),
    );
    await provider.started;
    const abort = await collect(
      rpc.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "abort" })),
    );
    expect(abort).toContainEqual(
      expect.objectContaining({ id: 2, result: { aborted: true } }),
    );
    await expect(prompt).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ jsonrpc: "2.0", method: "event" }),
      ]),
    );
    await session.close();
  });
});

class ScriptedToolProvider implements ModelProvider {
  public async *stream(): AsyncIterable<StreamEvent> {
    yield {
      type: "tool-call",
      id: "tool-error",
      name: "broken-tool",
      arguments: "{}",
    };
    yield { type: "done", reason: "tool_calls" };
  }
}

class TwoReadProvider implements ModelProvider {
  public async *stream(): AsyncIterable<StreamEvent> {
    yield { type: "tool-call", id: "read-1", name: "read_one", arguments: "{}" };
    yield { type: "tool-call", id: "read-2", name: "read_two", arguments: "{}" };
    yield { type: "done", reason: "tool_calls" };
  }
}

class BlockingProvider implements ModelProvider {
  public readonly started: Promise<void>;
  private releaseStarted!: () => void;

  public constructor() {
    this.started = new Promise((resolve) => {
      this.releaseStarted = resolve;
    });
  }

  public async *stream(
    _request: unknown,
    signal?: AbortSignal,
  ): AsyncIterable<StreamEvent> {
    this.releaseStarted();
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => reject(signal?.reason ?? new Error("aborted"));
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
      else void resolve;
    });
    yield { type: "done", reason: "stop" };
  }
}
