import { resolve } from "node:path";
import { readFileSync } from "node:fs";

export type ApprovalMode = "safe" | "auto-edit" | "full-auto";
export type RunMode = "explain" | "edit" | "implement";
export type OutputMode = "text" | "json";

export interface ProjectConfig {
  workspaceRoot?: string;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  approvalMode?: ApprovalMode;
  runMode?: RunMode;
  maxTurns?: number;
  maxToolCalls?: number;
  repairBudget?: number;
  requestTimeoutMs?: number;
  contextBudgetTokens?: number;
  sessionRoot?: string;
  outputMode?: OutputMode;
}

export interface AppConfig {
  workspaceRoot: string;
  apiKey?: string;
  baseUrl: string;
  model: string;
  approvalMode: ApprovalMode;
  runMode: RunMode;
  maxTurns: number;
  maxToolCalls: number;
  repairBudget: number;
  requestTimeoutMs: number;
  contextBudgetTokens: number;
  sessionRoot: string;
  outputMode: OutputMode;
}

export function loadProjectConfig(workspaceRoot: string): ProjectConfig {
  try {
    const value: unknown = JSON.parse(
      readFileSync(resolve(workspaceRoot, "my-pi.config.json"), "utf8"),
    );
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error("my-pi.config.json must contain a JSON object");
    }
    return value as ProjectConfig;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    if (error instanceof SyntaxError) {
      throw new Error("my-pi.config.json is not valid JSON", { cause: error });
    }
    throw error;
  }
}

const defaults: Required<Omit<AppConfig, "apiKey" | "sessionRoot">> = {
  workspaceRoot: process.cwd(),
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-4o-mini",
  approvalMode: "safe",
  runMode: "explain",
  maxTurns: 12,
  maxToolCalls: 32,
  repairBudget: 2,
  requestTimeoutMs: 120_000,
  contextBudgetTokens: 12_000,
  outputMode: "text",
};

function valueAfter(argv: string[], name: string): string | undefined {
  const prefix = `${name}=`;
  const inline = argv.find((value) => value.startsWith(prefix));
  if (inline) {
    return inline.slice(prefix.length);
  }
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

function cliValue(argv: string[], name: string): string | undefined {
  const value = valueAfter(argv, name);
  if (value === undefined || value.startsWith("--")) {
    return undefined;
  }
  return value.trim() || undefined;
}

function numberValue(
  value: string | number | undefined,
  name: string,
): number | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }
  const result = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(result) || result < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return result;
}

function nonNegativeNumberValue(
  value: string | number | undefined,
  name: string,
): number | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }
  const result = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(result) || result < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return result;
}

function enumValue<T extends string>(
  value: string | undefined,
  values: readonly T[],
  name: string,
): T | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!values.includes(value as T)) {
    throw new Error(`${name} must be one of: ${values.join(", ")}`);
  }
  return value as T;
}

function first(...values: (string | undefined)[]): string | undefined {
  return values.find((value) => value !== undefined && value.trim() !== "")?.trim();
}

export function resolveConfig(
  argv: string[] = [],
  env: NodeJS.ProcessEnv = process.env,
  projectConfig: ProjectConfig = {},
): AppConfig {
  const candidateWorkspace = resolve(
    first(
      cliValue(argv, "--workspace"),
      env.MY_PI_WORKSPACE,
      projectConfig.workspaceRoot,
      defaults.workspaceRoot,
    )!,
  );
  const effectiveProject = {
    ...loadProjectConfig(candidateWorkspace),
    ...projectConfig,
  };
  const workspaceRoot = resolve(
    first(
      cliValue(argv, "--workspace"),
      env.MY_PI_WORKSPACE,
      effectiveProject.workspaceRoot,
      defaults.workspaceRoot,
    )!,
  );
  const sessionRoot = resolve(
    workspaceRoot,
    first(
      cliValue(argv, "--session-root"),
      env.MY_PI_SESSION_ROOT,
      effectiveProject.sessionRoot,
      ".my-pi/sessions",
    )!,
  );
  const maxTurns =
    numberValue(
      first(cliValue(argv, "--max-turns"), env.MY_PI_MAX_TURNS),
      "maxTurns",
    ) ??
    numberValue(effectiveProject.maxTurns, "maxTurns") ??
    defaults.maxTurns;
  const maxToolCalls =
    numberValue(
      first(cliValue(argv, "--max-tool-calls"), env.MY_PI_MAX_TOOL_CALLS),
      "maxToolCalls",
    ) ??
    numberValue(effectiveProject.maxToolCalls, "maxToolCalls") ??
    defaults.maxToolCalls;
  const repairBudget =
    nonNegativeNumberValue(
      first(cliValue(argv, "--repair-budget"), env.MY_PI_REPAIR_BUDGET),
      "repairBudget",
    ) ??
    nonNegativeNumberValue(effectiveProject.repairBudget, "repairBudget") ??
    defaults.repairBudget;
  const requestTimeoutMs =
    numberValue(
      first(cliValue(argv, "--request-timeout-ms"), env.MY_PI_REQUEST_TIMEOUT_MS),
      "requestTimeoutMs",
    ) ??
    numberValue(effectiveProject.requestTimeoutMs, "requestTimeoutMs") ??
    defaults.requestTimeoutMs;
  const contextBudgetTokens =
    numberValue(
      first(cliValue(argv, "--context-budget"), env.MY_PI_CONTEXT_BUDGET),
      "contextBudgetTokens",
    ) ??
    numberValue(effectiveProject.contextBudgetTokens, "contextBudgetTokens") ??
    defaults.contextBudgetTokens;

  return {
    workspaceRoot,
    apiKey: first(
      cliValue(argv, "--api-key"),
      env.OPENAI_API_KEY,
      effectiveProject.apiKey,
    ),
    baseUrl: first(
      cliValue(argv, "--base-url"),
      env.OPENAI_BASE_URL,
      effectiveProject.baseUrl,
      defaults.baseUrl,
    )!,
    model: first(
      cliValue(argv, "--model"),
      env.OPENAI_MODEL,
      effectiveProject.model,
      defaults.model,
    )!,
    approvalMode:
      enumValue(
        first(cliValue(argv, "--approval"), env.MY_PI_APPROVAL),
        ["safe", "auto-edit", "full-auto"],
        "approvalMode",
      ) ??
      enumValue(
        effectiveProject.approvalMode,
        ["safe", "auto-edit", "full-auto"],
        "approvalMode",
      ) ??
      defaults.approvalMode,
    runMode:
      enumValue(
        first(cliValue(argv, "--mode"), env.MY_PI_MODE),
        ["explain", "edit", "implement"],
        "runMode",
      ) ??
      enumValue(
        effectiveProject.runMode,
        ["explain", "edit", "implement"],
        "runMode",
      ) ??
      defaults.runMode,
    maxTurns,
    maxToolCalls,
    repairBudget,
    requestTimeoutMs,
    contextBudgetTokens,
    sessionRoot,
    outputMode:
      enumValue(
        first(cliValue(argv, "--output"), env.MY_PI_OUTPUT),
        ["text", "json"],
        "outputMode",
      ) ??
      enumValue(effectiveProject.outputMode, ["text", "json"], "outputMode") ??
      defaults.outputMode,
  };
}
