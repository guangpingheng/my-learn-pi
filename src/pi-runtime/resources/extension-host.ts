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
  ExtensionUIErrorResult,
} from "./extension-api.js";

export const EXTENSION_UI_TIMEOUT_MS = 1_000;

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
  custom?(request: CustomUIRequest, signal?: AbortSignal): unknown | Promise<unknown>;
}

export interface ExtensionHostOptions {
  onError?: (error: ExtensionError) => void;
  persistEntry?: (entry: ExtensionCustomEntry) => unknown | Promise<unknown>;
  isIdle?: () => boolean;
  ui?: ExtensionUIHandlers;
  uiRequestSink?: (request: CustomUIRequest) => unknown | Promise<unknown>;
  uiTimeoutMs?: number;
  extensions?: readonly ExtensionFactory[];
  trusted?: boolean;
  reservedToolNames?: readonly string[];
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

export class ExtensionToolCollisionError extends Error {
  public constructor(name: string) {
    super(`Extension tool collides with built-in tool: ${name}`);
    this.name = "ExtensionToolCollisionError";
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
  private readonly activeControllers = new Set<AbortController>();
  private readonly activeCompletions = new Map<AbortController, Promise<void>>();
  private closed = false;
  private closing = false;

  public constructor(options: ExtensionHostOptions = {}) {
    this.options = options;
    if (options.extensions && options.extensions.length > 0) {
      this.loading = this.loadAll(options.extensions);
      void this.loading.catch(() => undefined);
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
    void this.loading.catch(() => undefined);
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
    if (signal.aborted)
      return { action: "cancel", reason: errorMessage(signal.reason) };
    const operationController = context.controller ?? new AbortController();
    const finishOperation = this.trackController(operationController);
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
          await this.reportError({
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
      finishOperation();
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
    const finishOperation = this.trackController(operationController);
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
    let result: unknown;
    let failed = false;
    let failure: unknown;
    let toolInput: Record<string, unknown> = input;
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
      toolInput = callPayload.input;
      result = await tool.execute(toolInput, toolContext);
      if (result === undefined)
        throw new TypeError("Extension tool returned undefined");
      const resultEvent = await this.dispatch(
        "tool_result",
        { name, input: toolInput, result },
        operationContext,
      );
      assertAllowed(resultEvent);
      if (resultEvent.action === "replace") result = resultEvent.result;
      else result = resultEvent.payload.result;
    } catch (error) {
      failed = true;
      failure = error;
    } finally {
      try {
        const end = await this.dispatch(
          "tool_execution_end",
          {
            name,
            input: toolInput,
            result,
            ...(failed ? { error: errorMessage(failure) } : {}),
          },
          { ...operationContext, signal: undefined, controller: undefined },
        );
        if (!failed) {
          assertAllowed(end);
          if (end.action === "replace") result = end.result;
          else result = end.payload.result ?? result;
        }
      } catch (error) {
        if (!failed) {
          failed = true;
          failure = error;
        }
      }
      callerSignal.removeEventListener("abort", onAbort);
      finishOperation();
    }
    if (failed) throw failure;
    return result as Result;
  }

  public async executeCommand<T = unknown>(
    name: string,
    args = "",
    context: ExtensionToolExecutionContext = {},
  ): Promise<T> {
    await this.loading;
    const command = this.commandsByName.get(name);
    if (!command) throw new Error(`Unknown extension command: ${name}`);
    const callerSignal = context.signal ?? this.controller.signal;
    const invocationController = new AbortController();
    const finishOperation = this.trackController(invocationController);
    const onAbort = (): void => invocationController.abort(callerSignal.reason);
    if (callerSignal.aborted) invocationController.abort(callerSignal.reason);
    else callerSignal.addEventListener("abort", onAbort, { once: true });
    try {
      return (await command(
        args,
        this.createContext(context, invocationController.signal, () => {
          invocationController.abort(new Error("Extension aborted the command"));
        }) as ExtensionCommandContext,
      )) as T;
    } finally {
      callerSignal.removeEventListener("abort", onAbort);
      finishOperation();
    }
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

  public async emit(
    event: unknown,
  ): Promise<ExtensionDispatchResult<unknown, unknown>> {
    if (!isLegacyEvent(event)) return { action: "continue", payload: event };
    const mapped = legacyEvent(event);
    if (!mapped) return { action: "continue", payload: event };
    return this.dispatch(mapped.type, mapped.payload);
  }

  public async close(reason = "closed"): Promise<void> {
    if (this.closed || this.closing) return;
    this.closing = true;
    const completions = [...this.activeCompletions.values()];
    for (const controller of this.activeControllers) {
      if (!controller.signal.aborted) controller.abort(reason);
    }
    await this.loading.catch(() => undefined);
    await Promise.allSettled(completions);
    this.loading = Promise.resolve();
    await this.dispatch("session_shutdown", { reason });
    this.controller.abort(reason);
    const failures: unknown[] = [];
    for (const extension of [...this.loaded].reverse()) {
      const cleanupResults = await Promise.allSettled(
        [...extension.cleanups]
          .reverse()
          .map((cleanup) => Promise.resolve().then(cleanup)),
      );
      for (const result of cleanupResults) {
        if (result.status === "rejected") failures.push(result.reason);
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
      await this.reportError({
        type: "extension-error",
        extension: "<cleanup>",
        hook: "close",
        event: "close",
        error,
      });
    }
  }

  private async loadAll(extensions: readonly ExtensionFactory[]): Promise<void> {
    const transactionStart = this.loaded.length;
    try {
      let pending: Promise<void> | undefined;
      for (const extension of extensions) {
        if (pending) {
          pending = pending.then(() => this.loadOne(extension));
          continue;
        }
        const operation = this.loadOne(extension);
        if (isPromiseLike(operation)) pending = operation;
      }
      await pending;
    } catch (error) {
      await this.rollbackLoaded(transactionStart);
      throw error;
    }
  }

  private async rollbackLoaded(transactionStart: number): Promise<void> {
    const extensions = this.loaded.splice(transactionStart);
    for (const extension of extensions.reverse()) {
      const cleanupResults = await Promise.allSettled(
        [...extension.cleanups]
          .reverse()
          .map((cleanup) => Promise.resolve().then(cleanup)),
      );
      for (const result of cleanupResults) {
        if (result.status === "rejected") {
          await this.reportError({
            type: "extension-error",
            extension: extension.name,
            hook: "close",
            event: "close",
            error: result.reason,
          });
        }
      }
      try {
        await extension.close?.();
      } catch (error) {
        await this.reportError({
          type: "extension-error",
          extension: extension.name,
          hook: "close",
          event: "close",
          error,
        });
      }
    }
  }

  private loadOne(extension: ExtensionFactory): void | Promise<void> {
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
    let setupResult: void | Promise<void>;
    try {
      setupResult = definition.setup(api);
    } catch (error) {
      return this.failLoad(definition, loaded, error);
    }
    if (isPromiseLike(setupResult)) {
      return setupResult.then(
        () => this.finishLoad(definition, loaded),
        (error) => this.failLoad(definition, loaded, error),
      );
    }
    this.finishLoad(definition, loaded);
  }

  private finishLoad(definition: ExtensionDefinition, loaded: LoadedExtension): void {
    loaded.close = definition.close;
    this.loaded.push(loaded);
  }

  private async failLoad(
    definition: ExtensionDefinition,
    loaded: LoadedExtension,
    error: unknown,
  ): Promise<never> {
    const cleanupResults = await Promise.allSettled(
      [...loaded.cleanups].reverse().map((cleanup) => Promise.resolve().then(cleanup)),
    );
    for (const result of cleanupResults) {
      if (result.status === "rejected") {
        await this.reportError({
          type: "extension-error",
          extension: definition.name,
          hook: "close",
          event: "close",
          error: result.reason,
        });
      }
    }
    await this.reportError({
      type: "extension-error",
      extension: definition.name,
      hook: "load",
      event: "load",
      error,
    });
    throw error;
  }

  private createAPI(extension: string, loaded: LoadedExtension): ExtensionAPI {
    return {
      registerTool: (tool) => {
        const dispose = this.registerTool(tool);
        loaded.cleanups.push(dispose);
        return dispose;
      },
      registerCommand: (name, command) => {
        const dispose = this.registerCommand(name, command);
        loaded.cleanups.push(dispose);
        return dispose;
      },
      registerShortcut: (name, command) => {
        this.assertOpen();
        this.assertName(name, "shortcut", this.shortcutsByName);
        this.shortcutsByName.set(name, command);
        const dispose = (): void => {
          this.shortcutsByName.delete(name);
        };
        loaded.cleanups.push(dispose);
        return dispose;
      },
      registerFlag: (name, flag) => {
        this.assertOpen();
        this.assertName(name, "flag", this.flagsByName);
        this.flagsByName.set(name, flag);
        const dispose = (): void => {
          this.flagsByName.delete(name);
        };
        loaded.cleanups.push(dispose);
        return dispose;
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
        const dispose = (): void => {
          this.providersByName.delete(name);
        };
        loaded.cleanups.push(dispose);
        return dispose;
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
        const dispose = (): void => {
          const current = this.hooks.get(event);
          if (!current) return;
          const index = current.indexOf(registered);
          if (index >= 0) current.splice(index, 1);
        };
        loaded.cleanups.push(dispose);
        return dispose;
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
    if (this.options.reservedToolNames?.includes(tool.name)) {
      throw new ExtensionToolCollisionError(tool.name);
    }
    this.assertName(tool.name, "tool", this.toolsByName);
    this.toolsByName.set(tool.name, tool);
    return (): void => {
      this.toolsByName.delete(tool.name);
    };
  }

  private createContext(
    context: ExtensionToolExecutionContext,
    signal: AbortSignal,
    abort: () => void,
  ): ExtensionToolContext {
    return {
      ui: this.createUI(signal),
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

  private createUI(signal?: AbortSignal): ExtensionUI {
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
      custom: async <TResult>(request: CustomUIRequest) =>
        (await this.customUI(request, signal)) as
          TResult | ExtensionUIErrorResult | undefined,
    };
  }

  private async customUI(
    request: CustomUIRequest,
    parentSignal?: AbortSignal,
  ): Promise<unknown> {
    const handler = this.options.ui?.custom ?? this.options.uiRequestSink;
    if (!handler) return undefined;
    const timeout = this.options.uiTimeoutMs ?? EXTENSION_UI_TIMEOUT_MS;
    const controller = new AbortController();
    const onAbort = (): void => controller.abort(parentSignal?.reason);
    if (parentSignal?.aborted) onAbort();
    else parentSignal?.addEventListener("abort", onAbort, { once: true });
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        Promise.resolve().then(() => handler(request, controller.signal)),
        new Promise<ExtensionUIErrorResult>((resolve) => {
          timer = setTimeout(() => {
            controller.abort(new Error("custom-ui-timeout"));
            resolve({ ok: false, error: "custom-ui-timeout" });
          }, timeout);
        }),
      ]).catch(
        () =>
          ({ ok: false, error: "custom-ui-error" }) satisfies ExtensionUIErrorResult,
      );
    } finally {
      if (timer) clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onAbort);
    }
  }

  private assertOpen(): void {
    if (this.closed || this.closing) throw new Error("ExtensionHost is closed");
  }

  private trackController(controller: AbortController): () => void {
    if (this.activeCompletions.has(controller)) return () => undefined;
    let resolveCompletion!: () => void;
    const completion = new Promise<void>((resolve) => {
      resolveCompletion = resolve;
    });
    this.activeControllers.add(controller);
    this.activeCompletions.set(controller, completion);
    const finish = (): void => {
      if (!this.activeCompletions.has(controller)) return;
      this.activeCompletions.delete(controller);
      this.activeControllers.delete(controller);
      resolveCompletion();
    };
    return finish;
  }

  private assertName<T>(name: string, kind: string, values: Map<string, T>): void {
    if (values.has(name)) throw new Error(`Duplicate extension ${kind}: ${name}`);
  }

  private async reportError(error: ExtensionError): Promise<void> {
    try {
      await this.options.onError?.(error);
    } catch {
      // Error reporting is isolated from extension dispatch and cleanup.
    }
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPromiseLike(value: unknown): value is Promise<void> {
  return typeof value === "object" && value !== null && "then" in value;
}

function legacyEvent(event: LegacyEvent):
  | {
      type: ExtensionEventName;
      payload: unknown;
    }
  | undefined {
  const mapping: Record<string, ExtensionEventName> = {
    "session-start": "session_start",
    "session-end": "session_shutdown",
  };
  const type = mapping[event.type];
  return type ? { type, payload: event } : undefined;
}
