import { createHash } from "node:crypto";

import { DOCUMENT_PURPOSE_CATALOG } from "./catalog";
import { DOCUMENT_PURPOSE_CATALOG_SCHEMA_VERSION } from "./types";

import type { DocumentPurposeCatalogManifest } from "./types";

/**
 * Versioned canonical serialization for the purpose catalog. Object keys are
 * sorted recursively so the digest is stable across insertion order and
 * runtime processes, and any contract-semantic change produces a new digest
 * that later Generation Requests can pin against.
 */

export const DOCUMENT_PURPOSE_SERIALIZER_VERSION = "1";

/**
 * Code-point (UTF-16 code-unit) order. Deliberately not `localeCompare`, whose
 * result follows the host's ICU default locale (LANG/LC_ALL) and would make
 * the catalog digest differ between hosts.
 */
function compareCodePoints(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}

type PurposeValueLeaf =
  | bigint
  | boolean
  | number
  | string
  | symbol
  | null
  | undefined
  | CallableFunction;

type PurposeValue =
  | PurposeValueLeaf
  | readonly PurposeValue[]
  | { readonly [key: string]: PurposeValue };

type PurposeFields<T> = {
  readonly [Key in keyof T]: PurposeValue | PurposeFields<T[Key]>;
};

function isRecord<T>(
  value: T,
): value is Exclude<T, PurposeValueLeaf | readonly unknown[]> & object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLeaf(value: PurposeValue): value is PurposeValueLeaf {
  return value === null || typeof value !== "object";
}

function canonicalize(value: PurposeValue): PurposeValue {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }

  if (isLeaf(value)) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => compareCodePoints(left, right))
      .map(([key, child]) => [key, canonicalize(child)]),
  );
}

export function canonicalizeDocumentPurposeValue<T>(
  value: PurposeValue | (keyof T extends never ? never : PurposeFields<T>),
): string {
  return JSON.stringify(
    Array.isArray(value) || isRecord(value) ? canonicalize(value) : value,
  );
}

export function digestDocumentPurposeValue<T>(
  value: PurposeValue | (keyof T extends never ? never : PurposeFields<T>),
): string {
  return createHash("sha256")
    .update(canonicalizeDocumentPurposeValue(value))
    .digest("hex");
}

function sortedCatalogEntries() {
  return Object.entries(DOCUMENT_PURPOSE_CATALOG)
    .sort(([left], [right]) => compareCodePoints(left, right))
    .map(([, entry]) => entry);
}

let cachedDigest: string | undefined;

export function getDocumentPurposeCatalogDigest(): string {
  cachedDigest ??= digestDocumentPurposeValue({
    schema_version: DOCUMENT_PURPOSE_CATALOG_SCHEMA_VERSION,
    serializer_version: DOCUMENT_PURPOSE_SERIALIZER_VERSION,
    entries: sortedCatalogEntries(),
  });

  return cachedDigest;
}

export function buildDocumentPurposeCatalogManifest(): DocumentPurposeCatalogManifest {
  return {
    schema_version: DOCUMENT_PURPOSE_CATALOG_SCHEMA_VERSION,
    digest_algorithm: "sha256",
    entries: sortedCatalogEntries(),
    digest: getDocumentPurposeCatalogDigest(),
  };
}
