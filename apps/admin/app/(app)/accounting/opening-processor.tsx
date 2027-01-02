"use client";

import type { ChartEntry } from "@asym/api/admin/accounting/native-choices";
import type { OpeningReview } from "@asym/api/admin/accounting/opening-answer";
import { useId } from "react";

import { inDollars } from "./amounts";
import { counted } from "./bank-words";
import { unclearArrival } from "./payout-release-words";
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

  const places: { role: HeldRole; title: string; amount: number }[] = [];

  let explanation =
    "Asym hasn’t read the provider’s records up to the opening date yet. Once it has, you can compare them with your lines here.";

  if (held.state !== "not_read") {
    places.push({
      role: "processor_clearing",
      title: "Not paid out yet",
      amount: held.amount,
    });

    if (held.state === "read") {
      places.push({
        role: "payout_in_transit",
        title: `On its way to your bank, ${counted(held.payouts, "payout")}`,
        amount: held.onItsWay,
      });
      explanation =
        "These are the provider’s records for the moment these books open. Check payouts against your bank statement. If the first report says a payout failed, Asym can’t tell whether it reached your bank first. Asym doesn’t change your lines.";
    } else {
      explanation = unclearArrival(held.unclearPayouts);
    }
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="text-sm font-medium">
          What your payment provider held
        </h3>
        <p className="text-sm text-muted-foreground">{explanation}</p>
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
      {held.state !== "not_read" && held.undecided !== 0 ? (
        <p className="text-sm">
          Another {inDollars(held.undecided)} was still being decided, such as a
          bank debit. It counts as a gift on the day it succeeds, so leave it
          out.
        </p>
      ) : null}
    </section>
  );
}
