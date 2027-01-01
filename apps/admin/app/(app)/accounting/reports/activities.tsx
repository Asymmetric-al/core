import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import type {
  AccountingReport,
  ReportFund,
} from "@asym/api/admin/accounting/reports-answer";
import {
  activities,
  activitiesByFund,
} from "@asym/api/admin/accounting/reports-figures";
import type {
  ColumnRow,
  Columns,
} from "@asym/api/admin/accounting/reports-figures";
import { Badge } from "@asym/ui/components/shadcn/badge";
import {
  TableBody,
  TableFooter,
  TableRow,
} from "@asym/ui/components/shadcn/table";

import {
  AccountColumns,
  ColumnCells,
  FigureCell,
  ReportTable,
  RowGroup,
  RowHead,
  TableNote,
} from "./report-table";
import {
  EXPENSE_WORDS,
  RESTRICTION_COLUMNS,
  inSentence,
  leftOutInWords,
} from "./report-words";

const WIDTH = 4;

const RELEASED = "Released from donor restrictions";

const MOVED = "Moved between funds";

const COLUMNS = [
  RESTRICTION_COLUMNS.without_donor_restrictions,
  RESTRICTION_COLUMNS.with_donor_restrictions,
  "Total",
];

const Accounts = ({
  rows,
  purpose,
}: {
  rows: readonly ColumnRow[];
  purpose?: string;
}) =>
  rows.map((row) => (
    <AccountColumns key={row.account.accountId} {...row} purpose={purpose} />
  ));

function Total({ title, columns }: { title: string; columns: Columns }) {
  return (
    <TableRow>
      <RowHead strong>{title}</RowHead>
      <ColumnCells columns={columns} label={title} />
    </TableRow>
  );
}

type Shown = ReturnType<typeof activities>;

function FundTable({
  report,
  shown,
  caption,
  names,
  hrefOf,
}: {
  report: AccountingReport;
  shown: Shown;
  caption: string;
  names: ReadonlyMap<string, string>;
  hrefOf: (fundId: string) => string;
}) {
  const funds = activitiesByFund(report);
  const showsReleases = funds.some(({ releases }) => releases.cents !== 0);
  const showsTransfers = funds.some(({ transfers }) => transfers.cents !== 0);

  return (
    <ReportTable
      caption={`Each fund. ${caption}`}
      first="Fund"
      columns={[
        "Income",
        ...(showsReleases ? [RELEASED] : []),
        ...(showsTransfers ? [MOVED] : []),
        "Expenses",
        "Change",
        "Net assets at the end",
      ]}
    >
      <TableBody>
        {funds.map(
          ({ fund, income, releases, transfers, expenses, change, end }) => {
            const name = names.get(fund.fundId) ?? "";

            return (
              <TableRow key={fund.fundId}>
                <RowHead>
                  <Link
                    href={hrefOf(fund.fundId)}
                    className="inline-block py-1 underline underline-offset-4 print:no-underline"
                  >
                    {name}
                  </Link>
                  {fund.closed ? (
                    <>
                      {" "}
                      <Badge variant="outline">Closed</Badge>
                    </>
                  ) : null}
                </RowHead>
                <FigureCell figure={income} label={`${name}, income`} />
                {showsReleases ? (
                  <FigureCell
                    figure={releases}
                    label={`${name}, ${inSentence(RELEASED)}`}
                  />
                ) : null}
                {showsTransfers ? (
                  <FigureCell
                    figure={transfers}
                    label={`${name}, ${inSentence(MOVED)}`}
                  />
                ) : null}
                <FigureCell figure={expenses} label={`${name}, expenses`} />
                <FigureCell figure={change} label={`${name}, change`} />
                <FigureCell
                  figure={end}
                  label={`${name}, net assets at the end`}
                />
              </TableRow>
            );
          },
        )}
      </TableBody>
      <TableFooter>
        <TableRow>
          <RowHead strong>All funds</RowHead>
          <FigureCell
            figure={shown.incomeTotal.total}
            label="All funds, income"
          />
          {showsReleases ? (
            <FigureCell
              figure={shown.releasesTotal.total}
              label={`All funds, ${inSentence(RELEASED)}`}
            />
          ) : null}
          {showsTransfers ? (
            <FigureCell
              figure={shown.transfersTotal.total}
              label={`All funds, ${inSentence(MOVED)}`}
            />
          ) : null}
          <FigureCell
            figure={shown.expensesTotal.total}
            label="All funds, expenses"
          />
          <FigureCell figure={shown.change.total} label="All funds, change" />
          <FigureCell
            figure={shown.end.total}
            label="All funds, net assets at the end"
          />
        </TableRow>
      </TableFooter>
    </ReportTable>
  );
}

export function Activities({
  report,
  caption,
  fund,
  names,
  hrefOf,
}: {
  report: AccountingReport;
  caption: string;
  fund: ReportFund | null;
  names: ReadonlyMap<string, string>;
  hrefOf: (fundId: string) => string;
}) {
  const shown = activities(report, fund?.fundId);

  return (
    <>
      <ReportTable
        caption={caption}
        first="Income and expenses"
        columns={COLUMNS}
      >
        <RowGroup title="Income" width={WIDTH}>
          <Accounts rows={shown.income} />
          <Accounts rows={shown.reductions} />
          <Total title="Total income" columns={shown.incomeTotal} />
        </RowGroup>
        {shown.releases.length > 0 ? (
          <RowGroup title={RELEASED} width={WIDTH}>
            <Accounts rows={shown.releases} />
          </RowGroup>
        ) : null}
        {shown.transfers.length > 0 ? (
          <RowGroup title={MOVED} width={WIDTH}>
            <Accounts rows={shown.transfers} />
          </RowGroup>
        ) : null}
        {shown.expenses.map(({ expenseFunction, accounts, columns }) => (
          <RowGroup
            key={expenseFunction}
            title={`Expenses: ${inSentence(EXPENSE_WORDS[expenseFunction])}`}
            width={WIDTH}
          >
            <Accounts
              rows={accounts}
              purpose={inSentence(EXPENSE_WORDS[expenseFunction])}
            />
            <Total
              title={`Total ${inSentence(EXPENSE_WORDS[expenseFunction])}`}
              columns={columns}
            />
          </RowGroup>
        ))}
        <TableBody>
          <Total title="Total expenses" columns={shown.expensesTotal} />
        </TableBody>
        <RowGroup title="Net assets" width={WIDTH}>
          <Total title="Change in net assets" columns={shown.change} />
          <Total title="Net assets at the start" columns={shown.start} />
          <Total title="Net assets at the end" columns={shown.end} />
        </RowGroup>
      </ReportTable>
      {shown.leftOut > 0 ? (
        <TableNote>{leftOutInWords(shown.leftOut)}</TableNote>
      ) : null}
      {fund === null ? (
        <FundTable
          report={report}
          shown={shown}
          caption={caption}
          names={names}
          hrefOf={hrefOf}
        />
      ) : null}
    </>
  );
}
