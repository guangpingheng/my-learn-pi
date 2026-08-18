import { pathToFileURL } from "node:url";

import { FakeProvider } from "../../../src/testing/fake-provider.js";
import type { StreamEvent } from "../../../src/protocol/events.js";
import type { Message } from "../../../src/protocol/messages.js";
import { runAgentLoop } from "../s01-agent-loop/main.js";
import type { Extension, ExtensionErrorEvent, ExtensionEvent } from "./extension.js";
import { ExtensionHost } from "./extension-host.js";

export type LocalCommandHandler = (args: string[]) => string | Promise<string>;

export class LocalCommandRegistry {
  private readonly handlers = new Map<string, LocalCommandHandler>();

  public register(name: string, handler: LocalCommandHandler): void {
    if (!name.startsWith("/")) {
      throw new Error("local command names must start with '/'");
    }
    if (this.handlers.has(name)) {
      throw new Error(`local command already registered: ${name}`);
    }
    this.handlers.set(name, handler);
  }

  public async run(input: string): Promise<string> {
    const parts = input.trim().split(/\s+/u);
    const name = parts.shift();
    if (!name) {
      throw new Error("local command is empty");
    }
    const handler = this.handlers.get(name);
    if (!handler) {
      throw new Error(`unknown local command: ${name}`);
    }
    return handler(parts);
  }
}

export function createCommandExtension(
  registry: LocalCommandRegistry,
  name: string,
  handler: LocalCommandHandler,
): Extension {
  return {
    name: `command:${name}`,
    onSessionStart: () => registry.register(name, handler),
  };
}

export type LogSink = (line: string) => void;

export interface StructuredLogger extends Extension {
  onError: (event: ExtensionErrorEvent) => void;
}

export interface SerializedError {
  name: string;
  message: string;
  stack: string;
}

export function normalizeError(error: unknown): SerializedError {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack ?? `${error.name}: ${error.message}`,
    };
  }

  return {
    name: "NonErrorThrow",
    message: String(error),
    stack: "",
  };
}

export function createStructuredLogger(
  write: LogSink = (line) => console.log(line),
): StructuredLogger {
  const log = (event: ExtensionEvent): void => {
    const record: Record<string, unknown> = {
      level: "info",
      event: event.type,
    };
    if (event.type === "session-start") {
      record.sessionId = event.sessionId;
    } else if (event.type === "after-model") {
      record.streamEvent = event.event.type;
    } else if (event.type === "before-tool") {
      record.toolCallId = event.toolCall.id;
      record.tool = event.toolCall.name;
    } else if (event.type === "after-tool") {
      record.toolCallId = event.toolCall.id;
      record.tool = event.toolCall.name;
      record.isError = event.result.isError ?? false;
    } else if (event.type === "session-end") {
      record.reason = event.reason;
    }
    write(JSON.stringify(record));
  };

  const logError = (event: ExtensionErrorEvent): void => {
    write(
      JSON.stringify({
        level: "error",
        event: event.type,
        extension: event.extension,
        hook: event.hook,
        sourceEvent: event.event.type,
        error: normalizeError(event.error),
      }),
    );
  };

  return {
    name: "structured-logger",
    onSessionStart: log,
    onBeforeModel: log,
    onAfterModel: log,
    onBeforeTool: log,
    onAfterTool: log,
    onSessionEnd: log,
    onError: logError,
  };
}

export interface ExtensionsExampleOptions {
  write?: LogSink;
}

export async function runExtensionsExample(
  options: ExtensionsExampleOptions = {},
): Promise<void> {
  const write = options.write ?? ((line: string) => console.log(line));
  const commands = new LocalCommandRegistry();
  const logger = createStructuredLogger(write);
  const host = new ExtensionHost({
    onError: logger.onError,
  });
  host.register(logger);
  host.register(
    createCommandExtension(commands, "/hello", () => "你好，这个命令来自扩展。"),
  );

  try {
    const messages: Message[] = [{ role: "user", content: "介绍扩展生命周期" }];
    await host.emit({ type: "session-start", sessionId: "s07-demo" });
    await host.emit({ type: "before-model", messages });

    const provider = new FakeProvider([
      { type: "text-delta", text: "扩展通过事件观察 Agent。" },
      { type: "done", reason: "stop" },
    ]);
    const result = await runAgentLoop(provider, messages, {
      onEvent: (event: StreamEvent) => host.emit({ type: "after-model", event }),
    });

    await host.emit({ type: "session-end", reason: result.stopReason });
    write(`本地命令 /hello: ${await commands.run("/hello")}`);
  } finally {
    await host.close();
  }
}

function printUsage(): void {
  console.log(`S07 Extensions

用法:
  npm run s07 -- --help
  npm run s07

本章展示 Extension、生命周期钩子、失败隔离、结构化日志和本地命令扩展。
--help 不读取凭据、不修改项目，也不会执行外部命令。
`);
}

const isMainModule =
  process.argv[1] !== undefined &&
  pathToFileURL(process.argv[1]).href === import.meta.url;

if (isMainModule) {
  if (process.argv.includes("--help")) {
    printUsage();
  } else {
    runExtensionsExample().catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
  }
}
