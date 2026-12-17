import { getDemoDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/demo-snapshot";
import type {
  DonorPortalDonation,
  DonorHistoryTransaction,
} from "@asym/database/hooks";
import { assert, describe, expect, it } from "vitest";

const { givenThisYear, lastSupported, supportedMissionaries } =
  await import("../../../../apps/donor/features/donor/components/overview/overview-model");

const { monthlyGivingSeries, unsettledNote, yearSummary } =
  await import("../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content");

const NOW = new Date(2026, 10, 11, 12);
const jordan = { id: "m-jordan", name: "Jordan Hale", avatarUrl: null };

const gift = (
  status: DonorPortalDonation["status"],
  overrides: Partial<DonorPortalDonation> = {},
): DonorPortalDonation => ({
  id: `d-${status}`,
  date: "2026-11-05T15:00:00.000Z",
  amountCents: 5000,
  amount: 50,
  currency: "usd",
  status,
  type: "One-Time",
  method: "Card",
  statementYear: null,
  designation: {
    id: "m-jordan",
    name: "Jordan Hale",
    type: "missionary",
    avatarUrl: null,
  },
  missionary: jordan,
  fund: null,
  ...overrides,
});

function snapshot(donations: DonorPortalDonation[]) {
  const portal = getDemoDonorPortalSnapshot(
    "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a",
  );

  return {
    ...portal,
    donations,
    recurringGifts: [],
    donationsComplete: true,
    summary: { ...portal.summary, statementYears: [] },
  };
}

describe("AL-2681 WP8b PR 2b Contradiction 2: only Paid (posted or legacy settled) gifts count in totals; Received (awaiting review) and failed gifts count nowhere", () => {
  it("the overview excludes a Received (awaiting review) gift and counts only Paid gifts", () => {
    const portal = snapshot([
      gift("Received"),
      gift("Failed", { id: "d-failed" }),
    ]);

    expect(givenThisYear(portal, NOW)).toMatchObject({
      totals: [{ currency: "USD", paidUnits: 0 }],
      paidCount: 0,
    });
    expect(lastSupported(portal)).toBeNull();
    expect(supportedMissionaries(portal, NOW)).toEqual([]);

    const paidPortal = snapshot([
      gift("Paid"),
      gift("Received", { id: "d-r" }),
    ]);

    expect(givenThisYear(paidPortal, NOW)).toMatchObject({
      totals: [{ currency: "USD", paidUnits: 5000 }],
      paidCount: 1,
    });
    expect(lastSupported(paidPortal)).toEqual(jordan);
    expect(supportedMissionaries(paidPortal, NOW)).toEqual([jordan]);
  });

  it("the history excludes Received (awaiting review) gifts from the month's giving and the year's sentence", () => {
    const transactions: Parameters<typeof monthlyGivingSeries>[0] = [
      { date: "2026-11-05T15:00:00.000Z", amount: 50, status: "Received" },
      { date: "2026-11-06T15:00:00.000Z", amount: 20, status: "Failed" },
      { date: "2026-11-07T15:00:00.000Z", amount: 30, status: "Paid" },
    ];

    const entry = monthlyGivingSeries(transactions, "2026")[10];
    assert.isDefined(entry);
    expect(entry.amount).toBe(30);

    const unpaid: DonorHistoryTransaction[] = [
      {
        id: "d-received",
        date: "2026-11-05T15:00:00.000Z",
        recipient: "Jordan Hale",
        amount: 50,
        status: "Received",
        fund: null,
        type: "One-Time",
        method: "Card",
      },
      {
        id: "d-failed",
        date: "2026-11-06T15:00:00.000Z",
        recipient: "Field Team 1",
        amount: 20,
        status: "Failed",
        fund: null,
        type: "One-Time",
        method: "Card",
      },
    ];

    expect(yearSummary(unpaid, "2026", "2026")).toBe("No paid gifts in 2026.");
  });
});

describe("AL-2681 WP8b PR 2b Contradiction 2: a Received (awaiting review) gift is listed under Not counted", () => {
  it("the Not counted note names received awaiting review alongside processing, failed and refunded gifts", () => {
    const year = [
      gift("Received"),
      gift("Processing", { id: "d-p" }),
      gift("Failed", { id: "d-f" }),
    ];

    expect(unsettledNote(year)).toBe(
      "1 received, awaiting review · 1 processing · 1 failed",
    );
    expect(unsettledNote([gift("Received")])).toBe(
      "1 received, awaiting review",
    );
    expect(unsettledNote([gift("Paid")])).toBeNull();
  });
});
