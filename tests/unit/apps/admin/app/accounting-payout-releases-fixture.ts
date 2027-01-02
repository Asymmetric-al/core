import { ENTITY } from "./accounting-chart-fixture";
import type {
  PayoutDestination,
  PayoutDestinations,
} from "../../../../../packages/api/src/admin/accounting/payout-destinations-answer";
import type {
  PayoutDecision,
  PayoutReview,
  ReviewedPayout,
} from "../../../../../packages/api/src/admin/accounting/payout-releases-answer";
import type { ReleasedPayout } from "../../../../../packages/api/src/admin/accounting/processor-payouts";
import type {
  RecordedLine,
  ReleaseDetail,
  ReleaseSummary,
} from "../../../../../packages/api/src/admin/accounting/releases-answer";

export const ROUTE = "/api/admin/accounting/releases";

export const DESTINATIONS = "/api/admin/accounting/payout-destinations";

export const TITLE = "Payouts to your bank";

export const SHA = "a".repeat(64);

export const OTHER_SHA = "b".repeat(64);

export const CHECKED = "What did you check?";

export const NEXT = "Next: how it will be recorded";

export const START = "Release and post these payouts";

export const WHERE = "Where do these payouts go in your books?";

export const FIRST_OPEN = "The first day of the first open month, March 2026";

export const CODES = /[a-z]_[a-z]|undefined|null/u;

export const idOf = (place: number) =>
  `11111111-1111-4111-8111-${String(place).padStart(12, "0")}`;

export const CHECKING = {
  label: "Checking",
  last4: "4242",
  number: "1010",
  name: "Checking",
};

export const SHARES: ReviewedPayout["shares"] = [
  { fundId: "fund-general", fundName: "General", amount: -798 },
  { fundId: "fund-water", fundName: "Clean water", amount: 8500 },
  { fundId: "fund-meals", fundName: "School meals", amount: 4000 },
  { fundId: "fund-maria", fundName: null, amount: 5000 },
];

export const left = (
  place: number,
  amount: number,
  extra: Partial<ReviewedPayout> = {},
): ReviewedPayout => ({
  factId: idOf(place),
  payoutId: `po_${place}`,
  event: "payout_left",
  amount,
  fromTheOpening: null,
  byHand: null,
  byBalance: null,
  reversesPayoutId: null,
  failureCode: null,
  state: "in",
  reason: null,
  waits: [],
  shares: SHARES,
  bank: null,
  reconciledUntil: null,
  happenedOn: "2026-02-14",
  recordedOn: "2026-02-15",
  accountingDate: "2026-02-14",
  ...extra,
});

export const arrived = (
  place: number,
  amount: number,
  extra: Partial<ReviewedPayout> = {},
) =>
  left(place, amount, {
    event: "payout_arrived",
    bank: CHECKING,
    happenedOn: "2026-02-16",
    accountingDate: "2026-02-16",
    ...extra,
  });

export const waiting = (
  place: number,
  reason: ReviewedPayout["reason"],
  extra: Partial<ReviewedPayout> = {},
) =>
  left(place, 1000 + place, {
    state: "waits",
    reason,
    shares: [],
    accountingDate: null,
    ...extra,
  });

const READY: PayoutDecision = {
  state: "ready",
  reason: null,
  treatment: "own_date",
  treatments: ["own_date"],
  firstOpenMonth: null,
};

const ACCOUNTS = {
  processor_clearing: { accountId: "one", number: "1100", name: "Clearing" },
  payout_in_transit: { accountId: "two", number: "1150", name: "On its way" },
  bank: { accountId: "three", number: "1010", name: "Checking" },
};

const line = (
  side: "debit" | "credit",
  accountRole: keyof typeof ACCOUNTS,
  amount: number,
  extra: Partial<RecordedLine> = {},
): RecordedLine => ({
  side,
  accountRole,
  account: ACCOUNTS[accountRole],
  fundId: "fund-water",
  fundName: "Clean water",
  donorRestriction: null,
  purpose: null,
  amount,
  gifts: [],
  ...extra,
});

const RECORDED = [
  line("debit", "payout_in_transit", 8500),
  line("credit", "processor_clearing", 8500),
  line("debit", "bank", 8500),
  line("credit", "payout_in_transit", 8500),
];

export const REVIEW: PayoutReview = {
  legalEntityId: ENTITY,
  openingDate: "2026-01-01",
  inTheOpening: 0,
  inOtherCurrency: 0,
  evidence: { accounts: 1, knownUntil: "2026-03-02T10:00:00Z" },
  limit: 100,
  stoppedBy: null,
  nextAfter: null,
  mayRelease: true,
  mayChoose: true,
  months: [{ monthStart: "2026-02-01", state: "open", payouts: 2 }],
  monthStart: "2026-02-01",
  periodStart: "2026-02-01",
  periodState: "open",
  decision: READY,
  policyVersion: 6,
  correctionVersion: null,
  blocks: [],
  payouts: [left(1, 16_702), arrived(2, 16_702, { payoutId: "po_1" })],
  recorded: RECORDED,
  reviewSha256: SHA,
};

