import {
  KIND_WORDS,
  inOrder,
  monthOf,
  trueDaysOf,
  wordsOf,
} from "./journal-draft";
import { monthWords } from "./journal-reference";
import { STRIPE_BALANCE, isInsideStripeBalance, netOf } from "./journal-shares";

import type { OpenBooks } from "./journal-books";
import type { ProviderRules, WrittenJournal } from "./journal-draft";
import type { PayoutEffect } from "./journal-input";
import type { ReportWait } from "./journal-waits";

const CAME_BACK = "Payout that came back";

export const bankMovement = (
  { event, factId, lines, payoutAmount }: PayoutEffect,
  report: ReportWait,
): number => {
  const atBank = netOf(
    lines.filter(({ accountRole }) => accountRole === "bank"),
  );

  const atStripe = netOf(lines.filter((line) => isInsideStripeBalance(line)));

  const expected = {
    payout_left: [0],
    payout_arrived: [payoutAmount],
    payout_returned: [0, -payoutAmount],
  }[event];

  if (
    lines.some(
      (line) => line.accountRole !== "bank" && !isInsideStripeBalance(line),
    )
  ) {
    report("payout_other_lines", { factId });
  } else if (netOf(lines) !== 0) {
    report("effect_unbalanced", { factId });
  } else if (atBank + atStripe !== 0 || !expected.includes(atBank)) {
    report("payout_amount_differs", { factId });
  }

  return atBank;
};

export interface BankMove {
  readonly effect: PayoutEffect;
  readonly cents: number;
}

export const payoutJournal = (
  { effect, cents }: BankMove,
  number: number,
  { accountOf }: OpenBooks,
  bankFor: NonNullable<ProviderRules["bankFor"]>,
  report: ReportWait,
): WrittenJournal[] => {
  const bank = bankFor(effect, report);
  const balance = accountOf(STRIPE_BALANCE, null);
  const month = monthOf(effect.accountingDate);
  const cameBack = effect.event === "payout_returned";

  if (bank === null || balance === null) {
    return [];
  }

  const common = { fundId: null, dimensions: [], cents: Math.abs(cents) };

  return [
    {
      kind: "payouts",
      month,
      number,
      part: 1,
      parts: 1,
      title: `${cameBack ? CAME_BACK : KIND_WORDS.payouts}, ${monthWords(month)}`,
      date: effect.accountingDate,
      trueDays: trueDaysOf([effect]),
      lines: inOrder([
        {
          ...common,
          side: cents > 0 ? "debit" : "credit",
          role: "bank",
          account: bank,
          description: cameBack ? CAME_BACK : wordsOf("bank"),
        },
        {
          ...common,
          side: cents > 0 ? "credit" : "debit",
          role: STRIPE_BALANCE,
          account: balance,
          description: wordsOf(STRIPE_BALANCE),
        },
      ]),
      sources: [effect.factId],
    },
  ];
};
