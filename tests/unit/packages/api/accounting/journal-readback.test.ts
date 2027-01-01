import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  describeJournalChange,
  findSentJournal,
} from "../../../../../packages/api/src/admin/accounting/journal-changes";
import { compareJournal } from "../../../../../packages/api/src/admin/accounting/journal-comparison";
import {
  compileQuickBooksJournals,
  readQuickBooksJournal,
} from "../../../../../packages/api/src/admin/accounting/quickbooks-journal";
import {
  compileXeroJournals,
  readXeroJournal,
} from "../../../../../packages/api/src/admin/accounting/xero-journal";

import {
  TRACKED,
  compiled,
  gifts,
  monthOfReleases,
  only,
  quickBooks,
  release,
  xero,
} from "./journal-fixture";

import type { JsonObject } from "@asym/database/types";
import type {
  CompiledJournal,
  JournalReading,
  ObservedJournal,
} from "../../../../../packages/api/src/admin/accounting/journal-entry";

const giftsOnly = release(gifts);

const sentToQuickBooks = only(
  compileQuickBooksJournals(giftsOnly, quickBooks()),
);

const sentToXero = only(compileXeroJournals(giftsOnly, xero()));

const qboLine = (
  id: string,
  type: string,
  amount: number,
  account: string,
  fundClass?: string,
) => ({
  Id: id,
  Description: "a text that somebody changed",
  Amount: amount,
  DetailType: "JournalEntryLineDetail",
  JournalEntryLineDetail: {
    PostingType: type,
    AccountRef: { value: account, name: "A renamed account" },
    ...(fundClass !== undefined && {
      ClassRef: { value: fundClass, name: "A renamed class" },
    }),
  },
});

const inQuickBooks = {
  Id: "145",
  SyncToken: "0",
  TxnDate: "2027-12-31",
  DocNumber: "QNV6-12-2712G1",
  CurrencyRef: { value: "USD", name: "United States Dollar" },
  Adjustment: false,
  TxnTaxDetail: {},
  Line: [
    qboLine("2", "Credit", 177.5, "40", "502"),
    qboLine("0", "Debit", 428.2, "90"),
    qboLine("1", "Credit", 250.7, "40", "501"),
  ],
};

const xeroLine = (amount: number, code: string, option: string | null) => ({
  LineAmount: amount,
  AccountCode: code,
  AccountID: `CCCCCCCC-0000-4000-8000-000000000${code}`,
  Description: "a text that somebody changed",
  TaxType: "NONE",
  TaxAmount: 0,
  Tracking:
    option === null
      ? []
      : [
          {
            TrackingCategoryID: TRACKED,
            TrackingOptionID: `eeeeeeee-0000-4000-8000-000000000${option}`,
            Name: "Fund",
            Option: "Renamed",
          },
        ],
});

const inXero = {
  ManualJournalID: "ffffffff-0000-4000-8000-000000000001",
  Narration: "QNV6-12-2712G1 Gifts, December 2027. Asym release 12",
  Date: "/Date(1830211200000+0000)/",
  Status: "POSTED",
  LineAmountTypes: "NoTax",
  UpdatedDateUTC: "/Date(1830297600000+0000)/",
  JournalLines: [
    xeroLine(-177.5, "400", "502"),
    xeroLine(-250.7, "400", "501"),
    xeroLine(177.5, "900", "502"),
    xeroLine(250.7, "900", "501"),
  ],
};

const read = (reading: JournalReading): ObservedJournal => {
  if (reading.state !== "read") {
    throw new Error(`unreadable at ${reading.at.join(", ")}`);
  }

  return reading.journal;
};

const fromQuickBooks = (changes: JsonObject = {}) =>
  read(readQuickBooksJournal({ ...inQuickBooks, ...changes }));

const fromXero = (changes: JsonObject = {}) =>
  read(readXeroJournal({ ...inXero, ...changes }, { currency: "USD" }));

