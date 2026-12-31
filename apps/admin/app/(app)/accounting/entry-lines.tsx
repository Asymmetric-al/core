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
import { useDayName } from "./moment";
import {
  NAMELESS_FUND,
  restrictionLabel,
  wordsFor,
} from "./restrictions-words";
import { useTermsShown } from "./use-restrictions";

import type {
  FundTotal,
  ShownLine,
} from "@asym/api/admin/accounting/entries-answer";
import type { DonorTerms } from "@asym/api/admin/accounting/terms-answer";

function Amount({ cents }: { cents: number | null }) {
  return cents === null ? null : (
    <div className="text-right tabular-nums">{inDollars(cents)}</div>
  );
}

function evidenceWords(
  { evidence, donorRestriction }: ShownLine,
  dayName: (on: string) => string,
) {
  if (evidence === null || donorRestriction !== "with_donor_restrictions") {
    return null;
  }

  const { entryDate, day } = evidence;

  if (entryDate === null) {
    return day && `Its last day, ${dayName(day)}, has passed`;
  }

  return [
    `Rests on the entry of ${dayName(entryDate)}`,
    day && `placed in service on ${dayName(day)}`,
  ]
    .filter(Boolean)
    .join(", ");
}

function LineRow({
  line,
  terms,
}: {
  line: ShownLine;
  terms: DonorTerms | null;
}) {
  const dayName = useDayName();

  const restriction =
    line.donorRestriction && RESTRICTION_WORDS[line.donorRestriction];

  const { fundId, restrictionKey } = line;

  const which =
    fundId === null || restrictionKey === null
      ? null
      : restrictionLabel(
          { restrictionKey, purpose: null },
          wordsFor(terms, { fundId, restrictionKey }),
        );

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
            line.fundName ?? (fundId === null ? "No fund" : NAMELESS_FUND),
            line.towardMissionary ? "Toward a missionary’s support" : null,
            restriction,
            which,
            expenseWords(line),
            evidenceWords(line, dayName),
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
  const { terms } = useTermsShown(
    lines.some(({ restrictionKey }) => restrictionKey !== null),
  );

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
          <LineRow key={line.ordinal} line={line} terms={terms} />
        ))}
      </TableBody>
      <TableFooter>
        {funds.map((fund) => (
          <TableRow key={fund.fundId}>
            <TableHead scope="row">
              <div className="whitespace-normal wrap-anywhere">
                Total, {fund.fundName ?? "a missionary’s fund"}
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
