import type { JsonValue } from "../../../src/protocol/messages.js";
import {
  DuplicateToolError,
  InvalidToolArgumentsError,
  ToolExecutionError,
  UnknownToolError,
} from "./tool-errors.js";
import type { ToolError } from "./tool-errors.js";

export interface ToolExecutionContext {
  workspaceRoot: string;
  signal: AbortSignal;
  requestId: string;
}

export type ToolHandlerOutput = unknown;

export interface ToolDefinition<Input = unknown> {
  name: string;
  description: string;
  parameters: Record<string, JsonValue>;
  execute: (
    input: Input,
    context: ToolExecutionContext,
  ) => ToolHandlerOutput | Promise<ToolHandlerOutput>;
}

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, JsonValue>;
}

export interface ToolExecutionResult {
  content: string;
  isError: boolean;
  error?: ToolError;
}

interface JsonObject {
  [key: string]: unknown;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function schemaObject(value: unknown): JsonObject {
  return isObject(value) ? value : {};
}

function typeMatches(value: unknown, type: string): boolean {
  switch (type) {
    case "object":
      return isObject(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      return true;
  }
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((value, index) => valuesEqual(value, right[index]))
    );
  }
  if (isObject(left) && isObject(right)) {
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key, index) => key === rightKeys[index] && valuesEqual(left[key], right[key]),
      )
    );
  }
  return false;
}

function validateValue(
  value: unknown,
  schemaValue: unknown,
  path: string,
): string | undefined {
  const schema = schemaObject(schemaValue);
  const schemaType = schema.type;
  if (typeof schemaType === "string" && !typeMatches(value, schemaType)) {
    return `${path}: expected ${schemaType}`;
  }

  if (Array.isArray(schemaType)) {
    if (!schemaType.every((type) => typeof type === "string")) {
      return `${path}: schema type must be a string or string array`;
    }
    if (!schemaType.some((type) => typeMatches(value, type))) {
      return `${path}: expected ${schemaType.join(" or ")}`;
    }
  }

  if (
    Array.isArray(schema.enum) &&
    !schema.enum.some((item) => valuesEqual(value, item))
  ) {
    return `${path}: must be one of the declared values`;
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      return `${path}: must contain at least ${schema.minLength} characters`;
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      return `${path}: must contain at most ${schema.maxLength} characters`;
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      return `${path}: must be at least ${schema.minimum}`;
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      return `${path}: must be at most ${schema.maximum}`;
    }
  }

  if (Array.isArray(value) && schema.items !== undefined) {
    for (const [index, item] of value.entries()) {
      const error = validateValue(item, schema.items, `${path}[${index}]`);
      if (error) {
        return error;
      }
    }
  }

  if (isObject(value) && (schemaType === "object" || schema.properties !== undefined)) {
    const properties = schemaObject(schema.properties);
    const required = schema.required;
    if (required !== undefined) {
      if (
        !Array.isArray(required) ||
        !required.every((item) => typeof item === "string")
      ) {
        return `${path}: schema required must be a string array`;
      }
      for (const key of required) {
        if (!(key in value)) {
          return `${path}.${key}: is required`;
        }
      }
    }

    if (schema.additionalProperties === false) {
      const unknownKey = Object.keys(value)
        .filter((key) => !(key in properties))
        .sort()[0];
      if (unknownKey !== undefined) {
        return `${path}.${unknownKey}: is not allowed`;
      }
    }

    for (const key of Object.keys(properties).sort()) {
      if (key in value) {
        const error = validateValue(value[key], properties[key], `${path}.${key}`);
        if (error) {
          return error;
        }
      }
    }
  }

  return undefined;
}

function encodeResult(value: ToolHandlerOutput): string {
  if (value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  return JSON.stringify(value) ?? String(value);
}

export class ToolRegistry {
  private readonly definitions = new Map<string, ToolDefinition>();

  public register<Input>(definition: ToolDefinition<Input>): void {
    if (this.definitions.has(definition.name)) {
      throw new DuplicateToolError(definition.name);
    }
    this.definitions.set(definition.name, definition as ToolDefinition);
  }

  public schemas(): ToolSchema[] {
    return [...this.definitions.values()].map(({ name, description, parameters }) => ({
      name,
      description,
      parameters,
    }));
  }

  public async execute(
    name: string,
    rawArguments: string,
    context: ToolExecutionContext,
  ): Promise<ToolExecutionResult> {
    const definition = this.definitions.get(name);
    if (!definition) {
      throw new UnknownToolError(name);
    }

    let input: unknown;
    try {
      input = JSON.parse(rawArguments) as unknown;
    } catch (error) {
      throw new InvalidToolArgumentsError(name, ": malformed JSON", error);
    }

    const validationError = validateValue(input, definition.parameters, "$");
    if (validationError) {
      throw new InvalidToolArgumentsError(name, ` at ${validationError}`);
    }

    try {
      const value = await definition.execute(input, context);
      return { content: encodeResult(value), isError: false };
    } catch (error) {
      const toolError = new ToolExecutionError(name, error);
      return { content: toolError.message, isError: true, error: toolError };
    }
  }
}
