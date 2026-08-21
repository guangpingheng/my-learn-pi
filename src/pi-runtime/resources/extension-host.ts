import type {
  CustomUIRequest,
  ExtensionAPI,
  ExtensionCommand,
  ExtensionCommandContext,
  ExtensionCommandHandler,
  ExtensionCustomEntry,
  ExtensionEventName,
  ExtensionFlag,
  ExtensionHookHandler,
  ExtensionHookResult,
  ExtensionProvider,
  ExtensionShortcut,
  ExtensionTool,
  ExtensionToolContext,
  ExtensionUI,
} from "./extension-api.js";

export type ExtensionDispatchResult<Payload, Result> =
  | { action: "continue"; payload: Payload }
  | { action: "block"; reason?: string }
  | { action: "replace"; result: Result }
  | { action: "cancel"; reason?: string };

export interface ExtensionDefinition {
  name: string;
  setup(api: ExtensionAPI): void | Promise<void>;
  close?(): void | Promise<void>;
}

export type ExtensionFactory =
  ExtensionDefinition | ((api: ExtensionAPI) => void | Promise<void>);

export interface ExtensionError {
  type: "extension-error";
  extension: string;
  hook: string;
  event: ExtensionEventName | "load" | "close";
  error: unknown;
}

export interface ExtensionUIHandlers {
  notify?(message: string, level: "info" | "warning" | "error"): void | Promise<void>;
  status?(key: string, value: string | undefined): void | Promise<void>;
  widget?(id: string, content: string | undefined): void | Promise<void>;
  select?<T extends string>(
    title: string,
    options: readonly T[],
  ): T | undefined | Promise<T | undefined>;
  confirm?(title: string, message?: string): boolean | Promise<boolean>;
  input?(
    title: string,
    placeholder?: string,
  ): string | undefined | Promise<string | undefined>;
  custom?(request: CustomUIRequest): unknown | Promise<unknown>;
}

export interface ExtensionHostOptions {
  onError?: (error: ExtensionError) => void;
  persistEntry?: (entry: ExtensionCustomEntry) => unknown | Promise<unknown>;
  isIdle?: () => boolean;
  ui?: ExtensionUIHandlers;
  uiRequestSink?: (request: CustomUIRequest) => unknown | Promise<unknown>;
  extensions?: readonly ExtensionFactory[];
  trusted?: boolean;
}

export interface ExtensionToolExecutionContext {
  signal?: AbortSignal;
  workspaceRoot?: string;
  requestId?: string;
  sessionId?: string;
  controller?: AbortController;
}

interface RegisteredHook {
  extension: string;
  event: ExtensionEventName;
  handler: ExtensionHookHandler<unknown, unknown>;
}

interface LoadedExtension {
  name: string;
  close?: () => void | Promise<void>;
  cleanups: Array<() => void | Promise<void>>;
}

export class ExtensionHostBlockedError extends Error {
  public constructor(reason = "Extension blocked the operation") {
    super(reason);
    this.name = "ExtensionHostBlockedError";
  }
}

export class ExtensionHostCancelledError extends Error {
  public constructor(reason = "Extension cancelled the operation") {
    super(reason);
    this.name = "ExtensionHostCancelledError";
  }
}

export class ExtensionHost {
  private readonly hooks = new Map<ExtensionEventName, RegisteredHook[]>();
  private readonly toolsByName = new Map<string, ExtensionTool>();
  private readonly commandsByName = new Map<string, ExtensionCommandHandler>();
  private readonly shortcutsByName = new Map<string, ExtensionShortcut>();
  private readonly flagsByName = new Map<string, ExtensionFlag>();
  private readonly providersByName = new Map<string, ExtensionProvider>();
  private readonly loaded: LoadedExtension[] = [];
  private controller = new AbortController();
  private readonly options: ExtensionHostOptions;
  private loading: Promise<void> = Promise.resolve();
  private closed = false;
  private closing = false;

  public constructor(options: ExtensionHostOptions = {}) {
    this.options = options;
    if (options.extensions && options.extensions.length > 0) {
      this.loading = this.loadAll(options.extensions);
    }
  }

  public load(extension: ExtensionFactory): Promise<void>;
  public load(
    name: string,
    setup: (api: ExtensionAPI) => void | Promise<void>,
  ): Promise<void>;
  public load(
    extensionOrName: ExtensionFactory | string,
    setup?: (api: ExtensionAPI) => void | Promise<void>,
  ): Promise<void> {
    if (this.closed) return Promise.reject(new Error("ExtensionHost is closed"));
    const extension: ExtensionFactory =
      typeof extensionOrName === "string"
        ? { name: extensionOrName, setup: setup ?? (() => undefined) }
        : extensionOrName;
    const operation = this.loading.then(() => this.loadOne(extension));
    this.loading = operation.catch(() => undefined);
    return operation;
  }

