import type { JsonValue } from "../../protocol/messages.js";

export interface McpToolSchema {
  name: string;
  description?: string;
  inputSchema: Record<string, JsonValue>;
  namespace?: string;
}

export interface McpToolExecutionContext {
  signal: AbortSignal;
}

export interface FakeMcpTool extends Omit<McpToolSchema, "namespace"> {
  execute(
    input: Record<string, unknown>,
    context: McpToolExecutionContext,
  ): unknown | Promise<unknown>;
}

export interface McpToolResult {
  content: unknown;
  isError: boolean;
}

export interface McpExecuteOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface McpAdapter {
  connect(signal?: AbortSignal): Promise<void>;
  discover(): Promise<McpToolSchema[]>;
  execute(
    name: string,
    input: Record<string, unknown>,
    options?: McpExecuteOptions,
  ): Promise<McpToolResult>;
  close(): Promise<void>;
}

export type McpErrorCode =
  | "not-connected"
  | "disconnected"
  | "protocol"
  | "unknown-tool"
  | "tool-failed"
  | "timeout"
  | "cancelled";

export class McpAdapterError extends Error {
  public readonly code: McpErrorCode;

  public constructor(code: McpErrorCode, message: string) {
    super(message);
    this.name = "McpAdapterError";
    this.code = code;
  }
}

export type McpRequestId = string | number | null;

export interface RequestMessage {
  jsonrpc: "2.0";
  id?: McpRequestId;
  method: string;
  params?: Record<string, unknown>;
}

export interface ResponseMessage {
  jsonrpc: "2.0";
  id: McpRequestId;
  result?: unknown;
  error?: { code: string; message: string };
}

export function encodeMcpMessage(message: RequestMessage | ResponseMessage): string {
  return `${JSON.stringify(message)}\n`;
}

export interface FakeMcpServerOptions {
  responseTransform?: (
    request: RequestMessage,
    response: string,
  ) => string | readonly string[];
  failClose?: boolean;
}

type McpResponseFrame = string | readonly string[];

export function decodeMcpMessage(frame: string): RequestMessage | ResponseMessage {
  if (!frame.endsWith("\n") || frame.slice(0, -1).includes("\n")) {
    throw new McpAdapterError(
      "protocol",
      "MCP messages require one LF-terminated frame",
    );
  }
  try {
    const message: unknown = JSON.parse(frame.slice(0, -1));
    if (!isRecord(message) || message.jsonrpc !== "2.0") {
      throw new Error("invalid message");
    }
    if (
      typeof message.method === "string" &&
      (!Object.prototype.hasOwnProperty.call(message, "id") ||
        isMcpRequestId(message.id))
    ) {
      return message as unknown as RequestMessage;
    }
    if (isMcpRequestId(message.id) && ("result" in message || "error" in message)) {
      return message as unknown as ResponseMessage;
    }
    throw new Error("invalid message");
  } catch (error) {
    if (error instanceof McpAdapterError) throw error;
    throw new McpAdapterError("protocol", "Invalid MCP JSON frame");
  }
}

export class FakeMcpServer {
  public readonly receivedFrames: string[] = [];
  private readonly tools = new Map<string, FakeMcpTool>();
  private readonly active = new Map<string, AbortController>();
  private readonly responseTransform:
    FakeMcpServerOptions["responseTransform"] | undefined;
  private readonly failClose: boolean;
  private connected = true;

  public constructor(options: FakeMcpServerOptions = {}) {
    this.responseTransform = options.responseTransform;
    this.failClose = options.failClose ?? false;
  }

  public registerTool(tool: FakeMcpTool): void {
    if (!tool.name || typeof tool.execute !== "function") {
      throw new TypeError("A fake MCP tool needs a name and execute handler");
    }
    this.tools.set(tool.name, tool);
  }

  public disconnect(): void {
    this.connected = false;
    for (const controller of this.active.values())
      controller.abort("server disconnected");
  }

  public reconnect(): void {
    this.connected = true;
  }

