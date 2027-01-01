import { z } from "zod";

import {
  releaseBlockSchema,
  releaseCreatedSchema,
  releaseDetailSchema,
  releaseListSchema,
  releaseRefusalSchema,
  releaseReviewSchema,
} from "./releases-answer";

const tallyRow = z.object({ gifts: z.number(), amount: z.number() });

export const recordedRow = z
  .object({
    side: z.string(),
    role: z.string(),
    account: z
      .object({ account_id: z.string(), number: z.string(), name: z.string() })
      .nullable(),
    fund_id: z.string(),
    fund_name: z.string().nullable(),
    donor_restriction: z.string().nullable(),
    purpose: z.string().nullable(),
    amount: z.number(),
    gifts: z.array(z.string()),
  })
  .transform(({ account, ...row }) => ({
    side: row.side,
    accountRole: row.role,
    account: account && {
      accountId: account.account_id,
      number: account.number,
      name: account.name,
    },
    fundId: row.fund_id,
    fundName: row.fund_name,
    donorRestriction: row.donor_restriction,
    purpose: row.purpose,
    amount: row.amount,
    gifts: row.gifts,
  }));

export const releaseReviewRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    opening_date: z.string(),
    limit: z.number(),
    line_limit: z.number(),
    stopped_by: z.string().nullable(),
    may_release: z.boolean(),
    months: z.array(
      z.object({
        period_start: z.string(),
        state: z.string(),
        posted: z.number(),
        released: z.number(),
      }),
    ),
    before_opening: z.number(),
    period_start: z.string(),
    period_state: z.string(),
    source: z.object({
      status: z.string(),
      proved_at: z.string().nullable(),
      valid_until: z.string().nullable(),
    }),
    policy_version: z.number().nullable(),
    mapping_version: z.number().nullable(),
    mapping_policy_version: z.number().nullable(),
    totals: z.array(
      z.object({
        currency: z.string(),
        posted: tallyRow,
        released: tallyRow,
        included: tallyRow,
        left_out: tallyRow,
        elsewhere: tallyRow,
      }),
    ),
    blocks: z.array(
      z.object({
        cause: z.string(),
        reason: z.string(),
        role: z.string().nullish(),
      }),
    ),
    gifts: z.array(
      z.object({
        posted_gift_id: z.string(),
        contribution_id: z.string().nullable(),
        state: z.string(),
        reason: z.string().nullable(),
        date: z.string().nullable(),
        amount: z.number(),
        currency: z.string(),
        returned: z.number(),
      }),
    ),
    recorded: z.array(recordedRow),
    review_sha256: z.string().nullable(),
    next_after: z.string().nullable(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    openingDate: row.opening_date,
    limit: row.limit,
    lineLimit: row.line_limit,
    stoppedBy: row.stopped_by,
    mayRelease: row.may_release,
    months: row.months.map(({ period_start: periodStart, ...month }) => ({
      periodStart,
      ...month,
    })),
    beforeOpening: row.before_opening,
    periodStart: row.period_start,
    periodState: row.period_state,
    source: {
      status: row.source.status,
      provedAt: row.source.proved_at,
      validUntil: row.source.valid_until,
    },
    policyVersion: row.policy_version,
    mappingVersion: row.mapping_version,
    mappingPolicyVersion: row.mapping_policy_version,
    totals: row.totals.map(({ left_out: leftOut, ...total }) => ({
      ...total,
      leftOut,
    })),
    blocks: row.blocks.map(({ cause, reason, role: accountRole }) => ({
      cause,
      reason,
      accountRole: accountRole ?? null,
    })),
    gifts: row.gifts.map((gift) => ({
      postedGiftId: gift.posted_gift_id,
      contributionId: gift.contribution_id,
      state: gift.state,
      reason: gift.reason,
      date: gift.date,
      amount: gift.amount,
      currency: gift.currency,
      returned: gift.returned,
    })),
    recorded: row.recorded,
    reviewSha256: row.review_sha256,
    nextAfter: row.next_after,
  }))
  .pipe(releaseReviewSchema);

export const booksNotStartedRow = z.object({
  outcome: z.literal("books_not_started"),
});

export const nothingPostedRow = z.object({
  outcome: z.literal("nothing_posted"),
  opening_date: z.iso.date(),
});

export const monthNotFoundRow = z.object({
  outcome: z.literal("month_not_found"),
});

export const refundDatesRow = z
  .object({
    source_effective_date: z.string(),
    discovery_date: z.string(),
    accounting_date: z.string(),
    treatment: z.string(),
  })
  .transform((row) => ({
    happenedOn: row.source_effective_date,
    recordedOn: row.discovery_date,
    accountingDate: row.accounting_date,
    treatment: row.treatment,
  }));

