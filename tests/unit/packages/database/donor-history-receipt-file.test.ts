import { describe, expect, it } from "vitest";

import { toDonorHistoryTransaction } from "../../../../packages/database/collections/donor-history";

const gift = {
  id: "gift-1",
  date: "2026-05-01T15:00:00.000Z",
  amount: 50,
  designation: {
    name: "Nairobi Water Wells",
    type: "fund" as const,
    avatarUrl: null,
  },
  missionary: null,
  fund: null,
  type: "One-Time" as const,
  method: "Card",
  status: "Paid" as const,
  receiptUrl: null,
};

describe("AL-2681 P4b donor history rows carry the stored receipt file", () => {
  it("passes a ready or waiting stored file through to the row", () => {
    const url = "/api/donor/receipt-files/00000000-0000-4000-8000-000000000201";
    expect(
      toDonorHistoryTransaction({
        ...gift,
        receiptFile: { state: "ready", url },
      }).receiptFile,
    ).toEqual({ state: "ready", url });
    expect(
      toDonorHistoryTransaction({ ...gift, receiptFile: { state: "pending" } })
        .receiptFile,
    ).toEqual({ state: "pending" });
  });

  it("adds nothing to a row with no stored file", () => {
    const row = toDonorHistoryTransaction(gift);
    expect("receiptFile" in row).toBe(false);
    expect(row.receiptUrl).toBe(null);
  });
});

it("removes the legacy URL from a row awaiting reissue", () => {
  const row = toDonorHistoryTransaction({
    ...gift,
    receiptUrl: "/api/donor/receipts/gift-1",
    receiptFile: { state: "reissuing" },
  });
  expect(row.receiptFile).toEqual({ state: "reissuing" });
  expect(row.receiptUrl).toBeNull();
});
