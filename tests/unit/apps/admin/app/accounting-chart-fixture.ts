import type {
  Account,
  AccountingChart,
  AccountKind,
} from "../../../../../packages/api/src/admin/accounting/chart-answer";
import type { ChartEntry } from "../../../../../packages/api/src/admin/accounting/native-choices";

export const ENTITY = "aaaaaaaa-0000-4000-8000-00000000000a";

const kind = (
  accountRole: AccountKind["accountRole"],
  accountClass: AccountKind["accountClass"],
  starterNumber: string,
  starterName: string,
  several = false,
): AccountKind => ({
  accountRole,
  accountClass,
  normalSide: "debit",
  donorRestrictions: ["not_applicable"],
  several,
  starterNumber,
  starterName,
});

export const KINDS: AccountKind[] = [
  kind("bank", "asset", "1000", "Bank account", true),
  kind("payable", "liability", "2000", "Bills to pay"),
  kind("contribution_income", "revenue", "4000", "Contributions"),
  kind("expense", "expense", "5000", "Expenses", true),
];

export const STARTER: ChartEntry[] = KINDS.map(
  ({ accountRole, starterNumber, starterName }) => ({
    accountRole,
    number: starterNumber,
    name: starterName,
  }),
);

export const ACCOUNTS: Account[] = STARTER.map((entry, index) => ({
  ...entry,
  accountId: `bbbbbbbb-0000-4000-8000-00000000000${index}`,
  revision: 1,
  retiredAt: null,
  kindIsFixed: false,
  fixedByBankAccount: null,
}));

export const NO_BOOKS: AccountingChart = {
  legalEntityId: ENTITY,
  state: "not_managed",
  today: "2026-12-24",
  kinds: KINDS,
  accounts: [],
  designations: [],
  designatedCents: "0",
  funds: [],
  feeCoverFund: null,
  policy: null,
};
