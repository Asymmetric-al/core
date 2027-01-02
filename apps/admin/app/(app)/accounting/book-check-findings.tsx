"use client";

import type { BookFinding } from "@asym/api/admin/accounting/book-check-answer";
import { useId } from "react";

import { inDollars } from "./amounts";
import { faultWords } from "./book-check-words";
import { Day, useMonthName } from "./moment";

const idsOf = ({
  entryId,
  postingIntentId,
  releaseId,
  guard,
  fundId,
  decisionId,
}: BookFinding) =>
  [
    ["Entry", entryId],
    ["Gift posting", postingIntentId],
    ["Release", releaseId],
    ["Protection", guard],
    ["Fund", fundId],
    ["Decision", decisionId],
  ].flatMap(([name, id]) => (name && id ? [`${name} ${id}`] : []));

function Finding({ finding }: { finding: BookFinding }) {
  const monthName = useMonthName();
  const { entryDate, amountCents, periodStart } = finding;
  const ids = idsOf(finding);

  return (
    <li className="flex flex-col gap-0.5 py-2">
      {entryDate || amountCents !== null || periodStart ? (
        <p className="font-medium tabular-nums">
          {entryDate ? <Day on={entryDate} /> : null}
          {entryDate && amountCents !== null ? " · " : null}
          {amountCents === null ? null : inDollars(amountCents)}
          {!entryDate && periodStart ? monthName(periodStart) : null}
        </p>
      ) : null}
      <p>{faultWords(finding)}</p>
      {ids.map((id) => (
        <p key={id} className="wrap-anywhere text-muted-foreground">
          {id}
        </p>
      ))}
    </li>
  );
}

export function Findings({
  title,
  findings,
  total,
}: {
  title: string;
  findings: readonly BookFinding[];
  total: number;
}) {
  const headingId = useId();

  return (
    <div className="flex flex-col gap-1 text-sm">
      <h3 id={headingId} className="font-medium">
        {title}
      </h3>
      <ul
        aria-labelledby={headingId}
        className="flex flex-col divide-y divide-border"
      >
        {findings.map((finding) => (
          <Finding
            key={`${finding.fault}-${idsOf(finding).join("-")}-${finding.periodStart}-${finding.toState}`}
            finding={finding}
          />
        ))}
      </ul>
      {total > findings.length ? (
        <p className="text-muted-foreground">
          And {(total - findings.length).toLocaleString("en-US")} more.
        </p>
      ) : null}
    </div>
  );
}
