import type {
  AccountingReport,
  ReportFund,
} from "@asym/api/admin/accounting/reports-answer";
import { financialPosition } from "@asym/api/admin/accounting/reports-figures";
import type {
  AccountRow,
  Figure,
} from "@asym/api/admin/accounting/reports-figures";
import { TableBody, TableRow } from "@asym/ui/components/shadcn/table";

import {
  AccountHead,
  FigureCell,
  PlainCell,
  ReportTable,
  RowGroup,
  RowHead,
  TableNote,
} from "./report-table";
import {
  CASH_WORDS,
  RESTRICTION_COLUMNS,
  accountName,
  leftOutInWords,
} from "./report-words";

const WIDTH = 2;

function Accounts({ rows }: { rows: readonly AccountRow[] }) {
  return rows.map(({ account, figure }) => (
    <TableRow key={account.accountId}>
      <AccountHead account={account} />
      <FigureCell figure={figure} label={accountName(account)} />
    </TableRow>
  ));
}

function Total({
  title,
  figure,
  inner = false,
}: {
  title: string;
  figure: Figure;
  inner?: boolean;
}) {
  return (
    <TableRow>
      <RowHead strong inner={inner}>
        {title}
      </RowHead>
      <FigureCell figure={figure} label={title} />
    </TableRow>
  );
}

export function FinancialPosition({
  report,
  caption,
  fund,
  names,
}: {
  report: AccountingReport;
  caption: string;
  fund: ReportFund | null;
  names: ReadonlyMap<string, string>;
}) {
  const shown = financialPosition(report, fund?.fundId);
  const cashWords = CASH_WORDS[report.cashDefinition];

  return (
    <>
      <ReportTable
        caption={caption}
        first="Assets, liabilities and net assets"
        columns={["Amount"]}
      >
        <RowGroup title="Cash" width={WIDTH}>
          <Accounts rows={shown.cash} />
          <Total title="Total cash" figure={shown.cashTotal} />
        </RowGroup>
        {shown.otherAssets.length > 0 || shown.unmatchedLoans ? (
          <RowGroup title="Other assets" width={WIDTH}>
            <Accounts rows={shown.otherAssets} />
            {shown.unmatchedLoans ? (
              <Total
                inner
                title="Loans between funds that don’t match"
                figure={shown.unmatchedLoans}
              />
            ) : null}
          </RowGroup>
        ) : null}
        <TableBody>
          <Total title="Total assets" figure={shown.assets} />
        </TableBody>
        <RowGroup title="Liabilities" width={WIDTH}>
          <Accounts rows={shown.liabilities} />
          <Total title="Total liabilities" figure={shown.liabilitiesTotal} />
        </RowGroup>
        <RowGroup title="Net assets" width={WIDTH}>
          <Total
            inner
            title={RESTRICTION_COLUMNS.without_donor_restrictions}
            figure={shown.without}
          />
          {shown.designations.map(({ designationId, name, amountCents }) => (
            <TableRow key={designationId}>
              <RowHead inner>Set aside by the board: {name}</RowHead>
              <PlainCell cents={amountCents} />
            </TableRow>
          ))}
          {shown.designations.length > 0 ? (
            <TableRow>
              <RowHead inner>
                {shown.shortfallCents > 0
                  ? "Short of what the board set aside"
                  : "Not set aside"}
              </RowHead>
              <PlainCell
                cents={
                  shown.shortfallCents > 0
                    ? shown.shortfallCents
                    : shown.notDesignatedCents
                }
              />
            </TableRow>
          ) : null}
          <Total
            inner
            title={RESTRICTION_COLUMNS.with_donor_restrictions}
            figure={shown.withRestrictions}
          />
          <Total title="Total net assets" figure={shown.netAssets} />
        </RowGroup>
        <TableBody>
          <Total
            title="Total liabilities and net assets"
            figure={shown.liabilitiesAndNetAssets}
          />
        </TableBody>
      </ReportTable>
      {cashWords ? <TableNote>{cashWords}</TableNote> : null}
      {shown.designations.length > 0 ? (
        <TableNote>
          What the board set aside is part of the net assets without donor
          restrictions. It comes from the board’s decisions, not from entries.
        </TableNote>
      ) : null}
      {shown.loans.length > 0 ? (
        <>
          <ReportTable
            caption={`Loans between funds. ${caption}`}
            first="Fund"
            columns={["Other funds owe it", "It owes other funds"]}
          >
            <TableBody>
              {shown.loans.map(({ fund: { fundId }, owed, owes }) => {
                const name = names.get(fundId) ?? "";

                return (
                  <TableRow key={fundId}>
                    <RowHead>{name}</RowHead>
                    <FigureCell
                      figure={owed}
                      label={`${name}, owed by other funds`}
                    />
                    <FigureCell
                      figure={owes}
                      label={`${name}, owed to other funds`}
                    />
                  </TableRow>
                );
              })}
            </TableBody>
          </ReportTable>
          <TableNote>
            {shown.unmatchedLoans
              ? "Loans between your funds don’t cancel each other out. The difference is under “Other assets” and in the total assets."
              : "Loans between your funds cancel each other out, so they aren’t in the totals above."}
          </TableNote>
        </>
      ) : null}
      {shown.leftOut > 0 ? (
        <TableNote>{leftOutInWords(shown.leftOut)}</TableNote>
      ) : null}
    </>
  );
}
