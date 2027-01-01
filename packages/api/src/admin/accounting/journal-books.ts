import { compareTexts } from "./journal-order";

import type {
  ProviderAccount,
  JournalMapping,
  JournalRole,
} from "./journal-input";
import type { ReportWait } from "./journal-waits";

export type FundDimension =
  JournalMapping["funds"][number]["dimensions"][number];

export interface FundPresentation {
  readonly label: string;
  readonly dimensions: readonly FundDimension[];
}

interface BookRules {
  readonly dimensionsPerLine: number;
  readonly isAllowed: (account: ProviderAccount) => boolean;
}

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
    report("foreign_currency", { accountId: account.id });
  }
};

export const openBooks = (
  mapping: JournalMapping,
  rules: BookRules,
  report: ReportWait,
) => {
  const accountOf = (
    role: JournalRole,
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

    if (bound.length > 1) {
      report("account_ambiguous", subject);

      return null;
    }

    if (chosen === undefined || (fundId === null && chosen.fundId !== null)) {
      report("account_missing", subject);

      return null;
    }

    if (!rules.isAllowed(chosen.account)) {
      report("account_not_allowed", { role, accountId: chosen.account.id });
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

    if (mapping.fundsAre === "descriptions" && repeated.length === 0) {
      return { label: fund.label, dimensions: [] };
    }

    const { dimensions, label } = fund;
    const categories = new Set(dimensions.map(({ categoryId }) => categoryId));

    if (dimensions.length === 0) {
      report("dimension_missing", { fundId });
    }

    if (
      repeated.length > 0 ||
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

  return { accountOf, fundOf };
};

export type OpenBooks = ReturnType<typeof openBooks>;
