import { describe, expect, it } from "vitest";

import { describeJournalChange } from "../../../../../packages/api/src/admin/accounting/journal-changes";
import { findSentJournal } from "../../../../../packages/api/src/admin/accounting/journal-search";

import {
  inXero,
  qboLine,
  qboReading,
  sentToQuickBooks,
  sentToXero,
  xeroLine,
  xeroReading,
} from "./journal-answers";

import type { JsonObject } from "@asym/database/types";
import type {
  CompiledJournal,
  JournalReading,
} from "../../../../../packages/api/src/admin/accounting/journal-entry";

const ID = inXero.ManualJournalID;

const OTHER = "ffffffff-0000-4000-8000-000000000002";

const change = (
  current: JournalReading | null,
  others: JournalReading[] = [],
  expected: CompiledJournal = sentToXero,
  id = ID,
) => describeJournalChange(expected, { id, current, others });

const search = (...readings: JournalReading[]) =>
  findSentJournal(sentToXero, readings);

const withGeneral = (amount: number) => [
  xeroLine(-amount, "400", "502"),
  xeroLine(-250.7, "400", "501"),
  xeroLine(amount, "900", "502"),
  xeroLine(250.7, "900", "501"),
];

const reversalOf = (amount: number, more: JsonObject = {}) =>
  xeroReading({
    ManualJournalID: OTHER,
    Narration: `Reversal: ${inXero.Narration}`,
    Date: "2028-01-01",
    JournalLines: withGeneral(amount).map((line) => ({
      ...line,
      LineAmount: -line.LineAmount,
    })),
    ...more,
  });

const edited = xeroReading({ JournalLines: withGeneral(187.5) });

const qboReversal = (amount: number) =>
  qboReading({
    Id: "146",
    DocNumber: "QNV6-12-2712G1R",
    TxnDate: "2028-01-01",
    Line: [
      qboLine("2", "Debit", amount, "40", "502"),
      qboLine("0", "Credit", 250.7 + amount, "90"),
      qboLine("1", "Debit", 250.7, "40", "501"),
    ],
  });

describe("a reversal", () => {
  it("is measured against the entry as it stands now", () => {
    const expected = {
      state: "reversed",
      differences: [{ what: "line_changed" }, { what: "line_changed" }],
      beside: [{ id: OTHER, standing: "reversal" }],
    };

    expect(change(edited, [reversalOf(187.5)])).toMatchObject(expected);
    expect(search(edited, reversalOf(187.5))).toMatchObject({
      state: "reversed",
      found: [
        { id: ID, standing: "same", differences: expected.differences },
        { id: OTHER, standing: "reversal" },
      ],
    });
  });

  it("with other amounts is never a second copy", () => {
    for (const reversal of [
      reversalOf(100),
      reversalOf(177.5, {
        JournalLines: [
          xeroLine(177.5, "410", "502"),
          xeroLine(250.7, "400", "501"),
          xeroLine(-177.5, "900", null),
          xeroLine(-250.7, "900", "501"),
        ],
      }),
    ]) {
      expect(change(xeroReading(), [reversal])).toMatchObject({
        state: "reversed_differently",
        beside: [{ id: OTHER, standing: "changed_reversal" }],
      });
      expect(search(xeroReading(), reversal).state).toBe(
        "reversed_differently",
      );
    }
  });

  it("no longer cancels an entry that was edited after it", () => {
    expect(change(edited, [reversalOf(177.5)])).toMatchObject({
      state: "reversed_differently",
      differences: [{ what: "line_changed" }, { what: "line_changed" }],
    });
    expect(search(edited, reversalOf(177.5)).state).toBe(
      "reversed_differently",
    );
  });

  it("with other amounts is known in QuickBooks too", () => {
    expect(
      change(qboReading(), [qboReversal(100)], sentToQuickBooks, "145").state,
    ).toBe("reversed_differently");
    expect(
      findSentJournal(sentToQuickBooks, [qboReading(), qboReversal(100)]).state,
    ).toBe("reversed_differently");
  });

  it("is not the new journal of a voided one, even with other amounts", () => {
    expect(
      change(xeroReading({ Status: "VOIDED" }), [reversalOf(100)]),
    ).toMatchObject({
      state: "voided",
      beside: [{ standing: "changed_reversal" }],
    });
  });

  it("alone is named as alone, and never sent again", () => {
    for (const reversal of [reversalOf(177.5), reversalOf(100)]) {
      expect(search(reversal)).toMatchObject({
        state: "only_reversal",
        found: [{ id: OTHER }],
      });
    }

    for (const reversal of [qboReversal(177.5), qboReversal(100)]) {
      expect(findSentJournal(sentToQuickBooks, [reversal]).state).toBe(
        "only_reversal",
      );
    }
  });
});