  public async reload(extensions: readonly ExtensionFactory[] = []): Promise<void> {
    await this.close("reload");
    this.closed = false;
    this.closing = false;
    this.controller = new AbortController();
    this.loading = this.loadAll(extensions);
    await this.loading;
  }

  public async dispatch<Payload = unknown, Result = unknown>(
    event: ExtensionEventName,
    payload: Payload,
    context: ExtensionToolExecutionContext = {},
  ): Promise<ExtensionDispatchResult<Payload, Result>> {
    await this.loading;
    if (this.closed) return { action: "continue", payload };
    const signal = context.signal ?? this.controller.signal;
    if (signal.aborted) return { action: "cancel", reason: "aborted" };
    const operationController = context.controller ?? new AbortController();
    const onAbort = (): void => operationController.abort(signal.reason);
    if (signal !== operationController.signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    const operationSignal = operationController.signal;
    const extensionContext = this.createContext(context, operationSignal, () => {
      operationController.abort(new Error("Extension aborted the operation"));
    });
    let current = payload;
    try {
      for (const hook of [...(this.hooks.get(event) ?? [])]) {
        if (operationSignal.aborted) return { action: "cancel", reason: "aborted" };
        let result: ExtensionHookResult<Payload, Result> | void;
        try {
          result = (await hook.handler(current, extensionContext)) as
            ExtensionHookResult<Payload, Result> | undefined;
        } catch (error) {
          this.reportError({
            type: "extension-error",
            extension: hook.extension,
            hook: hook.event,
            event,
            error,
          });
          continue;
        }
        if (operationSignal.aborted) return { action: "cancel", reason: "aborted" };
        if (!result || result.action === "continue") continue;
        if (result.action === "transform") {
          current = result.payload;
          continue;
        }
        return result;
      }
      return { action: "continue", payload: current };
    } finally {
      if (signal !== operationController.signal) {
        signal.removeEventListener("abort", onAbort);
      }
    }
  }

  public async executeTool<Result = unknown>(
    name: string,
    input: Record<string, unknown>,
    context: ExtensionToolExecutionContext = {},
  ): Promise<Result> {
    await this.loading;
    const tool = this.toolsByName.get(name);
    if (!tool) throw new Error(`Unknown extension tool: ${name}`);
    const operationController = new AbortController();
    const callerSignal = context.signal ?? this.controller.signal;
    const onAbort = (): void => operationController.abort(callerSignal.reason);
    if (callerSignal.aborted) operationController.abort(callerSignal.reason);
    else callerSignal.addEventListener("abort", onAbort, { once: true });
    const operationContext = {
      ...context,
      signal: operationController.signal,
      controller: operationController,
    };
    const toolContext = this.createContext(context, operationController.signal, () => {
      operationController.abort(new Error("Extension aborted the operation"));
    });
    try {
      const start = await this.dispatch(
        "tool_execution_start",
        { name, input },
        operationContext,
      );
      assertAllowed(start);
      const startPayload = start.action === "replace" ? start.result : start.payload;
      if (!isToolCallPayload(startPayload)) {
        throw new TypeError(
          "tool_execution_start replacement must contain name and input",
        );
      }
      const call = await this.dispatch("tool_call", startPayload, operationContext);
      assertAllowed(call);
      const callPayload = call.action === "replace" ? call.result : call.payload;
      if (!isToolCallPayload(callPayload)) {
        throw new TypeError("tool_call replacement must contain name and input");
      }
      let result: unknown;
      try {
        result = await tool.execute(callPayload.input, toolContext);
      } catch (error) {
        await this.dispatch(
          "tool_execution_end",
          {
            name,
            input: callPayload.input,
            error: error instanceof Error ? error.message : String(error),
          },
          operationContext,
        );
        throw error;
      }
      const resultEvent = await this.dispatch(
        "tool_result",
        { name, input: callPayload.input, result },
        operationContext,
      );
      assertAllowed(resultEvent);
      if (resultEvent.action === "replace") result = resultEvent.result;
      else result = resultEvent.payload.result;
      await this.dispatch(
        "tool_execution_end",
        { name, input: callPayload.input, result },
        operationContext,
      );
      return result as Result;
    } finally {
      callerSignal.removeEventListener("abort", onAbort);
    }
  }

  public async executeCommand<T = unknown>(
    name: string,
    args = "",
    context: ExtensionToolExecutionContext = {},
  ): Promise<T> {
    await this.loading;
    const command = this.commandsByName.get(name);
    if (!command) throw new Error(`Unknown extension command: ${name}`);
    return (await command(
      args,
      this.createContext(context, context.signal ?? this.controller.signal, () => {
        if (context.signal === undefined)
          this.controller.abort(new Error("Extension aborted the command"));
      }) as ExtensionCommandContext,
    )) as T;
  }

  public tools(): ExtensionTool[] {
    return [...this.toolsByName.values()];
  }

  public commands(): string[] {
    return [...this.commandsByName.keys()];
  }

  public shortcuts(): string[] {
    return [...this.shortcutsByName.keys()];
  }

  public flags(): string[] {
    return [...this.flagsByName.keys()];
  }

  public providers(): string[] {
    return [...this.providersByName.keys()];
  }

  public ui(): ExtensionUI {
    return this.createUI();
  }

  public registerCommand(
    name: string,
    command: ExtensionCommandHandler | ExtensionCommand,
  ): () => void {
    this.assertOpen();
    this.assertName(name, "command", this.commandsByName);
    this.commandsByName.set(
      name,
      typeof command === "function" ? command : command.handler,
    );
    return () => this.commandsByName.delete(name);
  }

  public async emit(event: unknown): Promise<void> {
    if (!isLegacyEvent(event)) return;
    const mapped = legacyEvent(event);
    await this.dispatch(mapped.type, mapped.payload);
  }

  public async close(reason = "closed"): Promise<void> {
    if (this.closed || this.closing) return;
    this.closing = true;
    await this.dispatch("session_shutdown", { reason });
    this.controller.abort(reason);
    const failures: unknown[] = [];
    for (const extension of [...this.loaded].reverse()) {
      for (const cleanup of [...extension.cleanups].reverse()) {
        try {
          await cleanup();
        } catch (error) {
          failures.push(error);
        }
      }
      try {
        await extension.close?.();
      } catch (error) {
        failures.push(error);
      }
    }
    this.loaded.length = 0;
    this.hooks.clear();
    this.toolsByName.clear();
    this.commandsByName.clear();
    this.shortcutsByName.clear();
    this.flagsByName.clear();
    this.providersByName.clear();
    this.closed = true;
    this.closing = false;
    for (const error of failures) {
      this.reportError({
        type: "extension-error",
        extension: "<cleanup>",
        hook: "close",
        event: "close",
        error,
      });
    }
  }

  private async loadAll(extensions: readonly ExtensionFactory[]): Promise<void> {
    for (const extension of extensions) await this.loadOne(extension);
  }

  private async loadOne(extension: ExtensionFactory): Promise<void> {
    this.assertOpen();
    if (this.options.trusted === false) {
      throw new Error("Untrusted extensions cannot be executed");
    }
    const definition = normalizeDefinition(extension);
    if (this.loaded.some((item) => item.name === definition.name)) {
      throw new Error(`Duplicate extension: ${definition.name}`);
    }
    const loaded: LoadedExtension = { name: definition.name, cleanups: [] };
    const api = this.createAPI(definition.name, loaded);
    try {
      await definition.setup(api);
      loaded.close = definition.close;
      this.loaded.push(loaded);
    } catch (error) {
      for (const cleanup of loaded.cleanups.reverse()) await cleanup();
      this.reportError({
        type: "extension-error",
        extension: definition.name,
        hook: "load",
        event: "load",
        error,
      });
      throw error;
    }
  }

  private createAPI(extension: string, loaded: LoadedExtension): ExtensionAPI {
    return {
      registerTool: (tool) => this.registerTool(tool),
      registerCommand: (name, command) => this.registerCommand(name, command),
      registerShortcut: (name, command) => {
        this.assertOpen();
        this.assertName(name, "shortcut", this.shortcutsByName);
        this.shortcutsByName.set(name, command);
        return () => this.shortcutsByName.delete(name);
      },
      registerFlag: (name, flag) => {
        this.assertOpen();
        this.assertName(name, "flag", this.flagsByName);
        this.flagsByName.set(name, flag);
        return () => this.flagsByName.delete(name);
      },
      registerProvider: (
        nameOrProvider: string | ExtensionProvider,
        optionalProvider?: ExtensionProvider,
      ) => {
        this.assertOpen();
        const name =
          typeof nameOrProvider === "string" ? nameOrProvider : nameOrProvider.name;
        const provider =
          typeof nameOrProvider === "string" ? optionalProvider : nameOrProvider;
        if (!provider)
          throw new TypeError(`Extension provider requires a value: ${name}`);
        this.assertName(name, "provider", this.providersByName);
        this.providersByName.set(name, provider);
        return () => this.providersByName.delete(name);
      },
      on: (event, handler) => {
        this.assertOpen();
        const registered: RegisteredHook = {
          extension,
          event,
          handler: handler as ExtensionHookHandler<unknown, unknown>,
        };
        const hooks = this.hooks.get(event) ?? [];
        hooks.push(registered);
        this.hooks.set(event, hooks);
        return () => {
          const current = this.hooks.get(event);
          if (!current) return;
          const index = current.indexOf(registered);
          if (index >= 0) current.splice(index, 1);
        };
      },
      addCleanup: (cleanup) => {
        loaded.cleanups.push(cleanup);
        return () => {
          const index = loaded.cleanups.indexOf(cleanup);
          if (index >= 0) loaded.cleanups.splice(index, 1);
        };
      },
    };
  }

  private registerTool(tool: ExtensionTool): () => void {
    this.assertOpen();
    if (!tool.name) throw new TypeError("Extension tool requires a name");
    this.assertName(tool.name, "tool", this.toolsByName);
    this.toolsByName.set(tool.name, tool);
    return () => this.toolsByName.delete(tool.name);
  }

  private createContext(
    context: ExtensionToolExecutionContext,
    signal: AbortSignal,
    abort: () => void,
  ): ExtensionToolContext {
    return {
      ui: this.createUI(),
      signal,
      workspaceRoot: context.workspaceRoot,
      requestId: context.requestId,
      sessionId: context.sessionId,
      abort,
      isIdle: () => this.options.isIdle?.() ?? true,
      appendEntry: async (entry) => {
        await this.options.persistEntry?.(entry);
      },
    };
  }

  private createUI(): ExtensionUI {
    const ui = this.options.ui;
    return {
      notify: async (message, level = "info") => {
        await ui?.notify?.(message, level);
      },
      status: async (key, value) => {
        await ui?.status?.(key, value);
      },
      widget: async (id, content) => {
        await ui?.widget?.(id, content);
      },
      select: async (title, options) => await ui?.select?.(title, options),
      confirm: async (title, message) => (await ui?.confirm?.(title, message)) ?? false,
      input: async (title, placeholder) => await ui?.input?.(title, placeholder),
      custom: async (request) =>
        ((await ui?.custom?.(request)) ??
          (await this.options.uiRequestSink?.(request))) as never,
    };
  }

  private assertOpen(): void {
    if (this.closed || this.closing) throw new Error("ExtensionHost is closed");
  }

  private assertName<T>(name: string, kind: string, values: Map<string, T>): void {
    if (values.has(name)) throw new Error(`Duplicate extension ${kind}: ${name}`);
  }

  private reportError(error: ExtensionError): void {
    this.options.onError?.(error);
  }
}

function normalizeDefinition(extension: ExtensionFactory): ExtensionDefinition {
  if (typeof extension === "function") {
    return { name: extension.name || "anonymous-extension", setup: extension };
  }
  return extension;
}

function assertAllowed<Payload, Result>(
  result: ExtensionDispatchResult<Payload, Result>,
): asserts result is Exclude<
  ExtensionDispatchResult<Payload, Result>,
  { action: "block" } | { action: "cancel" }
> {
  if (result.action === "block") throw new ExtensionHostBlockedError(result.reason);
  if (result.action === "cancel") throw new ExtensionHostCancelledError(result.reason);
}

function isToolCallPayload(
  value: unknown,
): value is { name: string; input: Record<string, unknown> } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { name?: unknown }).name === "string" &&
    typeof (value as { input?: unknown }).input === "object" &&
    (value as { input: unknown }).input !== null
  );
}

interface LegacyEvent {
  type: string;
  [key: string]: unknown;
}

function isLegacyEvent(value: unknown): value is LegacyEvent {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as LegacyEvent).type === "string"
  );
}

function legacyEvent(event: LegacyEvent): {
  type: ExtensionEventName;
  payload: unknown;
} {
  const mapping: Record<string, ExtensionEventName> = {
    "session-start": "session_start",
    "session-end": "session_shutdown",
    "before-model": "before_agent_start",
    "after-model": "after_provider_response",
    "before-tool": "tool_execution_start",
    "after-tool": "tool_result",
  };
  return { type: mapping[event.type] ?? "input", payload: event };
}
