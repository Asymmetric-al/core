import { expect, test, vi } from "vitest";
import { monthlyGivingSeries } from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content";

vi.mock("@asym/database/hooks", () => ({
  useDonorHistoryTransactions: () => ({ data: [], isLoading: false }),
}));

test("deducts a dispute reversal from the gift's month", () => {
  const months = monthlyGivingSeries(
    [
      {
        date: "2026-11-07",
        amount: 100,
        status: "Paid",
        reversedAmountCents: 3500,
      },
    ],
    "2026",
  );

  expect(months[10]?.amount).toBe(65);
});
