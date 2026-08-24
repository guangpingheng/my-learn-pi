import type { JsonValue } from "../../protocol/messages.js";
import type { StreamEvent } from "../../protocol/events.js";
import { redactJson, redactText } from "./json-events.js";
import type { AgentSession } from "./sdk.js";

export type RpcId = string | number | null;
export type RpcParams = { [key: string]: JsonValue };

export interface RpcRequest {
  jsonrpc: "2.0";
  id?: RpcId;
  method: string;
  params?: RpcParams;
}

export interface RpcSuccess {
  jsonrpc: "2.0";
  id: RpcId;
  result: JsonValue;
}

export interface RpcError {
  jsonrpc: "2.0";
  id: RpcId;
  error: { code: number; message: string; data?: JsonValue };
}

export type RpcResponse = RpcSuccess | RpcError;

export interface RpcNotification {
  jsonrpc: "2.0";
  method: string;
  params: RpcParams;
}

export interface RpcServerOptions {
  session: AgentSession;
}

/** A strict, one-request-at-a-time JSON-RPC dispatcher. */
export class RpcServer {
  private readonly session: AgentSession;
  private closed = false;
  private requestTail = Promise.resolve();
  private activePromptRequest: RpcId | undefined;

  public constructor(options: RpcServerOptions) {
    this.session = options.session;
  }

  public handleLine(line: string): AsyncIterable<RpcResponse | RpcNotification> {
    if (isAbortLine(line))
      return this.processLine(line, Promise.resolve(), () => undefined);
    const previous = this.requestTail;
    let release!: () => void;
    this.requestTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return this.processLine(line, previous, release);
  }

  private async *processLine(
    line: string,
    previous: Promise<void>,
    release: () => void,
  ): AsyncIterable<RpcResponse | RpcNotification> {
    await previous;
    try {
      if (line.includes("\n") || line.includes("\r")) {
        yield errorResponse(
          parseIdFromMalformedJson(line),
          -32600,
          "Request must be one LF-delimited line",
        );
        return;
      }
      if (!line) {
        yield errorResponse(null, -32600, "Invalid Request");
        return;
      }

      let value: unknown;
      try {
        value = JSON.parse(line);
      } catch {
        yield errorResponse(parseIdFromMalformedJson(line), -32700, "Parse error");
        return;
      }
      const request = validateRequest(value);
      if (!request.ok) {
        yield errorResponse(request.id ?? null, -32600, request.message);
        return;
      }
      if (this.closed && normalizeMethod(request.value.method) !== "close") {
        if (request.value.id !== undefined)
          yield errorResponse(request.value.id, -32000, "RPC server is closed");
        return;
      }

      const isPrompt = normalizeMethod(request.value.method) === "prompt";
      if (isPrompt) this.activePromptRequest = request.value.id ?? null;
      try {
        const output = await this.dispatch(request.value);
        for (const event of output.events) yield eventNotification(this.session, event);
        if (request.value.id !== undefined)
          yield successResponse(request.value.id, output.result);
      } catch (error) {
        if (request.value.id !== undefined) {
          yield errorResponse(
            request.value.id,
            error instanceof RpcMethodNotFoundError ? error.code : -32000,
            redactText(error instanceof Error ? error.message : String(error)),
          );
        }
      } finally {
        if (isPrompt) this.activePromptRequest = undefined;
      }
    } finally {
      release();
    }
  }

  private async dispatch(
    request: RpcRequest,
  ): Promise<{ result: JsonValue; events: StreamEvent[] }> {
    const params = request.params ?? {};
    switch (normalizeMethod(request.method)) {
      case "prompt": {
        const task = stringParam(params, "task") ?? stringParam(params, "message");
        if (task === undefined) throw new TypeError("prompt requires task or message");
        const events = await this.session.prompt(task);
        return { result: { ok: true }, events };
      }
      case "abort":
        if (this.activePromptRequest !== undefined) await this.session.abort();
        else await this.session.abort();
        return { result: { aborted: true }, events: [] };
      case "steer":
        return {
          result: {
            queued: this.session.steer(requiredStringParam(params, "message")),
          },
          events: [],
        };
      case "follow-up":
        return {
          result: {
            queued: this.session.followUp(requiredStringParam(params, "message")),
          },
          events: [],
        };
      case "session":
        return { result: redactState(this.session.getState()), events: [] };
      case "model": {
        const state = this.session.getState();
        return {
          result: request.method.endsWith("list")
            ? redactJson(state.models)!
            : redactJson({ ...state.model, models: state.models })!,
          events: [],
        };
      }
      case "settings":
        return {
          result: redactJson(this.session.getState().settings)!,
          events: [],
        };
      case "resource":
        return {
          result: redactJson(this.session.getState().resources)!,
          events: [],
        };
      case "close":
        if (!this.closed) {
          this.closed = true;
          await this.session.close();
        }
        return { result: { closed: true }, events: [] };
      default:
        throw new RpcMethodNotFoundError(request.method);
    }
  }
}

