import type { AccountClass } from "./reports-answer";
import type { ExportedYear, StartFigure } from "./auditor-export-rows";

const ACTIVITY: ReadonlySet<AccountClass> = new Set([
  "revenue",
  "reduction_of_contributions",
  "reclassification",
  "transfer",
  "expense",
]);

export const EARLIER_RESULTS = {
  account_id: null,
  number: null,
  name: "Results of earlier years",
  role: "results_of_earlier_years",
  accountClass: "net_assets",
} as const;

export interface NamedAccount {
  readonly account_id: string | null;
  readonly number: string | null;
  readonly name: string;
  readonly role: string;
  readonly accountClass: AccountClass;
}

export interface TrialRow {
  readonly account: NamedAccount;
  readonly fund_id: string;
  readonly donor_restriction: string;
  readonly opening: number;
  readonly debits: number;
  readonly credits: number;
}

export const keyOf = (...parts: readonly (string | null)[]) =>
  parts.map((part) => part ?? "").join("\n");

export const inOrder = <Row>(
  rows: readonly Row[],
  keyIn: (row: Row) => string,
) =>
  rows
    .map((row) => ({ row, key: Buffer.from(keyIn(row)) }))
    .sort((one, other) => Buffer.compare(one.key, other.key))
    .map(({ row }) => row);

const lookup =
  <Found>(what: string, found: ReadonlyMap<string, Found>) =>
  (id: string) => {
    const one = found.get(id);

    if (one === undefined) {
      throw new Error(`The year doesn’t hold this ${what}: ${id}`);
    }

    return one;
  };

export function bookOf(exported: ExportedYear) {
  const classes = new Map(
    exported.roles.map((one) => [one.account_role, one.account_class]),
  );

  const classOf = lookup("account role", classes);

  const accountOf = lookup<NamedAccount & { account_id: string }>(
    "account",
    new Map(
      exported.accounts.map((account) => [
        account.account_id,
        { ...account, accountClass: classOf(account.role) },
      ]),
    ),
  );

  const fundOf = lookup(
    "fund",
    new Map(exported.funds.map((fund) => [fund.fund_id, fund])),
  );

  const nameOf = lookup(
    "person",
    new Map(exported.people.map(({ user_id, name }) => [user_id, name])),
  );

  const fundPlace = (id: string) => keyOf(fundOf(id).code, id);

  function trialBalance(): TrialRow[] {
    const rows = new Map<string, TrialRow>();

    const add = (row: TrialRow) => {
      const key = keyOf(
        row.account.number,
        row.account.account_id,
        fundPlace(row.fund_id),
        row.donor_restriction,
      );

      const held = rows.get(key);

      rows.set(key, {
        ...row,
        opening: (held?.opening ?? 0) + row.opening,
        debits: (held?.debits ?? 0) + row.debits,
        credits: (held?.credits ?? 0) + row.credits,
      });
    };

    for (const figure of exported.figures) {
      const account = accountOf(figure.account_id);
      const { fund_id, donor_restriction, before, debits, credits } = figure;
      const isActivity = ACTIVITY.has(account.accountClass);
      const place = { fund_id, donor_restriction };
      const within = { debits, credits };

      add({ ...place, ...within, account, opening: isActivity ? 0 : before });

      if (isActivity) {
        add({
          ...place,
          account: EARLIER_RESULTS,
          opening: before,
          debits: 0,
          credits: 0,
        });
      }
    }

    return inOrder([...rows], ([key]) => key).flatMap(([, row]) =>
      row.opening === 0 && row.debits === 0 && row.credits === 0 ? [] : row,
    );
  }

  return {
    accountOf,
    fundOf,
    fundPlace,
    nameOf,
    trialBalance,
  };
}

export type Book = ReturnType<typeof bookOf>;

export const restrictedAt = (row: ExportedYear["restrictions"][number]) =>
  row.before +
  row.opened +
  row.added +
  row.released +
  row.refunded +
  row.moved +
  row.other;

export const figureKey = (
  figure: Pick<
    StartFigure,
    "account_id" | "fund_id" | "donor_restriction" | "expense_function"
  >,
) =>
  keyOf(
    figure.account_id,
    figure.fund_id,
    figure.donor_restriction,
    figure.expense_function,
  );
