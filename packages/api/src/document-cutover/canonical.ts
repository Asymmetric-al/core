/**
 * Deterministic canonical serialization for cutover evidence and proofs.
 *
 * Two logically identical values always serialize to the same bytes (object
 * keys sorted recursively by code point, no insignificant whitespace), so
 * digests are stable across runs, locales, and runtimes, and any semantic
 * change produces a different digest.
 */

import { createHash } from "node:crypto";

export const DOCUMENT_CUTOVER_SERIALIZER_VERSION = "1";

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

type CutoverValueLeaf =
  | bigint
  | boolean
  | number
  | string
  | symbol
  | null
  | undefined
  | CallableFunction;

type CutoverValue =
  | CutoverValueLeaf
  | readonly CutoverValue[]
  | { readonly [key: string]: CutoverValue };

type CutoverFields<T> = {
  readonly [Key in keyof T]: CutoverValue | CutoverFields<T[Key]>;
};

function isRecord<T>(
  value: T,
): value is Exclude<T, CutoverValueLeaf | readonly unknown[]> & object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLeaf(value: CutoverValue): value is CutoverValueLeaf {
  return value === null || typeof value !== "object";
}

function canonicalize(value: CutoverValue): CutoverValue {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }

  if (isLeaf(value)) {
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

  return Object.fromEntries(
    Object.entries(value)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => compareOrdinal(left, right))
      .map(([key, child]) => [key, canonicalize(child)]),
  );
}

export function canonicalStringify<T>(
  value: CutoverValue | (keyof T extends never ? never : CutoverFields<T>),
): string {
  return JSON.stringify(
    Array.isArray(value) || isRecord(value) ? canonicalize(value) : value,
  );
}

/**
 * SHA-256 of the UTF-8 text, as lowercase hex. Computed synchronously with
 * node:crypto so a digest never waits on the event loop: once a deadline-bound
 * read times out, the rest of the run settles without extra I/O turns.
 */
export async function sha256HexOfText(text: string): Promise<string> {
  return createHash("sha256").update(text, "utf-8").digest("hex");
}

export async function digestCanonicalValue<T>(
  value: CutoverValue | (keyof T extends never ? never : CutoverFields<T>),
): Promise<string> {
  return await sha256HexOfText(canonicalStringify(value));
}
