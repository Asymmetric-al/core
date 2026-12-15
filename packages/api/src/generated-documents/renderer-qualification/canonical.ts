import { createHash } from "node:crypto";

import { z } from "zod";

import type {
  FrozenRendererQualificationCharter,
  HeldBackEvaluationAccessRecord,
  RemediationCycleRecord,
  RendererAdapterContract,
  RendererCandidateLock,
  RendererQualificationCharterInput,
  SealedCandidateSubmission,
  SyntheticCorpusProof,
} from "./types";

/**
 * Canonical serialization for charter digests. Object keys sort recursively;
 * arrays keep their declared order. Order-insensitive collections (candidates,
 * corpus, gates, dimensions, budgets, validators, triggers) are normalized to
 * a stable sort by the freeze step before digesting, so shuffled input yields
 * the same digest while genuinely order-sensitive protocols (tie-break order,
 * concurrency staircase steps) remain order-significant.
 */

export const RENDERER_QUALIFICATION_SERIALIZER_VERSION = "1";

export type CanonicalQualificationValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | FrozenRendererQualificationCharter
  | RendererQualificationCharterInput
  | RendererAdapterContract
  | RendererCandidateLock
  | SyntheticCorpusProof
  | Partial<SyntheticCorpusProof>
  | SyntheticCorpusProof["procedure"]
  | SealedCandidateSubmission
  | RemediationCycleRecord
  | HeldBackEvaluationAccessRecord
  | readonly CanonicalQualificationValue[]
  | { readonly [key: string]: CanonicalQualificationValue };

const canonicalQualificationValueSchema: z.ZodType<CanonicalQualificationValue> =
  z.lazy(() =>
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.null(),
      z.undefined(),
      z.array(canonicalQualificationValueSchema),
      z.record(z.string(), canonicalQualificationValueSchema),
    ]),
  );

const canonicalQualificationRecordSchema = z.record(
  z.string(),
  canonicalQualificationValueSchema,
);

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

function canonicalize(
  value: CanonicalQualificationValue,
): CanonicalQualificationValue {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }

  const parsedRecord = canonicalQualificationRecordSchema.safeParse(value);

  if (!parsedRecord.success) {
    return value;
  }

  return Object.fromEntries(
    Object.entries(parsedRecord.data)
      .filter(([, child]) => child !== undefined)
      .sort(([left], [right]) => compareQualificationKeys(left, right))
      .map(([key, child]) => [key, canonicalize(child)]),
  );
}

export function canonicalizeQualificationValue(
  value: CanonicalQualificationValue,
): string {
  return JSON.stringify(canonicalize(value));
}

export function digestQualificationValue(
  value: CanonicalQualificationValue,
): string {
  return createHash("sha256")
    .update(canonicalizeQualificationValue(value))
    .digest("hex");
}
