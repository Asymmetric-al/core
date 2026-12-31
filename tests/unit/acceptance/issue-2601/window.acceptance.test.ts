import { describe, expect, it, test } from "vitest";

import {
  relativeDue,
  resultOf,
} from "../../../../packages/api/src/admin/imports-migration/import-list-words";
import {
  reversalMoment,
  reversalUntil,
} from "../../../../packages/api/src/admin/imports-migration/import-words";
import { discoverProgramSuites } from "../../../../scripts/github/run-realstack-shard.mjs";
import { memoryWorld } from "../issue-2557/memory-world";
import { describeWindow, WINDOW } from "./window-scenarios";

const NEW_YORK = "America/New_York";

describeWindow("#2601 the date until which an import can be taken back", () =>
  memoryWorld(),
);

test("#2601 runs the real-database suite in the integration job", () => {
  expect(discoverProgramSuites()).toContain(
    "tests/unit/acceptance/issue-2601/window.realstack.acceptance.test.ts",
  );
});

describe("#2601 the words of the date", () => {
  it.each([
    [
      "2026-12-03T22:00:00.000Z",
      NEW_YORK,
      "3 December 2026, 5:00 PM Eastern Time",
    ],
    [
      "2026-03-08T06:59:00.000Z",
      NEW_YORK,
      "8 March 2026, 1:59 AM Eastern Time",
    ],
    [
      "2026-03-08T07:00:00.000Z",
      NEW_YORK,
      "8 March 2026, 3:00 AM Eastern Time",
    ],
    [
      "2026-11-01T04:59:00.000Z",
      NEW_YORK,
      "1 November 2026, 12:59 AM Eastern Time",
    ],
    [
      "2026-11-01T07:00:00.000Z",
      NEW_YORK,
      "1 November 2026, 2:00 AM Eastern Time",
    ],
    [
      "2026-11-19T21:00:00.000Z",
      "Asia/Bangkok",
      "20 November 2026, 4:00 AM Indochina Time",
    ],
    [
      "2026-11-19T21:00:00.000Z",
      "UTC",
      "19 November 2026, 9:00 PM Coordinated Universal Time",
    ],
    [
      "2026-11-19T21:00:00.000Z",
      "No/Such_Zone",
      "19 November 2026, 9:00 PM Coordinated Universal Time",
    ],
  ])("says %s in %s", (deadline, zone, words) => {
    expect(reversalMoment(deadline, zone)).toBe(words);
  });

  it.each([
    ["2026-02-20T17:00:00.000Z", "22 March 2026, 1:00 PM Eastern Time"],
    ["2026-10-20T21:00:00.000Z", "19 November 2026, 4:00 PM Eastern Time"],
  ])(
    "stays 720 hours after %s when the clocks change in between",
    (finished, words) => {
      const end = new Date(finished);

      expect(
        resultOf(
          {
            outcomes: null,
            finished_at: finished,
            reversal_deadline: new Date(end.getTime() + WINDOW).toISOString(),
          },
          NEW_YORK,
          end,
        ),
      ).toMatchObject({ reversalDeadline: words, reversalHint: "in 30 days" });
      expect(reversalUntil(words)).toBe(
        `You can reverse this import until ${words}.`,
      );
      expect(reversalUntil(words, "in 30 days")).toBe(
        `You can reverse this import until ${words} (in 30 days).`,
      );
    },
  );

  it.each([
    ["30 days", "2026-10-20T21:00:00.000Z", "in 30 days"],
    ["1 day", "2026-11-18T21:00:00.000Z", "tomorrow"],
    ["the same day", "2026-11-19T05:00:00.000Z", "today"],
    ["5 hours", "2026-11-19T16:00:00.000Z", "today"],
  ])("hints at %s before the date", (_, now, hint) => {
    expect(
      relativeDue(
        new Date("2026-11-19T21:00:00.000Z"),
        new Date(now),
        NEW_YORK,
      ),
    ).toBe(hint);
  });

  it("follows the ministry's calendar when 5 hours lead into the next day", () => {
    expect(
      relativeDue(
        new Date("2026-11-20T07:00:00.000Z"),
        new Date("2026-11-20T02:00:00.000Z"),
        NEW_YORK,
      ),
    ).toBe("tomorrow");
  });

  it.each([0, 1])(
    "gives no hint once the time is over, %i ms after it",
    (late) => {
      const deadline = "2026-11-19T21:00:00.000Z";

      expect(
        resultOf(
          { outcomes: null, reversal_deadline: deadline },
          NEW_YORK,
          new Date(Date.parse(deadline) + late),
        ),
      ).toMatchObject({
        reversalDeadline: "19 November 2026, 4:00 PM Eastern Time",
        reversalHint: null,
      });
    },
  );
});
