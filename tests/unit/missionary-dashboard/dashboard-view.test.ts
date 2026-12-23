import { describe, expect, it } from "vitest";

import { buildMissionaryDashboardView } from "../../../packages/missionary/components/dashboard-view";

/**
 * The dashboard-home presenter selects real values from the missionary portal
 * snapshot, with no mock fallbacks and no hardcoded support figures. An absent
 * snapshot yields empty selections (the component renders empty states),
 * never fake numbers.
 */

type PortalSnapshot = NonNullable<
  Parameters<typeof buildMissionaryDashboardView>[0]
>;

type SnapshotOverrides = Pick<PortalSnapshot, "support">;

function snapshot(overrides: SnapshotOverrides = {}): PortalSnapshot {
  return {
    support: {
      goalCents: 500_000,
      goalCurrency: "USD",
      recurringCurrency: "USD",
      raisedCents: 200_000,
      recurringMonthlyCents: 150_000,
      percentFunded: 30,
      activeDonorCount: 3,
      giftCount: 7,
      lastGiftAt: null,
    },
    ministryUpdates: [
      {
        id: "u1",
        excerpt: "Reached a milestone",
        postType: "Update",
        imageUrl: null,
        createdAt: "2026-07-01",
        title: "Milestone reached",
        visibility: "public",
        status: "published",
        engagementCount: 0,
      },
    ],
    ...overrides,
  };
}

describe("buildMissionaryDashboardView", () => {
  it("returns empty selections (no fake numbers) when there is no snapshot", () => {
    const view = buildMissionaryDashboardView(undefined);
    expect(view.support).toBeNull();
    expect(view.updates).toEqual([]);
  });

  it("measures the monthly goal against committed monthly support", () => {
    const view = buildMissionaryDashboardView(snapshot());
    expect(view.support).toEqual({
      goalCents: 500_000,
      goalCurrency: "USD",
      monthlyCommittedCurrency: "USD",
      monthlyCommittedCents: 150_000,
      remainingCents: 350_000,
      percentFunded: 30,
      giftCount: 7,
      activeDonorCount: 3,
      hasGoal: true,
    });
  });

  it("has no comparison when the goal is zero or unqualified", () => {
    const over = buildMissionaryDashboardView(
      snapshot({
        support: {
          goalCents: 0,
          raisedCents: 1000,
          recurringMonthlyCents: 1000,
          percentFunded: 0,
          activeDonorCount: 0,
          giftCount: 1,
          lastGiftAt: null,
        },
      }),
    );

    expect(over.support?.remainingCents).toBeNull();
    expect(over.support?.percentFunded).toBeNull();
    expect(over.support?.hasGoal).toBe(false);
  });

  it("maps ministry updates to excerpt content + raw createdAt (component formats)", () => {
    const view = buildMissionaryDashboardView(snapshot());
    expect(view.updates).toEqual([
      {
        id: "u1",
        title: "Milestone reached",
        content: "Reached a milestone",
        createdAt: "2026-07-01",
      },
    ]);
  });
});
