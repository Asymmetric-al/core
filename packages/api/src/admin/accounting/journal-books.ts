import { compareTexts } from "./journal-order";
import { STRIPE_BALANCE } from "./journal-shares";

import type { ProviderRules } from "./journal-draft";
import type {
  ProviderAccount,
  JournalMapping,
  BoundRole,
} from "./journal-input";
import type { ReportWait } from "./journal-waits";

export type FundDimension =
  JournalMapping["funds"][number]["dimensions"][number];

export interface FundPresentation {
  readonly label: string;
  readonly dimensions: readonly FundDimension[];
}

type BookRules = Pick<
  ProviderRules,
  "accountProblems" | "bankAccounts" | "dimensionsPerLine" | "isNamed"
>;

const isSameCurrency = (left: string, right: string) =>
  left.toUpperCase() === right.toUpperCase();

export const checkAccount = (
  account: ProviderAccount,
  currency: string,
  report: ReportWait,
) => {
  if (!account.active) {
    report("account_not_active", { accountId: account.id });
  }

  if (
    account.currency !== null &&
    !isSameCurrency(account.currency, currency)
  ) {
    report("account_in_other_currency", { accountId: account.id });
  }
};

const isSameAccount = (left: ProviderAccount, right: ProviderAccount) =>
  left.id.toLowerCase() === right.id.toLowerCase();

export const openBooks = (
  mapping: JournalMapping,
  rules: BookRules,
  report: ReportWait,
) => {
  const isUsedElsewhere = (balance: ProviderAccount) =>
    rules.bankAccounts.some((account) => isSameAccount(account, balance)) ||
    mapping.accounts.some(
      ({ account, role }) =>
        role !== STRIPE_BALANCE && isSameAccount(account, balance),
    );

  const accountOf = (
    role: BoundRole,
    fundId: string | null,
  ): ProviderAccount | null => {
    const bound = mapping.accounts.filter(
      (binding) =>
        binding.role === role &&
        (fundId === null ||
          binding.fundId === null ||
          binding.fundId === fundId),
    );

    const [chosen] = bound;
    const subject = { role, ...(fundId !== null && { fundId }) };

    if (
      role === STRIPE_BALANCE &&
      (bound.length > 1 || bound.some((binding) => binding.fundId !== null))
    ) {
      report("stripe_balance_by_fund", { role });

      return null;
    }

    if (bound.length > 1) {
      report("account_ambiguous", subject);

      return null;
    }

    if (chosen === undefined) {
      report("account_missing", subject);

      return null;
    }

    for (const reason of rules.accountProblems(chosen.account, role)) {
      report(reason, { role, accountId: chosen.account.id });
    }

    if (role === STRIPE_BALANCE && isUsedElsewhere(chosen.account)) {
      report("stripe_balance_shared", { role, accountId: chosen.account.id });
    }

    checkAccount(chosen.account, mapping.currency, report);

    return chosen.account;
  };

  const fundOf = (fundId: string): FundPresentation | null => {
    const [fund, ...repeated] = mapping.funds.filter(
      (candidate) => candidate.fundId === fundId,
    );

    if (fund === undefined) {
      report("fund_missing", { fundId });

      return null;
    }

    if (repeated.length > 0) {
      report("fund_repeated", { fundId });

      return null;
    }

    if (mapping.fundsAre === "descriptions") {
      return { label: fund.label, dimensions: [] };
    }

    const { dimensions, label } = fund;
    const categories = new Set(dimensions.map(({ categoryId }) => categoryId));

    if (
      dimensions.length === 0 ||
      dimensions.some((dimension) => !rules.isNamed(dimension))
    ) {
      report("dimension_missing", { fundId });
    }

    if (
      dimensions.length > rules.dimensionsPerLine ||
      categories.size < dimensions.length
    ) {
      report("dimension_ambiguous", { fundId });
    }

    if (dimensions.some(({ active }) => !active)) {
      report("dimension_not_active", { fundId });
    }

    return {
      label,
      dimensions: [...dimensions].sort((left, right) =>
        compareTexts(
          [left.categoryId ?? "", left.id],
          [right.categoryId ?? "", right.id],
        ),
      ),
    };
  };

  const checkNames = (
    funds: readonly { readonly fundId: string; readonly label: string }[],
  ) => {
    if (mapping.fundsAre === "dimensions") {
      return;
    }

    const seen = new Map<string, string>();

    for (const { fundId, label } of funds) {
      const other = seen.get(label);

      if (other !== undefined) {
        report("fund_names_equal", { fundId: other });
        report("fund_names_equal", { fundId });
      }

      seen.set(label, fundId);
    }
  };

  return { accountOf, checkNames, fundOf };
};

export type OpenBooks = ReturnType<typeof openBooks>;
