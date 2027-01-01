"use client";

import type { ReconciliationFigures } from "@asym/api/admin/accounting/reconciliation-answer";
import { useId } from "react";

import { inDollars } from "../amounts";
import { fundRows, offWords } from "./reconciliation-words";

interface Fact {
  term: string;
  cents: number;
}

export function Sums({ facts }: { facts: readonly Fact[] }) {
  return (
    <dl className="flex flex-col gap-1 text-sm">
      {facts.map(({ term, cents }) => (
        <div
          key={term}
          className="flex flex-wrap items-baseline justify-between gap-x-4"
        >
          <dt className="min-w-0 wrap-anywhere text-muted-foreground">
            {term}
          </dt>
          <dd className="tabular-nums">{inDollars(cents)}</dd>
        </div>
      ))}
    </dl>
  );
}

function Sum({
  title,
  facts,
  off,
  what,
}: {
  title: string;
  facts: readonly Fact[];
  off: number;
  what: string;
}) {
  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-lg border border-border p-4"
    >
      <h3 id={headingId} className="text-sm font-medium">
        {title}
      </h3>
      <Sums facts={facts} />
      <p className="text-sm font-medium tabular-nums">{offWords(off, what)}</p>
    </section>
  );
}

export function TwoSums({ figures }: { figures: ReconciliationFigures }) {
  const { beforeCents, rowsCents, clearedCents, closingCents } = figures;
  const statement = { term: "The statement says", cents: closingCents };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Sum
        title="Does the bank’s own list add up?"
        facts={[
          { term: "Balance before", cents: beforeCents },
          { term: "All bank rows since", cents: rowsCents },
          { term: "Together", cents: beforeCents + rowsCents },
          statement,
        ]}
        off={figures.bankOffCents}
        what="the bank’s rows come to"
      />
      <Sum
        title="Do your books agree?"
        facts={[
          { term: "Balance before", cents: beforeCents },
          { term: "Matched lines of your books", cents: clearedCents },
          { term: "Together", cents: beforeCents + clearedCents },
          statement,
        ]}
        off={figures.booksOffCents}
        what="your matched lines come to"
      />
    </div>
  );
}

export function FundShares({ figures }: { figures: ReconciliationFigures }) {
  const headingId = useId();
  const funds = fundRows(figures.funds);

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h4 id={headingId} className="text-sm font-medium">
          Whose money is in this account
        </h4>
        <p className="text-sm text-muted-foreground">
          Each fund’s share on the last day, by your books.
        </p>
      </div>
      {funds.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No fund has money in this account.
        </p>
      ) : (
        <dl className="flex flex-col divide-y divide-border text-sm">
          {funds.map(({ fundId, name, amountCents }) => (
            <div
              key={fundId}
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2"
            >
              <dt className="flex min-w-0 flex-col gap-0.5 wrap-anywhere">
                {name}
                {amountCents < 0 ? (
                  <span className="font-medium">
                    Below zero: it used other funds’ money
                  </span>
                ) : null}
              </dt>
              <dd className="tabular-nums">{inDollars(amountCents)}</dd>
            </div>
          ))}
          <div className="flex flex-wrap justify-between gap-x-4 py-2 font-medium">
            <dt>Balance of your books</dt>
            <dd className="tabular-nums">{inDollars(figures.bookCents)}</dd>
          </div>
        </dl>
      )}
    </section>
  );
}

export function FromBooksToStatement({
  figures,
}: {
  figures: ReconciliationFigures;
}) {
  const open = figures.linesOpenInCents + figures.linesOpenOutCents;

  return (
    <Sums
      facts={[
        { term: "Balance of your books", cents: figures.bookCents },
        {
          term: "Less deposits still on the way",
          cents: -figures.linesOpenInCents,
        },
        {
          term: "Add back payments not cashed yet",
          cents: -figures.linesOpenOutCents,
        },
        { term: "Together", cents: figures.bookCents - open },
        { term: "The statement says", cents: figures.closingCents },
      ]}
    />
  );
}
