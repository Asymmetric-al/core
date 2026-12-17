import { describe, expect, it } from "vitest";

import { receiptPollInterval } from "../../../../../apps/admin/app/(app)/contributions/contribution-detail-query";

describe("the gift detail's receipt polling (AL-2681)", () => {
  it("polls a queued receipt after 5, 10, 20, 30 and 60 seconds, then stops", () => {
    const tracker = { state: null, since: 0 };

    const delays = [1, 2, 3, 4, 5, 6].map((updates) =>
      receiptPollInterval(tracker, "queued", updates),
    );

    expect(delays).toEqual([5000, 10_000, 20_000, 30_000, 60_000, false]);
  });

  it("starts the schedule again when the receipt moves from queued to sending, and stops once it is sent", () => {
    const tracker = { state: null, since: 0 };

    expect(receiptPollInterval(tracker, "queued", 1)).toBe(5000);
    expect(receiptPollInterval(tracker, "queued", 2)).toBe(10_000);
    expect(receiptPollInterval(tracker, "sending", 3)).toBe(5000);
    expect(receiptPollInterval(tracker, "sending", 4)).toBe(10_000);
    expect(receiptPollInterval(tracker, "sent", 5)).toBe(false);
  });

  it.each([
    "held",
    "owed",
    "sent",
    "failed",
    "unknown",
    "withheld",
    "not_due",
    null,
  ] as const)(
    "does not poll a receipt whose state is %s, because nothing will change it without staff",
    (state) => {
      expect(receiptPollInterval({ state: null, since: 0 }, state, 1)).toBe(
        false,
      );
    },
  );

  it("asks the same answer twice for the same fetch, so a repeated call does not advance the schedule", () => {
    const tracker = { state: null, since: 0 };

    expect(receiptPollInterval(tracker, "queued", 1)).toBe(5000);
    expect(receiptPollInterval(tracker, "queued", 1)).toBe(5000);
    expect(receiptPollInterval(tracker, "queued", 2)).toBe(10_000);
  });
});
