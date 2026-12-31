import {
  array,
  assert as holds,
  constant,
  constantFrom,
  integer,
  option,
  property,
  record,
  string,
  uuid,
} from "fast-check";
import { describe, expect, it } from "vitest";

import {
  OPENING_HEADINGS,
  openingFileOf,
  readOpeningFile,
} from "../../../../../apps/admin/app/(app)/accounting/opening-file";
import type { OpeningLine } from "../../../../../packages/api/src/admin/accounting/opening-package";

const GENERAL = "cccccccc-0000-4000-8000-000000000001";
const WELLS = "cccccccc-0000-4000-8000-000000000002";
const LETTER = "dddddddd-0000-4000-8000-000000000001";
const GIFT = "eeeeeeee-0000-4000-8000-000000000001";

const LETTERS = [
  "'",
  "=",
  "-",
  "+",
  "@",
  '"',
  ",",
  ";",
  "x",
  "9",
  ".",
  " ",
  "é",
];

const names = {
  funds: [
    { fundId: GENERAL, fundName: "General" },
    { fundId: WELLS, fundName: "Wells, deep" },
    { fundId: LETTER, fundName: "Twice" },
    { fundId: GIFT, fundName: "twice" },
  ],
  files: [{ fileId: LETTER, label: "Letter of the Ames trust" }],
};

const line = (given: Partial<OpeningLine>): OpeningLine => ({
  account: "1000",
  fundId: GENERAL,
  balance: 125_000,
  closingBalance: null,
  source: null,
  reason: null,
  purpose: null,
  endsOn: null,
  dateAlone: null,
  perpetual: null,
  giftId: null,
  giftReference: null,
  fileId: null,
  ...given,
});

const read = (...rows: string[]) =>
  readOpeningFile(new TextEncoder().encode(rows.join("\r\n")), names);

const problemsIn = (answer: ReturnType<typeof read>) =>
  answer.state === "problems"
    ? answer.problems.map(({ row, message }) => `${row}: ${message}`)
    : [];

