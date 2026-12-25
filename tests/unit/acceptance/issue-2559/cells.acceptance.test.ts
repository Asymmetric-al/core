import {
  array,
  assert,
  constantFrom,
  integer,
  property,
  string,
} from "fast-check";
import { describe, expect, it } from "vitest";

import {
  createBlankTest,
  createColumnReader,
  DATE_FORMATS,
  dateInWords,
  dateProposal,
  doubtOf,
  holdsIdentifier,
  isCountry,
  namesIdColumn,
  offeredBlankTokens,
  readDate,
  refusedHeader,
  unreadDate,
  withheldCells,
} from "@asym/lib/import/cells";
import type { DateFormat } from "@asym/lib/import/cells";

import {
  CARD_NUMBERS,
  daysOf,
  NEVER_ISSUED_SSN,
  withCheckDigit,
  writtenAs,
} from "./values";

const readingOf = (cells: readonly string[], tokens?: readonly string[]) => {
  const reader = createColumnReader({ rules: { blankTokens: tokens } });

  for (const [index, cell] of cells.entries()) {
    reader.add(cell, index + 2);
  }

  return reader.found();
};

describe("dates", () => {
  it("reads every day of ten years back as itself in each format", () => {
    for (const day of daysOf(2015, 2024)) {
      for (const format of DATE_FORMATS) {
        for (const written of writtenAs(day, format)) {
          expect(readDate(written, format), written).toBe(day.iso);
        }
      }
    }
  });

  it("flags a day that also reads the other way round, and proposes nothing", () => {
    for (const day of daysOf(2015, 2024)) {
      const [written = ""] = writtenAs(day, "day_first");
      const { proposed, choices } = dateProposal(readingOf([written]).dates);
      const isFlagged = day.day <= 12;

      expect(proposed, written).toBe(isFlagged ? undefined : "day_first");
      expect(choices.map(({ format }) => format)).toEqual(
        isFlagged ? ["day_first", "month_first"] : ["day_first"],
      );
    }
  });

  it.each([
    ["31/02/2019", "day_first"],
    ["2019-02-30", "year_first"],
    ["29/02/2019", "day_first"],
    ["3/4/19", "day_first"],
    ["3 April 19", "month_word"],
    ["1998", "year_first"],
    ["May 2003", "month_word"],
    ["03/2019", "day_first"],
    ["2019-04", "year_first"],
    ["3/4-2019", "day_first"],
    ["25/12/2019", "month_first"],
    ["0/1/2019", "day_first"],
    ["3/4/0019", "day_first"],
    ["43558", "year_first"],
    ["2019-04-03T23:30:00Z", "year_first"],
  ] as const)("does not read %s as %s", (written, format) => {
    expect(readDate(written, format)).toBeUndefined();
  });

  it.each([
    ["2019-04-03", "year_first"],
    ["2019/4/3", "year_first"],
    ["20190403", "year_first"],
    ["2019-04-03 00:00:00", "year_first"],
    ["3/4/2019 0:00", "day_first"],
    ["03.04.2019", "day_first"],
    ["4/3/2019 12:00:00 AM", "month_first"],
    ["3 April 2019", "month_word"],
    ["3-Apr-2019", "month_word"],
    ["April 3rd, 2019", "month_word"],
    ["Wednesday, 3 April 2019", "month_word"],
    [" 3 apr. 2019 ", "month_word"],
  ] as const)("reads %s as %s", (written, format) => {
    expect(readDate(written, format)).toBe("2019-04-03");
  });

  it("says a date in words", () => {
    expect(dateInWords("2019-04-03")).toBe("3 April 2019");
  });

  it("tells a partial date from a cell that holds no date", () => {
    for (const partial of ["1998", "May 2003", "05/2003", "2003-05"]) {
      expect(unreadDate(partial), partial).toBe("partial_date");
    }

    for (const other of ["31/02/2019", "soon", "3/4/19"]) {
      expect(unreadDate(other), other).toBe("date_not_read");
    }
  });

  it("offers the formats that fit when the cells are written in two ways", () => {
    const { proposed, choices } = dateProposal(
      readingOf(["2019-04-03", "25/12/2019"]).dates,
    );

    expect(proposed).toBeUndefined();
    expect(choices).toEqual([
      { format: "year_first", cell: "2019-04-03", reads: "2019-04-03" },
      { format: "day_first", cell: "25/12/2019", reads: "2019-12-25" },
    ]);
  });

  it("shows a cell that differs between the ways it can be read", () => {
    const { choices } = dateProposal(
      readingOf(["03/03/2019", "03/04/2019"]).dates,
    );

    expect(choices).toEqual([
      { format: "day_first", cell: "03/04/2019", reads: "2019-04-03" },
      { format: "month_first", cell: "03/04/2019", reads: "2019-03-04" },
    ]);
  });

  it("never throws and never completes a date for any text", () => {
    assert(
      property(
        string({ unit: "grapheme", maxLength: 40 }),
        constantFrom(...DATE_FORMATS),
        (written, format: DateFormat) => {
          const read = readDate(written, format);

          expect(
            read === undefined ||
              written.normalize("NFKC").includes(read.slice(0, 4)),
          ).toBe(true);
        },
      ),
    );
  });
});

