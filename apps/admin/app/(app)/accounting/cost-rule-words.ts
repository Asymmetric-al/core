import type { CostFund } from "@asym/api/admin/accounting/answer";
import {
  ACTIVITY_REGIONS,
  EXPENSE_FUNCTIONS,
} from "@asym/api/admin/accounting/expense-answers";
import type {
  CostRule,
  NativeChoices,
} from "@asym/api/admin/accounting/native-choices";

import { PURPOSE_WORDS, REGION_WORDS } from "./entries-words";

import type { Choice } from "./choice-field";

export const COST_RULE_TITLE = "Fund for processing fees";

const LATER = "Not decided yet";

export const LATER_FUND = { value: "later", label: LATER };

export const COST_PURPOSES: readonly Choice[] = EXPENSE_FUNCTIONS.flatMap(
  (value) =>
    value === "shared_cost_pool"
      ? []
      : [{ value, label: PURPOSE_WORDS[value].question }],
);

export const COST_REGIONS: readonly Choice[] = ACTIVITY_REGIONS.map(
  (value) => ({
    value,
    label: REGION_WORDS[value].title,
    note: REGION_WORDS[value].note,
  }),
);

export function costRuleInWords(
  rule: CostRule | undefined,
  funds: readonly CostFund[],
) {
  if (!rule) {
    return LATER;
  }

  const fund = funds.find(({ fundId }) => fundId === rule.fund_id);

  return [
    fund?.name ?? "A fund that isn’t here anymore",
    PURPOSE_WORDS[rule.expense_function].title,
    REGION_WORDS[rule.activity_region].title,
  ].join(" · ");
}

const valuesOf = ({ processor_costs: rule }: NativeChoices) =>
  rule && [rule.fund_id, rule.expense_function, rule.activity_region].join(" ");

export const costRuleChanged = (from: NativeChoices, to: NativeChoices) =>
  valuesOf(from) !== valuesOf(to);
