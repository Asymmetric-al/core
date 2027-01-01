"use client";

import type {
  BookResult,
  CheckedMonth,
  EarlierBookCheck,
} from "@asym/api/admin/accounting/book-check-answer";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { useId } from "react";

import { inDollars } from "./amounts";
import { Findings } from "./book-check-findings";
import {
  COMPARE,
  EARLIER,
  closesInWords,
  entriesInWords,
  missingBefore,
} from "./book-check-words";
import { Day, Moment, useMonthName } from "./moment";
import { STATE_WORDS } from "./periods-words";

function Month({ month }: { month: CheckedMonth }) {
  const { title, variant } = STATE_WORDS[month.state];
  const name = useMonthName()(month.periodStart);

  return (
    <li className="flex flex-col gap-0.5 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium">{name}</p>
        <Badge variant={variant}>{title}</Badge>
      </div>
      <p className="text-muted-foreground">
        {month.newest ? (
          <>
            {entriesInWords(month.entries)}. Newest:{" "}
            <Day on={month.newest.entryDate} />,{" "}
            {inDollars(month.newest.amountCents)}, posted{" "}
            <Moment at={month.newest.postedAt} />.
          </>
        ) : (
          "No entries."
        )}
      </p>
    </li>
  );
}

const CLOSED_MONTH: Partial<Record<BookResult["closedMonth"], string>> = {
  refuses: "A hard-closed month still refuses entries.",
  none_to_test:
    "No month is hard closed yet, so Asym couldn’t test whether a closed month refuses entries.",
};

export function MissingBefore({
  count,
  way = true,
}: {
  count: number;
  way?: boolean;
}) {
  return count === 0 ? null : (
    <p>
      {missingBefore(count)}
      {way ? ` See “${EARLIER}” below.` : null}
    </p>
  );
}

const findingsTitle = (canPass: boolean, current: boolean) => {
  if (!canPass) {
    return "What is wrong";
  }

  return current ? "What is missing" : "What was missing";
};

export function CheckResult({
  result,
  current = false,
}: {
  result: BookResult;
  current?: boolean;
}) {
  const monthsId = useId();
  const { lastEntry, months, findings, findingsTotal } = result;
  const closedMonth = CLOSED_MONTH[result.closedMonth];

  return (
    <>
      <div className="flex flex-col gap-0.5 text-sm">
        <p>
          These books hold {entriesInWords(result.entries)} and{" "}
          {closesInWords(result.periodChanges)}.
        </p>
        {lastEntry ? (
          <p className="wrap-anywhere">
            The last one posted: <Day on={lastEntry.entryDate} />,{" "}
            {inDollars(lastEntry.amountCents)}, posted{" "}
            <Moment at={lastEntry.postedAt} />
            {lastEntry.postedByName ? ` by ${lastEntry.postedByName}` : null}.
          </p>
        ) : null}
        {current ? <p>{COMPARE}</p> : null}
        {closedMonth ? <p>{closedMonth}</p> : null}
        <MissingBefore count={result.settledBefore} way={current} />
      </div>
      {findingsTotal > 0 ? (
        <Findings
          title={findingsTitle(result.canPass, current)}
          findings={findings}
          total={findingsTotal}
        />
      ) : null}
      {months.length > 0 ? (
        <div className="flex flex-col gap-1 text-sm">
          <h3 id={monthsId} className="font-medium">
            Months that aren’t hard closed
          </h3>
          <ul
            aria-labelledby={monthsId}
            className="flex flex-col divide-y divide-border"
          >
            {months.map((month) => (
              <Month key={month.periodStart} month={month} />
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

export function EarlierChecks({
  checks,
}: {
  checks: readonly EarlierBookCheck[];
}) {
  return checks.length === 0 ? null : (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">{EARLIER}</summary>
      <ul className="flex flex-col divide-y divide-border pl-4">
        {checks.map((one) => (
          <li key={one.sequence} className="flex flex-col gap-3 py-4">
            <div className="flex flex-col gap-0.5">
              <p className="wrap-anywhere">
                {one.ended === "passed" ? "Confirmed" : "Found something wrong"}{" "}
                <Moment at={one.recordedAt} />
                {one.recordedByName ? ` by ${one.recordedByName}` : null}
              </p>
              {one.reason ? (
                <p className="wrap-anywhere text-muted-foreground">
                  Why: {one.reason}
                </p>
              ) : null}
            </div>
            <CheckResult result={one} />
          </li>
        ))}
      </ul>
    </details>
  );
}