const changedLine = (index: number, line: JsonObject) => ({
  Line: inQuickBooks.Line.map((kept, place) => (place === index ? line : kept)),
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("an entry read back", () => {
  it("is equal in any order of lines and under any names", () => {
    expect(compareJournal(sentToQuickBooks, fromQuickBooks())).toEqual([]);
    expect(compareJournal(sentToXero, fromXero())).toEqual([]);
  });

  it.each(["America/New_York", "Pacific/Auckland", "UTC"])(
    "keeps its day on a server in %s",
    (timeZone) => {
      vi.stubEnv("TZ", timeZone);

      expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(
        timeZone,
      );
      expect(fromXero().date).toBe("2027-12-31");
      expect(fromXero({ Date: "2027-12-31T00:00:00" }).date).toBe("2027-12-31");
      expect(compareJournal(sentToXero, fromXero())).toEqual([]);
    },
  );

  it.each([
    ["date", { TxnDate: "2028-01-01" }, "2027-12-31", "2028-01-01"],
    ["currency", { CurrencyRef: { value: "CAD" } }, "USD", "CAD"],
    ["reference", { DocNumber: "1001" }, "QNV6-12-2712G1", "1001"],
    ["reference", { DocNumber: undefined }, "QNV6-12-2712G1", ""],
    ["tax", { TxnTaxDetail: { TotalTax: 1.05 } }, "0.00", "1.05"],
  ])("names another %s (%#)", (fact, change, expected, found) => {
    expect(compareJournal(sentToQuickBooks, fromQuickBooks(change))).toEqual([
      { what: "fact", fact, expected, found },
    ]);
  });

  it("names a draft in Xero", () => {
    expect(compareJournal(sentToXero, fromXero({ Status: "DRAFT" }))).toEqual([
      { what: "fact", fact: "status", expected: "posted", found: "draft" },
    ]);
  });

  it("names tax that Xero added to a line", () => {
    expect(
      compareJournal(
        sentToXero,
        fromXero({
          JournalLines: inXero.JournalLines.map((line, index) =>
            index === 0 ? { ...line, TaxAmount: -0.15 } : line,
          ),
        }),
      ),
    ).toEqual([{ what: "fact", fact: "tax", expected: "0.00", found: "0.15" }]);
  });

  it.each([
    [
      "amount",
      qboLine("2", "Credit", 177.49, "40", "502"),
      { cents: 17_749, accountId: "40", dimensions: ["class:502"] },
    ],
    [
      "dimensions",
      qboLine("2", "Credit", 177.5, "40", "501"),
      { cents: 17_750, accountId: "40", dimensions: ["class:501"] },
    ],
    [
      "dimensions",
      qboLine("2", "Credit", 177.5, "40"),
      { cents: 17_750, accountId: "40", dimensions: [] },
    ],
    [
      "account",
      qboLine("2", "Credit", 177.5, "49", "502"),
      { cents: 17_750, accountId: "49", dimensions: ["class:502"] },
    ],
  ])(
    "shows the old and the new line when the %s changed (%#)",
    (part, line, found) => {
      expect(
        compareJournal(sentToQuickBooks, fromQuickBooks(changedLine(0, line))),
      ).toMatchObject([
        {
          what: "line_changed",
          changed: [part],
          expected: {
            cents: 17_750,
            accountId: "40",
            dimensions: ["class:502"],
          },
          found,
        },
      ]);
    },
  );

  it("names a location that somebody added", () => {
    const line = qboLine("2", "Credit", 177.5, "40", "502");

    expect(
      compareJournal(
        sentToQuickBooks,
        fromQuickBooks(
          changedLine(0, {
            ...line,
            JournalEntryLineDetail: {
              ...line.JournalEntryLineDetail,
              DepartmentRef: { value: "7" },
            },
          }),
        ),
      ),
    ).toMatchObject([
      {
        what: "line_changed",
        changed: ["dimensions"],
        found: { dimensions: ["class:502", "location:7"] },
      },
    ]);
  });

  it("names tracking on the wrong option, on one side only", () => {
    expect(
      compareJournal(
        sentToXero,
        fromXero({
          JournalLines: [
            ...inXero.JournalLines.slice(0, 2),
            xeroLine(177.5, "900", null),
            xeroLine(250.7, "900", "501"),
            xeroLine(177.5, "999", "502"),
            xeroLine(-177.5, "999", null),
          ],
        }),
      ),
    ).toMatchObject([
      { what: "line_changed", changed: ["dimensions"] },
      { what: "line_added", by: "provider", found: { cents: 17_750 } },
      { what: "line_added", by: "provider", found: { cents: 17_750 } },
    ]);
  });

  it("names a line that is gone and one that is new", () => {
    expect(
      compareJournal(
        sentToQuickBooks,
        fromQuickBooks({
          Line: [
            ...inQuickBooks.Line.slice(0, 2),
            qboLine("8", "Debit", 9.99, "77", "509"),
          ],
        }),
      ),
    ).toMatchObject([
      { what: "line_missing", expected: { cents: 25_070 } },
      {
        what: "line_added",
        by: "unknown",
        found: { cents: 999, accountId: "77" },
      },
    ]);
  });

  it("pairs a line with the one of its own Fund when amounts were moved", () => {
    expect(
      compareJournal(
        sentToQuickBooks,
        fromQuickBooks({
          Line: [
            qboLine("0", "Debit", 428.2, "90"),
            qboLine("1", "Credit", 250.7, "40", "502"),
            qboLine("2", "Credit", 177.5, "40", "501"),
          ],
        }),
      ),
    ).toMatchObject([
      {
        changed: ["amount"],
        expected: { dimensions: ["class:501"], cents: 25_070 },
        found: { dimensions: ["class:501"], cents: 17_750 },
      },
      {
        changed: ["amount"],
        expected: { dimensions: ["class:502"], cents: 17_750 },
        found: { dimensions: ["class:502"], cents: 25_070 },
      },
    ]);
  });

  it("asks for the currency back only where it was sent", () => {
    const withoutCurrency = fromQuickBooks({ CurrencyRef: undefined });

    const stated = only(
      compileQuickBooksJournals(giftsOnly, quickBooks({ multicurrency: true })),
    );

    expect(compareJournal(sentToQuickBooks, withoutCurrency)).toEqual([]);
    expect(compareJournal(stated, withoutCurrency)).toEqual([
      { what: "fact", fact: "currency", expected: "USD", found: "" },
    ]);
  });

  it("counts two equal lines as two", () => {
    expect(
      compareJournal(
        sentToQuickBooks,
        fromQuickBooks({ Line: [...inQuickBooks.Line, inQuickBooks.Line[0]] }),
      ),
    ).toMatchObject([{ what: "line_added", found: { cents: 17_750 } }]);
  });

  it("says where an answer cannot be read, and never calls it equal", () => {
    expect(
      readQuickBooksJournal({
        ...inQuickBooks,
        ...changedLine(0, qboLine("2", "Credit", 177.505, "40", "502")),
      }),
    ).toEqual({ state: "unreadable", at: ["Line.0.Amount"] });
    expect(readQuickBooksJournal({ Fault: {} }).state).toBe("unreadable");
    expect(
      readXeroJournal({ ...inXero, Date: "soon" }, { currency: "USD" }),
    ).toEqual({ state: "unreadable", at: ["Date"] });
  });

  it("reads every compiled entry of the month back as equal", () => {
    const journals = monthOfReleases.flatMap(
      ({ effects, sequence }) =>
        compiled(
          compileQuickBooksJournals(release(effects, sequence), quickBooks()),
        ).journals,
    );

    for (const journal of journals) {
      const sent = z
        .record(z.string(), z.json())
        .parse(JSON.parse(journal.body));

      expect(
        compareJournal(
          journal,
          read(
            readQuickBooksJournal({
              ...sent,
              Id: "1",
              SyncToken: "0",
            }),
          ),
        ),
      ).toEqual([]);
    }
  });
});

describe("a search after an answer that never came", () => {
  const OTHER = "ffffffff-0000-4000-8000-000000000002";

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

  it("finds nothing in voided entries or under another reference", () => {
    expect(
      findSentJournal(sentToXero, [
        fromXero({ Status: "VOIDED" }),
        fromXero({ Narration: "QNV6-12-2712G10 Gifts" }),
      ]).state,
    ).toBe("not_found");
  });
});

describe("a change after posting", () => {
  const ID = "ffffffff-0000-4000-8000-000000000001";
  const OTHER = "ffffffff-0000-4000-8000-000000000002";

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
    expect(
      change(sentToQuickBooks, fromQuickBooks({ status: "Deleted" })).state,
    ).toBe("deleted");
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
});
