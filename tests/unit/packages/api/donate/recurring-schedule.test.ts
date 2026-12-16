import { describe, expect, it } from "vitest";

import { previewMonthlySchedule } from "@asym/api/donate/recurring-schedule";

describe("monthly giving in the organization's giving time zone", () => {
  it.each([
    [
      "UTC",
      "0000-01-31T12:00:00Z",
      "0000-01-31",
      "0000-02-29",
      "0000-03-31",
      "0000-04-30",
    ],
    [
      "UTC",
      "0099-01-31T12:00:00Z",
      "0099-01-31",
      "0099-02-28",
      "0099-03-31",
      "0099-04-30",
    ],
    [
      "America/Los_Angeles",
      "2027-02-01T07:59:59Z",
      "2027-01-31",
      "2027-02-28",
      "2027-03-31",
      "2027-04-30",
    ],
    [
      "Asia/Bangkok",
      "2028-01-30T17:00:00Z",
      "2028-01-31",
      "2028-02-29",
      "2028-03-31",
      "2028-04-30",
    ],
    [
      "America/New_York",
      "2027-03-14T07:00:00Z",
      "2027-03-14",
      "2027-04-14",
      "2027-05-14",
      "2027-06-14",
    ],
    [
      "Pacific/Auckland",
      "2027-12-30T12:00:00Z",
      "2027-12-31",
      "2028-01-31",
      "2028-02-29",
      "2028-03-31",
    ],
  ])(
    "keeps the original day in %s at %s",
    (zone, instant, todayDate, nextDate, second, third) => {
      expect(previewMonthlySchedule(zone, new Date(instant), 4321)).toEqual({
        todayDate,
        nextDate,
        thenDates: [second, third],
        amountCents: 4321,
      });
    },
  );

  it.each([0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
    "refuses %s cents",
    (amount) => {
      expect(() => previewMonthlySchedule("UTC", new Date(), amount)).toThrow(
        RangeError,
      );
    },
  );

  it("does not substitute a server date for an unknown giving zone", () => {
    expect(() =>
      previewMonthlySchedule("Not/A_Zone", new Date(), 1000),
    ).toThrow(RangeError);
  });
});
