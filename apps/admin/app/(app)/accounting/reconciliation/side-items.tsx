"use client";

import type {
  BankSide,
  BookSide,
  ReconciliationList,
} from "@asym/api/admin/accounting/reconciliation-answer";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { useId } from "react";
import type { ReactNode } from "react";

import { TickBox } from "../books-form";
import { useDayName } from "../moment";
import { fundName, moneyWords } from "./reconciliation-words";

export const bankItems = (page: ReconciliationList) =>
  page.list === "bank" ? page.items : [];

export const bookItems = (page: ReconciliationList) =>
  page.list === "books" ? page.items : [];

export const matchItems = (page: ReconciliationList) =>
  page.list === "matches" ? page.items : [];

export interface Ticking {
  checked: boolean;
  onChange: (checked: boolean) => void;
}

function Line({
  ticking,
  children,
}: {
  ticking: Ticking | null;
  children: ReactNode;
}) {
  const id = useId();

  return ticking ? (
    <TickBox id={id} {...ticking} problem={undefined}>
      {children}
    </TickBox>
  ) : (
    <p className="font-medium">{children}</p>
  );
}

const Details = ({ parts }: { parts: readonly (string | null)[] }) => {
  const said = parts.filter(Boolean).join(" · ");

  return said ? (
    <p className="wrap-anywhere text-muted-foreground">{said}</p>
  ) : null;
};

function whyNotCounted({ isPending, counts }: BankSide) {
  if (isPending) {
    return "Pending: doesn’t count yet";
  }

  return counts ? null : "No longer counts";
}

export function BankItem({
  row,
  ticking = null,
  children,
}: {
  row: BankSide;
  ticking?: Ticking | null;
  children?: ReactNode;
}) {
  const dayName = useDayName();
  const why = whyNotCounted(row);

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Line ticking={ticking}>
          <span className="tabular-nums">
            {dayName(row.date)}: {moneyWords(row.amountCents)}
          </span>
        </Line>
        {why === null && row.matchId !== null ? (
          <Badge variant="outline">Matched</Badge>
        ) : null}
      </div>
      {why ? <p className="font-medium">{why}</p> : null}
      <Details
        parts={[row.description, row.reference && `Reference ${row.reference}`]}
      />
      {children}
    </>
  );
}

const ORIGIN_NOTES: Partial<Record<NonNullable<BookSide["origin"]>, string>> = {
  source_fact: "From a gift",
  fund_transfer: "Moved between funds",
};

function bookOrigin({ openItemId, origin }: BookSide) {
  if (openItemId !== null) {
    return "Open since before your books began";
  }

  return origin && (ORIGIN_NOTES[origin] ?? null);
}

export function BookItem({
  line,
  ticking = null,
  children,
}: {
  line: BookSide;
  ticking?: Ticking | null;
  children?: ReactNode;
}) {
  const dayName = useDayName();

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Line ticking={ticking}>
          <span className="tabular-nums">
            {dayName(line.date)}: {moneyWords(line.amountCents)}
          </span>
        </Line>
        {line.matchId === null ? null : (
          <Badge variant="outline">Matched</Badge>
        )}
      </div>
      {line.isMatchedLater ? (
        <p className="font-medium">Matched in a later one</p>
      ) : null}
      <Details
        parts={[
          line.reason,
          line.reference && `Reference ${line.reference}`,
          line.openItemId === null ? fundName(line.fundName) : null,
          bookOrigin(line),
        ]}
      />
      {ticking && line.openInEntry > 1 ? (
        <p className="text-muted-foreground">
          {`One of ${line.openInEntry} open lines of the same entry. If they are one row at the bank, tick them together.`}
        </p>
      ) : null}
      {children}
    </>
  );
}
