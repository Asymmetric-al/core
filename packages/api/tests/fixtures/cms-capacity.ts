import type { BudgetName } from "@asym/lib/cms/capacity-profile";
import { onTestFinished, vi } from "vitest";

export const BROKEN_LIMITS = [0, undefined, Number.NaN];

async function freshBudgets() {
  vi.resetModules();
  onTestFinished(() => {
    vi.resetModules();
  });

  const { CAPACITY_PROFILE: profile } =
    await import("@asym/lib/cms/capacity-profile");

  return profile.budgets;
}

export async function loadWithLimits<Loaded>(
  limits: [BudgetName, number][],
  load: () => Promise<Loaded>,
) {
  const budgets = await freshBudgets();

  for (const [name, limit] of limits) {
    Object.assign(budgets[name], { limit });
  }

  return await load();
}

export async function loadWithEveryLimit<Loaded>(
  limit: (typeof BROKEN_LIMITS)[number],
  load: () => Promise<Loaded>,
) {
  for (const budget of Object.values(await freshBudgets())) {
    Object.assign(budget, { limit });
  }

  return await load();
}
