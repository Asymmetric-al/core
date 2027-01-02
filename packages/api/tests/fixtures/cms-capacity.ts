import type { BudgetName } from "@asym/lib/cms/capacity-profile";
import { onTestFinished, vi } from "vitest";

export async function loadWithLimits<Loaded>(
  limits: [BudgetName, number][],
  load: () => Promise<Loaded>,
) {
  vi.resetModules();
  onTestFinished(() => {
    vi.resetModules();
  });

  const { CAPACITY_PROFILE: profile } =
    await import("@asym/lib/cms/capacity-profile");

  for (const [name, limit] of limits) {
    Object.assign(profile.budgets[name], { limit });
  }

  return await load();
}
