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

const COLUMNS = [
  RESTRICTION_COLUMNS.without_donor_restrictions,
  RESTRICTION_COLUMNS.with_donor_restrictions,
  "Total",
];

const Accounts = ({ rows }: { rows: readonly ColumnRow[] }) =>
  rows.map((row) => <AccountColumns key={row.account.accountId} {...row} />);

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
  return (
    <ReportTable
      caption={`Each fund. ${caption}`}
      first="Fund"
      columns={["Income", "Expenses", "Change", "Net assets at the end"]}
    >
      <TableBody>
        {activitiesByFund(report).map(
          ({ fund, income, expenses, change, end }) => {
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
          <RowGroup title="Released from donor restrictions" width={WIDTH}>
            <Accounts rows={shown.releases} />
          </RowGroup>
        ) : null}
        {shown.expenses.map(({ expenseFunction, accounts, columns }) => (
          <RowGroup
            key={expenseFunction}
            title={`Expenses: ${inSentence(EXPENSE_WORDS[expenseFunction])}`}
            width={WIDTH}
          >
            <Accounts rows={accounts} />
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
          {shown.opening ? (
            <Total title="Opening balances" columns={shown.opening} />
          ) : null}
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
