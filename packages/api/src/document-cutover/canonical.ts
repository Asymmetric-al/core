/**
 * Deterministic canonical serialization for cutover evidence and proofs.
 *
 * Two logically identical values always serialize to the same bytes (object
 * keys sorted recursively by code point, no insignificant whitespace), so
 * digests are stable across runs, locales, and runtimes, and any semantic
 * change produces a different digest.
 */

import { createHash } from "node:crypto";

import { map as zodMap, z } from "zod";

export const DOCUMENT_CUTOVER_SERIALIZER_VERSION = "1";

export type CanonicalJsonValue =
  | boolean
  | number
  | string
  | null
  | undefined
  | CanonicalJsonValue[]
  | { [key: string]: CanonicalJsonValue };

export type CanonicalInput =
  | boolean
  | number
  | string
  | null
  | undefined
  | Date
  | Map<CanonicalInput, CanonicalInput>
  | Set<CanonicalInput>
  | readonly CanonicalInput[]
  | { readonly [key: string]: CanonicalInput };

const canonicalInputSchema: z.ZodType<CanonicalInput> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.undefined(),
    z.date(),
    zodMap(canonicalInputSchema, canonicalInputSchema),
    z.set(canonicalInputSchema),
    z.array(canonicalInputSchema),
    z.record(z.string(), canonicalInputSchema),
  ]),
);

function isCanonicalPrimitive(
  value: CanonicalInput,
): value is boolean | number | string | null | undefined {
  return (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  );
}

/** Locale-independent ordinal comparison; digests must never depend on ICU. */
export function compareOrdinal(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}

function canonicalize(value: CanonicalInput): CanonicalJsonValue {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }

  if (isCanonicalPrimitive(value)) {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value instanceof Map || value instanceof Set) {
    throw new TypeError(
      "canonicalize does not support Map/Set values; convert to a plain object or array first.",
    );
  }

  const out: { [key: string]: CanonicalJsonValue } = {};

  for (const [key, child] of Object.entries(value).sort(([left], [right]) =>
    compareOrdinal(left, right),
  )) {
    if (child !== undefined) {
      out[key] = canonicalize(child);
    }
  }

  return out;
}

export function canonicalStringify(value: CanonicalInput): string {
  return JSON.stringify(canonicalize(value));
}

/**
 * SHA-256 of the UTF-8 text, as lowercase hex. Computed synchronously with
 * node:crypto so a digest never waits on the event loop: once a deadline-bound
 * read times out, the rest of the run settles without extra I/O turns.
 */
export async function sha256HexOfText(text: string): Promise<string> {
  return createHash("sha256").update(text, "utf-8").digest("hex");
}

export async function digestCanonicalValue(value: unknown): Promise<string> {
  return await sha256HexOfText(
    canonicalStringify(canonicalInputSchema.parse(value)),
  );
}
