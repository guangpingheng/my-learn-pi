import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { ModelProvider } from "../../../src/llm/provider.js";
import type { StreamEvent } from "../../../src/protocol/events.js";
import { CompactionManager } from "../../../src/pi-runtime/context/compaction.js";
import { RpcServer } from "../../../src/pi-runtime/transport/rpc-server.js";
import { createAgentSession } from "../../../src/pi-runtime/transport/sdk.js";
import { createRuntimeApp } from "../../../projects/my-pi/src/app.js";
import type { RuntimeApp } from "../../../projects/my-pi/src/app.js";
import { resolveConfig } from "../../../projects/my-pi/src/config/config.js";

export type LessonLogger = (...values: unknown[]) => void;

export interface ProductionExampleResult {
  trustedSkills: number;
  blockedSkills: number;
  forkChildren: number;
  retainedTail: string;
  jsonEvents: number;
  rpcResponses: number;
  parallelReads: string[];
  usageEvents: number;
  auditEvents: number;
}

class DeterministicProvider implements ModelProvider {
  public async *stream(): AsyncIterable<StreamEvent> {
    yield { type: "text-delta", text: "S11 deterministic response" };
    yield { type: "usage", inputTokens: 8, outputTokens: 4 };
    yield { type: "done", reason: "stop" };
  }
}

export function printUsage(): void {
  console.log(`S11 Production-Oriented Coding Agent

用法:
  npm run s11 -- --help
  npm run s11

本章使用 createRuntimeApp 组合 public Runtime interfaces，演示配置、context files、
Skills、resource trust、tree session、compaction recovery、extension、JSON/RPC/SDK、
parallel read tools，以及最终 diff/usage/audit 摘要。fixture、provider 和 transport
均为离线确定性实现，不使用 MCP、sub-agent 或 plan mode。
`);
}

export async function runProductionExample(
  log: LessonLogger = console.log,
): Promise<ProductionExampleResult> {
  const roots = await createTemporaryRoots([
    "my-pi-s11-workspace-",
    "my-pi-s11-home-",
    "my-pi-s11-sessions-",
  ]);
  const workspaceRoot = roots[0]!;
  const homeRoot = roots[1]!;
  const sessionRoot = roots[2]!;

  return runWithRuntimeCleanup(
    roots,
    async () => {
      await createFixture(workspaceRoot, homeRoot);
      return createRuntimeApp({
        config: resolveConfig([
          "--workspace",
          workspaceRoot,
          "--session-root",
          sessionRoot,
          "--model",
          "s11-fixture-model",
        ]),
        provider: new DeterministicProvider(),
        resourceOptions: {
          globalRoot: join(homeRoot, ".pi", "agent"),
          projectRoot: workspaceRoot,
          trust: { cwd: workspaceRoot, decision: "always" },
        },
        contextOptions: {
          homeDir: homeRoot,
          trust: { cwd: workspaceRoot, decision: "always" },
        },
      });
    },
    async (app) => {
      log("S11 deterministic example");
      const blockedIndex = await app.resourceLoader.reload({
        cwd: workspaceRoot,
        globalRoot: join(homeRoot, ".pi", "agent"),
        projectRoot: workspaceRoot,
        trust: { cwd: workspaceRoot, decision: "never" },
      });
      const blockedSkills = blockedIndex.skills.length;
      const trustedIndex = await app.resourceLoader.reload({
        cwd: workspaceRoot,
        globalRoot: join(homeRoot, ".pi", "agent"),
        projectRoot: workspaceRoot,
        trust: { cwd: workspaceRoot, decision: "always" },
      });
      const answer = await app.extensionHost.executeCommand<string>(
        "ask-question",
        "trust",
      );
      const session = app.sessionManager.runtime("s11-tree");
      const root = session.appendMessage({
        role: "user",
        content: "root request",
        timestamp: 1,
      });
      const child = session.appendMessage({
        role: "user",
        content: "first branch",
        timestamp: 2,
      });
      session.branch(root);
      session.appendMessage({ role: "user", content: "second branch", timestamp: 3 });
      const branchChildren = session.getChildren(root).length;
      new CompactionManager(session).compact(
        {
          summary: "S11 retained summary",
          firstKeptEntryId: root,
          tokensBefore: 20,
          retainedTail: [{ role: "user", content: "retained tail", timestamp: 4 }],
        },
        { id: "s11-compaction", timestamp: "2026-01-01T00:00:00.000Z" },
      );
      let retainedTail = "missing";
      for (const message of session.buildSessionContext().messages) {
        if (message.role === "user" && message.content === "retained tail") {
          retainedTail = message.content;
        }
      }

      const events: StreamEvent[] = [];
      for await (const event of app.run("run the S11 fixture")) events.push(event);
      const jsonLines: string[] = [];
      const jsonEvents = events.filter(
        (event) => event.type === "text-delta" || event.type === "done",
      );
      for (const event of jsonEvents) {
        app.jsonEventWriter.write(event);
        jsonLines.push(event.type);
      }
      const sdk = await createAgentSession({
        app,
        sessionManager: app.sessionManager,
        resourceLoader: app.resourceLoader,
        workspaceRoot,
        sessionRoot,
        sessionId: "s11-transport",
      });
      const sdkEvents = await sdk.prompt("SDK request");
      const rpc = new RpcServer({ session: sdk });
      const rpcEvents = await collect(
        rpc.handleLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "prompt",
            params: { task: "RPC request" },
          }),
        ),
      );
      await sdk.close();

      const parallelReads: string[] = [];
      for await (const event of app.toolExecutor.executeBatch([
        { id: "read-a", name: "read-a", kind: "read", execute: async () => "A" },
        { id: "read-b", name: "read-b", kind: "read", execute: async () => "B" },
      ])) {
        if (event.type === "end" && event.status === "completed")
          parallelReads.push(String(event.result));
      }

      const recovered = await (
        await app.sessionManager.startOrResume("s11-transport")
      ).recover();
      const usageEvents = events.filter((event) => event.type === "usage").length;
      const usage = events.find((event) => event.type === "usage");
      log(
        `Trust: blocked-skills=${blockedSkills} trusted-skills=${trustedIndex.skills.length}`,
      );
      log(`Resource extension: discovered=${trustedIndex.extensions.length}`);
      log(`Extension command: ${answer}`);
      log(
        `Tree: children=${branchChildren} resumed-branch=${session.getBranch(child).length}`,
      );
      log(`Compaction: retained-tail=${retainedTail}`);
      log(`JSON: events=${jsonEvents.length}`);
      log(`SDK: events=${sdkEvents.length} RPC: responses=${rpcEvents.length}`);
      log(`Parallel reads: ${parallelReads.join(",")}`);
      log(
        `Final diff: files=0 Usage: input=${usage?.type === "usage" ? usage.inputTokens : 0} output=${usage?.type === "usage" ? usage.outputTokens : 0} Audit: events=${recovered.auditEvents.length}`,
      );
      return {
        trustedSkills: trustedIndex.skills.length,
        blockedSkills,
        forkChildren: branchChildren,
        retainedTail,
        jsonEvents: jsonLines.length,
        rpcResponses: rpcEvents.length,
        parallelReads,
        usageEvents,
        auditEvents: recovered.auditEvents.length,
      };
    },
  );
}

