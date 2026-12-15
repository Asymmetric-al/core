import { z } from "zod";

import {
  RENDERER_QUALIFICATION_SERIALIZER_VERSION,
  digestQualificationValue,
} from "./canonical";
import type { CanonicalQualificationValue } from "./canonical";

import type { RendererAdapterContract } from "./types";

const ADAPTER_CONTRACT_DIGEST_KIND = "phase-18-renderer-adapter-contract";

const FAILURE_CLASSIFICATIONS = [
  "invalid_input",
  "unsupported_capability",
  "validation_failure",
  "resource_limit",
  "timeout",
  "provider_unavailable",
  "provider_indeterminate",
  "sandbox_security_rejection",
  "internal_adapter_failure",
] as const;

const plainObjectSchema = z.object({}).loose();

function deepFreezeContract<T>(value: T): T {
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreezeContract(item);
    }

    return Object.freeze(value);
  }

  const parsed = plainObjectSchema.safeParse(value);

  if (!parsed.success) {
    return value;
  }

  for (const child of Object.values(parsed.data)) {
    deepFreezeContract(child);
  }

  return Object.freeze(value);
}

const protocolContract = {
  contract_version: "phase-18-renderer-adapter-contract/v1",
  request: {
    semantic_document: "same_bounded_product_contract",
    compiled_source: {
      bytes: "frozen_compiled_source_bytes",
      media_type: "explicit",
    },
    correlation_metadata: {
      classification: "non_secret",
      identities: [
        "purpose_id",
        "publication_id",
        "facts_package_id",
        "request_id",
        "attempt_id",
      ],
    },
    bundles: {
      assets: "local_content_addressed",
      fonts: "local_content_addressed",
    },
    rendering_context: [
      "locale",
      "direction",
      "time_zone",
      "page_size",
      "metadata_clock",
      "output_profile",
    ],
    limits: [
      "deadline",
      "max_input_bytes",
      "max_output_bytes",
      "max_pages",
      "resource_budget",
    ],
  },
  result: {
    discriminator: "status",
    cardinality: "exactly_one_success_or_typed_failure",
    success: {
      status: "success",
      pdf_bytes: "candidate_pdf_bytes",
      safe_metrics: "required",
    },
    failure: {
      status: "failure",
      classifications: FAILURE_CLASSIFICATIONS,
      actionable_cause: "required",
      canonical_artifact_emitted: false,
    },
  },
  authority: {
    provider_identifiers_and_urls: "diagnostic_evidence_only",
    may_mark_artifact_canonical: false,
    may_advance_logical_document_head: false,
    may_issue_receipt: false,
    may_cause_delivery: false,
  },
  reconciliation: {
    timeout_or_provider_indeterminate: "same_attempt_identity",
    second_official_effect: "forbidden",
  },
  evidence: {
    candidate_specific_source: "retained",
    accommodations_and_semantic_losses: "listed",
    manual_pdf_edits: "forbidden",
    fixture_id_specific_branches: "forbidden",
  },
} as const satisfies RendererAdapterContract;

export const PHASE_18_RENDERER_ADAPTER_CONTRACT =
  deepFreezeContract(protocolContract);

export function digestRendererAdapterContract(
  contract: CanonicalQualificationValue,
): string {
  return digestQualificationValue({
    kind: ADAPTER_CONTRACT_DIGEST_KIND,
    serializer_version: RENDERER_QUALIFICATION_SERIALIZER_VERSION,
    contract,
  });
}

export const PHASE_18_RENDERER_ADAPTER_CONTRACT_DIGEST =
  digestRendererAdapterContract(PHASE_18_RENDERER_ADAPTER_CONTRACT);

const protocolValueSchema: z.ZodType<CanonicalQualificationValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.undefined(),
    z.array(protocolValueSchema),
    z.record(z.string(), protocolValueSchema),
  ]),
);

const protocolRecordSchema = z.record(z.string(), protocolValueSchema);

function isProtocolArray(
  value: CanonicalQualificationValue,
): value is readonly CanonicalQualificationValue[] {
  return Array.isArray(value);
}

function hasExactProtocolValue(
  actual: CanonicalQualificationValue,
  expected: CanonicalQualificationValue,
  ancestors = new WeakSet(),
): boolean {
  if (actual === expected) {
    return true;
  }

  if (isProtocolArray(actual) || isProtocolArray(expected)) {
    if (!isProtocolArray(actual) || !isProtocolArray(expected)) {
      return false;
    }

    if (ancestors.has(actual)) {
      return false;
    }

    ancestors.add(actual);

    try {
      return (
        actual.length === expected.length &&
        expected.every((item, index) =>
          hasExactProtocolValue(actual[index], item, ancestors),
        )
      );
    } finally {
      ancestors.delete(actual);
    }
  }

  const parsedActual = protocolRecordSchema.safeParse(actual);
  const parsedExpected = protocolRecordSchema.safeParse(expected);

  if (!parsedActual.success || !parsedExpected.success) {
    return false;
  }

  const actualRecord = parsedActual.data;
  const expectedRecord = parsedExpected.data;

  if (ancestors.has(actualRecord)) {
    return false;
  }

  ancestors.add(actualRecord);

  try {
    const actualKeys = Object.keys(actualRecord);
    const expectedKeys = Object.keys(expectedRecord);

    return (
      actualKeys.length === expectedKeys.length &&
      expectedKeys.every(
        (key) =>
          Object.hasOwn(actualRecord, key) &&
          hasExactProtocolValue(
            actualRecord[key],
            expectedRecord[key],
            ancestors,
          ),
      )
    );
  } finally {
    ancestors.delete(actualRecord);
  }
}

export function isPhase18RendererAdapterContract(
  value: unknown,
): value is RendererAdapterContract {
  const parsed = protocolValueSchema.safeParse(value);

  if (!parsed.success) {
    return false;
  }

  return hasExactProtocolValue(parsed.data, PHASE_18_RENDERER_ADAPTER_CONTRACT);
}
