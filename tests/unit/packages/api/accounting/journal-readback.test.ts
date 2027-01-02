import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { compareJournal } from "../../../../../packages/api/src/admin/accounting/journal-comparison";
import {
  compileQuickBooksJournals,
  readQuickBooksJournal,
} from "../../../../../packages/api/src/admin/accounting/quickbooks-journal";
import { readXeroJournal } from "../../../../../packages/api/src/admin/accounting/xero-journal";

import {
  changedLine,
  fromQuickBooks,
  fromXero,
  giftsOnly,
  inQuickBooks,
  inXero,
  qboLine,
  read,
  sentToQuickBooks,
  sentToXero,
  xeroLine,
} from "./journal-answers";
import { compiled, monthOfReleases, only, quickBooks } from "./journal-fixture";

import type { JsonObject } from "@asym/database/types";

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

  it("keeps the version of the entry", () => {
    expect(fromQuickBooks({ SyncToken: "3" }).revision).toBe("3");
    expect(fromXero().revision).toBe(inXero.UpdatedDateUTC);
  });

  it("counts two equal lines as two", () => {
    expect(
      compareJournal(
        sentToQuickBooks,
        fromQuickBooks({
          Line: [...inQuickBooks.Line, ...inQuickBooks.Line.slice(0, 1)],
        }),
      ),
    ).toMatchObject([{ what: "line_added", found: { cents: 17_750 } }]);
  });

  it("says where an answer cannot be read, and never calls it equal", () => {
    expect(
      readQuickBooksJournal({
        ...inQuickBooks,
        ...changedLine(0, qboLine("2", "Credit", 177.505, "40", "502")),
      }),
    ).toMatchObject({ state: "unreadable", at: ["Line.0.Amount"] });
    expect(readQuickBooksJournal({ Fault: {} }).state).toBe("unreadable");
    expect(
      readXeroJournal({ ...inXero, Date: "soon" }, { currency: "USD" }),
    ).toMatchObject({ state: "unreadable", at: ["Date"] });
  });

  it("reads every compiled entry of the month back as equal", () => {
    const journals = monthOfReleases.flatMap(
      (one) => compiled(compileQuickBooksJournals(one, quickBooks())).journals,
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

describe("an answer that is not a booked entry", () => {
  const inXeroWith = (changes: JsonObject) =>
    readXeroJournal({ ...inXero, ...changes }, { currency: "USD" });

  it("is never read as one when Xero says ERROR", () => {
    expect(inXeroWith({ StatusAttributeString: "ERROR" })).toMatchObject({
      state: "unreadable",
      at: ["StatusAttributeString"],
    });
    expect(
      inXeroWith({ ValidationErrors: [{ Message: "the period is locked" }] }),
    ).toMatchObject({ state: "unreadable", at: ["ValidationErrors"] });
    expect(
      inXeroWith({ ManualJournalID: "00000000-0000-0000-0000-000000000000" }),
    ).toMatchObject({ state: "unreadable", at: ["ManualJournalID"] });
    expect(
      inXeroWith({ StatusAttributeString: "OK", ValidationErrors: [] }).state,
    ).toBe("read");
  });

  it("is unreadable when Xero left out the lines of a live journal", () => {
    for (const JournalLines of [[], inXero.JournalLines.slice(0, 1)]) {
      expect(inXeroWith({ JournalLines })).toMatchObject({
        state: "unreadable",
        at: ["JournalLines"],
      });
    }

    for (const JournalLines of [undefined, null]) {
      expect(inXeroWith({ JournalLines })).toMatchObject({
        state: "unreadable",
        at: ["JournalLines"],
      });
    }

    for (const JournalLines of [[], null, undefined]) {
      for (const Status of ["VOIDED", "DELETED"]) {
        expect(fromXero({ JournalLines, Status })).toMatchObject({
          status: Status.toLowerCase(),
          lines: [],
        });
      }
    }
  });

  it("still says which entry it is, where that can be read", () => {
    expect(inXeroWith({ JournalLines: [] })).toEqual({
      state: "unreadable",
      id: inXero.ManualJournalID,
      reference: inXero.Narration,
      link: null,
      revision: inXero.UpdatedDateUTC,
      at: ["JournalLines"],
    });
    expect(readQuickBooksJournal({ ...inQuickBooks, Line: [{}] })).toEqual({
      state: "unreadable",
      id: "145",
      reference: "QNV6-12-2712G1",
      link: null,
      revision: "0",
      at: ["Line.0.DetailType"],
    });
    expect(readQuickBooksJournal({ Fault: {} })).toMatchObject({
      id: null,
      reference: null,
      revision: null,
    });
    expect(
      inXeroWith({ ManualJournalID: "00000000-0000-0000-0000-000000000000" }),
    ).toMatchObject({ id: null, reference: inXero.Narration });
  });

  it.each([
    {
      domain: "QBO",
      status: "Deleted",
      Id: "145",
      MetaData: { LastUpdatedTime: "2028-01-05T12:55:50-08:00" },
    },
    { status: "Deleted", domain: "QBO", Id: "145" },
  ])("is deleted in the short form that Intuit shows (%#)", (answer) => {
    expect(readQuickBooksJournal(answer)).toEqual({
      state: "deleted",
      id: "145",
    });
  });
});

describe("what else an entry read back can hold", () => {
  const note = {
    Id: "3",
    LineNum: 4,
    Description: "note from the accountant",
    DetailType: "DescriptionOnly",
    DescriptionLineDetail: {},
  };

  it("skips a line of text in QuickBooks and still sees the money", () => {
    expect(
      compareJournal(
        sentToQuickBooks,
        fromQuickBooks({ Line: [note, ...inQuickBooks.Line] }),
      ),
    ).toEqual([]);
    expect(
      compareJournal(
        sentToQuickBooks,
        fromQuickBooks({
          Line: [
            note,
            qboLine("2", "Credit", 177.49, "40", "502"),
            ...inQuickBooks.Line.slice(1),
          ],
        }),
      ),
    ).toMatchObject([{ what: "line_changed", changed: ["amount"] }]);
    expect(
      readQuickBooksJournal({
        ...inQuickBooks,
        Line: [{ ...note, DetailType: "Other" }, ...inQuickBooks.Line],
      }).state,
    ).toBe("unreadable");
  });

  it("names a journal that left the cash reports or takes tax", () => {
    expect(
      compareJournal(sentToXero, fromXero({ ShowOnCashBasisReports: false })),
    ).toEqual([
      {
        what: "fact",
        fact: "cash_basis",
        expected: "shown",
        found: "hidden",
      },
    ]);
    expect(
      compareJournal(
        sentToXero,
        fromXero({ ShowOnCashBasisReports: undefined }),
      ),
    ).toEqual([]);
    expect(
      compareJournal(sentToXero, fromXero({ LineAmountTypes: "Exclusive" })),
    ).toEqual([
      {
        what: "fact",
        fact: "line_amounts",
        expected: "notax",
        found: "exclusive",
      },
    ]);
  });

  it("names every line when all sides are swapped", () => {
    const swapped = fromQuickBooks({
      Line: [
        qboLine("2", "Debit", 177.5, "40", "502"),
        qboLine("0", "Credit", 428.2, "90"),
        qboLine("1", "Debit", 250.7, "40", "501"),
      ],
    });

    expect(compareJournal(sentToQuickBooks, swapped)).toMatchObject([
      { changed: ["side"] },
      { changed: ["side"] },
      { changed: ["side"] },
    ]);
  });

  it("does not take the same option of another category for ours", () => {
    const [first, ...others] = inXero.JournalLines;

    expect(
      compareJournal(
        sentToXero,
        fromXero({
          JournalLines: [
            {
              ...first,
              Tracking: [
                {
                  TrackingCategoryID: "dddddddd-0000-4000-8000-000000000002",
                  TrackingOptionID: "eeeeeeee-0000-4000-8000-000000000502",
                },
              ],
            },
            ...others,
          ],
        }),
      ),
    ).toMatchObject([{ changed: ["dimensions"] }]);
  });

  it("knows its own tracking in capitals", () => {
    expect(
      compareJournal(
        sentToXero,
        fromXero({
          JournalLines: inXero.JournalLines.map((line) => ({
            ...line,
            Tracking: line.Tracking.map((one) => ({
              TrackingCategoryID: one.TrackingCategoryID.toUpperCase(),
              TrackingOptionID: one.TrackingOptionID.toUpperCase(),
            })),
          })),
        }),
      ),
    ).toEqual([]);
  });

  it("names negative tax, and reads four decimals", () => {
    expect(
      compareJournal(
        sentToQuickBooks,
        fromQuickBooks({ TxnTaxDetail: { TotalTax: -1.05 } }),
      ),
    ).toEqual([{ what: "fact", fact: "tax", expected: "0.00", found: "1.05" }]);

    const [first, ...others] = inXero.JournalLines;

    expect(
      compareJournal(
        sentToXero,
        fromXero({
          JournalLines: [{ ...first, LineAmount: "-177.5000" }, ...others],
        }),
      ),
    ).toEqual([]);
  });
});
