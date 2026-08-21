import { stderr, stdin, stdout } from "node:process";
import { pathToFileURL } from "node:url";

import { OpenAICompatibleProvider } from "../../../src/llm/openai-compatible-provider.js";
import type { StreamEvent } from "../../../src/protocol/events.js";
import type { CustomUIRequest } from "../../../src/pi-runtime/resources/extension-api.js";
import type {
  ExtensionFactory,
  ExtensionHostOptions as RuntimeExtensionHostOptions,
  ExtensionUIHandlers,
} from "../../../src/pi-runtime/resources/extension-host.js";
import { createApp, type CreateAppOptions, type MyPiApp } from "./app.js";
import type { ApprovalMode, RunMode } from "./config/config.js";
import { resolveConfig, type AppConfig } from "./config/config.js";
import { TerminalPrompter } from "./approvals/terminal-prompter.js";
import { PiTuiAdapter, type PiTuiHandle } from "./tui/pi-tui-adapter.js";

const modes = ["explain", "edit", "implement"] as const;
const approvals = ["safe", "auto-edit", "full-auto"] as const;
const valueFlags = new Set([
  "--api-key",
  "--approval",
  "--base-url",
  "--context-budget",
  "--max-tool-calls",
  "--max-turns",
  "--model",
  "--mode",
  "--repair-budget",
  "--request-timeout-ms",
  "--resume",
  "--session-root",
  "--workspace",
]);
const booleanFlags = new Set(["--help", "--json"]);

export class CliArgumentError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "CliArgumentError";
  }
}

export interface CliArguments {
  task?: string;
  resume?: string;
  mode: RunMode;
  approval: ApprovalMode;
  json: boolean;
  help: boolean;
  workspaceRoot: string;
  configArgv: string[];
}

export interface CliParseContext {
  cwd?: string;
  interactive?: boolean;
}

export interface SignalHandlers {
  on(signal: "SIGINT", listener: () => void): unknown;
  off(signal: "SIGINT", listener: () => void): unknown;
}

export interface CliDependencies {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  interactive?: boolean;
  provider?: CreateAppOptions["provider"];
  providerFactory?: (config: AppConfig) => CreateAppOptions["provider"];
  createApp?: (options: CreateAppOptions) => MyPiApp;
  mountTui?: (options: {
    signal: AbortSignal;
    onAbort: () => void;
  }) => Promise<PiTuiHandle>;
  signalHandlers?: SignalHandlers;
  extensions?: readonly ExtensionFactory[];
  extensionHostOptions?: Omit<RuntimeExtensionHostOptions, "extensions">;
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
}

function valueFor(
  argv: string[],
  index: number,
  flag: string,
): { value: string; nextIndex: number } {
  const argument = argv[index];
  const inline = argument?.slice(flag.length + 1);
  if (argument?.startsWith(`${flag}=`)) {
    if (!inline) throw new CliArgumentError(`${flag} requires a value`);
    return { value: inline, nextIndex: index };
  }
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new CliArgumentError(`${flag} requires a value`);
  }
  return { value, nextIndex: index + 1 };
}

function enumArgument<T extends string>(
  value: string,
  values: readonly T[],
  name: string,
): T {
  if (!values.includes(value as T)) {
    throw new CliArgumentError(`${name} must be one of: ${values.join(", ")}`);
  }
  return value as T;
}

