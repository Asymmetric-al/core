import { EXPENSE_FUNCTIONS } from "./expense-answers";

import type { ExpenseFunction } from "./expense-answers";
import type {
  AccountClass,
  AccountRole,
  AccountingReport,
  Behind,
  HeldFigure,
  ReportAccount,
  ReportFund,
} from "./reports-answer";

export type Restriction = Exclude<
  HeldFigure["donorRestriction"],
  "not_applicable"
>;

export const RESTRICTIONS = [
  "without_donor_restrictions",
  "with_donor_restrictions",
] as const satisfies readonly Restriction[];

const CASH_ROLES: readonly AccountRole[] = [
  "bank",
  "undeposited_funds",
  "processor_clearing",
  "payout_in_transit",
];

const LOANS_OWED: AccountRole = "due_from_other_funds";

const LOANS_OWING: AccountRole = "due_to_other_funds";

const ACTIVITY: readonly AccountClass[] = [
  "revenue",
  "reduction_of_contributions",
  "reclassification",
  "transfer",
  "expense",
];

const NET_ASSETS: readonly AccountClass[] = ["net_assets", ...ACTIVITY];

type Span = "before" | "within" | "through";

export type Side = "debit" | "credit";

type Asked = Omit<Behind, "firstDay" | "lastDay">;

export interface Figure {
  cents: number;
  behind: Behind;
}

export interface AccountRow {
  account: ReportAccount;
  figure: Figure;
}

const DAY = 24 * 60 * 60 * 1000;

const dayBefore = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) - DAY).toISOString().slice(0, 10);

const daysOf = ({ firstMonth }: AccountingReport, span: Span): Behind => {
  switch (span) {
    case "before": {
      return { lastDay: dayBefore(firstMonth) };
    }

    case "within": {
      return { firstDay: firstMonth };
    }

    case "through": {
      return {};
    }

    default: {
      return span satisfies never;
    }
  }
};

const netOf = (held: HeldFigure, span: Span) =>
  (span === "within" ? 0 : held.beforeCents) +
  (span === "before" ? 0 : held.debitCents - held.creditCents);

function groupByFund(figures: readonly HeldFigure[]) {
  const grouped = new Map<string, HeldFigure[]>();

  figures.forEach((held) => {
    const { fundId } = held;
    const group = grouped.get(fundId);

    if (group) {
      group.push(held);
    } else {
      grouped.set(fundId, [held]);
    }
  });

  return grouped;
}

export function booksOf(report: AccountingReport) {
  const accounts = new Map(
    report.accounts.map((account) => [account.accountId, account]),
  );

  const classes = new Map(
    report.roles.map(({ accountRole, accountClass }) => [
      accountRole,
      accountClass,
    ]),
  );

  const rolesIn = (...wanted: readonly AccountClass[]) =>
    report.roles
      .filter(({ accountClass }) => wanted.includes(accountClass))
      .map(({ accountRole }) => accountRole);

  const accountsIn = (roles: readonly AccountRole[]) =>
    report.accounts.filter(({ accountRole }) => roles.includes(accountRole));

  let byFund: Map<string, HeldFigure[]> | undefined;

  const figuresIn = (fundId?: string) => {
    if (fundId === undefined) {
      return report.figures;
    }

    byFund ??= groupByFund(report.figures);

    return byFund.get(fundId) ?? [];
  };

  const heldBy = (asked: Asked) =>
    figuresIn(asked.fundId).filter((held) => {
      const accountRole = accounts.get(held.accountId)?.accountRole;

      return (
        (asked.accountId === undefined || held.accountId === asked.accountId) &&
        (asked.accountRoles === undefined ||
          (accountRole !== undefined &&
            asked.accountRoles.includes(accountRole))) &&
        (asked.donorRestriction === undefined ||
          held.donorRestriction === asked.donorRestriction) &&
        (asked.expenseFunction === undefined ||
          held.expenseFunction === asked.expenseFunction)
      );
    });

  const figure = (span: Span, side: Side, asked: Asked): Figure => {
    let net = 0;

    for (const held of heldBy(asked)) {
      net += netOf(held, span);
    }

    return {
      cents: side === "debit" ? net : 0 - net,
      behind: { ...asked, ...daysOf(report, span) },
    };
  };

  const isUsed = (span: Span, asked: Asked) =>
    figure(span, "debit", asked).cents !== 0 ||
    (span !== "before" &&
      heldBy(asked).some(
        ({ debitCents, creditCents }) => debitCents > 0 || creditCents > 0,
      ));

  const rowsOf = (
    span: Span,
    side: Side,
    roles: readonly AccountRole[],
    asked: Asked = {},
  ): AccountRow[] =>
    accountsIn(roles)
      .map((account) => ({
        account,
        asked: { ...asked, accountId: account.accountId },
      }))
      .filter((one) => isUsed(span, one.asked))
      .map((one) => ({
        account: one.account,
        figure: figure(span, side, one.asked),
      }));

  return { classes, rolesIn, accountsIn, figure, isUsed, rowsOf };
}