export const shortfallRow = z
  .object({
    fund_id: z.string(),
    fund_name: z.string().nullable(),
    amount: z.number(),
  })
  .transform((row) => ({
    fundId: row.fund_id,
    fundName: row.fund_name,
    amount: row.amount,
  }));

const refundTallyRow = z.object({ refunds: z.number(), amount: z.number() });

const summaryRow = z.object({
  id: z.string(),
  sequence: z.number(),
  holds: z.string(),
  period_start: z.string(),
  currency: z.string(),
  gift_count: z.number(),
  amount: z.number(),
  refund_totals: z
    .object({ refunded: refundTallyRow, returned: refundTallyRow })
    .nullable(),
  reason: z.string(),
  released_at: z.string(),
  released_by_name: z.string().nullable(),
  review_sha256: z.string(),
});

const afterGiftReleases = {
  holds: true,
  refund_totals: true,
} as const;

const earlierSummary = z
  .strictObject(summaryRow.omit(afterGiftReleases).shape)
  .transform((row) => ({ ...row, holds: "gifts", refund_totals: null }));

const summaryOf = (row: z.infer<typeof summaryRow>) => ({
  id: row.id,
  sequence: row.sequence,
  holds: row.holds,
  periodStart: row.period_start,
  currency: row.currency,
  giftCount: row.gift_count,
  amount: row.amount,
  refundTotals: row.refund_totals,
  reason: row.reason,
  releasedAt: row.released_at,
  releasedByName: row.released_by_name,
  reviewSha256: row.review_sha256,
});

export const releaseListRow = z
  .object({
    outcome: z.literal("found"),
    legal_entity_id: z.string(),
    releases: z.array(summaryRow.or(earlierSummary)),
    next_before: z.number().nullable(),
  })
  .transform((row) => ({
    legalEntityId: row.legal_entity_id,
    releases: row.releases.map((release) => summaryOf(release)),
    nextBefore: row.next_before,
  }))
  .pipe(releaseListSchema);

const detailRow = summaryRow.extend({
  outcome: z.literal("found"),
  legal_entity_id: z.string(),
  policy_version: z.number(),
  mapping_version: z.number(),
  evidence_sha256: z.string(),
  gifts: z.array(
    z.object({
      posted_gift_id: z.string(),
      contribution_id: z.string().nullable(),
      entry_id: z.string(),
      date: z.string(),
      amount: z.number(),
      returned: z.number(),
    }),
  ),
  refunds: z.array(
    z
      .object({
        refund_id: z.string(),
        event: z.string(),
        posted_gift_id: z.string(),
        contribution_id: z.string().nullable(),
        gift_date: z.string(),
        amount: z.number(),
        entry_id: z.string(),
        gift_entry_id: z.string().nullable(),
        dates: refundDatesRow,
      })
      .transform((row) => ({
        refundId: row.refund_id,
        event: row.event,
        postedGiftId: row.posted_gift_id,
        contributionId: row.contribution_id,
        giftDate: row.gift_date,
        amount: row.amount,
        entryId: row.entry_id,
        giftEntryId: row.gift_entry_id,
        dates: row.dates,
      })),
  ),
  shortfalls: z.array(shortfallRow),
  recorded: z.array(recordedRow),
});

const earlierDetail = z
  .strictObject({
    ...detailRow.omit({
      ...afterGiftReleases,
      refunds: true,
      shortfalls: true,
    }).shape,
  })
  .transform((row) => ({
    ...row,
    holds: "gifts",
    refund_totals: null,
    refunds: [],
    shortfalls: [],
  }));

export const releaseDetailRow = detailRow
  .or(earlierDetail)
  .transform((row) => ({
    ...summaryOf(row),
    legalEntityId: row.legal_entity_id,
    policyVersion: row.policy_version,
    mappingVersion: row.mapping_version,
    evidenceSha256: row.evidence_sha256,
    gifts: row.gifts.map((gift) => ({
      postedGiftId: gift.posted_gift_id,
      contributionId: gift.contribution_id,
      entryId: gift.entry_id,
      date: gift.date,
      amount: gift.amount,
      returned: gift.returned,
    })),
    refunds: row.refunds,
    shortfalls: row.shortfalls,
    recorded: row.recorded,
  }))
  .pipe(releaseDetailSchema);

export const releaseCreatedRow = z
  .object({
    outcome: z.enum(["applied", "exact_replay"]),
    legal_entity_id: z.string(),
    release_id: z.string(),
    sequence: z.number(),
  })
  .transform((row) => ({
    outcome: row.outcome,
    legalEntityId: row.legal_entity_id,
    releaseId: row.release_id,
    sequence: row.sequence,
  }))
  .pipe(releaseCreatedSchema);

export const releaseRefusedRow = z.object({
  outcome: z.literal("invalid"),
  reason: releaseRefusalSchema,
});

export const releaseBlockedRow = z.object({
  outcome: z.literal("blocked"),
  reason: releaseBlockSchema,
});
