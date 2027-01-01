import { KIND_WORDS, inOrder, monthOf, wordsOf } from "./journal-draft";
import { monthWords } from "./journal-reference";
import { CLEARING, netOf } from "./journal-shares";

import type { OpenBooks } from "./journal-books";
import type { ProviderRules, WrittenJournal } from "./journal-draft";
import type { JournalRole, PayoutEffect } from "./journal-input";
import type { ReportWait } from "./journal-waits";

const CAME_BACK = "Payout that came back";

const AT_STRIPE: ReadonlySet<JournalRole> = new Set<JournalRole>([
  CLEARING,
  "payout_in_transit",
]);

export const bankMovement = (
  { event, factId, lines, payoutAmount }: PayoutEffect,
  report: ReportWait,
): number => {
  const atBank = netOf(
    lines.filter(({ accountRole }) => accountRole === "bank"),
  );

  const atStripe = netOf(
    lines.filter(({ accountRole }) => AT_STRIPE.has(accountRole)),
  );

  const expected = {
    payout_left: [0],
    payout_arrived: [payoutAmount],
    payout_returned: [0, -payoutAmount],
  }[event];

  if (netOf(lines) !== 0) {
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

export const payoutJournals = (
  moves: readonly BankMove[],
  { accountOf }: OpenBooks,
  bankFor: NonNullable<ProviderRules["bankFor"]>,
  report: ReportWait,
): WrittenJournal[] =>
  moves.flatMap(({ effect, cents }, index): WrittenJournal[] => {
    const bank = bankFor(effect.destinationId, report);
    const balance = accountOf(CLEARING, null);
    const month = monthOf(effect.accountingDate);

    const words =
      effect.event === "payout_returned" ? CAME_BACK : KIND_WORDS.payouts;

    if (bank === null || balance === null) {
      return [];
    }

    const common = {
      fundId: null,
      dimensions: [],
      cents: Math.abs(cents),
    };

    return [
      {
        kind: "payouts",
        month,
        number: index + 1,
        part: 1,
        parts: 1,
        title: `${words}, ${monthWords(month)}`,
        date: effect.accountingDate,
        lines: inOrder([
          {
            ...common,
            side: cents > 0 ? "debit" : "credit",
            role: "bank",
            account: bank,
            description:
              effect.event === "payout_returned" ? CAME_BACK : wordsOf("bank"),
          },
          {
            ...common,
            side: cents > 0 ? "credit" : "debit",
            role: CLEARING,
            account: balance,
            description: wordsOf(CLEARING),
          },
        ]),
        sources: [effect.factId],
      },
    ];
  });
