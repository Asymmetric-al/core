import { createHash } from "node:crypto";

import type { UnvalidatedFields } from "../../shared/json-coerce";

/**
 * Canonical serialization for charter digests. Object keys sort recursively;
 * arrays keep their declared order. Order-insensitive collections (candidates,
 * corpus, gates, dimensions, budgets, validators, triggers) are normalized to
 * a stable sort by the freeze step before digesting, so shuffled input yields
 * the same digest while genuinely order-sensitive protocols (tie-break order,
 * concurrency staircase steps) remain order-significant.
 */

export const RENDERER_QUALIFICATION_SERIALIZER_VERSION = "1";

/**
 * Locale-independent ordering. `String.prototype.localeCompare` depends on the
 * runtime ICU build and the ambient locale, so the same charter could digest
 * differently across machines. Code-unit ordering is fixed by the language
 * specification and keeps digests reproducible everywhere.
 */
export function compareQualificationKeys(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}

type QualificationValueLeaf =
  | bigint
  | boolean
  | number
  | string
  | symbol
  | null
  | undefined
  | CallableFunction;

export type QualificationValue =
  | QualificationValueLeaf
  | readonly QualificationValue[]
  | { readonly [key: string]: QualificationValue };

export type QualificationFields<T> = {
  readonly [Key in keyof T]: QualificationValue | QualificationFields<T[Key]>;
};

export function isQualificationRecord<T>(
  value: T,
): value is Exclude<T, QualificationValueLeaf | readonly unknown[]> &
  Readonly<UnvalidatedFields> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLeaf(value: QualificationValue): value is QualificationValueLeaf {
  return value === null || typeof value !== "object";
}

function canonicalize(value: QualificationValue): QualificationValue {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }

  if (isLeaf(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => compareQualificationKeys(left, right))
      .map(([key, child]) => [key, canonicalize(child)]),
  );
}

export function canonicalizeQualificationValue<T>(
  value:
    | QualificationValue
    | (keyof T extends never ? never : QualificationFields<T>),
): string {
  return JSON.stringify(
    Array.isArray(value) || isQualificationRecord(value)
      ? canonicalize(value)
      : value,
  );
}

export function digestQualificationValue<T>(
  value:
    | QualificationValue
    | (keyof T extends never ? never : QualificationFields<T>),
): string {
  return createHash("sha256")
    .update(canonicalizeQualificationValue(value))
    .digest("hex");
}