export function parseCliArgs(
  argv: string[] = [],
  context: CliParseContext = {},
): CliArguments {
  const configArgv: string[] = [];
  const taskParts: string[] = [];
  let resume: string | undefined;
  let mode: RunMode = "explain";
  let approval: ApprovalMode = "safe";
  let json = false;
  let help = false;
  let workspaceRoot = context.cwd ?? process.cwd();

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]!;
    const flag = argument.includes("=")
      ? argument.slice(0, argument.indexOf("="))
      : argument;
    if (booleanFlags.has(flag)) {
      if (argument.includes("=")) {
        throw new CliArgumentError(`${flag} does not accept a value`);
      }
      if (flag === "--help") help = true;
      if (flag === "--json") json = true;
      if (flag === "--json") configArgv.push("--output", "json");
      continue;
    }
    if (valueFlags.has(flag)) {
      const parsed = valueFor(argv, index, flag);
      index = parsed.nextIndex;
      configArgv.push(flag, parsed.value);
      if (flag === "--resume") resume = parsed.value;
      if (flag === "--mode") mode = enumArgument(parsed.value, modes, "mode");
      if (flag === "--approval")
        approval = enumArgument(parsed.value, approvals, "approval");
      if (flag === "--workspace") workspaceRoot = parsed.value;
      continue;
    }
    if (argument.startsWith("--")) {
      throw new CliArgumentError(`unknown argument: ${argument}`);
    }
    taskParts.push(argument);
  }

  const task = taskParts.join(" ").trim() || undefined;
  if (!help && !task && !resume && !context.interactive) {
    throw new CliArgumentError("task is required unless --resume is provided");
  }
  return {
    task,
    resume,
    mode,
    approval,
    json,
    help,
    workspaceRoot,
    configArgv,
  };
}

function writeLine(stream: NodeJS.WritableStream, value: string): void {
  stream.write(`${value}\n`);
}

function writeJson(stream: NodeJS.WritableStream, value: unknown): void {
  writeLine(stream, JSON.stringify(value));
}

function writeTextEvent(stream: NodeJS.WritableStream, event: StreamEvent): void {
  if (event.type === "text-delta") {
    stream.write(event.text);
    return;
  }
  writeLine(
    stream,
    `[${event.type}] ${event.type === "done" ? event.reason : JSON.stringify(event)}`,
  );
}

