import { describe, expect, it } from "vitest";

import { describeJournalChange } from "../../../../../packages/api/src/admin/accounting/journal-changes";
import { findSentJournal } from "../../../../../packages/api/src/admin/accounting/journal-search";
import { compileXeroJournals } from "../../../../../packages/api/src/admin/accounting/xero-journal";

import {
  changedLine,
  fromQuickBooks,
  fromXero,
  inXero,
  qboLine,
  sentToQuickBooks,
  sentToXero,
  xeroLine,
} from "./journal-answers";
import {
  WATER,
  credit,
  debit,
  effect,
  only,
  release,
  xero,
} from "./journal-fixture";

import type {
  CompiledJournal,
  ObservedJournal,
} from "../../../../../packages/api/src/admin/accounting/journal-entry";

const ID = "ffffffff-0000-4000-8000-000000000001";

const OTHER = "ffffffff-0000-4000-8000-000000000002";

const reversing = {
  ManualJournalID: OTHER,
  Narration: `Reversal: ${inXero.Narration}`,
  Date: "2028-01-01",
  JournalLines: inXero.JournalLines.map((line) => ({
    ...line,
    LineAmount: -line.LineAmount,
  })),
};

const reversingInQuickBooks = {
  Id: "146",
  DocNumber: "QNV6-12-2712G1R",
  TxnDate: "2028-01-01",
  Line: [
    qboLine("2", "Debit", 177.5, "40", "502"),
    qboLine("0", "Credit", 428.2, "90"),
    qboLine("1", "Debit", 250.7, "40", "501"),
  ],
};

describe("a search after an answer that never came", () => {
  it("counts an entry only when day, lines and amounts agree", () => {
    expect(findSentJournal(sentToXero, [fromXero()])).toMatchObject({
      state: "found",
      id: inXero.ManualJournalID,
    });
    expect(
      findSentJournal(sentToXero, [fromXero({ Date: "2027-12-30" })]),
    ).toMatchObject({
      state: "differs",
      found: [{ differences: [{ fact: "date", found: "2027-12-30" }] }],
    });
    expect(
      findSentJournal(sentToQuickBooks, [
        fromQuickBooks(
          changedLine(0, qboLine("2", "Credit", 177.49, "40", "502")),
        ),
      ]),
    ).toMatchObject({
      state: "differs",
      found: [{ differences: [{ changed: ["amount"] }] }],
    });
  });

  it("does not count a draft, and never picks one of two", () => {
    expect(
      findSentJournal(sentToXero, [fromXero({ Status: "DRAFT" })]).state,
    ).toBe("differs");
    expect(
      findSentJournal(sentToXero, [
        fromXero(),
        fromXero({ ManualJournalID: OTHER }),
      ]).state,
    ).toBe("there_twice");
  });

  it("finds nothing under another reference", () => {
    expect(
      findSentJournal(sentToXero, [
        fromXero({ Narration: "QNV6-12-2712G10 Gifts" }),
      ]).state,
    ).toBe("not_found");
  });

  it("leaves it to a person when somebody voided our entry already", () => {
    expect(
      findSentJournal(sentToXero, [fromXero({ Status: "VOIDED" })]),
    ).toMatchObject({
      state: "voided",
      found: [{ id: inXero.ManualJournalID, standing: "gone" }],
    });
    expect(
      findSentJournal(sentToXero, [
        fromXero({ Status: "VOIDED" }),
        fromXero({ ManualJournalID: OTHER }),
      ]),
    ).toMatchObject({ state: "found", id: OTHER });
    expect(
      findSentJournal(sentToXero, [
        fromXero({ Status: "VOIDED" }),
        fromXero({ ManualJournalID: OTHER, Status: "DRAFT" }),
      ]).state,
    ).toBe("voided");
  });

  it("mentions a draft beside the entry and does not count it", () => {
    expect(
      findSentJournal(sentToXero, [
        fromXero(),
        fromXero({ ManualJournalID: OTHER, Status: "DRAFT" }),
      ]),
    ).toMatchObject({
      state: "found",
      id: inXero.ManualJournalID,
      beside: [{ id: OTHER, standing: "draft" }],
    });
  });

  it("says when the entry was reversed", () => {
    expect(
      findSentJournal(sentToXero, [fromXero(), fromXero(reversing)]).state,
    ).toBe("reversed");
    expect(
      findSentJournal(sentToQuickBooks, [
        fromQuickBooks(),
        fromQuickBooks(reversingInQuickBooks),
      ]).state,
    ).toBe("reversed");
  });

  it("never sends again when only a changed reversal is left", () => {
    expect(
      findSentJournal(sentToQuickBooks, [
        fromQuickBooks({ DocNumber: "QNV6-12-2712G1R" }),
      ]),
    ).toMatchObject({ state: "differs", found: [{ standing: "other" }] });
  });

  it("counts an archived entry as booked", () => {
    expect(
      findSentJournal(sentToXero, [fromXero({ Status: "ARCHIVED" })]),
    ).toMatchObject({ state: "found", archived: true });
  });
});

