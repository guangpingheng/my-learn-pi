import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { ModelProvider } from "../../../src/llm/provider.js";
import type { StreamEvent } from "../../../src/protocol/events.js";
import { CompactionManager } from "../../../src/pi-runtime/context/compaction.js";
import {
  JsonEventWriter,
  parseJsonEvents,
} from "../../../src/pi-runtime/transport/json-events.js";
import { RpcServer } from "../../../src/pi-runtime/transport/rpc-server.js";
import { createAgentSession } from "../../../src/pi-runtime/transport/sdk.js";
import { SessionManager as RuntimeSessionManager } from "../../../src/pi-runtime/session/session-manager.js";
import { ToolExecutor, type ToolCall } from "../../../src/pi-runtime/tools/executor.js";
import { createRuntimeApp } from "../src/app.js";
import { resolveConfig } from "../src/config/config.js";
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
    "export default {};\n",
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

  it("runs the S14 offline integration matrix without credentials", async () => {
    const result = await runIntegrationRuntimeExample(() => undefined);

    expect(result).toEqual(
      expect.objectContaining({
        provider: "offline/fixture-model",
        usageTotalTokens: 7,
        jsonEventCount: 2,
        mcpTool: "mcp-ok",
        containerNetwork: "none",
        credentialsRequired: false,
      }),
    );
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
    expect(app.resourceLoader.getIndex()?.diagnostics).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: "trust" })]),
    );
    await app.close();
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
});