function exitCodeForReason(reason: string): number {
  if (reason === "aborted") return 130;
  return reason === "completed" || reason === "stop" ? 0 : 1;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function runCli(
  argv: string[] = [],
  dependencies: CliDependencies = {},
): Promise<number> {
  const output = dependencies.stdout ?? stdout;
  const errors = dependencies.stderr ?? stderr;
  const interactive = dependencies.interactive ?? Boolean(stdin.isTTY);
  let parsed: CliArguments | undefined;
  try {
    parsed = parseCliArgs(argv, { cwd: dependencies.cwd, interactive });
    if (parsed.help) {
      writeLine(
        output,
        "Usage: my-pi [task] [--resume <session>] [--mode explain|edit|implement] [--approval safe|auto-edit|full-auto] [--json]",
      );
      return 0;
    }
  } catch (error) {
    if (argv.includes("--json"))
      writeJson(output, { type: "error", message: errorMessage(error) });
    else writeLine(errors, `Argument error: ${errorMessage(error)}`);
    return 2;
  }

  let config: AppConfig;
  try {
    config = resolveConfig(parsed.configArgv, dependencies.env, {
      outputMode: parsed.json ? "json" : undefined,
    });
  } catch (error) {
    if (parsed.json) writeJson(output, { type: "error", message: errorMessage(error) });
    else writeLine(errors, `Configuration error: ${errorMessage(error)}`);
    return 2;
  }

  let provider: CreateAppOptions["provider"];
  try {
    provider =
      dependencies.provider ??
      dependencies.providerFactory?.(config) ??
      (() => {
        if (!config.apiKey)
          throw new CliArgumentError("OPENAI_API_KEY or --api-key is required");
        return new OpenAICompatibleProvider({
          apiKey: config.apiKey,
          baseUrl: config.baseUrl,
          model: config.model,
        });
      })();
  } catch (error) {
    if (parsed.json) writeJson(output, { type: "error", message: errorMessage(error) });
    else writeLine(errors, `Configuration error: ${errorMessage(error)}`);
    return 2;
  }

  const controller = new AbortController();
  const signalHandlers = dependencies.signalHandlers ?? (process as SignalHandlers);
  const onAbort = (): void => controller.abort(new Error("User cancelled"));
  let tui: PiTuiHandle | undefined;
  let reason = "completed";
  let toolFailure = false;
  try {
    signalHandlers.on("SIGINT", onAbort);
    if (!parsed.json && interactive) {
      tui = await (dependencies.mountTui ?? PiTuiAdapter.mount)({
        signal: controller.signal,
        onAbort,
      });
    }
    const application = (dependencies.createApp ?? createApp)({
      config,
      provider,
      extensions: dependencies.extensions,
      extensionHostOptions: {
        ...dependencies.extensionHostOptions,
        ui: {
          ...(tui ? createTuiExtensionUi(tui) : {}),
          ...dependencies.extensionHostOptions?.ui,
        },
        uiRequestSink:
          dependencies.extensionHostOptions?.uiRequestSink ??
          (!tui && parsed.json
            ? async (request: CustomUIRequest) => {
                writeJson(output, { type: "extension-ui-request", request });
                return undefined;
              }
            : undefined),
      },
      approvalPrompter: tui ?? new TerminalPrompter({ interactive }),
      uiEventSinkFactory: tui ? () => async (event) => tui?.consume(event) : undefined,
    });
    const repl = !parsed.task && interactive && !parsed.json;
    const sessionId = parsed.resume ?? (repl ? `repl-${Date.now()}` : undefined);
    let firstRound = true;
    while (true) {
      const task = repl ? await tui!.prompt() : parsed.task;
      if (task === null || (repl && (!task || !task.trim()))) break;
      for await (const event of application.run(task ?? "", {
        sessionId,
        resume: parsed.resume !== undefined || (!firstRound && repl),
        signal: controller.signal,
      })) {
        if (event.type === "done") reason = event.reason;
        if (event.type === "tool-result" && event.isError) toolFailure = true;
        if (tui) tui.consume(event);
        else if (parsed.json) writeJson(output, event);
        else writeTextEvent(output, event);
      }
      firstRound = false;
      if (!repl) break;
    }
    return controller.signal.aborted
      ? 130
      : toolFailure
        ? 1
        : exitCodeForReason(reason);
  } catch (error) {
    if (controller.signal.aborted) return 130;
    if (parsed.json) writeJson(output, { type: "error", message: errorMessage(error) });
    else writeLine(errors, `Task error: ${errorMessage(error)}`);
    return 1;
  } finally {
    signalHandlers.off("SIGINT", onAbort);
    tui?.close();
  }
}

function createTuiExtensionUi(tui: PiTuiHandle): ExtensionUIHandlers {
  const prompt = async (title: string): Promise<string | undefined> => {
    tui.consume({ type: "tool-progress", message: `[extension] ${title}` });
    return (await tui.prompt()) ?? undefined;
  };
  return {
    notify: async (message) => {
      tui.consume({ type: "tool-progress", message: `[extension] ${message}` });
    },
    status: async (key, value) => {
      tui.consume({
        type: "tool-progress",
        message: `[extension:${key}] ${value ?? ""}`,
      });
    },
    widget: async (id, content) => {
      tui.consume({
        type: "tool-progress",
        message: `[extension:${id}] ${content ?? ""}`,
      });
    },
    input: (title) => prompt(title),
    confirm: async (title, message) => {
      const answer = await prompt(message ? `${title}: ${message}` : title);
      return answer !== undefined && /^(?:y|yes)$/iu.test(answer.trim());
    },
    select: async (title, options) => {
      const answer = await prompt(`${title} [${options.join(", ")}]`);
      if (answer === undefined) return undefined;
      const index = Number.parseInt(answer, 10);
      return Number.isInteger(index) && index >= 0 && index < options.length
        ? options[index]
        : options.find((option) => option === answer);
    },
    custom: async (request) => {
      const answer = await prompt(request.title);
      if (answer === undefined) return undefined;
      try {
        return JSON.parse(answer) as unknown;
      } catch {
        return answer;
      }
    },
  };
}

export function cliMain(argv: string[] = process.argv.slice(2)): Promise<number> {
  return runCli(argv);
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  cliMain().then((code) => {
    process.exitCode = code;
  });
}
