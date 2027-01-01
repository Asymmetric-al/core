import { compareText } from "./journal-order";

import type { JournalProvider } from "./journal-entry";

interface WaitFacts {
  readonly repair: "mapping" | "provider" | "source" | "setup";
  readonly words: string;
  readonly wordsInXero?: string;
}

const JOURNAL_WAITS = {
  account_missing: {
    repair: "mapping",
    words: "Choose the account for this.",
  },
  stripe_balance_by_fund: {
    repair: "mapping",
    words:
      "Stripe balance takes one account for all Funds. Choose one, and don’t tie it to a Fund.",
  },
  stripe_balance_not_current_asset: {
    repair: "mapping",
    words: "Stripe balance needs a current asset account. Choose one.",
  },
  stripe_balance_shared: {
    repair: "mapping",
    words:
      "Stripe balance needs an account of its own. This one is also chosen for something else.",
  },
  account_in_other_currency: {
    repair: "mapping",
    words:
      "This account is in another currency. Choose one in the currency of the company’s books.",
  },
  account_ambiguous: {
    repair: "mapping",
    words:
      "Two accounts are chosen for this. Choose one account for all Funds, or one for each Fund.",
  },
  account_not_active: {
    repair: "provider",
    words:
      "This account was made inactive or archived. Make it active again, or choose another one.",
  },
  account_not_allowed: {
    repair: "mapping",
    words:
      "Journals can’t use this account. Choose one that isn’t a bank, receivable, payable, retained earnings or tracking transfers account.",
  },
  account_code_missing: {
    repair: "provider",
    words: "This account has no code. Give it one in Xero.",
  },
  bank_account_missing: {
    repair: "mapping",
    words: "Choose the bank account that these payouts go to.",
  },
  bank_account_ambiguous: {
    repair: "mapping",
    words: "Two bank accounts are chosen for these payouts. Choose one.",
  },
  bank_account_expected: {
    repair: "mapping",
    words: "Payouts go to a bank account. Choose one of that type.",
  },
  fund_missing: {
    repair: "mapping",
    words: "Say how this Fund appears in the accounting system.",
  },
  fund_repeated: {
    repair: "mapping",
    words: "This Fund is in the mapping twice. Keep one.",
  },
  fund_names_equal: {
    repair: "mapping",
    words:
      "Another Fund has the same name here, and the name is all that shows the Fund. Give one of them another name.",
  },
  dimension_missing: {
    repair: "mapping",
    words: "Choose the class or tracking option of this Fund.",
  },
  dimension_ambiguous: {
    repair: "mapping",
    words:
      "This Fund has too many classes or tracking options. QuickBooks takes one class, and Xero takes one option in each of two categories.",
  },
  dimension_not_active: {
    repair: "provider",
    words:
      "The class or tracking option of this Fund was made inactive or archived. Make it active again, or choose another one.",
  },
  foreign_currency: {
    repair: "source",
    words: "This isn’t in the currency of the company’s books.",
  },
  amount_scale_not_supported: {
    repair: "source",
    words: "Asym sends only currencies with two decimals.",
  },
  amount_too_large: {
    repair: "source",
    words: "These amounts are larger than Asym can send exactly.",
  },
  country_unknown: {
    repair: "setup",
    words: "QuickBooks did not say which country this company is in.",
    wordsInXero: "Xero did not say which country this organization is in.",
  },
  country_not_supported: {
    repair: "setup",
    words:
      "Asym can’t send journals to a QuickBooks company outside the United States yet.",
  },
  several_months: {
    repair: "source",
    words: "One release goes into one month.",
  },
  country_not_tried: {
    repair: "setup",
    words:
      "Asym can’t send journals to a Xero organization in Australia yet. Its tax settings must be tried first.",
  },
  several_kinds: {
    repair: "source",
    words:
      "One release is for gifts, for refunds and disputes, for fees, or for one payout.",
  },
  several_payouts: {
    repair: "source",
    words: "Each payout goes in a release of its own.",
  },
  effect_repeated: {
    repair: "source",
    words: "The same record is in this release twice.",
  },
  effect_unbalanced: {
    repair: "source",
    words: "The debits and credits of this record aren’t the same.",
  },
  effect_without_fund: {
    repair: "source",
    words: "A line of this record doesn’t say which Fund it belongs to.",
  },
  tracking_on_one_side: {
    repair: "source",
    words:
      "The debits and credits of this Fund aren’t the same, so its class or tracking would be on one side only.",
  },
  payout_answer_missing: {
    repair: "source",
    words:
      "This payout came back. Say whether its money was ever in the bank account.",
  },
  withdrawal_answer_missing: {
    repair: "source",
    words:
      "Stripe couldn’t take this money. Say whether it ever left the bank account.",
  },
  payout_return_missing: {
    repair: "source",
    words:
      "This payout never reached the bank, but the record of its return is missing.",
  },
  withdrawal_return_missing: {
    repair: "source",
    words:
      "This money never left the bank account, but the record that Stripe couldn’t take it is missing.",
  },
  payout_arrival_missing: {
    repair: "source",
    words:
      "If the bank had this money, its arrival must be in this release, and a return must come out of the bank.",
  },
  withdrawal_arrival_missing: {
    repair: "source",
    words:
      "If this money left the bank account, that must be in this release, and a return must go back into the bank.",
  },
  payout_arrival_entry_missing: {
    repair: "source",
    words:
      "This payout came back from the bank. Say who made the entry of its arrival.",
  },
  withdrawal_arrival_entry_missing: {
    repair: "source",
    words:
      "This money went back to the bank. Say who made the entry for the day it left.",
  },
  payout_arrival_entry_repeated: {
    repair: "source",
    words:
      "The entry of this payout was already made, so its arrival can’t be in this release again.",
  },
  withdrawal_arrival_entry_repeated: {
    repair: "source",
    words:
      "The entry for this money was already made, so the day it left the bank can’t be in this release again.",
  },
  payout_days_out_of_order: {
    repair: "source",
    words:
      "The days of this payout are out of order. It leaves first, then it arrives, then it can come back.",
  },
  before_the_start: {
    repair: "setup",
    words:
      "This day is before the day for which the start amounts were confirmed.",
  },
  payout_without_destination: {
    repair: "source",
    words: "Stripe doesn’t name a bank account for this payout.",
  },
  payout_other_lines: {
    repair: "source",
    words:
      "This payout has lines that are neither the bank nor the Stripe balance.",
  },
  payout_amount_differs: {
    repair: "source",
    words: "The amounts in the records of this payout don’t agree.",
  },
  release_number_too_long: {
    repair: "setup",
    words: "The number of this release is too long for a reference.",
  },
} as const satisfies Record<string, WaitFacts>;

