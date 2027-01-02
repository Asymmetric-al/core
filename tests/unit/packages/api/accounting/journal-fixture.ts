import {
  quickBooksMappingSchema,
  xeroMappingSchema,
} from "../../../../../packages/api/src/admin/accounting/journal-input";

import type {
  CompiledJournal,
  JournalOutcome,
} from "../../../../../packages/api/src/admin/accounting/journal-entry";
import type {
  JournalEffect,
  JournalRelease,
  JournalRole,
  JournalSourceLine,
  PayoutEffect,
  ProviderAccount,
  QuickBooksMapping,
  XeroMapping,
} from "../../../../../packages/api/src/admin/accounting/journal-input";

export const WATER = "aaaaaaaa-0000-4000-8000-000000000001";
export const GENERAL = "aaaaaaaa-0000-4000-8000-000000000002";
export const ENTITY = "11111111-1111-4111-8111-111111111111";
export const CHECKING = "ba_checking";

const WITH = "with_donor_restrictions";
const WITHOUT = "without_donor_restrictions";

type Restriction = JournalSourceLine["donorRestriction"];

const line =
  (side: "debit" | "credit") =>
  (
    accountRole: JournalRole,
    fundId: string | null,
    amount: number,
    donorRestriction: Restriction = null,
  ): JournalSourceLine => ({
    side,
    accountRole,
    fundId,
    amount,
    donorRestriction,
  });

export const debit = line("debit");

export const credit = line("credit");

export const effect = (
  event: Exclude<JournalEffect, PayoutEffect>["event"],
  factId: string,
  accountingDate: string,
  lines: JournalSourceLine[],
): JournalEffect => ({
  event,
  factId,
  accountingDate,
  currency: "usd",
  amountScale: 2,
  lines,
});

export const payout = (
  event: PayoutEffect["event"],
  payoutId: string,
  accountingDate: string,
  payoutAmount: number,
  lines: JournalSourceLine[],
): PayoutEffect => ({
  event,
  payoutId,
  factId: `${payoutId}:${event}`,
  destinationId: CHECKING,
  payoutAmount,
  accountingDate,
  currency: "usd",
  amountScale: 2,
  lines,
});

export const release = (
  effects: JournalEffect[],
  sequence = 12,
  stated: Pick<JournalRelease, "arrivalEntry" | "onBankStatement"> = {},
): JournalRelease => ({
  legalEntityId: ENTITY,
  sequence,
  link: "https://admin.example.test/accounting/releases/12",
  effects,
  ...stated,
});

const account = (
  id: string,
  type: string,
  more: Partial<ProviderAccount> = {},
): ProviderAccount => ({
  id,
  code: null,
  type,
  systemAccount: null,
  currency: "USD",
  active: true,
  ...more,
});

const forAll = (role: JournalRole, chosen: ProviderAccount) => ({
  role,
  fundId: null,
  account: chosen,
});

export const classOf = (id: string) => ({
  categoryId: null,
  categoryName: null,
  id,
  name: null,
  active: true,
});

export const TRACKED = "dddddddd-0000-4000-8000-000000000001";

export const optionOf = (number: string, name: string) => ({
  categoryId: TRACKED,
  categoryName: "Fund",
  id: `eeeeeeee-0000-4000-8000-000000000${number}`,
  name,
  active: true,
});

export const quickBooks = (
  changes: Partial<QuickBooksMapping> = {},
): QuickBooksMapping =>
  quickBooksMappingSchema.parse({
    currency: "USD",
    country: "US",
    multicurrency: false,
    fundsAre: "dimensions",
    accounts: [
      forAll("processor_clearing", account("90", "Other Current Asset")),
      forAll("contribution_income", account("40", "Income")),
      forAll("refund", account("41", "Income")),
      forAll("dispute", account("42", "Income")),
      forAll("processor_fee", account("60", "Expense")),
      forAll("dispute_fee", account("61", "Expense")),
    ],
    banks: [{ destinationId: CHECKING, account: account("10", "Bank") }],
    funds: [
      {
        fundId: WATER,
        label: "Clean Water",
        dimensions: [classOf("501")],
      },
      {
        fundId: GENERAL,
        label: "General",
        dimensions: [classOf("502")],
      },
    ],
    ...changes,
  });

