import type { JsonValue } from "../../../src/protocol/messages.js";
import {
  DuplicateToolError,
  InvalidToolArgumentsError,
  InvalidToolSchemaError,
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

function isPlainJsonObject(value: unknown): value is JsonObject {
  if (!isObject(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const supportedSchemaTypes = new Set([
  "object",
  "array",
  "string",
  "number",
  "integer",
  "boolean",
  "null",
]);

const supportedSchemaKeywords = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
]);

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
      return false;
  }
}

function validateSchemaDefinition(
  schemaValue: unknown,
  path: string,
): string | undefined {
  if (!isPlainJsonObject(schemaValue)) {
    return `${path}: schema must be a plain object`;
  }

  const unsupportedKeyword = Object.keys(schemaValue)
    .filter((key) => !supportedSchemaKeywords.has(key))
    .sort()[0];
  if (unsupportedKeyword !== undefined) {
    return `${path}.${unsupportedKeyword}: unsupported schema keyword`;
  }

  for (const keyword of supportedSchemaKeywords) {
    if (keyword in schemaValue && !Object.hasOwn(schemaValue, keyword)) {
      return `${path}.${keyword}: must be an own property`;
    }
  }

  if (!Object.hasOwn(schemaValue, "type")) {
    return `${path}.type: must be an own property`;
  }

  const schemaType = schemaValue.type;
  const candidateTypes = typeof schemaType === "string" ? [schemaType] : schemaType;
  if (
    !Array.isArray(candidateTypes) ||
    candidateTypes.length === 0 ||
    !candidateTypes.every((type) => typeof type === "string")
  ) {
    return `${path}.type: must be a supported string or non-empty string array`;
  }
  const unsupportedType = (candidateTypes as string[])
    .filter((type) => !supportedSchemaTypes.has(type))
    .sort()[0];
  if (unsupportedType !== undefined) {
    return `${path}.type: unsupported type "${unsupportedType}"`;
  }

  if (schemaValue.properties !== undefined) {
    if (!isPlainJsonObject(schemaValue.properties)) {
      return `${path}.properties: must be an object`;
    }
    for (const key of Object.keys(schemaValue.properties).sort()) {
      const error = validateSchemaDefinition(
        schemaValue.properties[key],
        `${path}.properties.${key}`,
      );
      if (error) {
        return error;
      }
    }
  }

  if (schemaValue.required !== undefined) {
    if (
      !Array.isArray(schemaValue.required) ||
      !schemaValue.required.every((key) => typeof key === "string")
    ) {
      return `${path}.required: must be a string array`;
    }
  }

  if (
    schemaValue.additionalProperties !== undefined &&
    typeof schemaValue.additionalProperties !== "boolean"
  ) {
    return `${path}.additionalProperties: must be a boolean`;
  }

  if (schemaValue.items !== undefined) {
    const error = validateSchemaDefinition(schemaValue.items, `${path}.items`);
    if (error) {
      return error;
    }
  }

  if (schemaValue.enum !== undefined) {
    if (!Array.isArray(schemaValue.enum) || schemaValue.enum.length === 0) {
      return `${path}.enum: must be a non-empty array`;
    }
  }

  const lengthOptions = ["minLength", "maxLength"] as const;
  for (const option of lengthOptions) {
    const value = schemaValue[option];
    if (
      value !== undefined &&
      (typeof value !== "number" || !Number.isInteger(value) || value < 0)
    ) {
      return `${path}.${option}: must be a non-negative integer`;
    }
  }
  if (
    typeof schemaValue.minLength === "number" &&
    typeof schemaValue.maxLength === "number" &&
    schemaValue.minLength > schemaValue.maxLength
  ) {
    return `${path}: minLength must not exceed maxLength`;
  }

  const rangeOptions = ["minimum", "maximum"] as const;
  for (const option of rangeOptions) {
    const value = schemaValue[option];
    if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) {
      return `${path}.${option}: must be a finite number`;
    }
  }
  if (
    typeof schemaValue.minimum === "number" &&
    typeof schemaValue.maximum === "number" &&
    schemaValue.minimum > schemaValue.maximum
  ) {
    return `${path}: minimum must not exceed maximum`;
  }

  return undefined;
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
  const schema = schemaValue as JsonObject;
  const schemaType = schema.type;
  if (typeof schemaType === "string" && !typeMatches(value, schemaType)) {
    return `${path}: expected ${schemaType}`;
  }

  if (Array.isArray(schemaType)) {
    if (!schemaType.every((type) => typeof type === "string")) {
      return `${path}: schema type must be a string or string array`;
    }
    if (
      !(schemaType as unknown[]).some(
        (type) => typeof type === "string" && typeMatches(value, type),
      )
    ) {
      return `${path}: expected ${(schemaType as unknown[]).join(" or ")}`;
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
    const properties = (schema.properties ?? {}) as JsonObject;
    const required = schema.required;
    if (required !== undefined) {
      if (
        !Array.isArray(required) ||
        !required.every((item) => typeof item === "string")
      ) {
        return `${path}: schema required must be a string array`;
      }
      for (const key of required) {
        if (!Object.hasOwn(value, key)) {
          return `${path}.${key}: is required`;
        }
      }
    }

    if (schema.additionalProperties === false) {
      const unknownKey = Object.keys(value)
        .filter((key) => !Object.hasOwn(properties, key))
        .sort()[0];
      if (unknownKey !== undefined) {
        return `${path}.${unknownKey}: is not allowed`;
      }
    }

    for (const key of Object.keys(properties).sort()) {
      if (Object.hasOwn(value, key)) {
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
    const schemaError = validateSchemaDefinition(definition.parameters, "$");
    if (schemaError) {
      throw new InvalidToolSchemaError(definition.name, schemaError);
    }
    this.definitions.set(definition.name, {
      ...definition,
      parameters: structuredClone(definition.parameters),
    } as ToolDefinition);
  }

  public schemas(): ToolSchema[] {
    return [...this.definitions.values()].map(({ name, description, parameters }) => ({
      name,
      description,
      parameters: structuredClone(parameters),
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