const inFund = (fundId?: string): Asked =>
  fundId === undefined ? {} : { fundId };

export interface BalanceRow {
  figure: Figure;
  side: Side;
  cents: number;
}

const DEBIT_CLASSES: ReadonlySet<AccountClass | undefined> = new Set([
  "asset",
  "expense",
  "reduction_of_contributions",
]);

const balanceOf = (figure: Figure, usual: Side): BalanceRow => {
  const other = usual === "debit" ? "credit" : "debit";

  return {
    figure,
    side: figure.cents < 0 ? other : usual,
    cents: Math.abs(figure.cents),
  };
};

export function trialBalance(report: AccountingReport) {
  const books = booksOf(report);

  const accounts = report.accounts.flatMap((account) => {
    const accountClass = books.classes.get(account.accountRole);

    const span = ACTIVITY.some((one) => one === accountClass)
      ? "within"
      : "through";

    const asked = { accountId: account.accountId };
    const usual = DEBIT_CLASSES.has(accountClass) ? "debit" : "credit";

    return books.isUsed(span, asked)
      ? [{ account, ...balanceOf(books.figure(span, usual, asked), usual) }]
      : [];
  });

  const earlier = RESTRICTIONS.flatMap((donorRestriction) => {
    const row = balanceOf(
      books.figure("before", "credit", {
        accountRoles: books.rolesIn(...ACTIVITY),
        donorRestriction,
      }),
      "credit",
    );

    return row.cents === 0 ? [] : [{ donorRestriction, ...row }];
  });

  const sums = { debit: 0, credit: 0 };

  for (const { side, cents } of [...accounts, ...earlier]) {
    sums[side] += cents;
  }

  return {
    accounts,
    earlier,
    debitCents: sums.debit,
    creditCents: sums.credit,
    leftOut: report.accounts.length - accounts.length,
  };
}

export function financialPosition(report: AccountingReport, fundId?: string) {
  const books = booksOf(report);
  const scope = inFund(fundId);
  const whole = fundId === undefined;

  const assetRoles = books.rolesIn("asset");
  const liabilityRoles = books.rolesIn("liability");
  const loanRoles = [LOANS_OWED, LOANS_OWING];

  const rows = (side: Side, roles: readonly AccountRole[]) =>
    books.rowsOf("through", side, roles, scope);

  const cash = rows("debit", CASH_ROLES);

  const cashTotal = books.figure("through", "debit", {
    ...scope,
    accountRoles: CASH_ROLES,
  });

  const otherAssets = rows(
    "debit",
    assetRoles.filter(
      (one) => !CASH_ROLES.includes(one) && !(whole && one === LOANS_OWED),
    ),
  );

  const liabilities = rows(
    "credit",
    liabilityRoles.filter((one) => !(whole && one === LOANS_OWING)),
  );

  const unmatchedLoans = books.figure("through", "debit", {
    ...scope,
    accountRoles: loanRoles,
  });

  const loansCancel = whole && unmatchedLoans.cents === 0;

  const assetsShown = loansCancel
    ? assetRoles.filter((one) => one !== LOANS_OWED)
    : [...assetRoles, ...(whole ? [LOANS_OWING] : [])];

  const netAssets = (donorRestriction: Restriction) =>
    books.figure("through", "credit", {
      ...scope,
      accountRoles: books.rolesIn(...NET_ASSETS),
      donorRestriction,
    });

  const without = netAssets("without_donor_restrictions");

  const designatedCents = whole
    ? report.designations.reduce((sum, one) => sum + one.amountCents, 0)
    : 0;

  const loans = report.funds.flatMap((fund) => {
    const loanOf = (side: Side, accountRole: AccountRole) =>
      books.figure("through", side, {
        accountRoles: [accountRole],
        fundId: fund.fundId,
      });

    const owed = loanOf("debit", LOANS_OWED);
    const owes = loanOf("credit", LOANS_OWING);

    return owed.cents === 0 && owes.cents === 0 ? [] : [{ fund, owed, owes }];
  });

  const shown =
    cash.length +
    otherAssets.length +
    liabilities.length +
    (whole && loans.length > 0
      ? books.rowsOf("through", "debit", loanRoles, scope).length
      : 0);

  return {
    cash,
    cashTotal,
    otherAssets,
    unmatchedLoans: whole && !loansCancel ? unmatchedLoans : null,
    assets: books.figure("through", "debit", {
      ...scope,
      accountRoles: assetsShown,
    }),
    liabilities,
    liabilitiesTotal: books.figure("through", "credit", {
      ...scope,
      accountRoles: liabilityRoles.filter(
        (one) => !(whole && one === LOANS_OWING),
      ),
    }),
    without,
    withRestrictions: netAssets("with_donor_restrictions"),
    netAssets: books.figure("through", "credit", {
      ...scope,
      accountRoles: books.rolesIn(...NET_ASSETS),
    }),
    liabilitiesAndNetAssets: books.figure("through", "credit", {
      ...scope,
      accountRoles: books
        .rolesIn("liability", ...NET_ASSETS)
        .filter((one) => !(whole && one === LOANS_OWING)),
    }),
    designations: whole ? report.designations : [],
    notDesignatedCents: without.cents - designatedCents,
    shortfallCents:
      designatedCents > 0 ? Math.max(0, designatedCents - without.cents) : 0,
    loans: whole ? loans : [],
    leftOut:
      books.accountsIn([...assetRoles, ...liabilityRoles]).length - shown,
  };
}

