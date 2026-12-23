import { moneyProgress } from "./money-units";

import type { MissionaryPortalSnapshot } from "@asym/database/hooks";

/**
 * Pure presenter for the missionary dashboard home. Selects REAL values from
 * the (already server-redacted) portal snapshot — no mock fallbacks, no
 * hardcoded support figures. An absent snapshot yields empty selections so the
 * component can render honest empty states instead of fake numbers.
 */

export interface DashboardSupportView {
  goalCents: number | null | undefined;
  goalCurrency: string | null | undefined;
  monthlyCommittedCurrency: string | null | undefined;
  /** Active recurring pledges, normalised to a month. */
  monthlyCommittedCents: number | null | undefined;
  remainingCents: number | null;
  percentFunded: number | null;
  giftCount: number | undefined;
  activeDonorCount: number | undefined;
  hasGoal: boolean;
}

export interface DashboardUpdateView {
  id: string;
  title: string;
  content: string;
  createdAt: string | null;
}

interface MissionaryDashboardView {
  support: DashboardSupportView | null;
  updates: DashboardUpdateView[];
}

export function buildMissionaryDashboardView(
  snapshot: MissionaryPortalSnapshot | undefined | null,
): MissionaryDashboardView {
  const rawSupport = snapshot?.support ?? null;

  const progress = rawSupport
    ? moneyProgress(
        rawSupport.recurringMonthlyCents,
        rawSupport.recurringCurrency,
        rawSupport.goalCents,
        rawSupport.goalCurrency,
      )
    : null;

  const support: DashboardSupportView | null = rawSupport
    ? {
        goalCents: rawSupport.goalCents,
        goalCurrency: rawSupport.goalCurrency,
        monthlyCommittedCurrency: rawSupport.recurringCurrency,
        monthlyCommittedCents: rawSupport.recurringMonthlyCents,
        remainingCents: progress?.remaining ?? null,
        percentFunded: progress?.percent ?? null,
        giftCount: rawSupport.giftCount,
        activeDonorCount: rawSupport.activeDonorCount,
        hasGoal: progress !== null,
      }
    : null;

  const updates: DashboardUpdateView[] = (snapshot?.ministryUpdates ?? []).map(
    (update) => ({
      id: update.id,
      title: update.title,
      content: update.excerpt,
      createdAt: update.createdAt,
    }),
  );

  return { support, updates };
}
