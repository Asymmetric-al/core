"use client";

import type {
  ColumnRow,
  Columns,
  Figure,
  Side,
} from "@asym/api/admin/accounting/reports-figures";
import type { ReportAccount } from "@asym/api/admin/accounting/reports-answer";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { ScrollArea } from "@asym/ui/components/shadcn/scroll-area";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@asym/ui/components/shadcn/table";
import { createContext, use } from "react";
import type { ReactNode } from "react";

import { inDollars } from "../amounts";
import { RESTRICTION_COLUMNS, accountName, inSentence } from "./report-words";

export interface Opened {
  label: string;
  figure: Figure;
  side?: Side;
}

export const shownCents = ({ figure, side }: Pick<Opened, "figure" | "side">) =>
  side ? Math.abs(figure.cents) : figure.cents;

export const OpenFigure = createContext<(opened: Opened) => void>(
  () => undefined,
);

export function Amount({ cents }: { cents: number }) {
  return cents < 0 ? (
    <>
      <span aria-hidden="true">{inDollars(cents)}</span>
      <span className="sr-only">minus {inDollars(-cents)}</span>
    </>
  ) : (
    inDollars(cents)
  );
}

export function PlainCell({ cents }: { cents: number }) {
  return (
    <TableCell>
      <div className="px-2 text-right tabular-nums">
        <Amount cents={cents} />
      </div>
    </TableCell>
  );
}

export function FigureCell(opened: Opened) {
  const open = use(OpenFigure);

  return (
    <TableCell>
      <div className="flex justify-end tabular-nums">
        <Button variant="link" size="sm" onClick={() => open(opened)}>
          <span className="border-b font-normal text-foreground print:border-0">
            <Amount cents={shownCents(opened)} />
          </span>
          <span className="sr-only">, show the lines of {opened.label}</span>
        </Button>
      </div>
    </TableCell>
  );
}

export function EmptyCell() {
  return <TableCell />;
}

export function ColumnCells({
  columns,
  label,
}: {
  columns: Columns;
  label: string;
}) {
  const parts = [
    [
      columns.without,
      inSentence(RESTRICTION_COLUMNS.without_donor_restrictions),
    ],
    [columns.with, inSentence(RESTRICTION_COLUMNS.with_donor_restrictions)],
    [columns.total, "total"],
  ] as const;

  return parts.map(([figure, words]) => (
    <FigureCell key={words} figure={figure} label={`${label}, ${words}`} />
  ));
}

export function RowHead({
  children,
  inner = false,
  strong = false,
}: {
  children: ReactNode;
  inner?: boolean;
  strong?: boolean;
}) {
  return (
    <TableHead scope="row" className={inner ? "pl-6" : undefined}>
      <div
        className={
          strong
            ? "min-w-36 py-2 whitespace-normal wrap-anywhere"
            : "min-w-36 py-2 font-normal whitespace-normal wrap-anywhere"
        }
      >
        {children}
      </div>
    </TableHead>
  );
}

export function AccountHead({ account }: { account: ReportAccount }) {
  return (
    <RowHead inner>
      {accountName(account)}
      {account.retired ? (
        <>
          {" "}
          <Badge variant="outline">Retired</Badge>
        </>
      ) : null}
    </RowHead>
  );
}

export function AccountColumns({
  account,
  columns,
  purpose,
}: ColumnRow & { purpose?: string }) {
  const name = accountName(account);

  return (
    <TableRow>
      <AccountHead account={account} />
      <ColumnCells
        columns={columns}
        label={purpose ? `${name}, ${purpose}` : name}
      />
    </TableRow>
  );
}

export function RowGroup({
  title,
  width,
  children,
}: {
  title: string;
  width: number;
  children: ReactNode;
}) {
  return (
    <TableBody>
      <TableRow>
        <TableHead scope="rowgroup" colSpan={width}>
          <div className="font-semibold whitespace-normal">{title}</div>
        </TableHead>
      </TableRow>
      {children}
    </TableBody>
  );
}

export function ReportTable({
  caption,
  first,
  columns,
  children,
}: {
  caption: string;
  first: string;
  columns: readonly string[];
  children: ReactNode;
}) {
  return (
    <ScrollArea
      className="shrink-0 [&_[data-slot=table-container]]:overflow-visible print:[&_[data-slot=scroll-area-scrollbar]]:hidden"
      scrollbars="horizontal"
      viewportProps={{
        role: "region",
        "aria-label": caption,
        className: "print:h-auto print:overflow-visible!",
      }}
    >
      <Table>
        <TableCaption className="sr-only">{caption}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">
              <div className="whitespace-normal">{first}</div>
            </TableHead>
            {columns.map((column) => (
              <TableHead key={column} scope="col">
                <div className="ml-auto max-w-32 min-w-24 px-2 py-1 text-right whitespace-normal">
                  {column}
                </div>
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        {children}
      </Table>
    </ScrollArea>
  );
}

export function TableNote({ children }: { children: ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>;
}
