import { z } from "zod";

import { costReviewSchema } from "./cost-releases-answer";
import { costLineRow, heldRow } from "./releases-rows";

const reviewedCostRow = z
  .object({
    cost_id: z.string(),
    component_id: z.string(),
    source_id: z.string().nullable(),
    source_kind: z.string().nullable(),
    class: z.string().nullable(),
    event: z.string().nullable(),
    role: z.string().nullable(),
    amount: z.number().nullable(),
    whole: z.number().nullable(),
    booked_before: z.number(),
    state: z.string(),
    reason: z.string().nullable(),
    happened_on: z.string(),
    recorded_on: z.string(),
    accounting_date: z.string().nullable(),
  })
  .transform((row) => ({
    costId: row.cost_id,
    componentId: row.component_id,
    sourceId: row.source_id,
    sourceKind: row.source_kind,
    class: row.class,
    event: row.event,
    accountRole: row.role,
    amount: row.amount,
    whole: row.whole,
    bookedBefore: row.booked_before,
    state: row.state,
    reason: row.reason,
    happenedOn: row.happened_on,
    recordedOn: row.recorded_on,
    accountingDate: row.accounting_date,
  }));

const decisionRow = z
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

export const costReviewRow = z
  .object({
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
    months: z.array(
      z
        .object({
          month_start: z.string(),
          state: z.string(),
          costs: z.number(),
        })
        .transform(({ month_start: monthStart, ...month }) => ({
          monthStart,
          ...month,
        })),
    ),
    month_start: z.string().nullable(),
    period_start: z.string().nullable(),
    period_state: z.string().nullable(),
    decision: decisionRow.nullable(),
    policy_version: z.number().nullable(),
    correction_version: z.number().nullable(),
    blocks: z.array(heldRow),
    costs: z.array(reviewedCostRow),
    recorded: z.array(costLineRow),
    review_sha256: z.string().nullable(),
  })
  .transform((row) => ({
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
    months: row.months,
    monthStart: row.month_start,
    periodStart: row.period_start,
    periodState: row.period_state,
    decision: row.decision,
    policyVersion: row.policy_version,
    correctionVersion: row.correction_version,
    blocks: row.blocks,
    costs: row.costs,
    recorded: row.recorded,
    reviewSha256: row.review_sha256,
  }))
  .pipe(costReviewSchema);
