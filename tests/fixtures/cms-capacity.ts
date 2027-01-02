import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import type { BudgetName } from "@asym/lib/cms/capacity-profile";
import { onTestFinished } from "vitest";

export { loadWithLimits } from "../../packages/api/tests/fixtures/cms-capacity";

export function setLimitForTest(name: BudgetName, limit: number) {
  const budget = CAPACITY_PROFILE.budgets[name];
  const original = budget.limit;
  Object.assign(budget, { limit });
  onTestFinished(() => {
    Object.assign(budget, { limit: original });
  });
}