async function createFixture(workspaceRoot: string, homeRoot: string): Promise<void> {
  await mkdir(join(workspaceRoot, ".pi", "skills", "test-repair"), { recursive: true });
  await mkdir(join(workspaceRoot, ".pi", "extensions"), { recursive: true });
  await mkdir(join(homeRoot, ".pi", "agent"), { recursive: true });
  await writeFile(join(workspaceRoot, "AGENTS.md"), "S11 project context\n", "utf8");
  await writeFile(
    join(workspaceRoot, ".pi", "SYSTEM.md"),
    "S11 system context\n",
    "utf8",
  );
  await writeFile(
    join(workspaceRoot, ".pi", "skills", "test-repair", "SKILL.md"),
    "---\nname: test-repair\ndescription: S11 test repair\n---\nRepair tests in bounded steps.\n",
    "utf8",
  );
  await writeFile(
    join(workspaceRoot, ".pi", "extensions", "ask-question.ts"),
    "export default { name: 'ask-question', setup(api) { api.registerCommand('ask-question', async (args) => `answer:${args || 'empty'}`); } };\n",
    "utf8",
  );
  await writeFile(
    join(homeRoot, ".pi", "agent", "AGENTS.md"),
    "S11 global context\n",
    "utf8",
  );
}

async function collect<T>(values: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = [];
  for await (const value of values) result.push(value);
  return result;
}

async function createTemporaryRoots(prefixes: readonly string[]): Promise<string[]> {
  const roots: string[] = [];
  try {
    for (const prefix of prefixes) roots.push(await mkdtemp(join(tmpdir(), prefix)));
    return roots;
  } catch (error) {
    const cleanupErrors = await removeRoots(roots);
    if (cleanupErrors.length > 0) throw new AggregateError([error, ...cleanupErrors]);
    throw error;
  }
}

async function runWithRuntimeCleanup<T>(
  roots: readonly string[],
  createApp: () => Promise<RuntimeApp>,
  run: (app: RuntimeApp) => Promise<T>,
): Promise<T> {
  let app: RuntimeApp | undefined;
  let result: T | undefined;
  let operationError: unknown;
  try {
    app = await createApp();
    result = await run(app);
  } catch (error) {
    operationError = error;
  }
  const cleanupErrors: unknown[] = [];
  if (app !== undefined) {
    try {
      await app.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  cleanupErrors.push(...(await removeRoots(roots)));
  if (operationError !== undefined || cleanupErrors.length > 0) {
    const errors =
      operationError === undefined ? cleanupErrors : [operationError, ...cleanupErrors];
    throw new AggregateError(errors, "S11 runtime cleanup failed");
  }
  return result as T;
}

async function removeRoots(roots: readonly string[]): Promise<unknown[]> {
  const failures: unknown[] = [];
  for (const root of roots) {
    try {
      await rm(root, { recursive: true, force: true });
    } catch (error) {
      failures.push(error);
    }
  }
  return failures;
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  if (process.argv.includes("--help")) printUsage();
  else await runProductionExample();
}
