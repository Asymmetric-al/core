import { describe, expect, it } from "vitest";

import {
  toDonorHistoryTransaction,
  toDonorHistoryTransactions,
} from "../../../../packages/database/collections/donor-history";

const gift = {
  id: "gift-1",
  date: "2026-05-01T15:00:00.000Z",
  amount: 50,
  designation: {
    name: "Nairobi Water Wells",
    type: "fund" as const,
    avatarUrl: null,
  },
  missionary: {
    id: "m-1",
    name: "Jordan Hale",
    avatarUrl: "https://images.unsplash.com/photo-1",
  },
  fund: { id: "f-1", name: "Nairobi Water Wells" },
  type: "Recurring" as const,
  method: "Card",
  status: "Paid" as const,
};

describe("donor history rows", () => {
  it("retains the original amount, currency and refund and identifies the bounded history window", () => {
    const donations = [
      { ...gift, currency: "CAD", refundedAmount: 12.25 },
      { ...gift, id: "older", date: "2025-12-31" },
    ];

    const [newer, older] = toDonorHistoryTransactions({
      donations,
      donationsComplete: false,
    });

    expect(newer).toMatchObject({
      amount: 50,
      currency: "CAD",
      refundedAmount: 12.25,
    });
    expect(newer?.olderGiftsOmitted).toBeFalsy();
    expect(older?.olderGiftsOmitted).toBe(true);
    expect(
      toDonorHistoryTransactions({ donations })[1]?.olderGiftsOmitted,
    ).toBeFalsy();
  });

  it("gives the marker of a cut list the stored day of the cut, not the day the oldest gift shows", () => {
    const donations = [
      gift,
      { ...gift, id: "older", date: "2025-12-31T17:30:00.000Z" },
    ];

    const [newer, older] = toDonorHistoryTransactions({
      donations,
      donationsComplete: false,
      donationsCutDay: "2026-01-01",
    });

    expect(older).toMatchObject({
      olderGiftsOmitted: true,
      olderGiftsCutDay: "2026-01-01",
    });
    expect(newer).not.toHaveProperty("olderGiftsCutDay");
    expect(
      toDonorHistoryTransactions({ donations, donationsComplete: false })[1],
    ).not.toHaveProperty("olderGiftsCutDay");
  });

  it("names the missionary a gift supports and the fund separately", () => {
    expect(toDonorHistoryTransaction(gift)).toEqual({
      id: "gift-1",
      date: "2026-05-01T15:00:00.000Z",
      amount: 50,
      recipient: "Jordan Hale",
      recipientAvatar: "https://images.unsplash.com/photo-1",
      fund: "Nairobi Water Wells",
      type: "Recurring",
      method: "Card",
      status: "Paid",
    });
  });

  it("falls back to the designation when a gift supports a fund only", () => {
    expect(
      toDonorHistoryTransaction({
        ...gift,
        missionary: null,
        status: "Refunded",
      }),
    ).toMatchObject({
      recipient: "Nairobi Water Wells",
      recipientAvatar: undefined,
      fund: "Nairobi Water Wells",
      status: "Refunded",
    });
  });

  it("keeps the fund empty when a gift went to a worker with no fund", () => {
    expect(toDonorHistoryTransaction({ ...gift, fund: null })).toMatchObject({
      recipient: "Jordan Hale",
      fund: null,
    });
  });

  it("passes on that a gift was given anonymously, and claims nothing when the portal does not say", () => {
    expect(
      toDonorHistoryTransaction({ ...gift, isAnonymous: true }),
    ).toMatchObject({ isAnonymous: true });
    expect(toDonorHistoryTransaction(gift)).not.toHaveProperty("isAnonymous");
  });
});