describe("ID columns", () => {
  it.each(["1.23E+05", "1,23E+05", "4e7", "-1.2e-3"])(
    "finds the scientific notation in %s",
    (cell) => {
      expect(readingOf([cell]).ids.scientific).toEqual({ count: 1, rows: [2] });
    },
  );

  it("finds lost leading zeros only when the column proves them", () => {
    expect(readingOf(["00123", "00456", "789"]).ids.lostZeros).toEqual({
      count: 1,
      rows: [4],
      length: 5,
    });

    for (const proofless of [
      ["1", "2", "1000"],
      ["0123", "00456", "7"],
      ["00123", "123456"],
      ["00123", "A12"],
      ["0", "12"],
      ["000", "12"],
    ]) {
      expect(
        readingOf(proofless).ids.lostZeros,
        proofless.join(" "),
      ).toBeNull();
    }
  });

  it("remembers a bounded number of rows and lengths", () => {
    const cells = Array.from({ length: 5000 }, (_, index) =>
      index === 0 ? "0".repeat(59) + 1 : "9".repeat((index % 58) + 1),
    );

    const { lostZeros } = readingOf(cells).ids;

    expect(lostZeros?.count).toBe(4999);
    expect(lostZeros?.rows).toEqual([3, 4, 5, 6, 7]);
  });

  it.each([
    "ID",
    "Id",
    "Contact ID",
    "contact_id",
    "DonorId",
    "Donor Number",
    "Source ID",
    "Constituent ID #",
    "Household ID",
    "Legacy ID",
  ])("knows %s as the name of an ID column", (header) => {
    expect(namesIdColumn(header)).toBe(true);
  });

  it.each([
    "Email",
    "Idea",
    "Paid",
    "Tax ID",
    "Phone number",
    "Identity",
    "Number of gifts",
    "",
  ])("doesn't take %s for the name of an ID column", (header) => {
    expect(namesIdColumn(header)).toBe(false);
  });
});

describe("blank tokens", () => {
  it("compares after trimming and without regard to case", () => {
    const isBlank = createBlankTest(["N/A", "?"]);

    for (const blank of ["", "  ", "n/a", " N/A ", "?"]) {
      expect(isBlank(blank), blank).toBe(true);
    }

    for (const filled of ["N/A Smith", "-", "??", "na"]) {
      expect(isBlank(filled), filled).toBe(false);
    }
  });

  it("offers No for a yes/no field only", () => {
    expect(offeredBlankTokens("date")).toEqual(["N/A", "?", "-"]);
    expect(offeredBlankTokens("yes_no")).toEqual(["N/A", "?", "-", "No"]);
  });

  it("leaves a declared token out of every finding", () => {
    const found = readingOf(["00001", "9", "1e5"], ["9", "1E5"]);

    expect(found.ids).toEqual({ scientific: null, lostZeros: null });
  });
});

