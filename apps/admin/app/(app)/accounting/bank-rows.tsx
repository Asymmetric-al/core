"use client";

import type { BankShownRow } from "@asym/api/admin/accounting/bank-answer";
import { Badge } from "@asym/ui/components/shadcn/badge";
import type { ReactNode } from "react";

import { DIRECTIONS, bankAmount } from "./bank-words";
import { Day } from "./moment";

export function BankRowLine({
  row,
  currency,
  children,
}: {
  row: Pick<
    BankShownRow,
    "amountMinor" | "bankDate" | "bookingStatus" | "direction" | "description"
  >;
  currency: string;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="flex min-h-8 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-40 flex-wrap items-center gap-2">
          <span className="font-medium">
            <Day on={row.bankDate} />
          </span>
          <Badge
            variant={row.bookingStatus === "pending" ? "warning" : "outline"}
          >
            {row.bookingStatus === "pending" ? "Pending" : "Posted"}
          </Badge>
          {children}
        </div>
        <span className="font-medium tabular-nums">
          {DIRECTIONS[row.direction]} {bankAmount(row.amountMinor, currency)}
        </span>
      </div>
      {row.description ? (
        <p className="wrap-anywhere">{row.description}</p>
      ) : null}
    </>
  );
}

export function ShownRows({
  title,
  description,
  rows,
  currency,
  headingId,
}: {
  title: string;
  description?: string;
  rows: readonly BankShownRow[];
  currency: string;
  headingId: string;
}) {
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <h4 id={headingId} className="text-sm font-medium">
        {title}
      </h4>
      {description ? (
        <p className="text-sm text-muted-foreground">{description}</p>
      ) : null}
      <ul
        aria-labelledby={headingId}
        className="flex flex-col divide-y divide-border"
      >
        {rows.map((row) => (
          <li key={row.row} className="flex flex-col gap-1 py-2 text-sm">
            <BankRowLine row={row} currency={currency}>
              <span className="text-muted-foreground">Row {row.row}</span>
            </BankRowLine>
          </li>
        ))}
      </ul>
    </section>
  );
}