describe("a change after posting", () => {
  const change = (
    expected: CompiledJournal,
    current: ObservedJournal | null,
    others: ObservedJournal[] = [],
  ) => describeJournalChange(expected, { id: ID, current, others });

  const edited = {
    ManualJournalID: OTHER,
    JournalLines: [
      xeroLine(-187.5, "400", "502"),
      xeroLine(-250.7, "400", "501"),
      xeroLine(187.5, "900", "502"),
      xeroLine(250.7, "900", "501"),
    ],
  };

  it("finds none", () => {
    expect(change(sentToXero, fromXero(), [fromXero()])).toEqual({
      state: "unchanged",
      archived: false,
      differences: [],
      beside: [],
    });
  });

  it("shows an edit with the old and the new value of each line", () => {
    expect(
      change(sentToXero, fromXero({ ...edited, ManualJournalID: ID })),
    ).toMatchObject({
      state: "edited",
      differences: [
        { expected: { cents: 17_750 }, found: { cents: 18_750 } },
        { expected: { cents: 17_750 }, found: { cents: 18_750 } },
      ],
    });
  });

  it("knows deleted and voided", () => {
    expect(change(sentToQuickBooks, null).state).toBe("deleted");
    expect(change(sentToXero, fromXero({ Status: "VOIDED" })).state).toBe(
      "voided",
    );
  });

  it("finds the new journal beside a voided one", () => {
    expect(
      change(sentToXero, fromXero({ Status: "VOIDED" }), [fromXero(edited)]),
    ).toMatchObject({
      state: "replaced",
      beside: [
        {
          id: OTHER,
          differences: [
            { expected: { cents: 17_750 }, found: { cents: 18_750 } },
            { expected: { cents: 17_750 }, found: { cents: 18_750 } },
          ],
        },
      ],
    });
  });

  it("finds the new journal when somebody added words to its text", () => {
    expect(
      change(sentToXero, fromXero({ Status: "VOIDED" }), [
        fromXero({
          ...edited,
          Narration: `Corrected: ${inXero.Narration}`,
        }),
      ]).state,
    ).toBe("replaced");
  });

  it("does not take another part, or a voided copy, for the new journal", () => {
    expect(
      change(sentToXero, fromXero({ Status: "VOIDED" }), [
        fromXero({
          ...edited,
          Narration: "QNV6-12-2712G10 Gifts, December 2027. Asym release 12",
        }),
        fromXero({ ...edited, Status: "VOIDED" }),
      ]),
    ).toMatchObject({ state: "voided", beside: [] });
  });

  it("warns when the same entry stands there twice", () => {
    expect(
      change(sentToXero, fromXero(), [fromXero({ ManualJournalID: OTHER })]),
    ).toMatchObject({ state: "there_twice", beside: [{ id: OTHER }] });
  });

  it("does not count a draft as the entry or as its replacement", () => {
    const draft = fromXero({ ManualJournalID: OTHER, Status: "DRAFT" });

    expect(change(sentToXero, fromXero(), [draft])).toMatchObject({
      state: "unchanged",
      beside: [{ id: OTHER, standing: "draft" }],
    });
    expect(
      change(sentToXero, fromXero({ Status: "VOIDED" }), [draft]),
    ).toMatchObject({
      state: "voided",
      beside: [{ id: OTHER, standing: "draft" }],
    });
  });

  it("knows the reversing entry of both providers", () => {
    expect(change(sentToXero, fromXero(), [fromXero(reversing)])).toMatchObject(
      {
        state: "reversed",
        differences: [],
        beside: [{ id: OTHER, standing: "reversal" }],
      },
    );
    expect(
      change(sentToQuickBooks, fromQuickBooks(), [
        fromQuickBooks(reversingInQuickBooks),
      ]),
    ).toMatchObject({
      state: "reversed",
      beside: [{ id: "146", standing: "reversal" }],
    });
    expect(
      change(sentToXero, fromXero({ Status: "VOIDED" }), [fromXero(reversing)]),
    ).toMatchObject({
      state: "voided",
      beside: [{ standing: "reversal" }],
    });
  });

  it("takes a copy for a copy when an entry is its own mirror", () => {
    const sent = only(
      compileXeroJournals(
        release([
          effect("refund", "refund-1", "2027-12-05", [
            debit("refund", WATER, 3000),
            credit("processor_clearing", WATER, 3000),
          ]),
          effect("refund_returned", "refund-2", "2027-12-09", [
            debit("processor_clearing", WATER, 3000),
            credit("refund", WATER, 3000),
          ]),
        ]),
        xero(),
      ),
    );

    const stored = {
      Narration: sent.lookup,
      Date: "2027-12-09",
      JournalLines: [
        xeroLine(30, "410", "501"),
        xeroLine(-30, "900", "501"),
        xeroLine(30, "900", "501"),
        xeroLine(-30, "410", "501"),
      ],
    };

    expect(
      change(sent, fromXero(stored), [
        fromXero({ ...stored, ManualJournalID: OTHER }),
      ]).state,
    ).toBe("there_twice");
  });

  it("notes the archive and calls the entry unchanged", () => {
    expect(change(sentToXero, fromXero({ Status: "ARCHIVED" }))).toMatchObject({
      state: "unchanged",
      archived: true,
      differences: [],
    });
    expect(
      change(sentToXero, fromXero(), [
        fromXero({ ManualJournalID: OTHER, Status: "ARCHIVED" }),
      ]).state,
    ).toBe("there_twice");
  });

  it("knows its own entry by an ID in capitals", () => {
    expect(
      describeJournalChange(sentToXero, {
        id: ID.toUpperCase(),
        current: fromXero(),
        others: [fromXero()],
      }).beside,
    ).toEqual([]);
  });
});