describe("an answer that can't be read", () => {
  const broken = (changes: JsonObject = {}) =>
    xeroReading({ JournalLines: [], ...changes });

  it("never leads to sending again when it may be ours", () => {
    expect(search(broken())).toMatchObject({
      state: "unclear",
      found: [],
      unreadable: [{ id: ID, reference: inXero.Narration }],
    });
    expect(search(broken({ Narration: null })).state).toBe("unclear");
    expect(
      findSentJournal(sentToQuickBooks, [
        qboReading({ Line: [{ DetailType: "TaxLineDetail" }] }),
      ]).state,
    ).toBe("unclear");
    expect(
      findSentJournal(sentToQuickBooks, [
        qboReading({ DocNumber: "QNV6-12-2712G1R", Line: [{}] }),
      ]).state,
    ).toBe("unclear");
  });

  it("is named beside the entry that was found", () => {
    expect(
      search(xeroReading(), broken({ ManualJournalID: OTHER })),
    ).toMatchObject({
      state: "unclear",
      found: [{ id: ID, standing: "same" }],
      unreadable: [{ id: OTHER }],
    });
  });

  it("is passed over when it carries another reference", () => {
    const foreign = broken({
      ManualJournalID: OTHER,
      Narration: "QNV6-12-2712G10 Gifts",
    });

    expect(search(foreign).state).toBe("not_found");
    expect(search(xeroReading(), foreign).state).toBe("found");
    expect(change(xeroReading(), [foreign]).state).toBe("unchanged");
  });

  it("is not called deleted when it is our own entry", () => {
    expect(change(broken({ Narration: "another text" }))).toMatchObject({
      state: "unclear",
      unreadable: [{ id: ID, at: ["JournalLines"] }],
    });
    expect(change(null)).toMatchObject({ state: "deleted", unreadable: [] });
  });

  it("is named when it stands beside our entry", () => {
    expect(change(edited, [broken({ ManualJournalID: OTHER })])).toMatchObject({
      state: "unclear",
      differences: [{ what: "line_changed" }, { what: "line_changed" }],
      unreadable: [{ id: OTHER }],
    });
  });
});

