import { describe, expect, it } from "vitest";

import {
  accessEnds,
  groupChanged,
} from "../../../../packages/api/src/admin/imports-migration/import-words";

describe("#2571 the words", () => {
  it.each([
    [
      "America/New_York",
      "2026-07-03T21:00:00.000Z",
      "3 July 2026, 5:00 PM Eastern Daylight Time",
    ],
    [
      "America/New_York",
      "2026-12-03T22:00:00.000Z",
      "3 December 2026, 5:00 PM Eastern Standard Time",
    ],
    [
      "America/New_York",
      "2026-11-01T05:30:00.000Z",
      "1 November 2026, 1:30 AM Eastern Daylight Time",
    ],
    [
      "America/New_York",
      "2026-11-01T06:30:00.000Z",
      "1 November 2026, 1:30 AM Eastern Standard Time",
    ],
    [
      "Asia/Bangkok",
      "2026-12-03T22:00:00.000Z",
      "4 December 2026, 5:00 AM Indochina Time",
    ],
    [
      "Antarctica/Troll",
      "2026-07-03T21:00:00.000Z",
      "3 July 2026, 11:00 PM GMT+02:00",
    ],
    [
      "Etc/UTC",
      "2026-12-03T22:00:00.000Z",
      "3 December 2026, 10:00 PM Coordinated Universal Time",
    ],
    [
      "Mars/Base",
      "2026-12-03T22:00:00.000Z",
      "3 December 2026, 10:00 PM Coordinated Universal Time",
    ],
  ])("name the date, the time and the zone in %s at %s", (zone, at, moment) => {
    expect(accessEnds(new Date(at), zone)).toBe(
      `Your access to start imports ends on ${moment}.`,
    );
  });

  it("give both counts of a group", () => {
    expect(groupChanged("New", 1980, 1975)).toBe(
      "New: 1,980 before, 1,975 now",
    );
  });
});
