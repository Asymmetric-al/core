import type {
  Payout,
  PayoutBankLine,
  PayoutComposition,
  PayoutDetail,
  PayoutTransaction,
  Payouts,
} from "../../../../../packages/api/src/admin/accounting/payouts-answer";
import { ENTITY } from "./accounting-chart-fixture";

export const WATER = "aaaaaaaa-0000-4000-8000-000000000001";

export const MEALS = "aaaaaaaa-0000-4000-8000-000000000002";

export const TEACHERS = "aaaaaaaa-0000-4000-8000-000000000003";

export const CONTRIBUTION = "88888888-8888-4888-8888-888888888888";

export const FIRST: Payout = {
  payoutId: "po_first",
  amountMinor: 16_702,
  currency: "usd",
  status: "paid",
  failureCode: null,
  isReversal: false,
  wasReversed: false,
  livemode: false,
  createdAt: "2026-03-10T10:00:00+00:00",
  arrivalDate: "2026-03-12",
  state: "exact",
  problems: [],
  differenceMinor: 0,
  transactionCount: 4,
  readAt: "2026-03-13T10:00:00+00:00",
  unreadSince: null,
  bankDifferenceMinor: 0,
};

export const SECOND: Payout = {
  ...FIRST,
  payoutId: "po_second",
  amountMinor: 6592,
  createdAt: "2026-03-17T10:00:00+00:00",
  arrivalDate: "2026-03-19",
  readAt: "2026-03-20T10:00:00+00:00",
  bankDifferenceMinor: 1,
};

const transaction = (
  transactionId: string,
  given: Partial<PayoutTransaction>,
): PayoutTransaction => ({
  transactionId,
  createdAt: "2026-03-16T10:00:00+00:00",
  class: "charge",
  type: "charge",
  reportingCategory: "charge",
  currency: "usd",
  amountMinor: 0,
  feeMinor: 0,
  contributionId: CONTRIBUTION,
  reason: null,
  parts: [],
  ...given,
});

export const TRANSACTIONS = [
  transaction("txn_gift3", {
    amountMinor: 4000,
    feeMinor: 146,
    parts: [{ fundId: MEALS, name: "School meals", amountMinor: 4000 }],
  }),
  transaction("txn_gift5", {
    amountMinor: 8000,
    feeMinor: 262,
    parts: [
      { fundId: TEACHERS, name: "Teacher training", amountMinor: 5501 },
      { fundId: WATER, name: "Clean water", amountMinor: 2499 },
    ],
  }),
  transaction("txn_refund", {
    class: "refund",
    type: "refund",
    reportingCategory: "refund",
    amountMinor: -1000,
    parts: [
      { fundId: WATER, name: "Clean water", amountMinor: -600 },
      { fundId: MEALS, name: "School meals", amountMinor: -400 },
    ],
  }),
  transaction("txn_dispute", {
    class: "dispute",
    type: "adjustment",
    reportingCategory: "dispute",
    amountMinor: -2500,
    feeMinor: 1500,
    parts: [{ fundId: WATER, name: "Clean water", amountMinor: -2500 }],
  }),
];

export const COMPOSITION: PayoutComposition = {
  funds: [
    {
      fundId: WATER,
      name: "Clean water",
      giftsMinor: 2499,
      refundsMinor: -600,
      disputesMinor: -2500,
      totalMinor: -601,
    },
    {
      fundId: MEALS,
      name: "School meals",
      giftsMinor: 4000,
      refundsMinor: -400,
      disputesMinor: 0,
      totalMinor: 3600,
    },
    {
      fundId: TEACHERS,
      name: "Teacher training",
      giftsMinor: 5501,
      refundsMinor: 0,
      disputesMinor: 0,
      totalMinor: 5501,
    },
  ],
  unattributed: [],
  transactionFeesMinor: 1908,
  ownFeesMinor: 0,
  other: [],
  otherCurrencyCount: 0,
  transactions: TRANSACTIONS,
  nextAfter: null,
};

export const BANK_LINE: PayoutBankLine = {
  observationId: "bbbbbbbb-0000-4000-8000-000000000001",
  bankAccount: "Checking",
  bankDate: "2026-03-20",
  description: "TRANSFER 4411",
  amountMinor: 6593,
  differenceMinor: 1,
};

export const DETAIL: PayoutDetail = {
  legalEntityId: ENTITY,
  payout: SECOND,
  composition: COMPOSITION,
  bankAccountCount: 1,
  bankLines: [BANK_LINE],
};

export const PAYOUTS: Payouts = {
  legalEntityId: ENTITY,
  readings: [
    {
      livemode: false,
      lastCompleteAt: "2026-03-20T10:00:00+00:00",
      completeUntil: "2026-03-20T09:55:00+00:00",
      failure: null,
    },
  ],
  payouts: [SECOND, FIRST],
  hasMore: false,
};
