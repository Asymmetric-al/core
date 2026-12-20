import type { DonorHistoryTransaction as Transaction } from "@asym/database/hooks";
import { describe, expect, it } from "vitest";

const { yearSummary } =
  await import("../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content");

const gift = (
  date: string,
  recipient: string,
  amount: number,
  status: Transaction["status"] = "Paid",
): Transaction => ({
  id: date,
  date,
  recipient,
  amount,
  status,
  type: "One-Time",
  method: "Card",
  fund: null,
});

const unpaid: Transaction["status"][] = ["Processing", "Failed", "Refunded"];

// The total sits right above this sentence, so the sentence says what the
// number doesn't: how many gifts, and to whom.
describe("yearSummary", () => {
  it.each(unpaid)(
    "acknowledges a %s record even when no gift counts toward the paid total",
    (status) => {
      expect(
        yearSummary(
          [gift("2026-11-05", "Community Water", 15, status)],
          "2026",
          "2026",
        ),
      ).toBe("No paid gifts in 2026.");
    },
  );

  it("counts the gifts and names who they went to, without repeating the total", () => {
    const summary = yearSummary(
      [
        gift("2026-10-01", "Jordan Hale", 50),
        gift("2026-10-05", "Jordan Hale", 50),
        gift("2026-10-10", "Nairobi Water Wells", 34),
      ],
      "2026",
      "2026",
    );

    expect(summary).toBe(
      "3 gifts to Jordan Hale and Nairobi Water Wells so far this year.",
    );
    expect(summary).not.toContain("$");
  });

  it("uses the past tense for an earlier year", () => {
    expect(
      yearSummary([gift("2025-10-01", "Jordan Hale", 50)], "2025", "2026"),
    ).toBe("1 gift to Jordan Hale in 2025.");
  });
});
