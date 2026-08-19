import type { JsonValue } from "../../../../src/protocol/messages.js";

const supportedTypes = new Set([
  "object",
  "array",
  "string",
  "number",
  "integer",
  "boolean",
  "null",
]);
const supportedKeywords = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
]);

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function matchesType(value: unknown, type: string): boolean {
  if (type === "null") return value === null;
  if (type === "array") return Array.isArray(value);
  if (type === "object") return isObject(value);
  if (type === "integer") return typeof value === "number" && Number.isInteger(value);
  return typeof value === type;
}

function equal(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((value, index) => equal(value, right[index]))
    );
  }
  if (isObject(left) && isObject(right)) {
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key, index) => key === rightKeys[index] && equal(left[key], right[key]),
      )
    );
  }
  return false;
}

export function validateSchema(schema: unknown, path = "$", root = true): void {
  if (!isObject(schema)) throw new TypeError(`${path}: schema must be an object`);
  const unsupported = Object.keys(schema).find((key) => !supportedKeywords.has(key));
  if (unsupported)
    throw new TypeError(`${path}.${unsupported}: unsupported schema keyword`);
  const types = typeof schema.type === "string" ? [schema.type] : schema.type;
  if (
    !Array.isArray(types) ||
    types.length === 0 ||
    !types.every((type) => typeof type === "string" && supportedTypes.has(type))
  ) {
    throw new TypeError(`${path}.type: unsupported or missing schema type`);
  }
  if ((root && types.length !== 1) || (root && types[0] !== "object")) {
    throw new TypeError(`${path}.type: tool parameters must be an object schema`);
  }
  if (schema.properties !== undefined) {
    if (!isObject(schema.properties))
      throw new TypeError(`${path}.properties must be an object`);
    for (const [key, child] of Object.entries(schema.properties))
      validateSchema(child, `${path}.properties.${key}`, false);
  }
  if (
    schema.required !== undefined &&
    (!Array.isArray(schema.required) ||
      !schema.required.every((key) => typeof key === "string"))
  ) {
    throw new TypeError(`${path}.required must be a string array`);
  }
  if (
    schema.additionalProperties !== undefined &&
    typeof schema.additionalProperties !== "boolean"
  ) {
    throw new TypeError(`${path}.additionalProperties must be boolean`);
  }
  if (schema.items !== undefined) validateSchema(schema.items, `${path}.items`, false);
}

export function validateArguments(value: unknown, schema: JsonValue, path = "$"): void {
  const definition = schema as JsonObject;
  const types =
    typeof definition.type === "string" ? [definition.type] : definition.type;
  if (
    Array.isArray(types) &&
    !types.some((type) => typeof type === "string" && matchesType(value, type))
  ) {
    throw new TypeError(`${path}: expected ${types.join(" or ")}`);
  }
  if (
    Array.isArray(definition.enum) &&
    !definition.enum.some((candidate) => equal(candidate, value))
  ) {
    throw new TypeError(`${path}: must be one of the declared values`);
  }
  if (typeof value === "string") {
    if (typeof definition.minLength === "number" && value.length < definition.minLength)
      throw new TypeError(`${path}: is too short`);
    if (typeof definition.maxLength === "number" && value.length > definition.maxLength)
      throw new TypeError(`${path}: is too long`);
  }
  if (typeof value === "number") {
    if (typeof definition.minimum === "number" && value < definition.minimum)
      throw new TypeError(`${path}: is below minimum`);
    if (typeof definition.maximum === "number" && value > definition.maximum)
      throw new TypeError(`${path}: is above maximum`);
  }
  if (Array.isArray(value) && definition.items !== undefined) {
    value.forEach((item, index) =>
      validateArguments(item, definition.items as JsonValue, `${path}[${index}]`),
    );
  }
  if (isObject(value)) {
    const properties = isObject(definition.properties) ? definition.properties : {};
    for (const key of Array.isArray(definition.required) ? definition.required : []) {
      if (!Object.hasOwn(value, key))
        throw new TypeError(`${path}.${key}: is required`);
    }
    if (definition.additionalProperties === false) {
      const extra = Object.keys(value).find((key) => !Object.hasOwn(properties, key));
      if (extra) throw new TypeError(`${path}.${extra}: is not allowed`);
    }
    for (const [key, child] of Object.entries(properties)) {
      if (Object.hasOwn(value, key))
        validateArguments(value[key], child as JsonValue, `${path}.${key}`);
    }
  }
}
