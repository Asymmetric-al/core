import { z } from "zod";

import { refundReviewSchema } from "./refund-releases-answer";
import { recordedRow, shortfallRow } from "./releases-rows";

import type { JsonObject } from "@asym/database/types";
import type { RefundChoice } from "./refund-releases-answer";

export const refundsArgument = (
  refunds: readonly RefundChoice[],
): JsonObject[] =>
  refunds.map(({ refundId, treatment }) => ({
    refund_id: refundId,
    treatment,
  }));

const reviewedRefundRow = z
  .object({
    refund_id: z.string(),
    event: z.string(),
    posted_gift_id: z.string(),
    contribution_id: z.string().nullable(),
    gift_date: z.string(),
    gift_entry_id: z.string().nullable(),
    amount: z.number(),
    currency: z.string(),
    state: z.string(),
    reason: z.string().nullable(),
    happened_on: z.string().nullable(),
    recorded_on: z.string().nullable(),
    accounting_date: z.string().nullable(),
    treatment: z.string().nullable(),
    treatments: z.array(z.string()),
    first_open_month: z.string().nullable(),
    recorded: z.array(
      z.object({ role: z.string(), fund_id: z.string(), amount: z.number() }),
    ),
  })
  .transform((row) => ({
    refundId: row.refund_id,
    event: row.event,
    postedGiftId: row.posted_gift_id,
    contributionId: row.contribution_id,
    giftDate: row.gift_date,
    giftEntryId: row.gift_entry_id,
    amount: row.amount,
    currency: row.currency,
    state: row.state,
    reason: row.reason,
    happenedOn: row.happened_on,
    recordedOn: row.recorded_on,
    accountingDate: row.accounting_date,
    treatment: row.treatment,
    treatments: row.treatments,
    firstOpenMonth: row.first_open_month,
    recorded: row.recorded.map(
      ({ role: accountRole, fund_id: fundId, amount }) => ({
        accountRole,
        fundId,
        amount,
      }),
    ),
  }));

export const refundReviewRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    opening_date: z.string(),
    in_the_opening: z.number(),
    limit: z.number(),
    stopped_by: z.string().nullable(),
    next_after: z.string().nullable(),
    may_release: z.boolean(),
    may_choose: z.boolean(),
    months: z.array(
      z
        .object({
          period_start: z.string(),
          state: z.string(),
          refunds: z.number(),
        })
        .transform(({ period_start: periodStart, ...month }) => ({
          periodStart,
          ...month,
        })),
    ),
    period_start: z.string().nullable(),
    period_state: z.string().nullable(),
    policy_version: z.number().nullable(),
    correction_version: z.number().nullable(),
    mapping_version: z.number().nullable(),
    blocks: z.array(
      z
        .object({
          cause: z.string(),
          reason: z.string(),
          role: z.string().nullish(),
        })
        .transform(({ cause, reason, role: accountRole }) => ({
          cause,
          reason,
          accountRole: accountRole ?? null,
        })),
    ),
    refunds: z.array(reviewedRefundRow),
    recorded: z.array(recordedRow),
    shortfalls: z.array(shortfallRow),
    review_sha256: z.string().nullable(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    openingDate: row.opening_date,
    inTheOpening: row.in_the_opening,
    limit: row.limit,
    stoppedBy: row.stopped_by,
    nextAfter: row.next_after,
    mayRelease: row.may_release,
    mayChoose: row.may_choose,
    months: row.months,
    periodStart: row.period_start,
    periodState: row.period_state,
    policyVersion: row.policy_version,
    correctionVersion: row.correction_version,
    mappingVersion: row.mapping_version,
    blocks: row.blocks,
    refunds: row.refunds,
    recorded: row.recorded,
    shortfalls: row.shortfalls,
    reviewSha256: row.review_sha256,
  }))
  .pipe(refundReviewSchema);
