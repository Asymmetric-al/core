import type { Json, JsonObject } from "@asym/database/types";

/**
 * Coercion helpers for untrusted JSON such as Supabase rows and webhook
 * payloads. Import these instead of redefining per file.
 */

/** Fallback timestamp used by `timestampOrDefault` for missing/invalid input. */
export const DEFAULT_TIMESTAMP = "1970-01-01T00:00:00.000Z";

export function isObjectValue<T>(value: T): value is T & object {
  return typeof value === "object" && value !== null;
}

export function isText<T>(value: T): value is T & string {
  return typeof value === "string";
}

type CoercionInput = Json | bigint | symbol | undefined;

function isScalar(value: CoercionInput): value is number | boolean {
  return typeof value === "number" || typeof value === "boolean";
}

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- PostgreSQL rows and charter inputs can have arbitrary keys. The object guard permits inspection, and callers must validate each unknown value before using it. AL-2728
export type UnvalidatedFields = Record<string, unknown>;

/** Plain-object guard: rejects null, arrays, and primitives. */
export function isRecord(value: Json | undefined): value is JsonObject;
export function isRecord(value: unknown): value is UnvalidatedFields;
export function isRecord(value: unknown): value is object {
  return isObjectValue(value) && !Array.isArray(value);
}

/**
 * Returns the string unchanged when it has non-whitespace content; empty or
 * whitespace-only strings and non-strings become null. Does NOT trim the
 * returned value — use `coerceString` for trimming.
 */
export function asString(value: Json | undefined): string | null {
  return isText(value) && value.trim().length > 0 ? value : null;
}

/**
 * Lenient coercion: trims strings (empty -> null), stringifies
 * numbers and booleans, and unwraps `{ value: string }` field wrappers.
 */
export function coerceString(value: CoercionInput): string | null {
  if (isText(value)) {
    const trimmed = value.trim();

    return trimmed.length > 0 ? trimmed : null;
  }

  if (isScalar(value)) {
    return String(value);
  }

  if (isRecord(value) && isText(value.value)) {
    return coerceString(value.value);
  }

  return null;
}

/** First key whose value coerces (via `coerceString`) to a usable string. */
export function findFirstString(
  record: JsonObject,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const value = coerceString(record[key]);

    if (value) {
      return value;
    }
  }

  return null;
}

/**
 * Display name from a nested object: prefers name/displayName/fullName,
 * then falls back to joining firstName + lastName.
 */
export function getNestedName(value: Json | undefined): string | null {
  if (!isRecord(value)) {
    return null;
  }

  return (
    (findFirstString(value, ["name", "displayName", "fullName"]) ??
      [coerceString(value.firstName), coerceString(value.lastName)]
        .filter(Boolean)
        .join(" ")
        .trim()) ||
    null
  );
}

/** Normalizes to an ISO timestamp; null/unparseable -> `DEFAULT_TIMESTAMP`. */
export function timestampOrDefault(value: string | null): string {
  if (!value) {
    return DEFAULT_TIMESTAMP;
  }

  const timestamp = new Date(value);

  if (Number.isNaN(timestamp.getTime())) {
    return DEFAULT_TIMESTAMP;
  }

  return timestamp.toISOString();
}