export interface Columns {
  without: Figure;
  with: Figure;
  total: Figure;
}

export interface ColumnRow {
  account: ReportAccount;
  columns: Columns;
}

export function activities(report: AccountingReport, fundId?: string) {
  const books = booksOf(report);
  const scope = inFund(fundId);

  const columns = (span: Span, side: Side, asked: Asked): Columns => ({
    without: books.figure(span, side, {
      ...scope,
      ...asked,
      donorRestriction: "without_donor_restrictions",
    }),
    with: books.figure(span, side, {
      ...scope,
      ...asked,
      donorRestriction: "with_donor_restrictions",
    }),
    total: books.figure(span, side, { ...scope, ...asked }),
  });

  const accountRows = (
    side: Side,
    accountClass: AccountClass,
    asked: Asked = {},
  ): ColumnRow[] =>
    books
      .rowsOf("within", side, books.rolesIn(accountClass), {
        ...scope,
        ...asked,
      })
      .map(({ account }) => ({
        account,
        columns: columns("within", side, {
          ...asked,
          accountId: account.accountId,
        }),
      }));

  const classTotal = (side: Side, ...wanted: readonly AccountClass[]) =>
    columns("within", side, { accountRoles: books.rolesIn(...wanted) });

  const income = accountRows("credit", "revenue");
  const reductions = accountRows("credit", "reduction_of_contributions");
  const releases = accountRows("credit", "reclassification");

  const transfers = accountRows("credit", "transfer").filter(
    ({ columns: { without, with: restricted } }) =>
      without.cents !== 0 || restricted.cents !== 0,
  );

  const expenses = EXPENSE_FUNCTIONS.map((expenseFunction): ExpenseGroup => ({
    expenseFunction,
    accounts: accountRows("debit", "expense", { expenseFunction }),
    columns: columns("within", "debit", {
      accountRoles: books.rolesIn("expense"),
      expenseFunction,
    }),
  })).filter(({ accounts }) => accounts.length > 0);

  const shown = new Set(
    [
      ...income,
      ...reductions,
      ...releases,
      ...transfers,
      ...expenses.flatMap(({ accounts }) => accounts),
    ].map(({ account }) => account.accountId),
  );

  const beginsWithTheBooks = report.firstMonth === report.openingDate;

  return {
    income,
    reductions,
    incomeTotal: classTotal("credit", "revenue", "reduction_of_contributions"),
    releases,
    releasesTotal: classTotal("credit", "reclassification"),
    transfers,
    transfersTotal: classTotal("credit", "transfer"),
    expenses,
    expensesTotal: classTotal("debit", "expense"),
    change: classTotal("credit", ...ACTIVITY),
    start: beginsWithTheBooks
      ? columns("within", "credit", {
          accountRoles: books.rolesIn("net_assets"),
        })
      : columns("before", "credit", {
          accountRoles: books.rolesIn(...NET_ASSETS),
        }),
    end: columns("through", "credit", {
      accountRoles: books.rolesIn(...NET_ASSETS),
    }),
    leftOut: books.accountsIn(books.rolesIn(...ACTIVITY)).length - shown.size,
  };
}

export interface ExpenseGroup {
  expenseFunction: ExpenseFunction;
  accounts: ColumnRow[];
  columns: Columns;
}

export interface FundActivity {
  fund: ReportFund;
  income: Figure;
  releases: Figure;
  transfers: Figure;
  expenses: Figure;
  change: Figure;
  end: Figure;
}

export function activitiesByFund(report: AccountingReport): FundActivity[] {
  const books = booksOf(report);

  return report.funds.flatMap((fund) => {
    const scope = { fundId: fund.fundId };

    const within = (side: Side, ...wanted: readonly AccountClass[]) =>
      books.figure("within", side, {
        ...scope,
        accountRoles: books.rolesIn(...wanted),
      });

    const netAssets = { ...scope, accountRoles: books.rolesIn(...NET_ASSETS) };

    return books.isUsed("through", netAssets)
      ? [
          {
            fund,
            income: within("credit", "revenue", "reduction_of_contributions"),
            releases: within("credit", "reclassification"),
            transfers: within("credit", "transfer"),
            expenses: within("debit", "expense"),
            change: within("credit", ...ACTIVITY),
            end: books.figure("through", "credit", netAssets),
          },
        ]
      : [];
  });
}