class RpcMethodNotFoundError extends Error {
  public constructor(method: string) {
    super(`Method not found: ${method}`);
    this.name = "RpcMethodNotFoundError";
    this.code = -32601;
  }

  public readonly code: number;
}

function normalizeMethod(
  method: string,
):
  | "prompt"
  | "abort"
  | "steer"
  | "follow-up"
  | "session"
  | "model"
  | "settings"
  | "resource"
  | "close"
  | "unknown" {
  switch (method) {
    case "prompt":
    case "session.prompt":
    case "session/prompt":
      return "prompt";
    case "abort":
    case "session.abort":
    case "session/abort":
      return "abort";
    case "steer":
    case "session.steer":
    case "session/steer":
      return "steer";
    case "follow-up":
    case "followUp":
    case "session.follow-up":
    case "session/follow-up":
      return "follow-up";
    case "session":
    case "session.get":
    case "session.state":
    case "session/get":
      return "session";
    case "model":
    case "model.get":
    case "model.list":
    case "model/get":
    case "model/list":
      return "model";
    case "settings":
    case "settings.get":
    case "settings/get":
      return "settings";
    case "resource":
    case "resource.get":
    case "resource.list":
    case "resource/get":
    case "resource/list":
      return "resource";
    case "close":
      return "close";
    default:
      return "unknown";
  }
}

function validateRequest(
  value: unknown,
):
  | { ok: true; value: RpcRequest }
  | { ok: false; id: RpcId | undefined; message: string } {
  if (!isPlainObject(value))
    return { ok: false, id: undefined, message: "Invalid Request" };
  const id = hasOwn(value, "id") && isRpcId(value.id) ? value.id : undefined;
  if (value.jsonrpc !== "2.0" || typeof value.method !== "string" || !value.method) {
    return { ok: false, id, message: "Invalid Request" };
  }
  if (hasOwn(value, "id") && !isRpcId(value.id)) {
    return { ok: false, id: undefined, message: "Invalid Request" };
  }
  if (
    hasOwn(value, "params") &&
    (!isPlainObject(value.params) || !isJsonValue(value.params))
  ) {
    return { ok: false, id, message: "Invalid params" };
  }
  return {
    ok: true,
    value: {
      jsonrpc: "2.0",
      ...(hasOwn(value, "id") ? { id: value.id as RpcId } : {}),
      method: value.method,
      ...(value.params === undefined ? {} : { params: value.params as RpcParams }),
    },
  };
}

function eventNotification(session: AgentSession, event: StreamEvent): RpcNotification {
  return {
    jsonrpc: "2.0",
    method: "event",
    params: {
      sessionId: session.getState().sessionId,
      event: redactJson(event) ?? { type: "error", message: "Event redaction failed" },
    },
  };
}

function successResponse(id: RpcId, result: JsonValue): RpcSuccess {
  return { jsonrpc: "2.0", id, result };
}

function errorResponse(id: RpcId, code: number, message: string): RpcError {
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message },
  };
}

function redactState(state: ReturnType<AgentSession["getState"]>): JsonValue {
  return redactJson(state) ?? {};
}

function isAbortLine(line: string): boolean {
  if (line.includes("\n") || line.includes("\r")) return false;
  try {
    const value: unknown = JSON.parse(line);
    return (
      isPlainObject(value) &&
      typeof value.method === "string" &&
      normalizeMethod(value.method) === "abort"
    );
  } catch {
    return false;
  }
}

function stringParam(params: RpcParams, key: string): string | undefined {
  return typeof params[key] === "string" ? params[key] : undefined;
}

function requiredStringParam(params: RpcParams, key: string): string {
  const value = stringParam(params, key);
  if (value === undefined || !value.trim()) throw new TypeError(`${key} is required`);
  return value;
}

function parseIdFromMalformedJson(line: string): RpcId {
  const match =
    /["']id["']\s*:\s*(null|-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|"((?:\\.|[^"\\])*)")/u.exec(
      line,
    );
  if (!match) return null;
  if (match[1] === "null") return null;
  if (match[2] !== undefined) {
    try {
      return JSON.parse(`"${match[2]}"`) as string;
    } catch {
      return null;
    }
  }
  const number = Number(match[1]);
  return Number.isFinite(number) ? number : null;
}

function isRpcId(value: unknown): value is RpcId {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function isJsonValue(value: unknown, seen = new Set<object>()): value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || value === null) return false;
  if (seen.has(value)) return false;
  if (!Array.isArray(value)) {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
  }
  seen.add(value);
  const valid = Array.isArray(value)
    ? value.every((item) => isJsonValue(item, seen))
    : Object.values(value).every((item) => isJsonValue(item, seen));
  seen.delete(value);
  return valid;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}