const xeroAccount = (code: string, type: string) =>
  account(`cccccccc-0000-4000-8000-000000000${code}`, type, {
    code,
    currency: null,
  });

export const xero = (changes: Partial<XeroMapping> = {}): XeroMapping =>
  xeroMappingSchema.parse({
    currency: "USD",
    country: "US",
    fundsAre: "dimensions",
    accounts: [
      forAll("processor_clearing", xeroAccount("900", "CURRENT")),
      forAll("contribution_income", xeroAccount("400", "REVENUE")),
      forAll("refund", xeroAccount("410", "REVENUE")),
      forAll("dispute", xeroAccount("420", "REVENUE")),
      forAll("processor_fee", xeroAccount("600", "EXPENSE")),
      forAll("dispute_fee", xeroAccount("610", "EXPENSE")),
    ],
    funds: [
      {
        fundId: WATER,
        label: "Clean Water",
        dimensions: [optionOf("501", "Clean Water")],
      },
      {
        fundId: GENERAL,
        label: "General",
        dimensions: [optionOf("502", "General")],
      },
    ],
    trackingTransfersAccountId: "cccccccc-0000-4000-8000-000000000999",
    ...changes,
  });

export const gifts: JournalEffect[] = [
  effect("gift_posted", "gift-1", "2027-12-03", [
    debit("processor_clearing", WATER, 10_050),
    credit("contribution_income", WATER, 10_050, WITH),
  ]),
  effect("gift_posted", "gift-2", "2027-12-15", [
    debit("processor_clearing", null, 25_025),
    credit("contribution_income", WATER, 15_020, WITH),
    credit("contribution_income", GENERAL, 10_005, WITHOUT),
  ]),
  effect("gift_posted", "gift-3", "2027-12-31", [
    debit("processor_clearing", GENERAL, 7745),
    credit("contribution_income", GENERAL, 7510, WITHOUT),
    credit("contribution_income", GENERAL, 235, WITHOUT),
  ]),
];

export const refunds: JournalEffect[] = [
  effect("dispute_opened", "dispute-1:1", "2027-12-10", [
    debit("processor_dispute_receivable", WATER, 10_050),
    credit("processor_clearing", WATER, 10_050),
  ]),
  effect("refund", "refund-1", "2027-12-20", [
    debit("refund", WATER, 5025, WITH),
    credit("processor_clearing", WATER, 5025),
  ]),
  effect("dispute_lost", "dispute-1:2", "2027-12-28", [
    debit("dispute", WATER, 10_050, WITH),
    credit("processor_dispute_receivable", WATER, 10_050),
  ]),
];

export const fees: JournalEffect[] = [
  effect("processor_cost", "cost-1", "2027-12-15", [
    debit("processor_fee", GENERAL, 321, WITHOUT),
    credit("processor_clearing", GENERAL, 321),
  ]),
  effect("processor_cost", "cost-2", "2027-12-10", [
    debit("dispute_fee", GENERAL, 1500, WITHOUT),
    credit("processor_clearing", GENERAL, 1500),
  ]),
];

export const instantPayout: JournalEffect[] = [
  payout("payout_left", "po-instant", "2027-12-16", 6000, [
    debit("payout_in_transit", GENERAL, 6000),
    credit("processor_clearing", GENERAL, 6000),
  ]),
  payout("payout_arrived", "po-instant", "2027-12-16", 6000, [
    debit("bank", GENERAL, 6000),
    credit("payout_in_transit", GENERAL, 6000),
  ]),
];