export type JournalWaitReason = keyof typeof JOURNAL_WAITS;

export interface JournalSubject {
  readonly role?: string;
  readonly fundId?: string;
  readonly accountId?: string;
  readonly destinationId?: string;
  readonly factId?: string;
}

export interface JournalWait {
  readonly reason: JournalWaitReason;
  readonly repair: WaitFacts["repair"];
  readonly words: string;
  readonly subject: JournalSubject;
}

export type ReportWait = (
  reason: JournalWaitReason,
  subject?: JournalSubject,
) => void;

const keyOf = ({ reason, subject }: JournalWait) =>
  JSON.stringify([
    reason,
    subject.role,
    subject.fundId,
    subject.accountId,
    subject.destinationId,
    subject.factId,
  ]);

export const collectWaits = (provider: JournalProvider) => {
  const found = new Map<string, JournalWait>();

  const report: ReportWait = (reason, subject = {}) => {
    const { repair, words, wordsInXero }: WaitFacts = JOURNAL_WAITS[reason];

    const wait = {
      reason,
      repair,
      words: provider === "xero" ? (wordsInXero ?? words) : words,
      subject,
    };

    found.set(keyOf(wait), wait);
  };

  return {
    report,
    list: (): JournalWait[] =>
      [...found]
        .sort(([left], [right]) => compareText(left, right))
        .map(([, wait]) => wait),
  };
};
