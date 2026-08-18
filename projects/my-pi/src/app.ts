import type { ModelProvider } from "../../../src/llm/provider.js";
import { CodingAgent, type EventSink } from "./agent/coding-agent.js";
import { Planner } from "./agent/planner.js";
import type { ApprovalPolicy, ExtensionHost, ToolRegistry } from "./agent/task-loop.js";
import { resolveConfig, type AppConfig, type ProjectConfig } from "./config/config.js";
import { SessionManager } from "./session/session-manager.js";

class EmptyToolRegistry implements ToolRegistry {
  public schemas() {
    return [];
  }

  public async execute(name: string): Promise<never> {
    void name;
    throw new Error(`No application tool registry is configured for "${name}"`);
  }
}

export interface CreateAppOptions {
  config: AppConfig;
  provider: ModelProvider;
  registry?: ToolRegistry;
  sessionManager?: SessionManager;
  planner?: Planner;
  approval?: ApprovalPolicy;
  extensionHostFactory?: () => ExtensionHost;
  eventSinkFactory?: () => EventSink;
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
  const registry = options.registry ?? new EmptyToolRegistry();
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
    approval: options.approval,
    extensionHostFactory: options.extensionHostFactory,
    eventSinkFactory: options.eventSinkFactory,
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
