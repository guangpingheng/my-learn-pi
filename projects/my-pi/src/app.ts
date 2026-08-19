import type { ModelProvider } from "../../../src/llm/provider.js";
import { CodingAgent, type EventSink, type UiEventSink } from "./agent/coding-agent.js";
import { Planner } from "./agent/planner.js";
import type { ApprovalPolicy, ExtensionHost, ToolRegistry } from "./agent/task-loop.js";
import { resolveConfig, type AppConfig, type ProjectConfig } from "./config/config.js";
import { SessionManager } from "./session/session-manager.js";
import {
  ApprovalPolicy as FinalApprovalPolicy,
  type ApprovalPrompter,
} from "./approvals/approval-policy.js";
import { TerminalPrompter } from "./approvals/terminal-prompter.js";
import { createFinalToolRegistry } from "./tools/tool-registry.js";
import { SnapshotStore } from "./workspace/snapshots.js";

export interface CreateAppOptions {
  config: AppConfig;
  provider: ModelProvider;
  registry?: ToolRegistry;
  sessionManager?: SessionManager;
  planner?: Planner;
  approval?: ApprovalPolicy;
  approvalPrompter?: ApprovalPrompter;
  extensionHostFactory?: () => ExtensionHost;
  eventSinkFactory?: () => EventSink;
  uiEventSinkFactory?: () => UiEventSink;
  snapshotStore?: SnapshotStore;
}

export interface MyPiApp {
  readonly config: AppConfig;
  readonly agent: CodingAgent;
  readonly sessionManager: SessionManager;
  run(
    task: string,
    options?: Parameters<CodingAgent["run"]>[1],
  ): ReturnType<CodingAgent["run"]>;
}

export function createApp(options: CreateAppOptions): MyPiApp {
  const registry =
    options.registry ?? createFinalToolRegistry(options.config.workspaceRoot);
  const sessionManager =
    options.sessionManager ?? new SessionManager({ root: options.config.sessionRoot });
  const planner =
    options.planner ?? new Planner({ allowedTools: () => registry.schemas() });
  const agent = new CodingAgent({
    config: options.config,
    provider: options.provider,
    registry,
    planner,
    sessionManager,
    approval:
      options.approval ??
      new FinalApprovalPolicy({
        mode: options.config.approvalMode,
        runMode: options.config.runMode,
        prompter: options.approvalPrompter ?? new TerminalPrompter(),
      }),
    extensionHostFactory: options.extensionHostFactory,
    eventSinkFactory: options.eventSinkFactory,
    uiEventSinkFactory: options.uiEventSinkFactory,
    snapshotStore:
      options.snapshotStore ??
      new SnapshotStore({ root: options.config.workspaceRoot }),
  });
  return {
    config: options.config,
    agent,
    sessionManager,
    run: (task, runOptions) => agent.run(task, runOptions),
  };
}

export function createConfiguredApp(
  provider: ModelProvider,
  argv: string[] = [],
  env: NodeJS.ProcessEnv = process.env,
  projectConfig: ProjectConfig = {},
  registry?: ToolRegistry,
): MyPiApp {
  return createApp({
    config: resolveConfig(argv, env, projectConfig),
    provider,
    registry,
  });
}
