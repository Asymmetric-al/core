"use client";

import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@asym/ui/components/shadcn/table";

import { inDollars } from "./amounts";
import { RESTRICTION_WORDS, expenseWords } from "./entries-words";

import type {
  FundTotal,
  ShownLine,
} from "@asym/api/admin/accounting/entries-answer";

function Amount({ cents }: { cents: number | null }) {
  return cents === null ? null : (
    <div className="text-right tabular-nums">{inDollars(cents)}</div>
  );
}

function LineRow({ line }: { line: ShownLine }) {
  const restriction =
    line.donorRestriction && RESTRICTION_WORDS[line.donorRestriction];

  return (
    <TableRow>
      <TableCell className="w-full">
        <div className="whitespace-normal wrap-anywhere">
          {line.accountName === null
            ? "No account"
            : `${line.accountNumber} ${line.accountName}`}
        </div>
        <div className="whitespace-normal wrap-anywhere text-muted-foreground">
          {[
            `Line ${line.ordinal}`,
            line.fundName ?? "No fund",
            line.towardMissionary ? "Toward a missionary’s support" : null,
            restriction,
            expenseWords(line),
          ]
            .filter(Boolean)
            .join(" · ")}
        </div>
      </TableCell>
      <TableCell>
        <Amount cents={line.debitCents} />
      </TableCell>
      <TableCell>
        <Amount cents={line.creditCents} />
      </TableCell>
    </TableRow>
  );
}

export function EntryLines({
  lines,
  funds,
}: {
  lines: readonly ShownLine[];
  funds: readonly FundTotal[];
}) {
  return (
    <Table>
      <TableCaption className="sr-only">
        The lines of this entry, with a total for each fund
      </TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>
            <div className="whitespace-normal">Account and fund</div>
          </TableHead>
          <TableHead>
            <div className="text-right">Debit</div>
          </TableHead>
          <TableHead>
            <div className="text-right">Credit</div>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {lines.map((line) => (
          <LineRow key={line.ordinal} line={line} />
        ))}
      </TableBody>
      <TableFooter>
        {funds.map((fund) => (
          <TableRow key={fund.fundId}>
            <TableHead scope="row">
              <div className="whitespace-normal wrap-anywhere">
                Total, {fund.fundName ?? "no fund"}
              </div>
            </TableHead>
            <TableCell>
              <Amount cents={fund.debitCents} />
            </TableCell>
            <TableCell>
              <Amount cents={fund.creditCents} />
            </TableCell>
          </TableRow>
        ))}
      </TableFooter>
    </Table>
  );
}
