"use client";

import type { ChartEntry } from "@asym/api/admin/accounting/native-choices";
import type { OpeningReview } from "@asym/api/admin/accounting/opening-answer";
import { useId } from "react";

import { inDollars } from "./amounts";
import { counted } from "./bank-words";
import { accountTitle, balanceWords } from "./opening-words";

type HeldRole = "processor_clearing" | "payout_in_transit";

interface HeldProps {
  review: OpeningReview;
  chart: readonly ChartEntry[];
}

function linesInWords(
  { review, chart }: HeldProps,
  role: HeldRole,
  held: number,
) {
  const entry = chart.find(({ accountRole }) => accountRole === role);

  const account = entry
    ? accountTitle({ account: entry.number, accountName: entry.name })
    : "the account for it";

  const lines = review.lines.filter(({ accountRole }) => accountRole === role);

  if (lines.length === 0) {
    return held === 0
      ? `No line uses ${account}, and none is needed.`
      : `No line uses ${account} yet.`;
  }

  let sum = 0;

  for (const { balance } of lines) {
    if (balance === null) {
      return `A line on ${account} has no amount yet.`;
    }

    sum += balance;
  }

  return sum === held
    ? `Your lines on ${account} say the same.`
    : `Your lines on ${account} add up to ${balanceWords(sum)}.`;
}

export function HeldByTheProvider({ review, chart }: HeldProps) {
  const headingId = useId();
  const held = review.atTheProcessor;

  if (held === null) {
    return null;
  }

  const places =
    held.state === "read"
      ? [
          {
            role: "processor_clearing" as const,
            title: "Not paid out yet",
            amount: held.amount,
          },
          {
            role: "payout_in_transit" as const,
            title: `On its way to your bank, ${counted(held.payouts, "payout")}`,
            amount: held.onItsWay,
          },
        ]
      : [];

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="text-sm font-medium">
          What your payment provider held
        </h3>
        <p className="text-sm text-muted-foreground">
          {held.state === "read"
            ? "These are the provider’s own records for the moment these books open. Later payouts take their money out of these two accounts. If your lines hold too little, a payout has to wait. If they hold too much, the rest stays there. Asym doesn’t change your lines."
            : "Asym hasn’t read the provider’s records up to the opening date yet. Once it has, you can compare them with your lines here."}
        </p>
      </div>
      {places.length > 0 ? (
        <ul
          aria-labelledby={headingId}
          className="flex flex-col divide-y divide-border text-sm"
        >
          {places.map(({ role, title, amount }) => (
            <li key={role} className="flex flex-col gap-1 py-2">
              <div className="flex flex-wrap justify-between gap-x-4">
                <span>{title}</span>
                <span className="tabular-nums">{inDollars(amount)}</span>
              </div>
              <p className="text-muted-foreground wrap-anywhere">
                {linesInWords({ review, chart }, role, amount)}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {held.state === "read" && held.undecided !== 0 ? (
        <p className="text-sm">
          Another {inDollars(held.undecided)} was still being decided, such as a
          bank debit. It counts as a gift on the day it succeeds, so leave it
          out.
        </p>
      ) : null}
    </section>
  );
}
