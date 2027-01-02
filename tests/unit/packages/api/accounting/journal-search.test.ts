import { describe, expect, it } from "vitest";

import { describeJournalChange } from "../../../../../packages/api/src/admin/accounting/journal-changes";
import { findSentJournal } from "../../../../../packages/api/src/admin/accounting/journal-search";
import { compileXeroJournals } from "../../../../../packages/api/src/admin/accounting/xero-journal";

import {
  changedLine,
  inXero,
  qboLine,
  qboReading,
  sentToQuickBooks,
  sentToXero,
  xeroLine,
  xeroReading,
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

import type { JsonObject } from "@asym/database/types";
import type {
  CompiledJournal,
  JournalReading,
} from "../../../../../packages/api/src/admin/accounting/journal-entry";

const ID = inXero.ManualJournalID;

const OTHER = "ffffffff-0000-4000-8000-000000000002";

const THIRD = "ffffffff-0000-4000-8000-000000000003";

const NUMBER = "QNV6-12-2712G1";

const { link: LINK } = sentToXero;

const DELETED: JournalReading = { state: "deleted", id: "146" };

const search = (...readings: JournalReading[]) =>
  findSentJournal(sentToXero, readings);

const searchInQuickBooks = (...readings: JournalReading[]) =>
  findSentJournal(sentToQuickBooks, readings);

const change = (
  current: JournalReading | null,
  others: JournalReading[] = [],
  expected: CompiledJournal = sentToXero,
  id = ID,
) => describeJournalChange(expected, { id, current, others });

const withGeneral = (amount: number) => [
  xeroLine(-amount, "400", "502"),
  xeroLine(-250.7, "400", "501"),
  xeroLine(amount, "900", "502"),
  xeroLine(250.7, "900", "501"),
];

const edited = xeroReading({ JournalLines: withGeneral(187.5) });

const voided = xeroReading({ Status: "VOIDED" });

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

const reversalInQuickBooks = (amount = 177.5, number = `${NUMBER}R`) =>
  qboReading({
    Id: "146",
    DocNumber: number,
    TxnDate: "2028-01-01",
    Line: [
      qboLine("2", "Debit", amount, "40", "502"),
      qboLine("0", "Credit", 250.7 + amount, "90"),
      qboLine("1", "Debit", 250.7, "40", "501"),
    ],
  });

const correction = (amount: number, more: JsonObject = {}) =>
  xeroReading({
    ManualJournalID: OTHER,
    Narration: `Correction of ${NUMBER}`,
    JournalLines: [
      xeroLine(amount, "400", "501"),
      xeroLine(-amount, "400", "502"),
    ],
    ...more,
  });

describe("exactly one entry of ours", () => {
  it("is found when day, lines and amounts agree", () => {
    expect(search(xeroReading())).toEqual({
      state: "found",
      id: ID,
      archived: false,
      differences: [],
      alsoNamed: [],
    });
    expect(searchInQuickBooks(qboReading())).toMatchObject({
      state: "found",
      id: "145",
    });
    expect(change(xeroReading(), [xeroReading()])).toEqual({
      state: "unchanged",
      id: ID,
      archived: false,
      differences: [],
      alsoNamed: [],
    });
  });

  it("differs, with the old and the new value", () => {
    expect(search(xeroReading({ Date: "2027-12-30" }))).toMatchObject({
      state: "differs",
      differences: [{ fact: "date", found: "2027-12-30" }],
    });
    expect(
      searchInQuickBooks(
        qboReading(changedLine(0, qboLine("2", "Credit", 177.49, "40", "502"))),
      ),
    ).toMatchObject({
      state: "differs",
      differences: [{ changed: ["amount"] }],
    });
    expect(search(xeroReading({ Status: "DRAFT" }))).toMatchObject({
      state: "differs",
      differences: [{ fact: "status", found: "draft" }],
    });
    expect(change(edited)).toMatchObject({
      state: "edited",
      differences: [
        { expected: { cents: 17_750 }, found: { cents: 18_750 } },
        { expected: { cents: 17_750 }, found: { cents: 18_750 } },
      ],
    });
  });

  it("is voided or deleted", () => {
    expect(search(voided)).toMatchObject({ state: "voided", id: ID });
    expect(change(voided).state).toBe("voided");
    expect(change(null, [], sentToQuickBooks, "145").state).toBe("deleted");
  });

  it("may be archived", () => {
    const archived = xeroReading({ Status: "ARCHIVED" });

    expect(search(archived)).toMatchObject({ state: "found", archived: true });
    expect(change(archived)).toMatchObject({
      state: "unchanged",
      archived: true,
    });
  });

  it("is known by its ID in capitals", () => {
    expect(
      change(xeroReading(), [xeroReading()], sentToXero, ID.toUpperCase()),
    ).toMatchObject({ state: "unchanged", alsoNamed: [] });
  });
});

describe("the marks of our entry", () => {
  it.each([
    `${NUMBER}, corrected`,
    `${NUMBER}: Gifts`,
    "qnv6-12-2712g1 gifts",
    `  ${NUMBER}`,
  ])("are its number at the start of the text in Xero: %s", (Narration) => {
    expect(search(xeroReading({ Narration }))).toMatchObject({
      state: "differs",
      differences: [{ fact: "reference" }],
    });
  });

  it("are its number in small letters in QuickBooks", () => {
    expect(
      searchInQuickBooks(qboReading({ DocNumber: NUMBER.toLowerCase() })).state,
    ).toBe("differs");
  });

  it.each(["QNV6-12-2712G10", "QNV6-12-2712G2 Gifts", "QNV6-13-2712G1"])(
    "are not another number of Core, whatever else agrees: %s",
    (number) => {
      expect(search(xeroReading({ Narration: number, Url: LINK }))).toEqual({
        state: "not_found",
      });
      expect(
        searchInQuickBooks(
          qboReading({ DocNumber: number, PrivateNote: `Gifts. ${LINK}` }),
        ).state,
      ).toBe("not_found");
      expect(
        search(
          xeroReading(),
          xeroReading({ ManualJournalID: OTHER, Narration: number, Url: LINK }),
        ).state,
      ).toBe("found");
    },
  );

  it("are its link when the number was changed or taken away", () => {
    for (const DocNumber of ["JE-1042", null]) {
      expect(
        searchInQuickBooks(
          qboReading({ DocNumber, PrivateNote: `Gifts. ${LINK}` }),
        ),
      ).toMatchObject({
        state: "differs",
        id: "145",
        differences: [{ fact: "reference" }],
      });
    }

    for (const Url of [LINK, `${LINK}/`, LINK.toUpperCase()]) {
      expect(
        search(xeroReading({ Narration: "December gifts", Url })),
      ).toMatchObject({
        state: "differs",
        differences: [{ fact: "reference" }],
      });
    }
  });

  it("leave a link without number and equal lines to a person", () => {
    expect(
      search(
        xeroReading({
          Narration: "December gifts",
          Url: LINK,
          JournalLines: withGeneral(187.5),
        }),
      ),
    ).toMatchObject({
      state: "look",
      entries: [{ id: ID, because: "perhaps_our_link" }],
    });
  });

  it("are not the link of another release, unless all else is equal", () => {
    const withOtherLink = (more: JsonObject = {}) =>
      xeroReading({ Narration: "December gifts", Url: `${LINK}3`, ...more });

    expect(search(withOtherLink())).toMatchObject({
      state: "look",
      entries: [{ id: ID, because: "perhaps_equal" }],
    });
    expect(
      search(withOtherLink({ JournalLines: withGeneral(187.5) })).state,
    ).toBe("not_found");
  });

  it("may be missing from an entry that is equal in all else", () => {
    for (const number of ["JE-1042", null, "QNV6–12–2712G1", "QNV6122712G1"]) {
      expect(
        searchInQuickBooks(qboReading({ DocNumber: number })),
      ).toMatchObject({
        state: "look",
        entries: [{ id: "145", number, because: "perhaps_equal" }],
      });
    }

    expect(search(xeroReading({ Narration: "December gifts" }))).toMatchObject({
      state: "look",
      entries: [{ because: "perhaps_equal" }],
    });
    expect(
      search(
        xeroReading(),
        xeroReading({ ManualJournalID: OTHER, Narration: "December gifts" }),
      ),
    ).toMatchObject({
      state: "look",
      entries: [
        { id: ID, because: "carries_our_number" },
        { id: OTHER, because: "perhaps_equal" },
      ],
    });
  });

  it("are nowhere in an entry of another day, currency or amount", () => {
    for (const other of [
      qboReading({ DocNumber: "JE-1", TxnDate: "2027-12-30" }),
      qboReading({ DocNumber: "JE-1", CurrencyRef: { value: "CAD" } }),
      qboReading({
        DocNumber: "JE-1",
        ...changedLine(0, qboLine("2", "Credit", 177.49, "40", "502")),
      }),
    ]) {
      expect(searchInQuickBooks(other)).toEqual({ state: "not_found" });
    }

    expect(findSentJournal(sentToXero, [])).toEqual({ state: "not_found" });
  });
});

describe("another journal that names our number", () => {
  const named = (cents: number) => [
    {
      id: OTHER,
      number: `Correction of ${NUMBER}`,
      date: "2027-12-31",
      status: "posted",
      accounts: [{ accountId: "cccccccc-0000-4000-8000-000000000400", cents }],
    },
  ];

  it("stands beside ours, whichever Fund it favours", () => {
    for (const amount of [50, -50]) {
      expect(search(xeroReading(), correction(amount))).toMatchObject({
        state: "found",
        id: ID,
        alsoNamed: named(0),
      });
      expect(change(xeroReading(), [correction(amount)])).toMatchObject({
        state: "unchanged",
        alsoNamed: named(0),
      });
      expect(change(edited, [correction(amount)]).state).toBe("edited");
    }
  });

  it("shows the sum of its lines for each account", () => {
    expect(
      search(
        xeroReading(),
        correction(50, {
          JournalLines: [
            xeroLine(5, "600", "501"),
            xeroLine(2, "600", "502"),
            xeroLine(-7, "610", "501"),
          ],
        }),
      ),
    ).toMatchObject({
      state: "found",
      alsoNamed: [
        {
          accounts: [
            { accountId: "cccccccc-0000-4000-8000-000000000600", cents: 700 },
            { accountId: "cccccccc-0000-4000-8000-000000000610", cents: -700 },
          ],
        },
      ],
    });
  });

  it("holds our number as a part of its own in QuickBooks", () => {
    for (const number of [`${NUMBER} ADJ`, `${NUMBER}RR`, `X ${NUMBER}`]) {
      expect(
        searchInQuickBooks(
          qboReading(),
          qboReading({
            Id: "146",
            DocNumber: number,
            Line: [
              qboLine("0", "Debit", 50, "40", "502"),
              qboLine("1", "Credit", 50, "40", "501"),
            ],
          }),
        ),
      ).toMatchObject({
        state: "found",
        alsoNamed: [{ id: "146", number }],
      });
    }
  });

  it("is for a person when it has our lines and is live", () => {
    for (const copy of [
      correction(0, { JournalLines: inXero.JournalLines }),
      correction(0, { JournalLines: inXero.JournalLines, Status: "ARCHIVED" }),
    ]) {
      expect(search(xeroReading(), copy).state).toBe("look");
      expect(change(voided, [copy]).state).toBe("look");
      expect(change(edited, [copy]).state).toBe("look");
    }

    expect(
      change(edited, [correction(0, { JournalLines: withGeneral(187.5) })])
        .state,
    ).toBe("look");

    for (const Status of ["DRAFT", "VOIDED"]) {
      expect(
        search(
          xeroReading(),
          correction(0, { JournalLines: inXero.JournalLines, Status }),
        ),
      ).toMatchObject({
        state: "found",
        alsoNamed: [{ status: Status.toLowerCase() }],
      });
    }
  });

  it("is for a person when ours is gone or only a draft", () => {
    for (const own of [voided, xeroReading({ Status: "DRAFT" })]) {
      expect(search(own, correction(50)).state).toBe("look");
      expect(change(own, [correction(50)])).toMatchObject({
        state: "look",
        entries: [{ id: ID }, { id: OTHER, because: "names_our_number" }],
      });
      expect(search(own, correction(50, { Status: "VOIDED" })).state).toBe(
        own === voided ? "voided" : "differs",
      );
    }

    const twice = qboReading({
      Id: "146",
      DocNumber: `${NUMBER}R`,
      Line: [
        qboLine("0", "Credit", 856.4, "90"),
        qboLine("1", "Debit", 501.4, "40", "501"),
        qboLine("2", "Debit", 355, "40", "502"),
      ],
    });

    expect(change(null, [twice], sentToQuickBooks, "145").state).toBe("look");
  });

  it("is for a person when ours is not there", () => {
    expect(search(correction(50))).toMatchObject({
      state: "look",
      entries: [{ id: OTHER, because: "names_our_number" }],
    });
    expect(search(reversalOf(177.5)).state).toBe("look");
    expect(
      search(correction(50, { Narration: "correction of qnv6-12-2712g1" })),
    ).toMatchObject({
      state: "look",
      entries: [{ because: "names_our_number" }],
    });
    expect(searchInQuickBooks(reversalInQuickBooks()).state).toBe("look");
  });
});

describe("our number in the memo of a QuickBooks journal", () => {
  const byHand = (words: string, more: JsonObject = {}) =>
    qboReading({
      Id: "200",
      DocNumber: "1046",
      TxnDate: "2028-01-10",
      PrivateNote: `${words} ${NUMBER}`,
      ...more,
    });

  const swapped = {
    Line: [
      qboLine("2", "Debit", 177.5, "40", "502"),
      qboLine("0", "Credit", 428.2, "90"),
      qboLine("1", "Debit", 250.7, "40", "501"),
    ],
  };

  const now = (current: JournalReading | null, ...others: JournalReading[]) =>
    change(current, others, sentToQuickBooks, "145");

  it("shows a reversal by hand", () => {
    const reversal = byHand("Reversal of", swapped);

    expect(searchInQuickBooks(qboReading(), reversal)).toMatchObject({
      state: "reversed",
      alsoNamed: [{ id: "200", number: "1046" }],
    });
    expect(now(qboReading(), reversal).state).toBe("reversed");
    expect(now(null, reversal).state).toBe("look");
  });

  it("shows a copy on another day", () => {
    const copy = byHand("Again");

    expect(searchInQuickBooks(qboReading(), copy)).toMatchObject({
      state: "look",
      entries: [{ id: "145" }, { id: "200", because: "names_our_number" }],
    });
    expect(now(qboReading(), copy).state).toBe("look");
  });

  it("shows an entry that someone entered again", () => {
    const again = byHand("Re-entry of");

    const both = {
      state: "look",
      entries: [{ id: "145", status: "deleted" }, { id: "200" }],
    };

    expect(searchInQuickBooks(again)).toMatchObject({
      state: "look",
      entries: [{ id: "200", because: "names_our_number" }],
    });
    expect(
      searchInQuickBooks({ state: "deleted", id: "145" }, again),
    ).toMatchObject(both);
    expect(now(null, again)).toMatchObject(both);
  });

  it("leaves ours as it is beside a correction", () => {
    const correctionByHand = byHand("Correction of", {
      Line: [
        qboLine("0", "Debit", 50, "40", "502"),
        qboLine("1", "Credit", 50, "40", "501"),
      ],
    });

    expect(now(qboReading(), correctionByHand)).toMatchObject({
      state: "unchanged",
      alsoNamed: [{ id: "200" }],
    });
  });

  it("counts only as a whole", () => {
    expect(
      searchInQuickBooks(
        qboReading(),
        byHand("Again", { PrivateNote: `Again ${NUMBER}2` }),
      ),
    ).toMatchObject({ state: "found", alsoNamed: [] });
  });
});

describe("a reversal", () => {
  it("is known in both providers", () => {
    expect(search(xeroReading(), reversalOf(177.5))).toMatchObject({
      state: "reversed",
      id: ID,
      differences: [],
      alsoNamed: [{ id: OTHER }],
    });
    expect(change(xeroReading(), [reversalOf(177.5)]).state).toBe("reversed");
    expect(
      searchInQuickBooks(qboReading(), reversalInQuickBooks()),
    ).toMatchObject({ state: "reversed", alsoNamed: [{ id: "146" }] });
  });

  it("is measured against the entry as it stands now", () => {
    expect(change(edited, [reversalOf(187.5)])).toMatchObject({
      state: "reversed",
      differences: [{ what: "line_changed" }, { what: "line_changed" }],
    });
    expect(change(edited, [reversalOf(177.5)]).state).toBe("edited");
    expect(search(edited, reversalOf(177.5)).state).toBe("differs");
  });

  it("with other amounts is only named", () => {
    expect(search(xeroReading(), reversalOf(100))).toMatchObject({
      state: "found",
      alsoNamed: [{ id: OTHER }],
    });
    expect(
      searchInQuickBooks(qboReading(), reversalInQuickBooks(100)).state,
    ).toBe("found");
  });

  it("counts only when both entries are live and of one currency", () => {
    for (const Status of ["DRAFT", "VOIDED"]) {
      expect(search(xeroReading(), reversalOf(177.5, { Status })).state).toBe(
        "found",
      );
    }

    const inCanada = qboReading({ CurrencyRef: { value: "CAD" } });

    expect(searchInQuickBooks(inCanada, reversalInQuickBooks()).state).toBe(
      "differs",
    );
  });

  it("left without its entry is for a person, because it takes the money out again", () => {
    for (const Status of ["DRAFT", "VOIDED"]) {
      const without = xeroReading({ Status });
      expect(search(without, reversalOf(177.5)).state).toBe("look");
      expect(change(without, [reversalOf(177.5)]).state).toBe("look");
    }

    expect(
      change(null, [reversalInQuickBooks()], sentToQuickBooks, "145"),
    ).toMatchObject({
      state: "look",
      entries: [{ id: "145", status: "deleted" }, { id: "146" }],
    });
    expect(
      search(
        xeroReading({ Status: "VOIDED", JournalLines: [] }),
        reversalOf(177.5),
      ).state,
    ).toBe("look");
    expect(
      change(voided, [reversalOf(177.5, { Status: "VOIDED" })]).state,
    ).toBe("voided");
  });

  it("with a third journal that names ours is for a person", () => {
    for (const third of [
      xeroReading({
        ManualJournalID: THIRD,
        Narration: `${NUMBER} corrected`,
        JournalLines: withGeneral(187.5),
      }),
      correction(50, { ManualJournalID: THIRD }),
      reversalOf(177.5, { ManualJournalID: THIRD }),
    ]) {
      const found = search(xeroReading(), reversalOf(177.5), third);

      expect(found.state).toBe("look");
      expect(found.state === "look" && found.entries).toMatchObject([
        { id: ID, because: "carries_our_number" },
        { id: OTHER, because: "names_our_number" },
        { id: THIRD },
      ]);
    }
  });
});

describe("what only a person can settle", () => {
  it("is two entries with our number", () => {
    for (const Status of ["POSTED", "DRAFT", "ARCHIVED", "VOIDED"]) {
      const second = xeroReading({ ManualJournalID: OTHER, Status });

      expect(search(second, xeroReading())).toMatchObject({
        state: "look",
        entries: [
          {
            id: ID,
            number: inXero.Narration,
            date: "2027-12-31",
            status: "posted",
            because: "carries_our_number",
          },
          { id: OTHER, status: Status.toLowerCase() },
        ],
      });
      expect(change(xeroReading(), [second])).toMatchObject({
        state: "look",
        entries: [
          { id: ID, because: "is_the_sent_entry" },
          { id: OTHER, because: "carries_our_number" },
        ],
      });
    }
  });

  it("is a second entry when ours is its own mirror", () => {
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
      Date: "2027-12-09",
      JournalLines: [
        xeroLine(30, "410", "501"),
        xeroLine(-30, "900", "501"),
        xeroLine(30, "900", "501"),
        xeroLine(-30, "410", "501"),
      ],
    };

    expect(
      change(
        xeroReading({ ...stored, Narration: sent.lookup }),
        [
          xeroReading({
            ...stored,
            ManualJournalID: OTHER,
            Narration: `Reversal: ${sent.lookup}`,
          }),
        ],
        sent,
      ).state,
    ).toBe("look");
  });

  it("is an entry that may be ours and can't be read", () => {
    const broken = (changes: JsonObject = {}) =>
      xeroReading({ JournalLines: [], ...changes });

    expect(search(broken())).toMatchObject({
      state: "look",
      entries: [
        {
          id: ID,
          number: inXero.Narration,
          date: null,
          status: "unreadable",
          because: "carries_our_number",
        },
      ],
    });
    expect(search(broken({ Narration: null }))).toMatchObject({
      state: "look",
      entries: [{ because: "perhaps_unreadable" }],
    });
    expect(search(broken({ Narration: "December", Url: LINK }))).toMatchObject({
      state: "look",
      entries: [{ because: "perhaps_our_link" }],
    });
    expect(
      searchInQuickBooks(
        qboReading({
          DocNumber: "JE-1",
          PrivateNote: `Gifts. ${LINK}`,
          Line: [{}],
        }),
      ).state,
    ).toBe("look");

    for (const Narration of [inXero.Narration, null, `About ${NUMBER}`]) {
      const beside = broken({ ManualJournalID: OTHER, Narration });

      expect(search(xeroReading(), beside).state).toBe("look");
      expect(change(edited, [beside]).state).toBe("look");
    }

    expect(change(broken({ Narration: "another text" }))).toMatchObject({
      state: "look",
      entries: [{ id: ID, because: "is_the_sent_entry" }],
    });
  });

  it("is not an unreadable entry with another number", () => {
    const foreign = xeroReading({
      ManualJournalID: OTHER,
      Narration: "QNV6-12-2712G10 Gifts",
      JournalLines: [],
    });

    expect(search(foreign).state).toBe("not_found");
    expect(search(xeroReading(), foreign).state).toBe("found");
    expect(change(xeroReading(), [foreign]).state).toBe("unchanged");
  });

  it("is a deleted entry of which only the ID came", () => {
    expect(searchInQuickBooks(DELETED)).toMatchObject({
      state: "look",
      entries: [
        {
          id: "146",
          number: null,
          status: "deleted",
          because: "perhaps_deleted",
        },
      ],
    });
    expect(searchInQuickBooks(qboReading(), DELETED).state).toBe("found");
    expect(
      searchInQuickBooks(
        DELETED,
        qboReading({ Id: "146", DocNumber: "QNV6-9-2712G1" }),
      ).state,
    ).toBe("not_found");
    expect(
      searchInQuickBooks(
        DELETED,
        qboReading({ Id: "146", DocNumber: "JE-1", TxnDate: "2027-12-30" }),
      ).state,
    ).toBe("not_found");
  });
});
