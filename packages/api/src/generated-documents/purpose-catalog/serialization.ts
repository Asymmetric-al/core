import { createHash } from "node:crypto";

import { z } from "zod";

import { DOCUMENT_PURPOSE_CATALOG } from "./catalog";
import { DOCUMENT_PURPOSE_CATALOG_SCHEMA_VERSION } from "./types";

import type {
  DocumentPurposeCatalogManifest,
  DocumentPurposeContract,
} from "./types";

/**
 * Versioned canonical serialization for the purpose catalog. Object keys are
 * sorted recursively so the digest is stable across insertion order and
 * runtime processes, and any contract-semantic change produces a new digest
 * that later Generation Requests can pin against.
 */

export const DOCUMENT_PURPOSE_SERIALIZER_VERSION = "1";

export type CanonicalDocumentPurposeValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | DocumentPurposeContract
  | readonly CanonicalDocumentPurposeValue[]
  | { readonly [key: string]: CanonicalDocumentPurposeValue };

const canonicalValueSchema: z.ZodType<CanonicalDocumentPurposeValue> = z.lazy(
  () =>
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.undefined(),
      z.array(canonicalValueSchema),
      z.record(z.string(), canonicalValueSchema),
    ]),
);

const canonicalRecordSchema = z.record(z.string(), canonicalValueSchema);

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

function canonicalize(
  value: CanonicalDocumentPurposeValue,
): CanonicalDocumentPurposeValue {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }

  const parsedRecord = canonicalRecordSchema.safeParse(value);

  if (!parsedRecord.success) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(parsedRecord.data)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => compareCodePoints(left, right))
      .map(([key, child]) => [key, canonicalize(child)]),
  );
}

export function canonicalizeDocumentPurposeValue(value: unknown): string {
  const parsed = canonicalValueSchema.safeParse(value);

  return JSON.stringify(parsed.success ? canonicalize(parsed.data) : value);
}

export function digestDocumentPurposeValue(
  value: CanonicalDocumentPurposeValue,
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
