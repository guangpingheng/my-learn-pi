import type {
  Extension,
  ExtensionErrorEvent,
  ExtensionEvent,
  ExtensionHookName,
} from "./extension.js";

export interface ExtensionHostOptions {
  onError?: (event: ExtensionErrorEvent) => unknown | Promise<unknown>;
}

type ErrorHandler = ExtensionHostOptions["onError"];

export class ExtensionHost {
  private readonly extensions: Extension[] = [];
  private readonly onError?: ErrorHandler;
  private closed = false;
  private sessionEnded = false;

  public constructor(options: ExtensionHostOptions | ErrorHandler = {}) {
    this.onError = typeof options === "function" ? options : options.onError;
  }

  public register(extension: Extension): void {
    if (this.closed) {
      throw new Error("ExtensionHost is closed");
    }
    this.extensions.push(extension);
  }

  public async emit(event: ExtensionEvent): Promise<void> {
    if (this.closed) {
      return;
    }
    if (event.type === "session-end") {
      if (this.sessionEnded) {
        return;
      }
      this.sessionEnded = true;
    }
    await this.dispatch(event);
  }

  public async close(reason = "closed"): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (!this.sessionEnded) {
      this.sessionEnded = true;
      await this.dispatch({ type: "session-end", reason });
    }
  }

  private async dispatch(event: ExtensionEvent): Promise<void> {
    for (const extension of this.extensions) {
      const hook = hookForEvent(extension, event);
      if (!hook) {
        continue;
      }
      try {
        await hook();
      } catch (error) {
        await this.reportError({
          type: "extension-error",
          extension: extension.name ?? "anonymous",
          hook: hookNameForEvent(event),
          event,
          error,
        });
      }
    }
  }

  private async reportError(event: ExtensionErrorEvent): Promise<void> {
    try {
      await this.onError?.(event);
    } catch {
      // Error reporting must not break the Agent's primary event flow.
    }
  }
}

function hookNameForEvent(event: ExtensionEvent): ExtensionHookName {
  switch (event.type) {
    case "session-start":
      return "onSessionStart";
    case "before-model":
      return "onBeforeModel";
    case "after-model":
      return "onAfterModel";
    case "before-tool":
      return "onBeforeTool";
    case "after-tool":
      return "onAfterTool";
    case "session-end":
      return "onSessionEnd";
  }
}

function hookForEvent(
  extension: Extension,
  event: ExtensionEvent,
): (() => unknown | Promise<unknown>) | undefined {
  switch (event.type) {
    case "session-start":
      return extension.onSessionStart
        ? () => extension.onSessionStart?.(event)
        : undefined;
    case "before-model":
      return extension.onBeforeModel
        ? () => extension.onBeforeModel?.(event)
        : undefined;
    case "after-model":
      return extension.onAfterModel ? () => extension.onAfterModel?.(event) : undefined;
    case "before-tool":
      return extension.onBeforeTool ? () => extension.onBeforeTool?.(event) : undefined;
    case "after-tool":
      return extension.onAfterTool ? () => extension.onAfterTool?.(event) : undefined;
    case "session-end":
      return extension.onSessionEnd ? () => extension.onSessionEnd?.(event) : undefined;
  }
}
