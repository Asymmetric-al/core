import {
  CHART_REFUSED,
  ACCOUNT_CLASSES,
} from "@asym/api/admin/accounting/chart-answer";
import type {
  AccountClass,
  AccountKind,
} from "@asym/api/admin/accounting/chart-answer";
import type { AccountRole } from "@asym/api/admin/accounting/native-choices";

const CLASS_TITLES: Record<AccountClass, string> = {
  asset: "Assets",
  liability: "Liabilities",
  net_assets: "Net assets",
  revenue: "Income",
  reduction_of_contributions: "Reductions of contributions",
  reclassification: "Released from donor restrictions",
  transfer: "Moved between funds",
  expense: "Expenses",
};

const NUMBER = /^\d(?:[\d.-]{0,18}\d)?$/u;

const NAME_LIMIT = 120;

export const hasText = (text: string, limit: number) =>
  text.trim() !== "" &&
  !/\p{Cc}/u.test(text.trim()) &&
  (text.trim().match(/./gsu) ?? []).length <= limit;

export const nameProblem = (name: string) =>
  hasText(name, NAME_LIMIT) ? undefined : CHART_REFUSED.account_name_invalid;

export function numberProblem(number: string, others: readonly string[]) {
  if (!NUMBER.test(number.trim())) {
    return CHART_REFUSED.account_number_invalid;
  }

  return others.some((other) => other.trim() === number.trim())
    ? CHART_REFUSED.account_number_taken
    : undefined;
}

export const byClass = <Entry extends { accountRole: AccountRole }>(
  kinds: readonly AccountKind[],
  entries: readonly Entry[],
) =>
  ACCOUNT_CLASSES.map((accountClass) => ({
    accountClass,
    title: CLASS_TITLES[accountClass],
    entries: kinds
      .filter((kind) => kind.accountClass === accountClass)
      .flatMap((kind) =>
        entries.flatMap((entry) =>
          entry.accountRole === kind.accountRole ? [{ kind, entry }] : [],
        ),
      ),
  })).filter(({ entries: found }) => found.length > 0);
