import { describe, expect, it, vi } from "vitest";

vi.mock("@asym/database/hooks", () => ({
  useDonorHistoryTransactions: () => ({ data: [], isLoading: false }),
}));

const { givenThisYear, lastSupported, supportedMissionaries } =
  await import("../../../../apps/donor/features/donor/components/overview/overview-model");
const { monthlyGivingSeries, receiptPendingNote, unsettledNote, yearSummary } =
  await import("../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content");

const NOW = new Date(2026, 10, 11, 12);
const jordan = { id: "m-jordan", name: "Jordan Hale", avatarUrl: null };

const gift = (status: string, overrides: Record<string, unknown> = {}) => ({
  id: `d-${status}`,
  date: "2026-11-05T15:00:00.000Z",
  amountCents: 5_000,
  amount: 50,
  currency: "usd",
  status,
  type: "One-Time",
  method: "Card",
  receiptUrl: null,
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

const snapshot = (donations: unknown[]) =>
  ({
    donations,
    recurringGifts: [],
    donationsComplete: true,
    summary: { statementYears: [] },
  }) as never;

describe("AL-2681 WP8b PR 2b Contradiction 2: only Paid (posted or legacy settled) gifts count in totals; Received (awaiting review) and failed gifts count nowhere", () => {
  it("the overview excludes a Received (awaiting review) gift and counts only Paid gifts", () => {
    const portal = snapshot([
      gift("Received"),
      gift("Failed", { id: "d-failed" }),
    ]);
    expect(givenThisYear(portal, NOW)).toMatchObject({
      paid: 0,
      paidCount: 0,
    });
    expect(lastSupported(portal)).toBeNull();
    expect(supportedMissionaries(portal, NOW)).toEqual([]);

    const paidPortal = snapshot([
      gift("Paid"),
      gift("Received", { id: "d-r" }),
    ]);
    expect(givenThisYear(paidPortal, NOW)).toMatchObject({
      paid: 50,
      paidCount: 1,
    });
    expect(lastSupported(paidPortal)).toEqual(jordan);
    expect(supportedMissionaries(paidPortal, NOW)).toEqual([jordan]);
  });

  it("the history excludes Received (awaiting review) gifts from the month's giving and the year's sentence", () => {
    const transactions = [
      { date: "2026-11-05T15:00:00.000Z", amount: 50, status: "Received" },
      { date: "2026-11-06T15:00:00.000Z", amount: 20, status: "Failed" },
      { date: "2026-11-07T15:00:00.000Z", amount: 30, status: "Paid" },
    ];
    expect(monthlyGivingSeries(transactions, "2026")[10]!.amount).toBe(30);
    expect(
      yearSummary(
        [
          { recipient: "Jordan Hale", amount: 50, status: "Received" },
          { recipient: "Field Team 1", amount: 20, status: "Failed" },
        ] as never,
        "2026",
        "2026",
      ),
    ).toBe("You haven’t made a gift in 2026 yet.");
  });
});

describe("AL-2681 WP8b PR 2b Contradiction 2: a Received (awaiting review) gift is listed under Not counted", () => {
  it("the Not counted note names received awaiting review alongside processing, failed and refunded gifts, and receiptPendingNote is null", () => {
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
    expect(receiptPendingNote(year)).toBeNull();
    expect(receiptPendingNote([gift("Paid")])).toBeNull();
  });
});
