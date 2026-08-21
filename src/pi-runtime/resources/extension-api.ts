import type { JsonValue, ToolDefinition } from "../../protocol/messages.js";

export type ExtensionEventName =
  | "project_trust"
  | "session_start"
  | "session_shutdown"
  | "resources_discover"
  | "before_agent_start"
  | "context"
  | "before_provider_headers"
  | "before_provider_request"
  | "after_provider_response"
  | "tool_execution_start"
  | "tool_call"
  | "tool_execution_update"
  | "tool_result"
  | "tool_execution_end"
  | "session_before_compact"
  | "session_compact"
  | "session_before_tree"
  | "input";

export type ExtensionPayload = Record<string, unknown>;

export type ExtensionHookResult<Payload = unknown, Result = unknown> =
  | { action: "continue" }
  | { action: "transform"; payload: Payload }
  | { action: "block"; reason?: string }
  | { action: "replace"; result: Result }
  | { action: "cancel"; reason?: string };

export interface CustomUIRequest<TPayload extends JsonValue = JsonValue> {
  id: string;
  title: string;
  payload?: TPayload;
}

export interface ExtensionUI {
  notify(message: string, level?: "info" | "warning" | "error"): Promise<void>;
  status(key: string, value: string | undefined): Promise<void>;
  widget(id: string, content: string | undefined): Promise<void>;
  select<T extends string>(
    title: string,
    options: readonly T[],
  ): Promise<T | undefined>;
  confirm(title: string, message?: string): Promise<boolean>;
  input(title: string, placeholder?: string): Promise<string | undefined>;
  custom<TResult = JsonValue>(
    request: CustomUIRequest,
  ): Promise<TResult | ExtensionUIErrorResult | undefined>;
}

export interface ExtensionUIErrorResult {
  ok: false;
  error: "custom-ui-error" | "custom-ui-timeout";
}

export interface ExtensionContext {
  readonly ui: ExtensionUI;
  readonly signal: AbortSignal;
  abort(reason?: unknown): void;
  isIdle(): boolean;
  appendEntry(entry: ExtensionCustomEntry): Promise<void>;
}

export interface ExtensionToolContext extends ExtensionContext {
  readonly workspaceRoot?: string;
  readonly requestId?: string;
  readonly sessionId?: string;
}

export interface ExtensionTool<Input = ExtensionPayload, Result = unknown> {
  name: string;
  description: string;
  parameters: Record<string, JsonValue>;
  execute(input: Input, context: ExtensionToolContext): Result | Promise<Result>;
}

export interface ExtensionCommandContext extends ExtensionContext {
  readonly sessionId?: string;
}

export type ExtensionCommandHandler = (
  args: string,
  context: ExtensionCommandContext,
) => unknown | Promise<unknown>;

export interface ExtensionCommand {
  description?: string;
  handler: ExtensionCommandHandler;
}

export type ExtensionShortcut =
  | string
  | ExtensionCommandHandler
  | { description?: string; handler: ExtensionCommandHandler };

export interface ExtensionFlag {
  type: "boolean" | "string" | "number";
  description?: string;
  default?: JsonValue;
}

export interface ExtensionProvider {
  name: string;
  [key: string]: unknown;
}

export interface ExtensionCustomEntry {
  type: "custom";
  key: string;
  value: JsonValue | undefined;
}

export type ExtensionHookHandler<Payload = unknown, Result = unknown> = (
  payload: Payload,
  context: ExtensionContext,
) =>
  | void
  | ExtensionHookResult<Payload, Result>
  | Promise<void | ExtensionHookResult<Payload, Result>>;

export interface ExtensionAPI {
  registerTool(tool: ExtensionTool): () => void;
  registerCommand(
    name: string,
    handler: ExtensionCommandHandler | ExtensionCommand,
  ): () => void;
  registerShortcut(name: string, command: ExtensionShortcut): () => void;
  registerFlag(name: string, flag: ExtensionFlag): () => void;
  registerProvider(provider: ExtensionProvider): () => void;
  registerProvider(name: string, provider: ExtensionProvider): () => void;
  on<Payload = ExtensionPayload, Result = unknown>(
    event: ExtensionEventName,
    handler: ExtensionHookHandler<Payload, Result>,
  ): () => void;
  addCleanup(cleanup: () => void | Promise<void>): () => void;
}

export type ExtensionToolDefinition = Pick<
  ExtensionTool,
  "name" | "description" | "parameters"
> &
  ToolDefinition;
