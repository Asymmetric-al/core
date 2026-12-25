import { describe, expect, it } from "vitest";

import {
  accessEnds,
  groupChanged,
} from "../../../../packages/api/src/admin/imports-migration/import-words";

const MOMENT = new Date("2026-12-03T22:00:00.000Z");

describe("#2571 the words", () => {
  it.each([
    ["America/New_York", "3 December 2026, 5:00 PM Eastern Time"],
    ["Asia/Bangkok", "4 December 2026, 5:00 AM Indochina Time"],
    ["Etc/UTC", "3 December 2026, 10:00 PM Coordinated Universal Time"],
    ["Mars/Base", "3 December 2026, 10:00 PM Coordinated Universal Time"],
  ])("name the date, the time and the zone in %s", (zone, moment) => {
    expect(accessEnds(MOMENT, zone)).toBe(
      `Your access to start imports ends on ${moment}.`,
    );
  });

  it("give both counts of a group", () => {
    expect(groupChanged("New", 1980, 1975)).toBe(
      "New: 1,980 before, 1,975 now",
    );
  });
});
