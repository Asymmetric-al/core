import { BOOKS_HELD } from "@asym/api/admin/accounting/answer";
import { ENTRY_REFUSED } from "@asym/api/admin/accounting/entries-answer";
import { LATE_PAYOUTS } from "@asym/api/admin/accounting/payout-releases-answer";
import type { LatePayout } from "@asym/api/admin/accounting/payout-releases-answer";
import type {
  PayoutPreview,
  PayoutRefusal,
} from "@asym/api/admin/accounting/payouts-by-hand-answer";
import type {
  ByHandCause,
  TakeBackProblem,
} from "@asym/api/admin/accounting/processor-payouts";

import { inDollars } from "./amounts";
import {
  LATE_PAYOUT_WORDS,
  PAYOUT_WAITS,
  payoutName,
  waitInWords,
} from "./payout-release-words";

type Reason = PayoutRefusal["reason"];

export const TAKE_BACK_WORDS: Record<TakeBackProblem, string> = {
  later_step_booked:
    "A later step of this payout, or of a payout that took it back, is in your books. Take that one back first.",
  payout_counted:
    "Another payout in your books already counts on this one, so it can’t be taken back.",
};

const REFUSED = new Map<Reason, string>([
  [
    "core_books_it",
    "Asym can work out this payout by itself now. Release it with the others.",
  ],
  [
    "release_first",
    "Release everything first that this payout still waits for, including any gift, refund, dispute, processing fee or earlier payout step. The list of payouts says where to release each one.",
  ],
  [
    "not_for_a_person",
    "Knowing whose money it is doesn’t help this payout yet. The list of payouts says what it waits for.",
  ],
  [
    "payout_not_by_hand",
    "Asym worked this step out by itself, so it can’t be taken back.",
  ],
  ["later_step_booked", TAKE_BACK_WORDS.later_step_booked],
  ["payout_counted", TAKE_BACK_WORDS.payout_counted],
  ["second_person_needed", ENTRY_REFUSED.second_person_needed],
  ["restore_check_due", BOOKS_HELD.restore_check_due],
  ["restore_check_failed", BOOKS_HELD.restore_check_failed],
  [
    "payout_date_not_usable",
    "The day of this step is still to come. It can go into your books once that day is here.",
  ],
]);

const isLate = (reason: Reason): reason is LatePayout =>
  LATE_PAYOUTS.some((late) => late === reason);

export function payoutRefusalWords(
  { reason, difference, fundId, until }: PayoutRefusal,
  nameOf: (fundId: string | null) => string | undefined,
  dayName: (day: string) => string,
  takingBack = false,
) {
  if (reason === "shares_differ") {
    return `The parts don’t add up to the payout. The difference is ${inDollars(difference ?? 0)}.`;
  }

  if (reason === "fund_unknown") {
    return `${nameOf(fundId) ?? "One of the funds"}: ${ENTRY_REFUSED.fund_unknown}`;
  }

  if (takingBack && reason === "bank_account_retired") {
    return "The bank account on this entry is retired, so Asym can’t take this step back. Contact support.";
  }

  const said = REFUSED.get(reason);

  if (said !== undefined) {
    return said;
  }

  const waits = isLate(reason)
    ? LATE_PAYOUT_WORDS[reason]
    : waitInWords({ reason, byBalance: null, reconciledUntil: until }, dayName);

  return waits
    ? `${waits.title}. ${waits.who}`
    : "Asym can’t post this payout now.";
}

export const settledBecause = (because: ByHandCause) =>
  `Someone on your team said whose money this is, because Asym couldn’t work it out by itself. What it waited for then: “${PAYOUT_WAITS[because].title}”.`;

export const previewName = ({
  event,
  undoes,
  amount,
}: Pick<PayoutPreview["payout"], "event" | "undoes" | "amount">) =>
  undoes === null
    ? payoutName({ event, amount })
    : `Taken back: ${payoutName({ event: undoes, amount })}`;
