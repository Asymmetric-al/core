import {
  KIND_WORDS,
  inOrder,
  monthOf,
  movedDaysOf,
  wordsOf,
} from "./journal-draft";
import { STRIPE_BALANCE } from "./journal-input";
import { monthWords } from "./journal-reference";
import { isInsideStripeBalance, netOf } from "./journal-shares";

import type { OpenBooks } from "./journal-books";
import type { ProviderRules, WrittenJournal } from "./journal-draft";
import type { PayoutEffect } from "./journal-input";
import type { ReportWait } from "./journal-waits";

const CAME_BACK = "Payout that came back";

const STRIPE_FAILED = "Stripe withdrawal that failed";

const wordsOfStep = ({ event, payoutAmount }: PayoutEffect) => {
  const cameBack = event === "payout_returned";

  if (payoutAmount < 0) {
    return cameBack
      ? { title: STRIPE_FAILED, line: STRIPE_FAILED }
      : {
          title: "Stripe withdrawal",
          line: "Stripe withdrawal from the bank",
        };
  }

  return cameBack
    ? { title: CAME_BACK, line: CAME_BACK }
    : { title: KIND_WORDS.payouts, line: wordsOf("bank") };
};

export const bankMovement = (
  { event, factId, lines, payoutAmount }: PayoutEffect,
  report: ReportWait,
): number => {
  const atBank = netOf(
    lines.filter(({ accountRole }) => accountRole === "bank"),
  );

  const atStripe = netOf(lines.filter((line) => isInsideStripeBalance(line)));

  const onItsWay = netOf(
    lines.filter(({ accountRole }) => accountRole === "payout_in_transit"),
  );

  const isInsideStep = event !== "payout_arrived" && atBank === 0;

  const expectedOnItsWay =
    event === "payout_left" ? payoutAmount : -payoutAmount;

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
  } else if (
    atBank + atStripe !== 0 ||
    !expected.includes(atBank) ||
    (isInsideStep && onItsWay !== expectedOnItsWay)
  ) {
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
  const words = wordsOfStep(effect);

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
      title: `${words.title}, ${monthWords(month)}`,
      date: effect.accountingDate,
      moved: movedDaysOf([effect]),
      lines: inOrder([
        {
          ...common,
          side: cents > 0 ? "debit" : "credit",
          role: "bank",
          account: bank,
          description: words.line,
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
