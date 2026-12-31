import { describe, expect, it } from "vitest";

import { OUTCOMES } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import {
  accessEnds,
  groupChanged,
  NOT_STARTED_WORDS,
  notStarted,
  WAITING_WORDS,
  valuesToChange,
  waitingAfter,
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
    expect(groupChanged(valuesToChange("Employer"), 1, 1200)).toBe(
      "Existing values that will change in Employer: 1 before, 1,200 now",
    );
  });

  it.each([
    ["Dana Reyes", "Dana Reyes's"],
    [null, "another person's"],
  ])("say which import runs before this one, for %s", (person, whose) => {
    expect(
      waitingAfter(
        {
          person,
          kind: "people_import",
          startedAt: new Date("2026-12-03T22:00:00.000Z"),
        },
        "America/New_York",
      ),
    ).toBe(
      `Waiting to start, after ${whose} People import (started 3 December 2026, 5:00 PM Eastern Standard Time).`,
    );
  });

  it("say that a waiting import is checked once more, and promise no time", () => {
    expect(WAITING_WORDS).toEqual({
      kindOff:
        "This kind of import is switched off for your ministry. When it's switched on again, we check this import once more. It starts by itself if its check is less than a day old. Otherwise a new import is needed.",
      kindUnreadable:
        "We can't check right now if this kind of import is switched on. When we can, we check this import once more. It starts by itself if its check is less than a day old. Otherwise a new import is needed.",
      noCorrection:
        "Nobody could correct the results of this import yet. When this is ready, we check this import once more. It starts by itself if its check is less than a day old. Otherwise a new import is needed.",
      switchPause:
        "Imports are paused while your ministry moves to Asym. When imports go on again, we check this import once more. It starts by itself if its check is less than a day old. Otherwise a new import is needed.",
      afterAnother: "Waiting to start, after another import.",
      afterReversal: "Waiting to start, after an import reversal.",
      afterReview: "Waiting for another job to finish.",
      rightsUnreadable:
        "We can't check right now if the person who confirmed this import still has permission. When we can, we check this import once more. It starts by itself if its check is less than a day old. Otherwise a new import is needed.",
      soon: "This import starts by itself when its turn comes.",
    });
  });

  it("say why an import that waited never started, and what to do", () => {
    expect(NOT_STARTED_WORDS).toEqual({
      happened: {
        authority_lost:
          "This import could no longer be started with the permission it was confirmed with.",
        changed_elsewhere: "The file or its columns changed after Confirm.",
        check_out_of_date:
          "The check of these rows was out of date when this import could start.",
      },
      nothingAdded: "Nothing was added.",
      nextStep: "Start a new import with your file.",
      otherFile: "Start a new import with another file.",
      askForNew: "Ask a person who prepares imports to start a new one.",
    });
  });

  it.each([
    [
      "file_not_safe",
      "This file didn't pass our safety check. Nothing was added.",
    ],
    [
      "file_infected",
      "The File safety check found something harmful in this file. Nothing was added.",
    ],
    [
      "upload_out_of_date",
      "The rules for files changed after you started sending this file. Nothing was added.",
    ],
  ] as const)(
    "ask for a new import with another file after %s",
    (code, happened) => {
      expect(notStarted(code, OUTCOMES[code], true)).toBe(
        `${happened} Start a new import with another file.`,
      );
      expect(notStarted(code, OUTCOMES[code], false)).toBe(
        `${happened} Ask a person who prepares imports to start a new one.`,
      );
    },
  );
});
