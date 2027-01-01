import { z } from "zod";

import {
  donorRestrictionsSchema,
  evidenceRefusalSchema,
  releaseEvidenceSchema,
  reviewRefusalSchema,
  reviewSavedSchema,
} from "./restrictions-answer";

import type { JsonObject } from "@asym/database/types";
import type { AskedEvidence, AskedRelease } from "./restrictions-answer";

function evidenceArgument(evidence: AskedEvidence): JsonObject {
  if ("passedOn" in evidence) {
    return { passed_on: evidence.passedOn, amount: evidence.amountCents };
  }

  const line = {
    entry_id: evidence.entryId,
    ordinal: evidence.ordinal,
    amount: evidence.amountCents,
  };

  return evidence.placedOn === null
    ? line
    : { ...line, placed_on: evidence.placedOn };
}

export const releaseArgument = (release: AskedRelease): JsonObject => ({
  entry_date: release.entryDate,
  entry_kind: release.entryKind,
  reason: release.reason,
  reference: release.reference,
  fund_id: release.fundId,
  restriction_key: release.restrictionKey,
  other_order: release.otherOrder,
  evidence: release.evidence.map(evidenceArgument),
});

const accountColumns = {
  account_number: z.string().nullable(),
  account_name: z.string().nullable(),
};

const accountOf = (row: z.infer<z.ZodObject<typeof accountColumns>>) => ({
  accountNumber: row.account_number,
  accountName: row.account_name,
});

const dueRow = z
  .object({
    ...accountColumns,
    entry_id: z.string().nullable(),
    ordinal: z.number().nullable(),
    amount: z.number(),
    since: z.string(),
    entry_date: z.string().nullable(),
    reference: z.string().nullable(),
  })
  .transform((row) => ({
    ...accountOf(row),
    entryId: row.entry_id,
    ordinal: row.ordinal,
    amountCents: row.amount,
    since: row.since,
    entryDate: row.entry_date,
    reference: row.reference,
  }));

const restrictionRow = z
  .object({
    fund_id: z.string(),
    fund_name: z.string().nullable(),
    restriction_key: z.string(),
    purpose: z.string().nullable(),
    version: z.number().nullable(),
    restricted: z.boolean(),
    ends_by: z.string().nullable(),
    ends_on: z.string().nullable(),
    held: z.number(),
    lowest: z.number(),
    first_on: z.string(),
    due_count: z.number(),
    due_amount: z.number(),
    due_since: z.string().nullable(),
    waits_for_rule: z.number(),
    due: z.array(dueRow),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    fundName: row.fund_name,
    restrictionKey: row.restriction_key,
    purpose: row.purpose,
    version: row.version,
    restricted: row.restricted,
    endsBy: row.ends_by,
    endsOn: row.ends_on,
    heldCents: row.held,
    lowestCents: row.lowest,
    firstOn: row.first_on,
    dueCount: row.due_count,
    dueCents: row.due_amount,
    dueSince: row.due_since,
    waitsForRuleCents: row.waits_for_rule,
    due: row.due,
  }));

const beyondRow = z
  .object({
    ...accountColumns,
    entry_id: z.string(),
    ordinal: z.number(),
    entry_date: z.string(),
    fund_name: z.string().nullable(),
    released: z.number(),
    excess: z.number(),
    releases: z.array(z.string()).nullable(),
    in_missionary_fund: z.boolean(),
  })
  .transform((row) => ({
    ...accountOf(row),
    entryId: row.entry_id,
    ordinal: row.ordinal,
    entryDate: row.entry_date,
    fundName: row.fund_name,
    releasedCents: row.released,
    excessCents: row.excess,
    releaseEntryIds: row.releases ?? [],
    inMissionaryFund: row.in_missionary_fund,
  }));

const setAsideRow = z
  .object({
    ...accountColumns,
    finding: z.string(),
    fund_id: z.string().nullable(),
    fund_name: z.string().nullable(),
    restriction_key: z.string().nullable(),
    entry_id: z.string().nullable(),
    ordinal: z.number().nullable(),
    entry_date: z.string().nullable(),
    evidence_amount: z.number().nullable(),
    reason: z.string().nullable(),
    reviewed_at: z.string(),
    reviewed_by_name: z.string().nullable(),
  })
  .transform((row) => ({
    ...accountOf(row),
    finding: row.finding,
    fundId: row.fund_id,
    fundName: row.fund_name,
    restrictionKey: row.restriction_key,
    entryId: row.entry_id,
    ordinal: row.ordinal,
    entryDate: row.entry_date,
    evidenceCents: row.evidence_amount,
    reason: row.reason,
    reviewedAt: row.reviewed_at,
    reviewedByName: row.reviewed_by_name,
  }));

export const donorRestrictionsRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    state: z.string(),
    today: z.string(),
    earlier_expense: z.string(),
    due_count: z.number(),
    due_amount: z.number(),
    more: z.boolean(),
    restrictions: z.array(restrictionRow),
    beyond_evidence_count: z.number(),
    beyond_evidence: z.array(beyondRow),
    set_aside_count: z.number(),
    set_aside: z.array(setAsideRow),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    state: row.state,
    today: row.today,
    earlierExpense: row.earlier_expense,
    dueCount: row.due_count,
    dueCents: row.due_amount,
    restrictions: row.restrictions,
    more: row.more,
    beyondEvidenceCount: row.beyond_evidence_count,
    beyondEvidence: row.beyond_evidence,
    setAsideCount: row.set_aside_count,
    setAside: row.set_aside,
  }))
  .pipe(donorRestrictionsSchema);

const evidenceRow = z
  .object({
    ...accountColumns,
    entry_id: z.string(),
    ordinal: z.number(),
    kind: z.string(),
    entry_date: z.string(),
    reason: z.string().nullable(),
    reference: z.string().nullable(),
    amount: z.number(),
    released: z.number(),
    remaining: z.number(),
    left_together: z.number().nullable(),
    other_source: z.boolean(),
  })
  .transform((row) => ({
    ...accountOf(row),
    entryId: row.entry_id,
    ordinal: row.ordinal,
    kind: row.kind,
    entryDate: row.entry_date,
    reason: row.reason,
    reference: row.reference,
    amountCents: row.amount,
    releasedCents: row.released,
    remainingCents: row.remaining,
    leftTogetherCents: row.left_together,
    otherSource: row.other_source,
  }));

export const releaseEvidenceRow = z
  .object({
    outcome: z.literal("found"),
    fund_id: z.string(),
    lines: z.array(evidenceRow),
    more: z.boolean(),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    lines: row.lines,
    more: row.more,
  }))
  .pipe(releaseEvidenceSchema);

export const evidenceRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: evidenceRefusalSchema,
});

export const reviewSavedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    sequence: z.number(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    sequence: row.sequence,
  }))
  .pipe(reviewSavedSchema);

export const reviewRefusedRow = z.object({
  outcome: z.literal("refused"),
  reason: reviewRefusalSchema,
});
