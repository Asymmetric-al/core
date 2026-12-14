export type JsonPrimitive = boolean | number | string | null;

export type JsonValue = JsonArray | JsonObject | JsonPrimitive;

export type JsonObject = {
  [key: string]: JsonValue;
};

export type JsonArray = JsonValue[];

export type JsonBodyValue =
  | boolean
  | number
  | string
  | null
  | undefined
  | readonly JsonBodyValue[]
  | { readonly [key: string]: JsonBodyValue };

export type JsonBodyObject = {
  readonly [key: string]: JsonBodyValue;
};

export function isString(value: unknown): value is string {
  return typeof value === "string";
}

export function isCallable(value: unknown): value is CallableFunction {
  return typeof value === "function";
}

export function hasRpcCallable(
  target: unknown,
): target is { rpc: CallableFunction } {
  return (
    typeof target === "object" &&
    target !== null &&
    "rpc" in target &&
    typeof target.rpc === "function"
  );
}

export function isJsonBodyRecord(value: unknown): value is JsonBodyObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isJsonBodyArray(
  value: unknown,
): value is readonly JsonBodyValue[] {
  return Array.isArray(value);
}

export function isNumber(value: unknown): value is number {
  return typeof value === "number";
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

export function isObjectValue(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

export function isPlainObject(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isNonZeroNumber(
  value: number | null | undefined,
): value is number {
  return (
    value !== null && value !== undefined && value !== 0 && !Number.isNaN(value)
  );
}

export function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }

  if (Array.isArray(value)) {
    return value.every(isJsonValue);
  }

  if (typeof value !== "object") {
    return false;
  }

  return Object.values(value).every(isJsonValue);
}

export function isJsonObject(value: unknown): value is JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  return Object.values(value).every(isJsonValue);
}