  public async receive(frame: string): Promise<McpResponseFrame | undefined> {
    this.receivedFrames.push(frame);
    const message = decodeMcpMessage(frame);
    if (!isRequestMessage(message))
      throw new McpAdapterError("protocol", "Expected MCP request");
    if (!this.connected)
      throw new McpAdapterError("disconnected", "MCP server disconnected");
    if (message.id === undefined) {
      if (message.method === "notifications/cancelled") {
        const requestId = message.params?.requestId;
        if (
          Object.prototype.hasOwnProperty.call(message.params ?? {}, "requestId") &&
          !isMcpRequestId(requestId)
        ) {
          throw new McpAdapterError("protocol", "Invalid MCP cancellation request id");
        }
        if (isMcpRequestId(requestId))
          this.active.get(idKey(requestId))?.abort("cancelled");
      } else if (message.method === "notifications/close" && this.failClose) {
        throw new McpAdapterError("protocol", "MCP close notification failed");
      }
      return undefined;
    }

    try {
      const result = await this.handleRequest(message);
      const response = encodeMcpMessage({ jsonrpc: "2.0", id: message.id, result });
      return this.responseTransform?.(message, response) ?? response;
    } catch (error) {
      const messageText = error instanceof Error ? error.message : "MCP tool failed";
      const code = error instanceof McpAdapterError ? error.code : "tool-failed";
      const response = encodeMcpMessage({
        jsonrpc: "2.0",
        id: message.id,
        error: { code, message: messageText },
      });
      return this.responseTransform?.(message, response) ?? response;
    }
  }

  private async handleRequest(message: RequestMessage): Promise<unknown> {
    if (message.method === "initialize") return { protocolVersion: "fake-2026-01" };
    if (message.method === "tools/list") {
      return {
        tools: [...this.tools.values()].map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      };
    }
    if (message.method !== "tools/call") {
      throw new McpAdapterError(
        "protocol",
        `Unsupported MCP method: ${message.method}`,
      );
    }

    const name = message.params?.name;
    if (typeof name !== "string")
      throw new McpAdapterError("protocol", "Tool name is required");
    const tool = this.tools.get(name);
    if (!tool) throw new McpAdapterError("unknown-tool", `Unknown MCP tool: ${name}`);
    if (message.id === undefined) {
      throw new McpAdapterError("protocol", "Tool calls require a request id");
    }
    const controller = new AbortController();
    const requestId = idKey(message.id);
    this.active.set(requestId, controller);
    try {
      const input = isRecord(message.params?.arguments) ? message.params.arguments : {};
      const content = await tool.execute(input, { signal: controller.signal });
      if (controller.signal.aborted) {
        throw new McpAdapterError("cancelled", "MCP tool cancelled");
      }
      return { content, isError: false } satisfies McpToolResult;
    } catch (error) {
      if (controller.signal.aborted)
        throw new McpAdapterError("cancelled", "MCP tool cancelled");
      throw error;
    } finally {
      this.active.delete(requestId);
    }
  }
}

export interface FakeMcpAdapterOptions {
  server: FakeMcpServer;
  namespace: string;
  timeoutMs?: number;
  onEvent?: (event: { type: "disconnect" | "cancel" }) => void;
}

export class FakeMcpAdapter implements McpAdapter {
  private readonly server: FakeMcpServer;
  private readonly namespace: string;
  private readonly timeoutMs: number;
  private readonly onEvent: FakeMcpAdapterOptions["onEvent"];
  private nextId = 1;
  private connected = false;
  private closePromise: Promise<void> | undefined;

  public constructor(options: FakeMcpAdapterOptions) {
    if (!options.namespace) throw new TypeError("MCP namespace is required");
    this.server = options.server;
    this.namespace = options.namespace;
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.onEvent = options.onEvent;
  }

  public async connect(signal?: AbortSignal): Promise<void> {
    await this.request("initialize", {}, signal);
    this.connected = true;
    this.closePromise = undefined;
  }

  public async discover(): Promise<McpToolSchema[]> {
    this.ensureConnected();
    const result = await this.request("tools/list", {});
    if (
      !isRecord(result) ||
      !Array.isArray(result.tools) ||
      !result.tools.every(isSchema)
    ) {
      throw new McpAdapterError("protocol", "Invalid MCP discovery schema");
    }
    return result.tools.map((tool) => ({
      ...tool,
      name: `${this.namespace}.${tool.name}`,
      namespace: this.namespace,
    }));
  }

  public async execute(
    name: string,
    input: Record<string, unknown>,
    options: McpExecuteOptions = {},
  ): Promise<McpToolResult> {
    this.ensureConnected();
    const prefix = `${this.namespace}.`;
    if (!name.startsWith(prefix)) {
      throw new McpAdapterError(
        "unknown-tool",
        `Tool is outside MCP namespace: ${name}`,
      );
    }
    const result = await this.request(
      "tools/call",
      { name: name.slice(prefix.length), arguments: input },
      options.signal,
      options.timeoutMs,
    );
    if (
      !isRecord(result) ||
      typeof result.isError !== "boolean" ||
      !("content" in result)
    ) {
      throw new McpAdapterError("protocol", "Invalid MCP tool result");
    }
    return { content: result.content, isError: result.isError };
  }

