import { z } from "zod";

import {
  releaseBlockSchema,
  releaseCreatedSchema,
  releaseDetailSchema,
  releaseListSchema,
  releaseRefusalSchema,
  releaseReviewSchema,
} from "./releases-answer";

export const bookedEntryRow = z
  .object({
    entry_id: z.string().nullish(),
    entry_date: z.string().nullish(),
  })
  .nullish()
  .transform((row) =>
    row?.entry_id && row.entry_date
      ? { entryId: row.entry_id, entryDate: row.entry_date }
      : null,
  );

const tallyRow = z.object({ gifts: z.number(), amount: z.number() });

const lineRow = z.object({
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
});

const lineOf = ({ account, ...row }: z.infer<typeof lineRow>) => ({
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
});

export const recordedRow = lineRow
  .extend({ gifts: z.array(z.string()) })
  .transform(({ gifts, ...line }) => ({ ...lineOf(line), gifts }));

export const evidenceLineRow = lineRow
  .extend({ gifts: z.array(z.string()).default([]) })
  .transform(({ gifts, ...line }) => ({ ...lineOf(line), gifts }));

export const heldRow = z
  .object({
    cause: z.string(),
    reason: z.string(),
    role: z.string().nullish(),
  })
  .transform(({ cause, reason, role: accountRole }) => ({
    cause,
    reason,
    accountRole: accountRole ?? null,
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
    blocks: z.array(heldRow),
    gifts: z.array(
      z.object({
        posted_gift_id: z.string(),
        contribution_id: z.string().nullable(),
        state: z.string(),
        reason: z.string().nullable(),
        by_hand: bookedEntryRow.optional(),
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
    blocks: row.blocks,
    gifts: row.gifts.map((gift) => ({
      postedGiftId: gift.posted_gift_id,
      contributionId: gift.contribution_id,
      state: gift.state,
      reason: gift.reason,
      ...(gift.by_hand !== undefined && { inTheWay: gift.by_hand }),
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

export const disputeStepRow = z
  .object({
    id: z.string(),
    step: z.number(),
    disputed: z.number(),
    above_the_gift: z.number(),
    moves: z
      .array(
        z.object({
          from_fund_id: z.string(),
          from_fund_name: z.string().nullable(),
          fund_id: z.string(),
          fund_name: z.string().nullable(),
          amount: z.number(),
        }),
      )
      .optional(),
    comes_back: z
      .object({ money_id: z.string(), amount: z.number() })
      .transform((row) => ({ moneyId: row.money_id, amount: row.amount }))
      .optional(),
  })
  .transform(
    ({
      above_the_gift: aboveTheGift,
      comes_back: comesBack,
      moves,
      ...step
    }) => {
      const shown = {
        ...step,
        aboveTheGift,
        ...(comesBack && { comesBack }),
      };

      return moves === undefined
        ? shown
        : {
            ...shown,
            moves: moves.map((move) => ({
              fromFundId: move.from_fund_id,
              fromFundName: move.from_fund_name,
              fundId: move.fund_id,
              fundName: move.fund_name,
              amount: move.amount,
            })),
          };
    },
  );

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

const costTallyRow = z.object({ costs: z.number(), amount: z.number() });

const payoutTallyRow = z.object({ payouts: z.number(), amount: z.number() });

const NONE_MOVED = { payouts: 0, amount: 0 };

const summaryRow = z.object({
  id: z.string(),
  sequence: z.number(),
  holds: z.string(),
  period_start: z.string(),
  currency: z.string(),
  gift_count: z.number(),
  amount: z.number(),
  refund_totals: z
    .object({
      refunded: refundTallyRow,
      returned: refundTallyRow,
      disputes: z
        .array(
          z.object({
            event: z.string(),
            steps: z.number(),
            amount: z.number(),
          }),
        )
        .default([]),
    })
    .nullable(),
  cost_totals: z
    .object({ charged: costTallyRow, returned: costTallyRow })
    .nullish(),
  payout_totals: z
    .object({
      left: payoutTallyRow,
      arrived: payoutTallyRow,
      returned: payoutTallyRow,
      taken_back: payoutTallyRow.default(NONE_MOVED),
    })
    .transform(({ taken_back: takenBack, ...totals }) => ({
      ...totals,
      takenBack,
    }))
    .nullish(),
  reason: z.string(),
  released_at: z.string(),
  released_by_name: z.string().nullable(),
  review_sha256: z.string(),
});

const afterGiftReleases = {
  holds: true,
  refund_totals: true,
  cost_totals: true,
  payout_totals: true,
} as const;

const earlierSummary = z
  .strictObject(summaryRow.omit(afterGiftReleases).shape)
  .transform((row) => ({
    ...row,
    holds: "gifts",
    refund_totals: null,
    cost_totals: null,
    payout_totals: null,
  }));

const summaryOf = (row: z.infer<typeof summaryRow>) => ({
  id: row.id,
  sequence: row.sequence,
  holds: row.holds,
  periodStart: row.period_start,
  currency: row.currency,
  giftCount: row.gift_count,
  amount: row.amount,
  refundTotals: row.refund_totals,
  costTotals: row.cost_totals ?? null,
  payoutTotals: row.payout_totals ?? null,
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

const releasedCostRow = z
  .object({
    cost_id: z.string(),
    component_id: z.string(),
    event: z.string(),
    class: z.string().nullable(),
    role: z.string(),
    amount: z.number(),
    entry_id: z.string(),
    dates: refundDatesRow,
  })
  .transform((row) => ({
    costId: row.cost_id,
    componentId: row.component_id,
    event: row.event,
    class: row.class,
    accountRole: row.role,
    amount: row.amount,
    entryId: row.entry_id,
    dates: row.dates,
  }));

const releasedPayoutRow = z
  .object({
    fact_id: z.string(),
    payout_id: z.string(),
    event: z.string(),
    amount: z.number(),
    by_hand: z.boolean(),
    entry_id: z.string(),
    dates: refundDatesRow,
  })
  .transform((row) => ({
    factId: row.fact_id,
    payoutId: row.payout_id,
    event: row.event,
    amount: row.amount,
    byHand: row.by_hand,
    entryId: row.entry_id,
    dates: row.dates,
  }));

const releasedMoneyRow = z
  .object({
    money_id: z.string(),
    event: z.string(),
    kind: z.string(),
    class: z.string().nullable(),
    amount: z.number(),
    entry_id: z.string(),
    settled_entry_id: z.string().nullable(),
    dates: refundDatesRow,
  })
  .transform((row) => ({
    moneyId: row.money_id,
    event: row.event,
    kind: row.kind,
    class: row.class,
    amount: row.amount,
    entryId: row.entry_id,
    settledEntryId: row.settled_entry_id,
    dates: row.dates,
  }));

const detailRow = summaryRow.extend({
  outcome: z.literal("found"),
  legal_entity_id: z.string(),
  policy_version: z.number(),
  mapping_version: z.number().nullable(),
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
        dispute: disputeStepRow.nullish(),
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
        dispute: row.dispute ?? null,
      })),
  ),
  costs: z.array(releasedCostRow).default([]),
  payouts: z.array(releasedPayoutRow).default([]),
  money: z.array(releasedMoneyRow).optional(),
  shortfalls: z.array(shortfallRow),
  recorded: z.array(recordedRow),
});

const earlierDetail = z
  .strictObject({
    ...detailRow.omit({
      ...afterGiftReleases,
      refunds: true,
      costs: true,
      payouts: true,
      money: true,
      shortfalls: true,
    }).shape,
    mapping_version: z.number().int().positive(),
  })
  .transform((row) => ({
    ...row,
    holds: "gifts",
    refund_totals: null,
    costs: [],
    payouts: [],
    cost_totals: null,
    payout_totals: null,
    refunds: [],
    money: [],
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
    costs: row.costs,
    payouts: row.payouts,
    ...(row.money !== undefined && { money: row.money }),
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
