"use client";

import type {
  BookChangesAnswer,
  HeldFacts,
  SetOfBooks,
} from "@asym/api/admin/accounting/book-changes-answer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import type { UseQueryResult } from "@tanstack/react-query";
import { AlertCircle } from "lucide-react";
import { useId } from "react";

import { runDetached } from "../_lib/route-guards";
import {
  FAMILIES,
  LEFT_OUT,
  STATES,
  booksName,
  countedFacts,
  dayBefore,
  isLate,
} from "./book-changes-words";
import { PROVIDERS, PROVIDER_WORDS } from "./connection-words";
import { Day, Moment } from "./moment";
import { inMoney } from "./release-words";

function Days({ firstDay, untilDay }: SetOfBooks) {
  if (firstDay && untilDay) {
    return (
      <>
        <Day on={firstDay} /> to <Day on={dayBefore(untilDay)} />
      </>
    );
  }

  if (firstDay) {
    return (
      <>
        From <Day on={firstDay} />
      </>
    );
  }

  return untilDay ? (
    <>
      Until <Day on={dayBefore(untilDay)} />
    </>
  ) : null;
}

const Held = ({ holds }: { holds: readonly HeldFacts[] }) => (
  <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
    {holds.map(({ family, currency, count, amount }) => (
      <div
        key={`${family}-${currency}`}
        className="flex min-w-0 flex-col gap-0.5"
      >
        <dt className="text-muted-foreground">{FAMILIES[family].title}</dt>
        <dd className="font-medium tabular-nums wrap-anywhere">
          {count.toLocaleString("en-US")}, {inMoney(amount, currency)}
        </dd>
      </div>
    ))}
  </dl>
);

function Late({ holds }: { holds: readonly HeldFacts[] }) {
  const late = holds.filter(isLate);

  return late.length > 0 ? (
    <Alert role="note" variant="warning">
      <AlertCircle aria-hidden="true" />
      <AlertTitle>Came after the next books began</AlertTitle>
      <AlertDescription>
        {late.map(({ family, currency, lateCount, lateAmount }) => (
          <p key={`${family}-${currency}`}>
            {countedFacts(family, lateCount)}, {inMoney(lateAmount, currency)},
            reached Asym after the next books began.
          </p>
        ))}
        <p>
          By their own day they belong to these books. Somebody has to enter
          them there.
        </p>
      </AlertDescription>
    </Alert>
  ) : null;
}

function OneSet({ books }: { books: SetOfBooks }) {
  const id = useId();

  const { kind, company, state, reason, decidedAt, decidedByName, holds } =
    books;

  return (
    <li
      aria-labelledby={id}
      className="flex flex-col gap-3 rounded-lg border p-4 text-sm"
    >
      <div className="flex flex-col gap-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id={id} className="font-medium wrap-anywhere">
            {booksName(books)}
          </h3>
          <Badge variant={state === "current" ? "success" : "outline"}>
            {STATES[state]}
          </Badge>
        </div>
        {company ? (
          <p className="text-muted-foreground wrap-anywhere">
            {PROVIDERS[company.provider]},{" "}
            {PROVIDER_WORDS[company.provider].company} ID ends in{" "}
            {company.companyIdEnding}
          </p>
        ) : null}
        <p>
          <Days {...books} />
        </p>
      </div>
      {holds.length > 0 ? (
        <Held holds={holds} />
      ) : (
        <p className="text-muted-foreground">
          Asym holds nothing for these books yet.
        </p>
      )}
      {kind === "core_ledger" ? (
        <p className="text-muted-foreground">
          Every gift, refund and other change that Asym recorded after these
          books were approved belongs here too, whatever its day.
        </p>
      ) : null}
      <Late holds={holds} />
      {reason ? (
        <div className="flex flex-col gap-0.5 text-muted-foreground">
          <p className="wrap-anywhere">Why: {reason}</p>
          {decidedAt ? (
            <p className="wrap-anywhere">
              Decided <Moment at={decidedAt} />
              {decidedByName ? ` by ${decidedByName}` : null}
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function SetsOfBooks({
  answer,
}: {
  answer: UseQueryResult<BookChangesAnswer>;
}) {
  const headingId = useId();
  const { data, isError } = answer;
  const changes = data?.state === "found" ? data.changes : null;
  const several = changes !== null && changes.books.length > 1;

  if (!several && (data || !isError)) {
    return null;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-lg font-semibold tracking-tight">
          Your sets of books
        </h2>
        <p className="text-sm text-muted-foreground">
          Each gift, refund, fee and payout belongs to one set of books, by its
          own day.
        </p>
      </div>
      {isError ? (
        <Alert variant={data ? "warning" : "destructive"}>
          <AlertCircle aria-hidden="true" />
          <AlertTitle>
            {data ? "This may be out of date" : "This section couldn’t load"}
          </AlertTitle>
          <AlertDescription>
            <Button
              variant="outline"
              size="sm"
              onClick={() => runDetached(answer.refetch())}
            >
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {several ? (
        <>
          <ol className="flex flex-col gap-3">
            {changes.books.map((books) => (
              <OneSet key={books.sequence} books={books} />
            ))}
          </ol>
          {changes.beforeBooks.length > 0 ? (
            <div className="flex flex-col gap-2 text-sm">
              <p>From before the first of these books:</p>
              <Held holds={changes.beforeBooks} />
            </div>
          ) : null}
          <div className="flex flex-col gap-1 text-sm">
            {changes.leftOut.map(({ reason, count }) => (
              <p key={reason}>
                In none of these books: {count.toLocaleString("en-US")}{" "}
                {count === 1 ? "record" : "records"} from {LEFT_OUT[reason]}.
              </p>
            ))}
            <p className="text-muted-foreground">
              Asym sends nothing to QuickBooks or Xero yet. Enter there what
              belongs to those books, the way you do today.
            </p>
          </div>
        </>
      ) : null}
    </section>
  );
}