export const NOTHING_IN: Partial<PayoutReview> = {
  recorded: [],
  reviewSha256: null,
};

export const NOTHING_LEFT: Partial<PayoutReview> = {
  ...NOTHING_IN,
  months: [],
  monthStart: null,
  periodStart: null,
  periodState: null,
  decision: null,
  payouts: [],
};

const NONE_MOVED = { payouts: 0, amount: 0 };

export const MADE: ReleaseSummary = {
  id: "release-four",
  sequence: 4,
  holds: "payouts",
  refundTotals: null,
  costTotals: null,
  payoutTotals: {
    left: { payouts: 1, amount: 16_702 },
    arrived: { payouts: 1, amount: 16_702 },
    returned: NONE_MOVED,
    takenBack: NONE_MOVED,
  },
  periodStart: "2026-02-01",
  currency: "usd",
  giftCount: 2,
  amount: 35_000,
  reason: "All checked.",
  releasedAt: "2026-03-03T10:00:00Z",
  releasedByName: "Ada Finance",
  reviewSha256: SHA,
};

const releasedStep = (
  place: number,
  event: ReleasedPayout["event"],
  happenedOn: string,
  accountingDate = happenedOn,
): ReleasedPayout => ({
  factId: idOf(place),
  payoutId: "po_1",
  event,
  byHand: false,
  amount: 16_702,
  entryId: `entry-${place}`,
  dates: {
    happenedOn,
    recordedOn: "2026-02-17",
    accountingDate,
    treatment: "own_date",
  },
});

export const DETAIL: ReleaseDetail = {
  ...MADE,
  legalEntityId: ENTITY,
  policyVersion: 6,
  mappingVersion: null,
  evidenceSha256: OTHER_SHA,
  gifts: [],
  refunds: [],
  costs: [],
  money: [],
  payouts: [
    releasedStep(1, "payout_left", "2026-01-31", "2026-02-01"),
    releasedStep(2, "payout_arrived", "2026-02-02"),
  ],
  shortfalls: [],
  recorded: RECORDED.map((one) => ({ ...one, gifts: [idOf(1), idOf(2)] })),
};

export const CHOOSING: Partial<PayoutReview> = {
  ...NOTHING_IN,
  months: [{ monthStart: "2026-02-01", state: "hard_closed", payouts: 1 }],
  periodStart: null,
  periodState: null,
  decision: {
    state: "choose",
    reason: "several_ways",
    treatment: null,
    treatments: ["first_open_month", "reopen_own_month"],
    firstOpenMonth: "2026-03-01",
  },
  payouts: [
    left(1, 16_702, {
      state: "choose",
      reason: "several_ways",
      accountingDate: null,
    }),
  ],
};

export const CHOSEN: Partial<PayoutReview> = {
  ...CHOOSING,
  periodStart: "2026-03-01",
  periodState: "open",
  correctionVersion: 2,
  decision: {
    state: "ready",
    reason: null,
    treatment: "first_open_month",
    treatments: ["first_open_month", "reopen_own_month"],
    firstOpenMonth: "2026-03-01",
  },
  payouts: [left(1, 16_702, { accountingDate: "2026-03-01" })],
  recorded: RECORDED.slice(0, 2),
  reviewSha256: SHA,
};

export const destination = (
  extra: Partial<PayoutDestination> = {},
): PayoutDestination => ({
  settlementAccountId: "settlement-one",
  destinationId: "ba_checking",
  livemode: true,
  payouts: 3,
  lastPayout: {
    payoutId: "po_1",
    amount: 16_702,
    currency: "usd",
    arrivalDate: "2026-02-16",
  },
  revision: 0,
  bankAccountId: null,
  problem: "destination_not_linked",
  ...extra,
});

export const bankAccount = (
  bankAccountId: string,
  label: string,
  currency = "usd",
): PayoutDestinations["bankAccounts"][number] => ({
  bankAccountId,
  label,
  last4: null,
  currency,
  account: { number: "1010", name: label, retired: false },
});

export const FOUND: PayoutDestinations = {
  legalEntityId: ENTITY,
  mayChange: true,
  destinations: [destination()],
  bankAccounts: [
    bankAccount("bank-one", "Checking"),
    bankAccount("bank-two", "Savings"),
    bankAccount("bank-euro", "Euro account", "eur"),
  ],
};

export const LINKED = destination({
  bankAccountId: "bank-one",
  revision: 1,
  problem: null,
});
