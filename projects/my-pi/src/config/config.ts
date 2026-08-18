import { resolve } from "node:path";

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
  sessionRoot: string;
  outputMode: OutputMode;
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
  const workspaceRoot = resolve(
    first(
      cliValue(argv, "--workspace"),
      env.MY_PI_WORKSPACE,
      projectConfig.workspaceRoot,
      defaults.workspaceRoot,
    )!,
  );
  const sessionRoot = resolve(
    workspaceRoot,
    first(
      cliValue(argv, "--session-root"),
      env.MY_PI_SESSION_ROOT,
      projectConfig.sessionRoot,
      ".my-pi/sessions",
    )!,
  );
  const maxTurns =
    numberValue(
      first(cliValue(argv, "--max-turns"), env.MY_PI_MAX_TURNS),
      "maxTurns",
    ) ??
    numberValue(projectConfig.maxTurns, "maxTurns") ??
    defaults.maxTurns;
  const maxToolCalls =
    numberValue(
      first(cliValue(argv, "--max-tool-calls"), env.MY_PI_MAX_TOOL_CALLS),
      "maxToolCalls",
    ) ??
    numberValue(projectConfig.maxToolCalls, "maxToolCalls") ??
    defaults.maxToolCalls;
  const repairBudget =
    nonNegativeNumberValue(
      first(cliValue(argv, "--repair-budget"), env.MY_PI_REPAIR_BUDGET),
      "repairBudget",
    ) ??
    nonNegativeNumberValue(projectConfig.repairBudget, "repairBudget") ??
    defaults.repairBudget;
  const requestTimeoutMs =
    numberValue(
      first(cliValue(argv, "--request-timeout-ms"), env.MY_PI_REQUEST_TIMEOUT_MS),
      "requestTimeoutMs",
    ) ??
    numberValue(projectConfig.requestTimeoutMs, "requestTimeoutMs") ??
    defaults.requestTimeoutMs;

  return {
    workspaceRoot,
    apiKey: first(
      cliValue(argv, "--api-key"),
      env.OPENAI_API_KEY,
      projectConfig.apiKey,
    ),
    baseUrl: first(
      cliValue(argv, "--base-url"),
      env.OPENAI_BASE_URL,
      projectConfig.baseUrl,
      defaults.baseUrl,
    )!,
    model: first(
      cliValue(argv, "--model"),
      env.OPENAI_MODEL,
      projectConfig.model,
      defaults.model,
    )!,
    approvalMode:
      enumValue(
        first(cliValue(argv, "--approval"), env.MY_PI_APPROVAL),
        ["safe", "auto-edit", "full-auto"],
        "approvalMode",
      ) ??
      enumValue(
        projectConfig.approvalMode,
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
      enumValue(projectConfig.runMode, ["explain", "edit", "implement"], "runMode") ??
      defaults.runMode,
    maxTurns,
    maxToolCalls,
    repairBudget,
    requestTimeoutMs,
    sessionRoot,
    outputMode:
      enumValue(
        first(cliValue(argv, "--output"), env.MY_PI_OUTPUT),
        ["text", "json"],
        "outputMode",
      ) ??
      enumValue(projectConfig.outputMode, ["text", "json"], "outputMode") ??
      defaults.outputMode,
  };
}