  public async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    if (!this.connected) return;
    this.connected = false;
    this.closePromise = (async () => {
      try {
        await this.notify("notifications/close", {});
      } catch {
        // Closing is terminal even when the peer rejects its notification.
      }
    })();
    return this.closePromise;
  }

  private async request(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs = this.timeoutMs,
  ): Promise<unknown> {
    const id = String(this.nextId++);
    const frame = encodeMcpMessage({ jsonrpc: "2.0", id, method, params });
    const responsePromise = this.server.receive(frame);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abortHandler: (() => void) | undefined;
    const cancellation = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        void this.cancel(id).catch(() => undefined);
        reject(new McpAdapterError("timeout", `MCP request timed out: ${method}`));
      }, timeoutMs);
      abortHandler = () => {
        void this.cancel(id).catch(() => undefined);
        reject(new McpAdapterError("cancelled", `MCP request cancelled: ${method}`));
      };
      if (signal?.aborted) abortHandler();
      else signal?.addEventListener("abort", abortHandler, { once: true });
    });
    try {
      const frameResponse = await Promise.race([responsePromise, cancellation]);
      if (!frameResponse)
        throw new McpAdapterError("protocol", "MCP request had no response");
      const frames = Array.isArray(frameResponse) ? frameResponse : [frameResponse];
      if (frames.length !== 1) {
        throw new McpAdapterError(
          "protocol",
          "MCP request returned multiple responses",
        );
      }
      const decoded = decodeMcpMessage(frames[0] as string);
      if (isRequestMessage(decoded) || decoded.id !== id) {
        throw new McpAdapterError("protocol", "MCP response id does not match request");
      }
      const hasResult = Object.prototype.hasOwnProperty.call(decoded, "result");
      const hasError = Object.prototype.hasOwnProperty.call(decoded, "error");
      if (hasResult === hasError) {
        throw new McpAdapterError(
          "protocol",
          "MCP response needs exactly one result or error",
        );
      }
      if (hasError) {
        const error = decoded.error;
        if (
          !error ||
          typeof error.code !== "string" ||
          typeof error.message !== "string"
        ) {
          throw new McpAdapterError("protocol", "Invalid MCP error response");
        }
        throw new McpAdapterError(
          isMcpErrorCode(error.code) ? error.code : "protocol",
          error.message,
        );
      }
      return decoded.result;
    } catch (error) {
      if (error instanceof McpAdapterError && error.code === "disconnected") {
        this.connected = false;
        this.onEvent?.({ type: "disconnect" });
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && abortHandler) signal.removeEventListener("abort", abortHandler);
    }
  }

  private async notify(method: string, params: Record<string, unknown>): Promise<void> {
    const response = await this.server.receive(
      encodeMcpMessage({ jsonrpc: "2.0", method, params }),
    );
    if (response !== undefined) {
      throw new McpAdapterError("protocol", "MCP notification returned a response");
    }
  }

  private async cancel(id: string): Promise<void> {
    this.onEvent?.({ type: "cancel" });
    await this.notify("notifications/cancelled", { requestId: id });
  }

  private ensureConnected(): void {
    if (!this.connected)
      throw new McpAdapterError("not-connected", "MCP adapter is not connected");
  }
}

function isSchema(value: unknown): value is McpToolSchema {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    value.name.length > 0 &&
    (!Object.prototype.hasOwnProperty.call(value, "description") ||
      typeof value.description === "string") &&
    isRecord(value.inputSchema) &&
    isJsonValue(value.inputSchema)
  );
}

function isMcpRequestId(value: unknown): value is McpRequestId {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function idKey(value: McpRequestId): string {
  return JSON.stringify(value);
}

function isRequestMessage(
  value: RequestMessage | ResponseMessage,
): value is RequestMessage {
  return "method" in value;
}

function isMcpErrorCode(value: string): value is McpErrorCode {
  return [
    "not-connected",
    "disconnected",
    "protocol",
    "unknown-tool",
    "tool-failed",
    "timeout",
    "cancelled",
  ].includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isRecord(value) && Object.values(value).every(isJsonValue);
}