export const failedPayout: JournalEffect[] = [
  payout("payout_left", "po-failed", "2027-12-17", 2005, [
    debit("payout_in_transit", GENERAL, 2005),
    credit("processor_clearing", GENERAL, 2005),
  ]),
  payout("payout_arrived", "po-failed", "2027-12-18", 2005, [
    debit("bank", GENERAL, 2005),
    credit("payout_in_transit", GENERAL, 2005),
  ]),
];

export const failedPayoutBack: JournalEffect[] = [
  payout("payout_returned", "po-failed", "2027-12-21", 2005, [
    debit("processor_clearing", GENERAL, 2005),
    credit("bank", GENERAL, 2005),
  ]),
];

export const payoutOverMonthEnd: JournalEffect[] = [
  payout("payout_left", "po-month-end", "2027-12-30", 10_789, [
    debit("payout_in_transit", WATER, 9000),
    debit("payout_in_transit", GENERAL, 1789),
    credit("processor_clearing", WATER, 9000),
    credit("processor_clearing", GENERAL, 1789),
  ]),
  payout("payout_arrived", "po-month-end", "2028-01-03", 10_789, [
    debit("bank", WATER, 9000),
    debit("bank", GENERAL, 1789),
    credit("payout_in_transit", WATER, 9000),
    credit("payout_in_transit", GENERAL, 1789),
  ]),
];

export const monthOfReleases = [
  release(fees, 11),
  release(gifts, 12),
  release(refunds, 13),
  release(instantPayout, 14),
  release(failedPayout, 15),
  release(failedPayoutBack, 16, {
    arrivalEntry: "sent_by_core",
    onBankStatement: "yes",
  }),
  release(payoutOverMonthEnd, 17),
];

export const left = (amount = 1050, date = "2027-12-30", id = "po-1") =>
  payout("payout_left", id, date, amount, [
    debit("payout_in_transit", GENERAL, amount),
    credit("processor_clearing", GENERAL, amount),
  ]);

export const neverArrived = (amount = 1050, date = "2028-01-04", id = "po-1") =>
  payout("payout_returned", id, date, amount, [
    debit("processor_clearing", GENERAL, amount),
    credit("payout_in_transit", GENERAL, amount),
  ]);

export const takenFromBank = (one: PayoutEffect): PayoutEffect => ({
  ...one,
  payoutAmount: -one.payoutAmount,
  lines: one.lines.map((kept) => ({
    ...kept,
    side: kept.side === "debit" ? "credit" : "debit",
  })),
});

export const NOTHING_AT_START = {
  day: "2027-10-31",
  atStripe: 0,
  onItsWay: 0,
  inDisputes: 0,
};

export const arrived = (amount = 1050, date = "2027-12-31", id = "po-1") =>
  payout("payout_arrived", id, date, amount, [
    debit("bank", GENERAL, amount),
    credit("payout_in_transit", GENERAL, amount),
  ]);

export const cameBack = (amount = 1050, date = "2028-01-04", id = "po-1") =>
  payout("payout_returned", id, date, amount, [
    debit("processor_clearing", GENERAL, amount),
    credit("bank", GENERAL, amount),
  ]);

export const gift = (
  factId: string,
  date: string,
  fundId = WATER,
  amount = 1050,
) =>
  effect("gift_posted", factId, date, [
    debit("processor_clearing", fundId, amount),
    credit("contribution_income", fundId, amount, WITH),
  ]);

export const compiled = (outcome: JournalOutcome) => {
  if (outcome.outcome !== "compiled") {
    throw new Error(JSON.stringify(outcome.waits));
  }

  return outcome;
};

export const only = (outcome: JournalOutcome): CompiledJournal => {
  const [journal, ...more] = compiled(outcome).journals;

  if (journal === undefined || more.length > 0) {
    throw new Error(`expected one journal and found ${more.length + 1}`);
  }

  return journal;
};

export const reasons = (outcome: JournalOutcome): string[] =>
  outcome.outcome === "waits" ? outcome.waits.map(({ reason }) => reason) : [];