describe("AL-3702: opening balances from a spreadsheet", () => {
  it("reads every column, in any order and in either way of writing a date", () => {
    expect(
      read(
        "Fund,Account,Credit,Debit,Old books credit,Old books debit,Reason,Purpose,Ends on,Date alone ends it,Kept forever,Gift in Asym,Gift in your records,Evidence,Source,Fund ID",
        'general ,1000,,"$1,250.00",,1200.5,Found a deposit,,,,,,,,Bank statement,',
        '"Wells, deep",3100,1250.00,,1250,, ,Two wells,12/31/2027,yes,,,,letter of the AMES trust,,',
        `"Wells, deep",3100,0.01,,,,,Endowment,,,Yes,,,,,`,
        `"Wells, deep",2300,7,,,,,,,,,${GIFT.toUpperCase()},,,,`,
        `,2300,8,,,,,,,,,,Pledge of 2025,,,${WELLS.toUpperCase()}`,
      ),
    ).toEqual({
      state: "read",
      lines: [
        line({
          closingBalance: 120_050,
          reason: "Found a deposit",
          source: "Bank statement",
        }),
        line({
          account: "3100",
          fundId: WELLS,
          balance: -125_000,
          closingBalance: -125_000,
          purpose: "Two wells",
          endsOn: "2027-12-31",
          dateAlone: true,
          perpetual: false,
          fileId: LETTER,
        }),
        line({
          account: "3100",
          fundId: WELLS,
          balance: -1,
          purpose: "Endowment",
          perpetual: true,
        }),
        line({ account: "2300", fundId: WELLS, balance: -700, giftId: GIFT }),
        line({
          account: "2300",
          fundId: WELLS,
          balance: -800,
          giftReference: "Pledge of 2025",
        }),
      ],
    });
  });

  it("keeps an earlier spreadsheet without a date choice distinct from a blank answer", () => {
    const headings = "Account,Fund,Debit,Credit,Ends on";
    const row = "1000,General,1250,,2027-12-31";
    const dated = line({ endsOn: "2027-12-31", perpetual: false });
    const { dateAlone: _answer, ...earlier } = dated;
    expect(read(headings, row)).toStrictEqual({
      state: "read",
      lines: [earlier],
    });
    expect(read(`${headings},Date alone ends it`, `${row},`)).toStrictEqual({
      state: "read",
      lines: [dated],
    });
  });

  it("leaves the date answer blank when exporting an older opening", () => {
    const { dateAlone: _answer, ...earlier } = line({
      endsOn: "2027-12-31",
      perpetual: false,
    });

    const file = openingFileOf([earlier], names);
    expect(readOpeningFile(new TextEncoder().encode(file), names)).toEqual({
      state: "read",
      lines: [{ ...earlier, dateAlone: null }],
    });
  });

  it("gives back a file that reads as the same lines", () => {
    const lines = [
      line({ source: "-starts like a formula", reason: 'Said "yes", twice' }),
      line({
        fundId: WELLS,
        balance: -5,
        closingBalance: 0,
        purpose: "Wells",
        perpetual: false,
        endsOn: "2028-02-29",
        dateAlone: false,
        fileId: LETTER,
      }),
      line({ balance: null, giftReference: "Pledge 12", perpetual: true }),
      line({ balance: 1, giftId: GIFT }),
    ];

    const file = openingFileOf(lines, names);

    expect(readOpeningFile(new TextEncoder().encode(file), names)).toEqual({
      state: "read",
      lines,
    });
  });

  it("gives back every kind of line as it was", () => {
    const words = (maxLength: number) =>
      option(
        string({ unit: constantFrom(...LETTERS), maxLength })
          .map((text) => text.trim().replaceAll(/\s+/gu, " "))
          .filter((text) => text !== ""),
        { nil: null },
      );

    const cents = option(
      integer({ min: -9_999_999_999_999, max: 9_999_999_999_999 }),
      {
        nil: null,
      },
    );

    const lasts = constantFrom<
      Pick<OpeningLine, "dateAlone" | "endsOn" | "perpetual">
    >(
      { endsOn: null, dateAlone: null, perpetual: null },
      { endsOn: null, dateAlone: null, perpetual: false },
      { endsOn: null, dateAlone: null, perpetual: true },
      { endsOn: "2028-02-29", dateAlone: null, perpetual: false },
      { endsOn: "2028-02-29", dateAlone: false, perpetual: false },
      { endsOn: "2028-02-29", dateAlone: true, perpetual: false },
      { endsOn: "2028-02-29", dateAlone: null, perpetual: true },
    );

    const lines = record({
      account: words(20),
      fundId: constantFrom(null, GENERAL, WELLS, LETTER, GIFT),
      balance: cents,
      closingBalance: cents,
      source: words(40),
      reason: words(40),
      purpose: words(40),
      lasts,
      giftId: option(uuid(), { nil: null }),
      giftReference: option(uuid(), { nil: null }).chain((id) =>
        id === null ? words(40) : constant(id),
      ),
      fileId: constantFrom(null, LETTER),
    }).map(({ lasts: how, ...given }): OpeningLine => ({ ...given, ...how }));

    holds(
      property(array(lines, { minLength: 1, maxLength: 5 }), (given) => {
        const file = openingFileOf(given, names);

        expect(readOpeningFile(new TextEncoder().encode(file), names)).toEqual({
          state: "read",
          lines: given,
        });
      }),
      { numRuns: 300, seed: 3702 },
    );
  });

  it.each(["=prior", "'=prior", "''=prior", "' =prior", "'prior'"])(
    "gives “%s” its own cell, and none that a spreadsheet would work out",
    (source) => {
      const file = openingFileOf([line({ source })], names);
      const answer = readOpeningFile(new TextEncoder().encode(file), names);
      expect(file).not.toMatch(/"[ ]*[=+@-]/u);
      expect(answer).toMatchObject({ state: "read", lines: [{ source }] });
    },
  );

  it("takes a Fund's ID only when the Fund is offered and the name agrees", () => {
    const answer = read(
      "Account,Fund,Fund ID,Debit,Credit",
      `1000,Wells deep,${GENERAL},5,`,
      `1000,,99999999-0000-4000-8000-000000000001,5,`,
      `1000,twice,${GIFT},5,`,
    );

    expect(problemsIn(answer)).toEqual([
      expect.stringMatching(/^2: Fund ID: .*“General”.*“Wells deep”/u),
      expect.stringMatching(/^3: Fund ID: /u),
    ]);
  });

  it("asks for the ID of a gift in Asym, and says where another one goes", () => {
    const answer = read(
      "Account,Fund,Debit,Credit,Gift in Asym",
      "2300,General,5,,Pledge",
    );

    expect(problemsIn(answer)).toEqual([
      expect.stringMatching(/^2: .*Gift in your records/u),
    ]);
  });

  it("asks for the date when a date alone ends the restriction, and for yes or no", () => {
    const answer = read(
      "Account,Fund,Debit,Credit,Ends on,Date alone ends it",
      "3100,General,,5,,yes",
      "3100,General,,5,2027-12-31,maybe",
    );

    expect(problemsIn(answer)).toEqual([
      "2: Date alone ends it: write that date under “Ends on”.",
      "3: Date alone ends it: write yes or no.",
    ]);
  });

  it("names every wrong row and brings none of them", () => {
    const answer = read(
      "Account,Fund,Debit,Credit,Ends on,Kept forever,Evidence",
      "1000,General,5,,,,",
      "1000,Unknown,5,5,,,",
      "1000,Twice,abc,,31.12.2027,maybe,No such letter",
      "",
      "1000,General,-5,,,,",
      "1000,General,5,,,,,extra",
    );

    expect(answer).toMatchObject({ state: "problems" });

    const problems = answer.state === "problems" ? answer.problems : [];

    expect(problems.map(({ row }) => row)).toEqual([3, 3, 4, 4, 4, 4, 4, 6, 7]);
    expect(problems[0]?.message).toMatch(/Unknown/u);
  });

  it.each([
    ["Account,Fund,Debit", /Missing: Credit/u],
    ["Account,Fund,Debit,Credit,Donor name", /Donor name/u],
    ["Account,Fund,Debit,Credit,debit", /“Debit” is there twice/u],
    ["Account,Fund,Debit,Credit", /no lines/u],
  ])("doesn't guess at the headings “%s”", (heading, why) => {
    const answer = read(heading, heading.endsWith("Credit") ? "" : "1,2,3,4,5");
    expect(answer).toMatchObject({ state: "unreadable" });
    expect(answer.state === "unreadable" ? answer.message : "").toMatch(why);
  });

  it("refuses a file that is larger than the limit", () => {
    expect(readOpeningFile(new Uint8Array(2 * 1024 * 1024 + 1), names)).toEqual(
      {
        state: "unreadable",
        message: "This file is larger than 2 MB.",
      },
    );
  });

  it("holds 500 lines and refuses 501", () => {
    const rows = (count: number) => [
      OPENING_HEADINGS.join(","),
      ...Array.from({ length: count }, () => "1000,General,1,"),
    ];

    const full = read(...rows(500));
    expect(full.state === "read" ? full.lines : []).toHaveLength(500);

    for (const count of [501, 502]) {
      expect(read(...rows(count))).toEqual({
        state: "unreadable",
        message: "This file has more than 500 lines.",
      });
    }
  });
});
