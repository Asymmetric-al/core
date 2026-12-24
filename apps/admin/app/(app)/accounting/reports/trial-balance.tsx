import type { AccountingReport } from "@asym/api/admin/accounting/reports-answer";
import { trialBalance } from "@asym/api/admin/accounting/reports-figures";
import type { BalanceRow } from "@asym/api/admin/accounting/reports-figures";
import {
  TableBody,
  TableFooter,
  TableRow,
} from "@asym/ui/components/shadcn/table";

import {
  AccountHead,
  EmptyCell,
  FigureCell,
  PlainCell,
  ReportTable,
  RowHead,
  TableNote,
} from "./report-table";
import {
  RESTRICTION_COLUMNS,
  accountName,
  inSentence,
  leftOutInWords,
} from "./report-words";

function BalanceCells({ row, label }: { row: BalanceRow; label: string }) {
  const amount = (
    <FigureCell figure={row.figure} cents={row.cents} label={label} />
  );

  return row.side === "debit" ? (
    <>
      {amount}
      <EmptyCell />
    </>
  ) : (
    <>
      <EmptyCell />
      {amount}
    </>
  );
}

export function TrialBalance({
  report,
  caption,
}: {
  report: AccountingReport;
  caption: string;
}) {
  const { accounts, earlier, debitCents, creditCents, leftOut } =
    trialBalance(report);

  return (
    <>
      <ReportTable
        caption={caption}
        first="Account"
        columns={["Debit", "Credit"]}
      >
        <TableBody>
          {accounts.map((row) => (
            <TableRow key={row.account.accountId}>
              <AccountHead account={row.account} />
              <BalanceCells row={row} label={accountName(row.account)} />
            </TableRow>
          ))}
          {earlier.map((row) => {
            const label = `Earlier years’ activity, ${inSentence(RESTRICTION_COLUMNS[row.donorRestriction])}`;

            return (
              <TableRow key={row.donorRestriction}>
                <RowHead inner>{label}</RowHead>
                <BalanceCells row={row} label={label} />
              </TableRow>
            );
          })}
        </TableBody>
        <TableFooter>
          <TableRow>
            <RowHead strong>Total</RowHead>
            <PlainCell cents={debitCents} />
            <PlainCell cents={creditCents} />
          </TableRow>
        </TableFooter>
      </ReportTable>
      {earlier.length > 0 ? (
        <TableNote>
          Asym posts no closing entries, so what earlier fiscal years brought in
          and spent stands on its own line and isn’t part of the net assets
          accounts.
        </TableNote>
      ) : null}
      {leftOut > 0 ? <TableNote>{leftOutInWords(leftOut)}</TableNote> : null}
    </>
  );
}