describe("countries", () => {
  it("knows the countries by their code", () => {
    expect(["US", "CA", "GB", "KE"].every(isCountry)).toBe(true);
    expect(["us", "ZZ", "XX", "EU", "", "USA"].some(isCountry)).toBe(false);
  });
});

describe("refused headers", () => {
  it.each([
    ["SSN", "ssn"],
    ["ssn", "ssn"],
    ["S.S.N.", "ssn"],
    ["SSN#", "ssn"],
    ["Donor SSN", "ssn"],
    ["DonorSSN", "ssn"],
    ["donor_ssn", "ssn"],
    ["SSN (last 4)", "ssn"],
    ["Social Security Number", "ssn"],
    ["Social Security No.", "ssn"],
    ["SocialSecurityNumber", "ssn"],
    ["socialsecuritynumber", "ssn"],
    ["Soc. Sec. #", "ssn"],
    ["SIN", "sin"],
    ["S.I.N.", "sin"],
    ["SIN number", "sin"],
    ["Donor SIN", "sin"],
    ["Social Insurance Number", "sin"],
    ["Card Number", "card_number"],
    ["CardNumber", "card_number"],
    ["cardnumber", "card_number"],
    ["Card #", "card_number"],
    ["Credit Card No", "card_number"],
    ["credit-card-number", "card_number"],
    ["Debit card num.", "card_number"],
    ["CC Number", "card_number"],
    ["ccnum", "card_number"],
    ["CC#", "card_number"],
    ["Primary account number", "card_number"],
    ["PAN", "card_number"],
    ["CVV", "card_security_code"],
    ["CVV2", "card_security_code"],
    ["CVC", "card_security_code"],
    ["Card security code", "card_security_code"],
    ["Security Code", "card_security_code"],
    ["Bank account", "bank_account"],
    ["Bank Account Number", "bank_account"],
    ["bankaccount", "bank_account"],
    ["Bank acct #", "bank_account"],
    ["Bank A/C No", "bank_account"],
    ["Checking account", "bank_account"],
    ["Routing number", "bank_account"],
    ["Routing #", "bank_account"],
    ["ABA number", "bank_account"],
    ["Transit number", "bank_account"],
    ["Sort code", "bank_account"],
    ["IBAN", "bank_account"],
    ["Donor IBAN", "bank_account"],
    ["Passport", "passport"],
    ["Passport Number", "passport"],
    ["PassportNo", "passport"],
    ["passport_no", "passport"],
    ["Passport #", "passport"],
    ["Spouse passport", "passport"],
    ["ＳＳＮ", "ssn"],
    ["SS\u200BN", "ssn"],
  ] as const)("refuses %s", (header, identifier) => {
    expect(refusedHeader(header)).toBe(identifier);
  });

  it.each([
    "Account manager",
    "Account number",
    "Account",
    "Business name",
    "Cardinal",
    "Card type",
    "Cardholder name",
    "Card expiry",
    "Thank-you card sent",
    "CC",
    "Passport country",
    "Passport expiry date",
    "Has passport",
    "Since",
    "Single",
    "Sin correo",
    "Assassin",
    "Classname",
    "Company",
    "Pancake breakfast",
    "Japan",
    "Bank name",
    "Bankruptcy",
    "Notes",
    "Security question",
    "Social media",
    "Route",
    "Tax ID",
    "Source ID",
    "Phone number",
    "Reference number",
    "Basingstoke",
    "Iban Street".replace("Iban", "Urban"),
    "",
  ])("leaves %s free", (header) => {
    expect(refusedHeader(header)).toBeUndefined();
  });
});

