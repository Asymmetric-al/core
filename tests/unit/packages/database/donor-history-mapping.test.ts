import { describe, expect, it, vi } from "vitest";

import { runSessionChangeCleanups } from "@asym/auth/client-session";
import { clearScopedBrowserStorage } from "@asym/database/document-storage";

import {
  getDonorHistoryDonorName,
  subscribeDonorHistoryDonorName,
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
      fund: null,
      status: "Refunded",
    });
  });

  it("surfaces donorName even when the signed-in donor has zero gifts", () => {
    expect(
      toDonorHistoryTransactions({
        profile: { displayName: "Avery Donor" },
        donations: [],
      }),
    ).toEqual([]);
    expect(getDonorHistoryDonorName()).toBe("Avery Donor");
  });

  it("clears cached donorName on session change and scoped browser cleanup", () => {
    toDonorHistoryTransactions({
      profile: { displayName: "Avery Donor" },
      donations: [],
    });
    expect(getDonorHistoryDonorName()).toBe("Avery Donor");

    const listener = vi.fn();
    const unsubscribe = subscribeDonorHistoryDonorName(listener);
    try {
      runSessionChangeCleanups();
      expect(getDonorHistoryDonorName()).toBeNull();
      expect(listener).toHaveBeenCalledTimes(1);

      toDonorHistoryTransactions({
        profile: { displayName: "Blake Donor" },
        donations: [],
      });
      expect(getDonorHistoryDonorName()).toBe("Blake Donor");

      clearScopedBrowserStorage();
      expect(getDonorHistoryDonorName()).toBeNull();
      expect(listener).toHaveBeenCalledTimes(3);
    } finally {
      unsubscribe();
    }
  });
});