describe("the same entry in two answers", () => {
  const later = { UpdatedDateUTC: "/Date(1830297600001+0000)/" };
  const latest = { UpdatedDateUTC: "2028-01-01T00:00:00.002" };
  const voided = xeroReading({ Status: "VOIDED", ...later });

  const inAnyOrder = (one: JournalReading, other: JournalReading) => [
    [one, other],
    [other, one],
  ];

  it("counts once", () => {
    expect(
      search(
        xeroReading(),
        xeroReading({
          ManualJournalID: ID.toUpperCase(),
          JournalLines: inXero.JournalLines.toReversed(),
        }),
      ),
    ).toMatchObject({ state: "found", id: ID, beside: [] });
    expect(
      findSentJournal(sentToQuickBooks, [qboReading(), qboReading()]).state,
    ).toBe("found");
    expect(
      change(xeroReading(), [
        reversalOf(177.5),
        reversalOf(177.5, { ManualJournalID: OTHER.toUpperCase() }),
      ]).beside,
    ).toHaveLength(1);
  });

  it("counts as it stands in the newest one", () => {
    for (const readings of inAnyOrder(xeroReading(), voided)) {
      expect(search(...readings)).toMatchObject({
        state: "voided",
        found: [{ id: ID }],
      });
    }

    for (const readings of inAnyOrder(voided, xeroReading(latest))) {
      expect(search(...readings).state).toBe("found");
    }

    for (const readings of inAnyOrder(
      qboReading({ SyncToken: "9" }),
      qboReading({ SyncToken: "10", TxnDate: "2027-12-30" }),
    )) {
      expect(findSentJournal(sentToQuickBooks, readings).state).toBe("differs");
    }

    expect(change(xeroReading(), [voided]).state).toBe("voided");
  });

  it("is unclear when nothing says which one is newer", () => {
    for (const UpdatedDateUTC of [inXero.UpdatedDateUTC, null, "yesterday"]) {
      const other = xeroReading({ Status: "VOIDED", UpdatedDateUTC });

      for (const readings of inAnyOrder(xeroReading(), other)) {
        expect(search(...readings)).toMatchObject({
          state: "unclear",
          unreadable: [{ id: ID, at: ["revision"] }, { id: ID }],
        });
      }

      expect(change(xeroReading(), [other]).state).toBe("unclear");
    }
  });

  it("is unclear when the newest one can't be read", () => {
    const broken = xeroReading({
      ManualJournalID: ID.toUpperCase(),
      JournalLines: [],
      ...later,
    });

    expect(search(xeroReading(), broken).state).toBe("unclear");
    expect(search(broken, xeroReading(latest)).state).toBe("found");
  });

  it("is gone when one of them says deleted", () => {
    const deleted: JournalReading = { state: "deleted", id: "145" };

    expect(
      findSentJournal(sentToQuickBooks, [qboReading(), deleted]),
    ).toMatchObject({ state: "voided", found: [{ standing: "gone" }] });
    expect(change(qboReading(), [deleted], sentToQuickBooks, "145").state).toBe(
      "deleted",
    );
  });

  it("leaves it to a person when only a deleted entry without a number came", () => {
    const deleted: JournalReading = { state: "deleted", id: "146" };

    expect(findSentJournal(sentToQuickBooks, [deleted])).toMatchObject({
      state: "unclear",
      unreadable: [{ id: "146", reference: null }],
    });
    expect(
      findSentJournal(sentToQuickBooks, [qboReading(), deleted]).state,
    ).toBe("found");
  });
});

describe("our reference in a text", () => {
  it.each([
    "QNV6-12-2712G1, corrected",
    "QNV6-12-2712G1: Gifts",
    "(QNV6-12-2712G1) Gifts",
    "Corrected - QNV6-12-2712G1.",
    "qnv6-12-2712g1 gifts",
  ])("is found in %s", (Narration) => {
    const corrected = xeroReading({
      ManualJournalID: OTHER,
      Narration,
      JournalLines: withGeneral(187.5),
    });

    expect(
      change(xeroReading({ Status: "VOIDED" }), [corrected]),
    ).toMatchObject({ state: "replaced", beside: [{ id: OTHER }] });
    expect(search(corrected).state).toBe("differs");
  });

  it.each([
    "QNV6-12-2712G10",
    "XQNV6-12-2712G1",
    "QNV6-12-2712G1R",
    "ÄQNV6-12-2712G1",
  ])("is not %s in Xero", (Narration) => {
    expect(search(xeroReading({ Narration })).state).toBe("not_found");
  });

  it("is found in small letters in QuickBooks, with R for the reversal", () => {
    expect(
      findSentJournal(sentToQuickBooks, [
        qboReading({ DocNumber: "qnv6-12-2712g1" }),
      ]).state,
    ).toBe("differs");
    expect(
      findSentJournal(sentToQuickBooks, [
        qboReading({ DocNumber: "qnv6-12-2712g1r" }),
      ]),
    ).toMatchObject({ state: "differs", found: [{ standing: "other" }] });
  });
});
