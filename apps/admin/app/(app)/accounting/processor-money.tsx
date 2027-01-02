"use client";

import type {
  MoneySide,
  ProcessorMoney as Money,
} from "@asym/api/admin/accounting/processor-money-answer";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  TableBody,
  TableFooter,
  TableRow,
} from "@asym/ui/components/shadcn/table";
import { useQuery } from "@tanstack/react-query";

import { runDetached } from "../_lib/route-guards";
import { inDollars } from "./amounts";
import { Moment } from "./moment";
import {
  loadProcessorMoney,
  processorMoneyQueryKey,
} from "./processor-money-api";
import { MONEY_PLACES, causeInWords } from "./processor-money-words";
import type { MoneyPlace } from "./processor-money-words";
import { ReadingFailed } from "./reading-failed";
import {
  EmptyCell,
  PlainCell,
  ReportTable,
  RowHead,
} from "./reports/report-table";
import { NAMELESS_FUND } from "./restrictions-words";
import { SECTIONS } from "./section-ids";

const TITLE = "Money at your payment processor";

const COLUMNS: Record<MoneyPlace, string> = {
  there: "At your payment processor",
  onItsWay: "On its way to your bank",
};

const differenceOf = ({ books, processor }: MoneySide) =>
  processor === null ? null : processor - books;

function Total({
  name,
  amounts,
}: {
  name: string;
  amounts: readonly (number | null)[];
}) {
  const [there = null, onItsWay = null] = amounts;

  return (
    <TableRow>
      <RowHead strong>{name}</RowHead>
      {there === null ? <EmptyCell /> : <PlainCell cents={there} />}
      {onItsWay === null ? <EmptyCell /> : <PlainCell cents={onItsWay} />}
    </TableRow>
  );
}

function Balances({ money }: { money: Money }) {
  const sides = MONEY_PLACES.map((place) => money[place]);
  const read = sides.every(({ processor }) => processor !== null);

  return (
    <ReportTable
      caption={`${TITLE}, by fund`}
      first="Fund"
      columns={MONEY_PLACES.map((place) => COLUMNS[place])}
    >
      <TableBody>
        {money.funds.map(({ fundId, fundName, there, onItsWay }) => (
          <TableRow key={fundId}>
            <RowHead>{fundName ?? NAMELESS_FUND}</RowHead>
            <PlainCell cents={there} />
            <PlainCell cents={onItsWay} />
          </TableRow>
        ))}
      </TableBody>
      <TableFooter>
        <Total name="In your books" amounts={sides.map(({ books }) => books)} />
        {read ? (
          <>
            <Total
              name="Your payment processor says"
              amounts={sides.map(({ processor }) => processor)}
            />
            <Total name="Difference" amounts={sides.map(differenceOf)} />
          </>
        ) : null}
      </TableFooter>
    </ReportTable>
  );
}

function Causes({ place, side }: { place: MoneyPlace; side: MoneySide }) {
  const headingId = `${SECTIONS.processorMoney}-${place}`;
  const { explained, unexplained } = side;

  const hasUnexplained = unexplained !== null && unexplained !== 0;

  if (explained.length === 0 && !hasUnexplained) {
    return null;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <h3 id={headingId} className="text-sm font-medium">
        {place === "there"
          ? "What makes the difference at your payment processor"
          : "What makes the difference on its way to your bank"}
      </h3>
      <ul
        aria-labelledby={headingId}
        className="flex flex-col divide-y divide-border text-sm"
      >
        {explained.map((part) => {
          const { title, who } = causeInWords(place, part);

          return (
            <li key={part.cause} className="flex flex-col gap-1 py-2">
              <p>{title}</p>
              <p className="text-muted-foreground">{who}</p>
            </li>
          );
        })}
        {hasUnexplained ? (
          <li className="flex flex-col gap-1 py-2">
            <p className="font-medium">
              Asym can’t say what the other {inDollars(unexplained)} is
            </p>
            <p className="text-muted-foreground">
              Contact support, so somebody can look at it.
            </p>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

function Compared({ money }: { money: Money }) {
  const { there, onItsWay, knownUntil } = money;

  if (there.processor === null || onItsWay.processor === null) {
    return (
      <p className="text-sm text-muted-foreground">
        Asym hasn’t read your payment processor’s records back to the day your
        books opened yet, so it can’t compare them with your books.
      </p>
    );
  }

  const same = MONEY_PLACES.every((place) => {
    const { explained, unexplained } = money[place];

    return explained.length === 0 && unexplained === 0;
  });

  return (
    <>
      {same ? (
        <p className="text-sm">
          The totals match. Check the amounts for each Fund separately.
        </p>
      ) : null}
      {MONEY_PLACES.map((place) => (
        <Causes key={place} place={place} side={money[place]} />
      ))}
      {knownUntil === null ? null : (
        <p className="text-sm text-muted-foreground">
          Asym has read your payment processor’s records up to{" "}
          <Moment at={knownUntil} />. Money in another currency than US dollars
          isn’t counted here.
        </p>
      )}
    </>
  );
}

const isEmpty = ({ accounts, funds, there, onItsWay }: Money) =>
  accounts === 0 &&
  funds.length === 0 &&
  there.books === 0 &&
  onItsWay.books === 0;

export function ProcessorMoney({ legalEntityId }: { legalEntityId: string }) {
  const headingId = SECTIONS.processorMoney;

  const { data, isError, refetch } = useQuery({
    queryKey: processorMoneyQueryKey(legalEntityId),
    queryFn: ({ signal }) => loadProcessorMoney(legalEntityId, signal),
    retry: false,
  });

  const money = data?.state === "found" ? data.found : null;

  if (data?.state === "blocked" || (money && isEmpty(money))) {
    return null;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2
          id={headingId}
          className="text-lg font-semibold tracking-tight outline-none"
        >
          {TITLE}
        </h2>
        <p className="text-sm text-muted-foreground">
          What your books say your payment processor holds for you, beside its
          own records. Asym lists each remaining difference below with its
          cause, when known.
        </p>
      </div>
      {isError ? (
        <ReadingFailed
          title={
            money
              ? "These amounts may be old"
              : "The money at your payment processor couldn’t load"
          }
          old={money !== null}
          onRetry={() => runDetached(refetch())}
        />
      ) : null}
      {money ? (
        <>
          <Balances money={money} />
          <Compared money={money} />
        </>
      ) : null}
      {money || isError ? null : (
        <div
          role="status"
          aria-label="Loading the money at your payment processor"
        >
          <Skeleton className="h-24 rounded-lg" />
        </div>
      )}
    </section>
  );
}