describe("values that look like an identifier", () => {
  it.each(CARD_NUMBERS)("knows the card number %s", (card) => {
    const four = card.replaceAll(/(.{4})(?=.)/gu, "$1 ");

    for (const written of [
      card,
      four,
      four.replaceAll(" ", "-"),
      four.replaceAll(" ", " - "),
      four.replaceAll(" ", "\u00A0"),
      four.replaceAll(" ", "\u2013"),
      `paid with ${four}, thanks`,
      `Visa:${card}`,
      `cc${card}`,
      `${card}.0`,
      `${card} 12/26 123`,
      card.replace(/^(.{6})/u, "$1\u200B"),
    ]) {
      expect(holdsIdentifier(written), written).toBe("card_number");
    }
  });

  it("knows an SSN in any dash", () => {
    for (const written of [
      NEVER_ISSUED_SSN,
      NEVER_ISSUED_SSN.replaceAll("-", "\u2011"),
      `SSN ${NEVER_ISSUED_SSN}.`,
      ` ${NEVER_ISSUED_SSN} `,
    ]) {
      expect(holdsIdentifier(written), written).toBe("ssn");
    }
  });

  it.each([
    "",
    "Mary",
    "12345",
    "2019-04-03",
    "+1 555 010 0199",
    "555-010-0199",
    "555 010 0199, 555 010 0142",
    "12345-6789",
    "1234567890123456",
    "4111111111111112",
    "9780306406157",
    "550e8400-e29b-41d4-a716-446655440000",
    "1700000000000",
    "0.4111111111111111",
    "123-45-67890",
    "1-900-00-0000",
    "900-00-0000-1",
    "https://example.org/a?b=1",
  ])("leaves %s alone", (value) => {
    expect(holdsIdentifier(value)).toBeUndefined();
  });

  it("finds a card number for any digits an issuer could give out", () => {
    assert(
      property(
        constantFrom<readonly [string, number]>(
          ["4", 16],
          ["51", 16],
          ["55", 16],
          ["2221", 16],
          ["34", 15],
          ["37", 15],
          ["6011", 16],
          ["3528", 16],
          ["36", 14],
          ["4", 13],
          ["4", 19],
        ),
        array(integer({ min: 0, max: 9 }), {
          minLength: 18,
          maxLength: 18,
        }),
        ([prefix, length], digits) => {
          const start = `${prefix}${digits.join("")}`.slice(0, length - 1);

          const right = withCheckDigit(start);

          const wrong = `${start}${(Number(right.at(-1)) + 1) % 10}`;

          expect(holdsIdentifier(`ref ${right}`)).toBe("card_number");
          expect(holdsIdentifier(`ref ${wrong}`)).toBeUndefined();
        },
      ),
    );
  });

  it("takes time in step with the length of a cell", () => {
    const hard = [
      "1 ".repeat(200_000),
      "4111-".repeat(80_000),
      "9".repeat(400_000),
    ];

    const started = performance.now();

    for (const cell of hard) {
      holdsIdentifier(cell);
      readDate(cell, "month_word");
      readingOf([cell]);
    }

    expect(performance.now() - started).toBeLessThan(5000);
  });

  it("holds a column from the first such value, and counts without a value", () => {
    const found = readingOf(["Paid", "4111 1111 1111 1111", NEVER_ISSUED_SSN]);

    expect(found.doubt).toEqual({
      count: 2,
      rows: [3, 4],
      kinds: ["card_number", "ssn"],
    });
    expect(JSON.stringify(found)).not.toMatch(/1111|900/u);
    expect(doubtOf(found, undefined)).toEqual(found.doubt);
    expect(
      doubtOf(found, {
        override: { reason: "Order numbers", by: "a", at: "b" },
      }),
    ).toBeUndefined();
  });
});

describe("the rows before the columns are named", () => {
  it("withholds a column below a refused header and a cell that looks like one", () => {
    expect(
      withheldCells([
        ["Name", "SSN", "Note"],
        ["Ann", "x", "Paid 4111111111111111"],
        ["Bo", "y", "Fine"],
      ]),
    ).toEqual([
      [false, false, false],
      [false, true, true],
      [false, true, false],
    ]);
  });
});
