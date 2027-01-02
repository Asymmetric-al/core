import { z } from "zod";

import { minorUnitExponent } from "../../money";
import { reusedRow, staleRow } from "../expenses/claim-rows";
import { missingRow } from "../support-assignment-rows";
import {
  moreThanOwedSchema,
  packageSavedSchema,
  paymentSavedSchema,
  recordedForAnotherSchema,
  reimbursementBlockSchema,
  reimbursementPackagesAnswerSchema,
  reimbursementsAnswerSchema,
} from "./answer";

const boughtRow = {
  amount_id: z.string(),
  merchant: z.string(),
  incurred_on: z.string(),
};

const boughtOf = (row: z.infer<z.ZodObject<typeof boughtRow>>) => ({
  amountId: row.amount_id,
  merchant: row.merchant,
  incurredOn: row.incurred_on,
});

const paymentRecordRow = z
  .object({
    record_id: z.string(),
    kind: z.string(),
    amount_minor: z.number(),
    happened_on: z.string().nullable(),
    reference: z.string().nullable(),
    recorded_at: z.string(),
    corrected: z.boolean(),
    kept: z
      .array(z.object({ ...boughtRow, kept_minor: z.number() }))
      .nullable(),
  })
  .transform((row) => ({
    recordId: row.record_id,
    kind: row.kind,
    amountMinor: row.amount_minor,
    happenedOn: row.happened_on,
    reference: row.reference,
    recordedAt: row.recorded_at,
    corrected: row.corrected,
    kept:
      row.kept &&
      row.kept.map((part) => ({
        ...boughtOf(part),
        keptMinor: part.kept_minor,
      })),
  }));

const reimbursementRow = z
  .object({
    ...boughtRow,
    claim_id: z.string(),
    payee_id: z.string(),
    payee: z.string(),
    is_you: z.boolean(),
    legal_entity_id: z.string(),
    legal_entity_name: z.string(),
    currency: z.string(),
    owed_minor: z.number(),
    covered_minor: z.number(),
    overpaid_minor: z.number(),
    stage: z.string(),
    approved_at: z.string(),
    handoff: z
      .object({
        package_id: z.string(),
        number: z.number(),
        handed_to: z.string(),
        method: z.string(),
        handed_on: z.string(),
        reference: z.string().nullable(),
      })
      .nullable(),
    packages: z.array(
      z.object({
        package_id: z.string(),
        number: z.number(),
        prepared_at: z.string(),
        prepared_by: z.string(),
      }),
    ),
    records: z.array(paymentRecordRow),
  })
  .transform((row) => ({
    ...boughtOf(row),
    claimId: row.claim_id,
    payeeId: row.payee_id,
    payee: row.payee,
    isYou: row.is_you,
    legalEntityId: row.legal_entity_id,
    legalEntityName: row.legal_entity_name,
    currency: row.currency,
    exponent: minorUnitExponent(row.currency),
    owedMinor: row.owed_minor,
    coveredMinor: row.covered_minor,
    overpaidMinor: row.overpaid_minor,
    stage: row.stage,
    approvedAt: row.approved_at,
    handoff: row.handoff && {
      packageId: row.handoff.package_id,
      number: row.handoff.number,
      handedTo: row.handoff.handed_to,
      method: row.handoff.method,
      handedOn: row.handoff.handed_on,
      reference: row.handoff.reference,
    },
    packages: row.packages.map((prepared) => ({
      packageId: prepared.package_id,
      number: prepared.number,
      preparedAt: prepared.prepared_at,
      preparedBy: prepared.prepared_by,
    })),
    records: row.records,
  }));

export const reimbursementsRow = z
  .object({
    outcome: z.literal("found"),
    amounts: z.array(reimbursementRow),
    has_more: z.boolean(),
    observed_at: z.string(),
  })
  .transform((row) => ({
    amounts: row.amounts,
    hasMore: row.has_more,
    observedAt: row.observed_at,
  }))
  .pipe(reimbursementsAnswerSchema);

const packageRow = z
  .object({
    package_id: z.string(),
    number: z.number(),
    legal_entity_id: z.string(),
    legal_entity_name: z.string(),
    currency: z.string(),
    prepared_at: z.string(),
    handed_on: z.string().nullable(),
    items: z.array(
      z.object({
        ...boughtRow,
        payee_id: z.string(),
        payee: z.string(),
        is_you: z.boolean(),
        amount_minor: z.number(),
      }),
    ),
  })
  .transform((row) => ({
    packageId: row.package_id,
    number: row.number,
    legalEntityId: row.legal_entity_id,
    legalEntityName: row.legal_entity_name,
    currency: row.currency,
    exponent: minorUnitExponent(row.currency),
    preparedAt: row.prepared_at,
    handedOn: row.handed_on,
    items: row.items.map((item) => ({
      ...boughtOf(item),
      payeeId: item.payee_id,
      payee: item.payee,
      isYou: item.is_you,
      amountMinor: item.amount_minor,
    })),
  }));

export const reimbursementPackagesRow = z
  .object({
    outcome: z.literal("found"),
    packages: z.array(packageRow),
    has_more: z.boolean(),
    observed_at: z.string(),
  })
  .transform((row) => ({
    packages: row.packages,
    hasMore: row.has_more,
    observedAt: row.observed_at,
  }))
  .pipe(reimbursementPackagesAnswerSchema);

const blockedRow = z.object({
  outcome: z.literal("blocked"),
  reason: reimbursementBlockSchema,
});

export const packageSaveRow = z.union([
  z
    .object({ outcome: z.string(), package_id: z.string() })
    .transform((row) => ({ outcome: row.outcome, packageId: row.package_id }))
    .pipe(packageSavedSchema),
  missingRow,
  staleRow,
  reusedRow,
  blockedRow,
]);

export const paymentSaveRow = z.union([
  z
    .object({ outcome: z.string(), record_id: z.string() })
    .transform((row) => ({ outcome: row.outcome, recordId: row.record_id }))
    .pipe(paymentSavedSchema),
  z
    .object({
      outcome: z.string(),
      reason: z.string(),
      overpaid_minor: z.number(),
    })
    .transform((row) => ({
      outcome: row.outcome,
      reason: row.reason,
      overpaidMinor: row.overpaid_minor,
    }))
    .pipe(moreThanOwedSchema),
  z
    .object({
      outcome: z.string(),
      reason: z.string(),
      merchant: z.string(),
      incurred_on: z.string(),
    })
    .transform((row) => ({
      outcome: row.outcome,
      reason: row.reason,
      merchant: row.merchant,
      incurredOn: row.incurred_on,
    }))
    .pipe(recordedForAnotherSchema),
  missingRow,
  staleRow,
  reusedRow,
  blockedRow,
]);
