import { z } from "zod";

import { evidenceLineRow, heldRow } from "./releases-rows";

export const decisionRow = z
  .object({
    state: z.string(),
    reason: z.string().nullable(),
    treatment: z.string().nullable(),
    treatments: z.array(z.string()),
    first_open_month: z.string().nullable(),
  })
  .transform(({ first_open_month: firstOpenMonth, ...decision }) => ({
    ...decision,
    firstOpenMonth,
  }));

export const evidenceMonthColumns = {
  month_start: z.string(),
  state: z.string(),
};

export const evidenceReviewRow = z.object({
  outcome: z.literal("found"),
  legal_entity_id: z.string(),
  opening_date: z.string(),
  in_the_opening: z.number(),
  in_other_currency: z.number(),
  evidence: z.object({
    accounts: z.number(),
    known_until: z.string().nullable(),
  }),
  limit: z.number(),
  stopped_by: z.string().nullable(),
  next_after: z.string().nullable(),
  may_release: z.boolean(),
  may_choose: z.boolean(),
  month_start: z.string().nullable(),
  period_start: z.string().nullable(),
  period_state: z.string().nullable(),
  decision: decisionRow.nullable(),
  policy_version: z.number().nullable(),
  correction_version: z.number().nullable(),
  blocks: z.array(heldRow),
  recorded: z.array(evidenceLineRow),
  review_sha256: z.string().nullable(),
});

export const evidenceReviewOf = (row: z.infer<typeof evidenceReviewRow>) => ({
  legalEntityId: row.legal_entity_id,
  openingDate: row.opening_date,
  inTheOpening: row.in_the_opening,
  inOtherCurrency: row.in_other_currency,
  evidence: {
    accounts: row.evidence.accounts,
    knownUntil: row.evidence.known_until,
  },
  limit: row.limit,
  stoppedBy: row.stopped_by,
  nextAfter: row.next_after,
  mayRelease: row.may_release,
  mayChoose: row.may_choose,
  monthStart: row.month_start,
  periodStart: row.period_start,
  periodState: row.period_state,
  decision: row.decision,
  policyVersion: row.policy_version,
  correctionVersion: row.correction_version,
  blocks: row.blocks,
  recorded: row.recorded,
  reviewSha256: row.review_sha256,
});
