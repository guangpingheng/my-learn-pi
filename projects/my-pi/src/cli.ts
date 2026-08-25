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
import type { ApprovalMode } from "./config/config.js";
import { resolveConfig, type AppConfig } from "./config/config.js";
import { TerminalPrompter } from "./approvals/terminal-prompter.js";
import { PiTuiAdapter, type PiTuiHandle } from "./tui/pi-tui-adapter.js";
import { RpcServer } from "../../../src/pi-runtime/transport/rpc-server.js";
import { createAgentSession } from "../../../src/pi-runtime/transport/sdk.js";
import {
  JsonEventWriter,
  redactText,
  sanitizeJsonEvent,
} from "../../../src/pi-runtime/transport/json-events.js";

const modes = ["explain", "edit", "implement", "json", "rpc"] as const;
type CliMode = (typeof modes)[number];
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
  mode: CliMode;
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
  input?: AsyncIterable<string | Uint8Array>;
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
  let mode: CliMode = "explain";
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
      if (flag === "--resume") resume = parsed.value;
      if (flag === "--mode") {
        mode = enumArgument(parsed.value, modes, "mode");
        if (mode === "json") {
          json = true;
          configArgv.push("--output", "json");
        } else if (mode === "rpc") {
          configArgv.push("--output", "text");
        } else {
          configArgv.push(flag, parsed.value);
        }
      } else {
        configArgv.push(flag, parsed.value);
      }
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
  if (!help && !task && !resume && !context.interactive && mode !== "rpc") {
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

function writeJsonEvent(stream: NodeJS.WritableStream, value: unknown): void {
  new JsonEventWriter({ sink: (line) => stream.write(line) }).write(value);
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
        "Usage: my-pi [task] [--resume <session>] [--mode explain|edit|implement|json|rpc] [--approval safe|auto-edit|full-auto] [--json]",
      );
      return 0;
    }
  } catch (error) {
    if (jsonModeRequested(argv))
      writeJsonEvent(output, { type: "error", message: errorMessage(error) });
    else writeLine(errors, `Argument error: ${errorMessage(error)}`);
    return 2;
  }

  let config: AppConfig;
  try {
    config = resolveConfig(parsed.configArgv, dependencies.env, {
      outputMode: parsed.json ? "json" : undefined,
    });
  } catch (error) {
    if (parsed.json)
      writeJsonEvent(output, { type: "error", message: errorMessage(error) });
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
    if (parsed.json)
      writeJsonEvent(output, { type: "error", message: errorMessage(error) });
    else writeLine(errors, `Configuration error: ${errorMessage(error)}`);
    return 2;
  }

  const controller = new AbortController();
  const outputWriter = new BoundedOutputWriter(output);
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
          (!tui && (parsed.json || parsed.mode === "rpc")
            ? async (request: CustomUIRequest) => {
                if (parsed.mode === "rpc") {
                  const event = sanitizeJsonEvent({
                    type: "extension-ui-request",
                    request,
                  });
                  await outputWriter.write(
                    JSON.stringify({
                      jsonrpc: "2.0",
                      method: "extension-ui-request",
                      params: {
                        request:
                          event?.type === "extension-ui-request" ? event.request : {},
                      },
                    }),
                  );
                } else {
                  await writeJsonEventAwait(outputWriter, {
                    type: "extension-ui-request",
                    request,
                  });
                }
                return undefined;
              }
            : undefined),
      },
      approvalPrompter:
        tui ??
        new TerminalPrompter({
          interactive: interactive && !parsed.json && parsed.mode !== "rpc",
        }),
      uiEventSinkFactory: tui ? () => async (event) => tui?.consume(event) : undefined,
    });
    if (parsed.mode === "rpc") {
      const session = await createAgentSession({
        app: application,
        workspaceRoot: config.workspaceRoot,
        inMemory: true,
      });
      const rpcServer = new RpcServer({ session });
      try {
        const pendingResponses = new Set<Promise<void>>();
        for await (const line of strictLfLines(dependencies.input ?? stdin)) {
          const response = writeRpcResponses(rpcServer, line, outputWriter);
          pendingResponses.add(response);
          void response.finally(() => pendingResponses.delete(response));
          if (isAbortRequestLine(line)) await response;
          else if (pendingResponses.size >= 32) await Promise.race(pendingResponses);
        }
        await Promise.all(pendingResponses);
      } catch (error) {
        writeJson(output, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: redactText(errorMessage(error)) },
        });
      } finally {
        await session.close();
      }
      return 0;
    }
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
        else if (parsed.json) await writeJsonEventAwait(outputWriter, event);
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
    if (parsed.json)
      await writeJsonEventAwait(outputWriter, {
        type: "error",
        message: errorMessage(error),
      });
    else writeLine(errors, `Task error: ${errorMessage(error)}`);
    return 1;
  } finally {
    signalHandlers.off("SIGINT", onAbort);
    tui?.close();
  }
}

async function writeRpcResponses(
  server: RpcServer,
  line: string,
  output: BoundedOutputWriter,
): Promise<void> {
  for await (const response of server.handleLine(line))
    await output.write(JSON.stringify(response));
}

async function writeJsonEventAwait(
  output: BoundedOutputWriter,
  value: unknown,
): Promise<void> {
  const event = sanitizeJsonEvent(value);
  if (event === undefined)
    throw new TypeError("Event does not match the JSON event schema");
  await output.write(JSON.stringify(event));
}

class BoundedOutputWriter {
  private tail = Promise.resolve();

  public constructor(private readonly stream: NodeJS.WritableStream) {}

  public write(value: string): Promise<void> {
    const operation = this.tail.then(async () => {
      if (this.stream.write(`${value}\n`)) return;
      await new Promise<void>((resolve, reject) => {
        const writable = this.stream as NodeJS.WritableStream & {
          once(event: "drain" | "error", listener: (...args: unknown[]) => void): void;
          removeListener(
            event: "drain" | "error",
            listener: (...args: unknown[]) => void,
          ): void;
        };
        const onDrain = (): void => finish(resolve);
        const onError = (error: unknown): void => finish(() => reject(error));
        const finish = (callback: () => void): void => {
          writable.removeListener("drain", onDrain);
          writable.removeListener("error", onError);
          callback();
        };
        writable.once("drain", onDrain);
        writable.once("error", onError);
      });
    });
    this.tail = operation.catch(() => undefined);
    return operation;
  }
}

function isAbortRequestLine(line: string): boolean {
  try {
    const value = JSON.parse(line) as { method?: unknown };
    return typeof value.method === "string" && /(?:^|[./])abort$/u.test(value.method);
  } catch {
    return false;
  }
}

async function* strictLfLines(
  input: AsyncIterable<string | Uint8Array>,
): AsyncIterable<string> {
  let buffer = "";
  const decoder = new TextDecoder();
  for await (const chunk of input) {
    buffer +=
      typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      yield buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }
  buffer += decoder.decode();
  if (buffer.length > 0) yield `${buffer}\r`;
}

function jsonModeRequested(argv: readonly string[]): boolean {
  return (
    argv.includes("--json") ||
    argv.some(
      (argument, index) =>
        argument === "--mode=json" ||
        (argument === "--mode" && argv[index + 1] === "json"),
    )
  );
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
