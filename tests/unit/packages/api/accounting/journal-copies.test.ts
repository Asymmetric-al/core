import { describe, expect, it } from "vitest";

import { describeJournalChange } from "../../../../../packages/api/src/admin/accounting/journal-changes";
import { findSentJournal } from "../../../../../packages/api/src/admin/accounting/journal-search";

import {
  inXero,
  qboReading,
  sentToQuickBooks,
  sentToXero,
  xeroReading,
} from "./journal-answers";

import type { JournalReading } from "../../../../../packages/api/src/admin/accounting/journal-entry";

const ID = inXero.ManualJournalID;

const LATER = { UpdatedDateUTC: "/Date(1830297600001+0000)/" };

const LATEST = { UpdatedDateUTC: "2028-01-01T00:00:00.002" };

const inAnyOrder = (one: JournalReading, other: JournalReading) => [
  [one, other],
  [other, one],
];

const statesInXero = (one: JournalReading, other: JournalReading) => [
  ...inAnyOrder(one, other).map(
    (readings) => findSentJournal(sentToXero, readings).state,
  ),
  ...inAnyOrder(one, other).map(
    ([current, ...others]) =>
      describeJournalChange(sentToXero, {
        id: ID,
        current: current ?? null,
        others,
      }).state,
  ),
];

const both = (search: string, change: string) => [
  search,
  search,
  change,
  change,
];

const statesInQuickBooks = (one: JournalReading, other: JournalReading) =>
  inAnyOrder(one, other).map(
    (readings) => findSentJournal(sentToQuickBooks, readings).state,
  );

const voidedLater = xeroReading({ Status: "VOIDED", ...LATER });

const unreadable = xeroReading({ JournalLines: [] });

describe("an entry that any copy shows as ours", () => {
  it("stays ours when a newer copy has another number", () => {
    for (const DocNumber of ["JE-1042", null, "QNV6-13-2712G1"]) {
      expect(
        statesInQuickBooks(
          qboReading(),
          qboReading({ SyncToken: "1", DocNumber }),
        ),
      ).toEqual(["differs", "differs"]);
      expect(
        statesInQuickBooks(
          qboReading(),
          qboReading({ SyncToken: "1", DocNumber, Line: [{}] }),
        ),
      ).toEqual(["look", "look"]);
    }

    const renamed = { Narration: "December gifts", ...LATER };

    expect(statesInXero(xeroReading(), xeroReading(renamed))).toEqual(
      both("differs", "edited"),
    );
    expect(
      statesInXero(
        xeroReading(),
        xeroReading({ ...renamed, Status: "VOIDED" }),
      ),
    ).toEqual(both("voided", "voided"));
  });

  it("is gone when one answer says deleted", () => {
    const deleted: JournalReading = { state: "deleted", id: "145" };

    expect(statesInQuickBooks(qboReading(), deleted)).toEqual([
      "voided",
      "voided",
    ]);
    expect(
      findSentJournal(sentToQuickBooks, [
        qboReading(),
        qboReading({ SyncToken: "1", DocNumber: "JE-1042" }),
        deleted,
      ]),
    ).toMatchObject({ state: "voided", id: "145" });
    expect(
      describeJournalChange(sentToQuickBooks, {
        id: "145",
        current: qboReading(),
        others: [deleted],
      }).state,
    ).toBe("deleted");
  });
});

describe("the copy that counts", () => {
  it("is one, when both are the same", () => {
    expect(
      statesInXero(
        xeroReading(),
        xeroReading({
          ManualJournalID: ID.toUpperCase(),
          JournalLines: inXero.JournalLines.toReversed(),
        }),
      ),
    ).toEqual(both("found", "unchanged"));
  });

  it("is the newest", () => {
    expect(statesInXero(xeroReading(), voidedLater)).toEqual(
      both("voided", "voided"),
    );
    expect(statesInXero(voidedLater, xeroReading(LATEST))).toEqual(
      both("found", "unchanged"),
    );
    expect(
      statesInQuickBooks(
        qboReading({ SyncToken: "9" }),
        qboReading({ SyncToken: "10", TxnDate: "2027-12-30" }),
      ),
    ).toEqual(["differs", "differs"]);
  });

  it("is the readable one of the same version", () => {
    expect(statesInXero(unreadable, xeroReading())).toEqual(
      both("found", "unchanged"),
    );
  });

  it("is the voided one with lines of the same version", () => {
    const full = xeroReading({ Status: "VOIDED" });
    const bare = xeroReading({ Status: "VOIDED", JournalLines: [] });

    expect(statesInXero(full, bare)).toEqual(both("voided", "voided"));
  });

  it("is not certain when the newest one can't be read", () => {
    const later = xeroReading({
      ManualJournalID: ID.toUpperCase(),
      JournalLines: [],
      ...LATER,
    });

    expect(statesInXero(xeroReading(), later)).toEqual(both("look", "look"));
    expect(statesInXero(later, xeroReading(LATEST))).toEqual(
      both("found", "unchanged"),
    );
  });

  it("is not certain when nothing says which one is newer", () => {
    for (const UpdatedDateUTC of [inXero.UpdatedDateUTC, null, "yesterday"]) {
      const other = xeroReading({ Status: "VOIDED", UpdatedDateUTC });

      expect(statesInXero(xeroReading(), other)).toEqual(both("look", "look"));
      expect(findSentJournal(sentToXero, [xeroReading(), other])).toMatchObject(
        { entries: [{ id: ID, status: "uncertain" }] },
      );
    }
  });
});
