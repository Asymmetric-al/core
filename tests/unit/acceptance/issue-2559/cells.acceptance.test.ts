import {
  array,
  assert,
  constantFrom,
  integer,
  property,
  string,
} from "fast-check";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  CELL_RULES_VERSION,
  createBlankTest,
  createColumnReader,
  DATE_FORMATS,
  dateInWords,
  dateProposal,
  doubtOf,
  hideLongNumbers,
  holdsIdentifier,
  isCountry,
  keptHeadings,
  namesIdColumn,
  offeredBlankTokens,
  readDate,
  refusedColumns,
  refusedHeader,
  unreadDate,
  withoutExamples,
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
    ["2019-04-03T23:30:00.000Z", "year_first"],
    ["2019-04-03 23:30:00+00:00", "year_first"],
    ["2019-04-03 23:30:00.000 +02", "year_first"],
    ["2019-04-03T00:00:00.001Z", "year_first"],
    ["3/4/2019 12:00 PM GMT", "day_first"],
    ["2019-04-03 25:99", "year_first"],
    ["2019-04-03 24:00", "year_first"],
    ["2019-04-03 12:60", "year_first"],
    ["2019-04-03 12:00:60", "year_first"],
    ["3/4/2019 13:00 PM", "day_first"],
    ["2019-04-03T00:00:01-05:00", "year_first"],
    ["2019-04-03T01:00:00+0000", "year_first"],
    ["3...Apr...2019", "month_word"],
    ["3/-Apr/.2019", "month_word"],
    ["3-/Apr 2019", "month_word"],
    ["3 Apr--2019", "month_word"],
    ["Apr..3, 2019", "month_word"],
    ["3 Apr,, 2019", "month_word"],
    ["3st April 2019", "month_word"],
    ["1th April 2019", "month_word"],
    ["April 11st, 2019", "month_word"],
    ["22th April 2019", "month_word"],
    ["Tuesday, 3 April 2019", "month_word"],
    ["Thu 3 April 2019", "month_word"],
    ["25/04/2019.", "day_first"],
    ["25 04.2019", "day_first"],
    ["25//04//2019", "day_first"],
    ["2019-Apr-31", "month_word"],
    ["of April 3 2019", "month_word"],
  ] as const)("does not read %s as %s", (written, format) => {
    expect(readDate(written, format)).toBeUndefined();
  });

  it.each([
    ["2019-04-03", "year_first"],
    ["2019/4/3", "year_first"],
    ["20190403", "year_first"],
    ["2019-04-03 00:00:00", "year_first"],
    ["2019-04-03T00:00:00Z", "year_first"],
    ["2019-04-03T00:00:00.000Z", "year_first"],
    ["2019-04-03 00:00:00.000+00:00", "year_first"],
    ["2019-04-03T00:00:00+02", "year_first"],
    ["2019-04-03 00:00:00 UTC", "year_first"],
    ["3/4/2019 12:00 AM GMT", "day_first"],
    ["2019-04-03 23:59:59", "year_first"],
    ["2019-04-03 14:22:05.123", "year_first"],
    ["3/4/2019 12:59 pm", "day_first"],
    ["3/4/2019 0:00", "day_first"],
    ["03.04.2019", "day_first"],
    ["4/3/2019 12:00:00 AM", "month_first"],
    ["3 April 2019", "month_word"],
    ["3-Apr-2019", "month_word"],
    ["April 3rd, 2019", "month_word"],
    ["Wednesday, 3 April 2019", "month_word"],
    [" 3 apr. 2019 ", "month_word"],
    ["2019-04-03T00:00:00+0000", "year_first"],
    ["2019-04-03T00:00:00+00", "year_first"],
    ["2019-04-03T00:00:00-05:00", "year_first"],
    ["03 / 04 / 2019", "day_first"],
    ["3. 4. 2019", "day_first"],
    ["03.04.2019.", "day_first"],
    ["3. 4. 2019.", "day_first"],
    ["2019 - 04 - 03", "year_first"],
    ["2019.04.03.", "year_first"],
    ["2019-Apr-3", "month_word"],
    ["2019 April 03", "month_word"],
    ["3rd of April 2019", "month_word"],
    ["3. April 2019", "month_word"],
    ["3. Apr. 2019", "month_word"],
    ["3.Apr.2019", "month_word"],
    ["3 - Apr - 2019", "month_word"],
    ["3-Apr.-2019", "month_word"],
    ["3/Apr/2019", "month_word"],
    ["03Apr2019", "month_word"],
    ["3 April, 2019", "month_word"],
    ["April 3 , 2019", "month_word"],
    ["Apr. 3, 2019", "month_word"],
    ["Wed , 3 April 2019", "month_word"],
    ["2019-04-03   14:22", "year_first"],
    ["3/4/2019 12:59   PM", "day_first"],
    ["3 April 2019  , 14:22", "month_word"],
  ] as const)("reads %s as %s", (written, format) => {
    expect(readDate(written, format)).toBe("2019-04-03");
  });

  it.each([
    ["Tues 2 April 2019", "2019-04-02"],
    ["Thur, 4 April 2019", "2019-04-04"],
    ["Thurs. April 4th, 2019", "2019-04-04"],
    ["1st April 2019", "2019-04-01"],
    ["April 22nd 2019", "2019-04-22"],
    ["13th April 2019", "2019-04-13"],
    ["25 / 04 / 2019", "2019-04-25"],
    ["25. 04. 2019", "2019-04-25"],
    ["25.04.2019.", "2019-04-25"],
    ["2019-Apr-25", "2019-04-25"],
  ])("reads %s in one format only", (written, date) => {
    const readings = DATE_FORMATS.flatMap(
      (format) => readDate(written, format) ?? [],
    );

    expect(readings).toEqual([date]);
  });

  it("says a date in words", () => {
    expect(dateInWords("2019-04-03")).toBe("3 April 2019");
  });

  it.each([
    "1998",
    "1800",
    "2199",
    "May 2003",
    "Sept. 2003",
    "2003 May",
    "05/2003",
    "12 / 2003",
    "2003-05",
  ])("takes %s for a date without a day or a month", (partial) => {
    expect(unreadDate(partial)).toBe("partial_date");
  });

  it.each([
    "31/02/2019",
    "soon",
    "3/4/19",
    "2019-04-03 25:99",
    "soon 12:00Z",
    "Room 2024",
    "Code-1234",
    "99/2003",
    "00/2003",
    "2003-13",
    "0000",
    "1799",
    "May 1234",
  ])("takes %s for no date at all", (other) => {
    expect(unreadDate(other)).toBe("date_not_read");
  });

  it("knows a date whose day depends on its time zone", () => {
    expect(unreadDate("2019-04-03T23:30:00Z")).toBe("date_with_zone");
  });

  const proposalOf = (cells: readonly string[]) =>
    dateProposal(readingOf(cells).dates);

  it("offers the formats that fit when the cells are written in two ways", () => {
    expect(proposalOf(["2019-04-03", "25/12/2019"])).toEqual({
      proposed: undefined,
      readable: 2,
      differs: false,
      choices: [
        {
          format: "year_first",
          cell: "2019-04-03",
          reads: "2019-04-03",
          unread: 1,
        },
        {
          format: "day_first",
          cell: "25/12/2019",
          reads: "2019-12-25",
          unread: 1,
        },
      ],
    });
  });

  it("proposes nothing while another format reads one cell differently, and counts what each can't read", () => {
    const found = proposalOf([
      "01/02/2019",
      "02/03/2019",
      "03/04/2019",
      "25/12/2019",
    ]);

    expect(found).toMatchObject({
      proposed: undefined,
      readable: 4,
      differs: true,
      choices: [
        { format: "day_first", unread: 0 },
        { format: "month_first", unread: 1 },
      ],
    });
    expect(proposalOf(["03/03/2019", "25/12/2019"]).proposed).toBe("day_first");
  });

  it("proposes nothing for such a column when its cells are withheld", () => {
    const found = withoutExamples(readingOf(["03/04/2019", "25/12/2019"]));

    expect(dateProposal(found.dates)).toMatchObject({
      proposed: undefined,
      differs: true,
      choices: [{ cell: null }, { cell: null, unread: 1 }],
    });
  });

  it("shows a cell that differs between the ways it can be read", () => {
    const { choices } = dateProposal(
      readingOf(["03/03/2019", "03/04/2019"]).dates,
    );

    expect(choices).toEqual([
      {
        format: "day_first",
        cell: "03/04/2019",
        reads: "2019-04-03",
        unread: 0,
      },
      {
        format: "month_first",
        cell: "03/04/2019",
        reads: "2019-03-04",
        unread: 0,
      },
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
  it.each(["1.23E+05", "1,23E+05", "1E+05", "1,23E5", "4e+7", "-1.2e-3"])(
    "finds the scientific notation in %s",
    (cell) => {
      expect(readingOf([cell]).ids.scientific).toEqual({ count: 1, rows: [2] });
    },
  );

  it.each(["12E4", "100E12", "4e7", "E12", "12E", "1.23.4E5"])(
    "takes %s for a real ID",
    (cell) => {
      expect(readingOf([cell]).ids.scientific).toBeNull();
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
    const found = readingOf(["00001", "9", "1e+5"], ["9", "1E+5"]);

    expect(found.ids).toEqual({
      scientific: null,
      decimal: null,
      lostZeros: null,
    });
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
    ["SS#", "ssn"],
    ["SS No", "ssn"],
    ["SS Number", "ssn"],
    ["S.S. #", "ssn"],
    ["SSNO", "ssn"],
    ["SSNumber", "ssn"],
    ["SS Nbr", "ssn"],
    ["SS (last 4)", "ssn"],
    ["Social #", "ssn"],
    ["Soc. No.", "ssn"],
    ["Donor SS#", "ssn"],
    ["Passport (US)", "passport"],
    ["Passport (CAN)", "passport"],
    ["Passport details", "passport"],
    ["Passport information", "passport"],
    ["Passport / Visa", "passport"],
    ["Visa / Passport", "passport"],
    ["US Passport", "passport"],
    ["Passport number?", "passport"],
    ["Passport expiry and number", "passport"],
    ["Credit Card Information", "card_number"],
    ["Credit card details", "card_number"],
    ["Credit Card Info", "card_number"],
    ["Debit card details", "card_number"],
    ["CC info", "card_number"],
    ["Payment card data", "card_number"],
    ["Visa #", "card_number"],
    ["Visa number", "card_number"],
    ["Visa/Mastercard No.", "card_number"],
    ["Mastercard Number", "card_number"],
    ["Master Card #", "card_number"],
    ["MasterCardNumber", "card_number"],
    ["Amex #", "card_number"],
    ["American Express number", "card_number"],
    ["Discover #", "card_number"],
    ["Diners Club number", "card_number"],
    ["Gift card or credit card number", "card_number"],
    ["Business credit card number", "card_number"],
    ["Bank number", "bank_account"],
    ["Bank #", "bank_account"],
    ["Bank information", "bank_account"],
    ["Bank info", "bank_account"],
    ["Checking #", "bank_account"],
    ["Savings #", "bank_account"],
    ["Chequing no", "bank_account"],
    ["Acct No Checking", "bank_account"],
    ["Acct # (savings)", "bank_account"],
    ["Account number for ACH", "bank_account"],
    ["Account no. for direct deposit", "bank_account"],
    ["Account / Routing", "bank_account"],
    ["Routing and account", "bank_account"],
    ["Bank routing", "bank_account"],
    ["Routing", "bank_account"],
    ["ACH number", "bank_account"],
    ["ACH #", "bank_account"],
    ["EFT number", "bank_account"],
    ["RTN", "bank_account"],
    ["RTN #", "bank_account"],
    ["Bank RTN", "bank_account"],
    ["Direct deposit account", "bank_account"],
    ["CVV (card)", "card_security_code"],
    ["Entry code / card security code", "card_security_code"],
    ["SS", "ssn"],
    ["Ss", "ssn"],
    ["S.S.", "ssn"],
    ["Donor SS", "ssn"],
    ["Soc Sec", "ssn"],
    ["Social", "ssn"],
    ["Security Code (back of card)", "card_security_code"],
    ["Security Code - back", "card_security_code"],
    ["Card back security code", "card_security_code"],
    ["Security code on front", "card_security_code"],
    ["3-digit code", "card_security_code"],
    ["Code on back of card", "card_security_code"],
    ["Sec. code", "card_security_code"],
    ["Passport/Country", "passport"],
    ["Passport & Country", "passport"],
    ["Passport and country", "passport"],
    ["Passport and expiry", "passport"],
    ["Passport (valid)", "passport"],
    ["Passport: received", "passport"],
    ["Passport - country", "passport"],
    ["Passport, expiry date", "passport"],
    ["Current passport", "passport"],
    ["Passport expiry & no.", "passport"],
    ["Passport copy", "passport"],
    ["What is your passport?", "passport"],
    ["Do you have a passport? / number", "passport"],
    ["Bank Name and Account", "bank_account"],
    ["Bank name & number", "bank_account"],
    ["Bank / branch / account", "bank_account"],
    ["Direct debit account", "bank_account"],
    ["Direct Debit no", "bank_account"],
    ["Direct debit details", "bank_account"],
    ["Acct (Chk)", "bank_account"],
    ["Acct # (Sav)", "bank_account"],
    ["Chk Acct", "bank_account"],
    ["Cheque account number", "bank_account"],
    ["Bank ID", "bank_account"],
    ["Bank code", "bank_account"],
    ["SWIFT code", "bank_account"],
    ["Account for direct deposit", "bank_account"],
    ["Savings no", "bank_account"],
    ["Bank account 123 456 789", "bank_account"],
    ["CCV", "card_security_code"],
    ["CV2", "card_security_code"],
    ["CAV2", "card_security_code"],
    ["CVC2", "card_security_code"],
    ["CC Security", "card_security_code"],
    ["CC sec. code", "card_security_code"],
    ["SIN (Canada)", "sin"],
    ["SIN - spouse", "sin"],
    ["Spouse SIN", "sin"],
    ["SIN/BN", "sin"],
    ["Social Ins. No.", "sin"],
    ["Soc. Ins. #", "sin"],
    ["Social (last 4)", "ssn"],
    ["Soc. last 4", "ssn"],
    ["Donor SS (last 4)", "ssn"],
    ["Banking account", "bank_account"],
    ["Banking details", "bank_account"],
    ["Banking info", "bank_account"],
    ["Bank Accnt", "bank_account"],
    ["Bank acnt no", "bank_account"],
    ["Bk Acct", "bank_account"],
    ["Bnk Acct", "bank_account"],
    ["Transit/Account", "bank_account"],
    ["Institution/Transit/Account", "bank_account"],
    ["Chkng Acct", "bank_account"],
    ["Ckng account", "bank_account"],
    ["DDA #", "bank_account"],
    ["DDA", "bank_account"],
    ["DDA account", "bank_account"],
    ["MICR", "bank_account"],
    ["MICR line", "bank_account"],
    ["Pass port no", "passport"],
    ["Pass port", "passport"],
    ["PPT No", "passport"],
    ["PPT #", "passport"],
    ["Psprt", "passport"],
    ["bankaccountnumber", "bank_account"],
    ["BANKACCOUNTNUMBER", "bank_account"],
    ["bankaccountno", "bank_account"],
    ["bankacctno", "bank_account"],
    ["bankacctnum", "bank_account"],
    ["bkacctno", "bank_account"],
    ["chkacctno", "bank_account"],
    ["checkingaccountnumber", "bank_account"],
    ["savingsaccountnumber", "bank_account"],
    ["bankroutingnumber", "bank_account"],
    ["socialinsurancenumber", "sin"],
    ["ssnlast4", "ssn"],
    ["SIN/NAS", "sin"],
    ["SIN / NAS", "sin"],
    ["SIN NAS", "sin"],
    ["Last 4 of Social", "ssn"],
    ["Last 4 social", "ssn"],
    ["Last 4 digits of Social", "ssn"],
    [
      `${"Tell us about your trip. ".repeat(30)}What is your passport number?`,
      "passport",
    ],
    ["Visa and Mastercard or Amex no.", "card_number"],
    ["Passport (must include number)", "passport"],
    ["Psprt #", "passport"],
    ["Passport exp. / no.", "passport"],
    ["Passport (as it appears)", "passport"],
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
    "Credit Card",
    "Credit card?",
    "Credit card type",
    "Visa",
    "Visa type",
    "Visa expiry",
    "Amex",
    "Discovery number",
    "Membership card number",
    "MembershipCardNumber",
    "Member Card #",
    "Library card number",
    "Gift card no.",
    "Gift cards number",
    "Loyalty card #",
    "Christmas card number",
    "Number of Christmas cards",
    "Greeting card no",
    "ID card number",
    "Report card number",
    "Business card number",
    "Punch card #",
    "Mail routing",
    "Mail Routing Code",
    "Mail routing number",
    "Entry security code",
    "Door security code",
    "Building security code",
    "Gate code",
    "Security code for the door",
    "Alarm security code",
    "Checking in",
    "Checked in",
    "Savings goal",
    "ACH",
    "ACH donor",
    "Rtn address",
    "Food bank number",
    "Class no",
    "Social friends",
    "Social event",
    "Classes",
    "Prayer card number",
    "Prayer cards #",
    "Checking number of guests",
    "Check number",
    "Check #",
    "Chk #",
    "Cheque no",
    "Direct debit",
    "Direct debit amount",
    "Bank name and phone number",
    "Blood bank ID",
    "Front door code",
    "Security code for the back door",
    "Passport photo",
    "Passport size photo",
    "Passport expiry",
    "PassportCountry",
    "passport_expiry_date",
    "Do you have a passport valid for six months?",
    "Passport?",
    "Do you have a passport",
    "Do you have a passport?",
    "Valid passport",
    "Passport on file",
    "Passport (Y/N)",
    "Passport yes/no",
    "Passport received",
    "Passport status",
    "Passport issue date",
    "Passport expires",
    "Passport nationality",
    "Number of passports",
    "Passport country",
    "Passport expiry date",
    "Has passport",
    "CID",
    "CID #",
    "CVD",
    "Card Code",
    "Verification Code",
    "RT #",
    "RT number",
    "SS class",
    "SS teacher",
    "SS grade",
    "SS group",
    "SS attendance",
    "Name (as it appears) on passport",
    "Name on passport",
    "Name (as on) passport",
    "Legal name (must match passport)",
    "Name must match passport",
    "Country of passport",
    "Nationality on passport",
    "Passport exp. date",
    "Passport expiration date (mm/dd/yyyy)",
    "Passport expiry (DD-MM-YYYY)",
    "Bank account type",
    "Type of bank account",
    "Has bank account",
    "Has a bank account?",
    "Child security code",
    "Children's security code",
    "Check-in security code",
    "Check in code",
    "Family security code",
    "Visitor card number",
    "Connection card #",
    "Connect card no.",
    "Welcome card number",
    "Guest card #",
    "Sin teléfono",
    "SIN Employee",
    "Institution",
    "Institution Number",
    "Route #",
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

  it.each([
    "Paid 12/25/2024,4111111111111111",
    "Paid 25.12.2024 4111 1111 1111 1111",
    "Items 1,4111 1111 1111 1111",
    "Items 1,4111111111111111",
    "1.4111 1111 1111 1111",
    "2024.4111111111111111",
    "4111.1111.1111.1111",
    "4111/1111/1111/1111",
    "4111_1111_1111_1111",
    "4111,1111,1111,1111",
    "4111, 1111, 1111, 1111",
    "4111\n1111\n1111\n1111",
    "4111\r\n1111\r\n1111\r\n1111",
    "4111 1111\n1111 1111",
    "4111·1111·1111·1111",
    "3782.822463.10005",
    "3056/930902/5904",
    "Paid 12/25/2024,41111111 11111111",
    "0.4111111111111111 paid",
    "4111-1111.1111-1111",
    "4111 1111-1111/1111",
    "4111.1111 1111_1111",
    "4111    1111    1111    1111",
    "4111x1111x1111x1111",
    "4111 X 1111 X 1111 X 1111",
    "3782-822463.10005",
    "4111111111111111,12/26,123",
    "a4111111111111111b",
    "ref 12a4111111111111111",
    "+1 4111111111111111",
    "٤١١١١١١١١١١١١١١١",
    "४१११ ११११ ११११ ११११",
  ])("finds the card number in %j", (value) => {
    expect(holdsIdentifier(value)).toBe("card_number");
  });

  it("knows an SSN in any dash", () => {
    for (const written of [
      NEVER_ISSUED_SSN,
      NEVER_ISSUED_SSN.replaceAll("-", "\u2011"),
      `SSN ${NEVER_ISSUED_SSN}.`,
      ` ${NEVER_ISSUED_SSN} `,
      ...[" ", " - ", "- ", "\u2009"].map((gap) =>
        NEVER_ISSUED_SSN.replaceAll("-", gap),
      ),
      "900 00-0000",
      "900-00 0000",
      "900 - 00 0000",
      "900\u201100 0000",
      "SSN 900000000",
      "ssn:900000000",
      "SSN#900000000",
      "ssn900000000",
      "his social security number 900000000.",
      "Social Security: 900000000",
      "٩٠٠-٠٠-٠٠٠٠",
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
    "4222222222222",
    "4915112345678",
    "+123 45 6789",
    "900 00 00000",
    "900.00.0000",
    "900/00/0000",
    "900  00  0000",
    "900 00.0000",
    "1 900 00 0000",
    "900/00/0000/1",
    "192.168.1.1000",
    "SSN 12345678",
    "SSN is private, call 5550100199",
    "0.4111111111111111",
    "-41.4111111111111111",
    " 141.4111111111111111 ",
    "40.4111111111111, -73.9857",
    "5e694d2e4111111111111111aabbccdd",
    "+378282246310005",
    "4111 1112 / 1111 1111",
    "4,111,111,111",
    "12/25/2024, 12/26/2024, 01/02/2025",
    "555 010 0199 / 555 010 0142",
    "192.168.100.200",
    "41111111, 11111111",
    "41111111/11111111",
    "41111111\n11111111",
    "4111 1111, 1111 1111",
    "4111 1111 / 1111 1111",
    "4111-1111; 1111-1111",
    "9999 9999, 4111 1111, 1111 1111, 9999 9999",
    "4111    1111    1111    1112",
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
    const long = (part: string) => part.repeat(Math.ceil(98_301 / part.length));

    const hard = [
      long("1 "),
      long("4111-"),
      long("900-"),
      long("9"),
      `passport${long(" (")}`,
      `passport${long(" ")}x`,
      `${long("passport ")}x`,
      `${long("a ")}ssn`,
      long("visa "),
      long("visa and "),
    ];

    const started = process.cpuUsage();

    for (const cell of hard) {
      holdsIdentifier(cell);
      readDate(cell, "month_word");
      readingOf([cell]);
      refusedHeader(cell);
      refusedColumns([cell, cell], [[cell, cell]]);
      hideLongNumbers([[cell]]);
    }

    expect(process.cpuUsage(started).user / 1000).toBeLessThan(4000);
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

describe("rule 1: the headings of a file are judged together", () => {
  const kindsOf = (
    header: readonly string[],
    above: readonly (readonly string[])[] = [],
  ) => refusedColumns(header, above).map((refused) => refused?.kind ?? null);

  const FREE = null;
  const BANK = "bank_account";

  it.each([
    [["Name", "Routing #", "Account No", "City"], [], [FREE, BANK, BANK, FREE]],
    [["Sort Code", "Account Number"], [], [BANK, BANK]],
    [["Bank name", "RT #"], [], [FREE, BANK]],
    [["SSN", "RT #"], [], ["ssn", FREE]],
    [
      ["Prefix", "Name", "City"],
      [["Donor list without SSN", "", ""]],
      [FREE, FREE, FREE],
    ],
    [["Name", "Account", "Bank name"], [], [FREE, BANK, FREE]],
    [["Name", "Acct #", "Savings"], [], [FREE, BANK, FREE]],
    [["Name", "A/C no.", "Swift"], [], [FREE, BANK, FREE]],
    [["Name", "Account (last 4)", "IBAN"], [], [FREE, BANK, BANK]],
    [["Name", "Has bank account", "Account number"], [], [FREE, FREE, BANK]],
    [
      ["Name", "Email", "Type", "Account No", "City"],
      [["", "", "Bank", "", ""]],
      [FREE, FREE, FREE, BANK, FREE],
    ],
    [["Name", "Account number"], [["Community Bank donors"]], [FREE, BANK]],
    [["Name", "Account number"], [["Food bank donors"]], [FREE, FREE]],
    [["Name", "Account number", "Mail routing"], [], [FREE, FREE, FREE]],
    [
      ["Name", "Account number", "City"],
      [["Donor list", ""]],
      [FREE, FREE, FREE],
    ],
    [["Name", "Account number", "SSN"], [], [FREE, FREE, "ssn"]],
    [["Name", "Account manager", "Bank"], [], [FREE, FREE, FREE]],
    [["Institution Number", "Account Number"], [], [FREE, BANK]],
    [["Institution", "Account Number"], [], [FREE, FREE]],
    [["Account number"], [["Prayer partners, for J. Banks", ""]], [FREE]],
  ] as const)(
    "judges account headings: %j below %j",
    (header, above, kinds) => {
      expect(kindsOf(header, above)).toEqual(kinds);
    },
  );

  it.each([
    [
      ["Name", "Country", "Number", "City"],
      [["", "Passport", "", ""]],
      [FREE, FREE, "passport", FREE],
    ],
    [["Name", "Passport", "No."], [], [FREE, "passport", "passport"]],
    [["Name", "SSN", "Last 4"], [], [FREE, "ssn", "ssn"]],
    [["Name", "", "City"], [["", "SSN", ""]], [FREE, "ssn", FREE]],
    [["Name", "", "Bank"], [], [FREE, BANK, FREE]],
    [
      ["Ann", "12345678", "Rome"],
      [["Passport list 2026", "", ""]],
      [FREE, "passport", FREE],
    ],
    [["Name", "City"], [["Passport list 2026"]], [FREE, FREE]],
    [
      ["Name", "#", "nr", "last four", "", "12345"],
      [],
      [FREE, FREE, FREE, FREE, FREE, FREE],
    ],
    [["Name", "Number of gifts", "SSN"], [], [FREE, FREE, "ssn"]],
    [["Card number", "CID"], [], ["card_number", "card_security_code"]],
    [["Visa", "CID #"], [], [FREE, "card_security_code"]],
    [["Card number", "CVD"], [], ["card_number", "card_security_code"]],
    [["Amex", "Card Code"], [], [FREE, "card_security_code"]],
    [["Visa", "Verification Code"], [], [FREE, "card_security_code"]],
    [["Name", "CID"], [["", "Mastercard"]], [FREE, "card_security_code"]],
    ...["CID", "CVD", "Card Code", "Verification Code"].map(
      (code) =>
        [
          ["Name", "Credit Card", "Exp", code, "City"],
          [],
          [FREE, FREE, FREE, "card_security_code", FREE],
        ] as const,
    ),
    [["Debit cards", "CID"], [], [FREE, "card_security_code"]],
    [["Gift card", "CID"], [], [FREE, FREE]],
    [["Name", "CID", "SSN", "Bank"], [], [FREE, FREE, "ssn", FREE]],
    [["Name", "Gift 2025", "SSN"], [], [FREE, FREE, "ssn"]],
  ] as const)(
    "judges the other bare headings: %j below %j",
    (header, above, kinds) => {
      expect(kindsOf(header, above)).toEqual(kinds);
    },
  );

  it.each([
    [["Ann", "x", "Rome"], [["Name", "SSN", "City"]], [FREE, "ssn", FREE]],
    [
      ["Who", "Reference", "Town"],
      [
        ["Name", "SSN", "City"],
        ["", "", ""],
        ["all", "", ""],
      ],
      [FREE, "ssn", FREE],
    ],
    [["Name", "Reference"], [["Passport list 2026", ""]], [FREE, FREE]],
    [["Name", "Reference"], [["", "SSN"]], [FREE, FREE]],
    [["Name", "Reference", "City"], [["Name", "SSN"]], [FREE, "ssn", FREE]],
  ] as const)(
    "judges a refused name straight above: %j below %j",
    (header, above, kinds) => {
      expect(kindsOf(header, above)).toEqual(kinds);
    },
  );

  it("takes time in step with the number of headings", () => {
    const blank = Array.from({ length: 16_384 }, () => "");
    const started = process.cpuUsage();

    expect(refusedColumns(blank, [blank]).every((found) => !found)).toBe(true);
    expect(refusedColumns(blank, [["SSN"]]).at(-1)?.kind).toBe("ssn");
    expect(process.cpuUsage(started).user / 1000).toBeLessThan(4000);
  });

  it("takes no name from a long text above", () => {
    const text = `Bring your passport. ${"We leave early. ".repeat(40)}`;

    expect(kindsOf(["Name", "Number"], [[text, ""]])).toEqual([FREE, FREE]);
    expect(kindsOf(["Name", "Number"], [["Bring your passport", ""]])).toEqual([
      FREE,
      "passport",
    ]);
  });

  it("says what a heading was refused for", () => {
    expect(
      refusedColumns(
        ["SSN", "Reference", "Number"],
        [["Name", "Passport", ""]],
      ),
    ).toEqual([
      { kind: "ssn", because: "name" },
      { kind: "passport", because: "above" },
      { kind: "ssn", because: "around" },
    ]);
  });
});

describe("rule 3: the first rows hide long numbers", () => {
  it("shows a dot for each digit of a cell with five or more", () => {
    expect(
      hideLongNumbers([
        ["People of 2024", "", "Gift 2025"],
        ["Ann", "+1 (555) 010-0199", "1234", "12345", "25/12/1999"],
        ['Bo "x" 123;45', "K1A 0B1", "٤١١١١", "a1b2c3d4e5"],
      ]),
    ).toEqual([
      ["People of 2024", "", "Gift 2025"],
      ["Ann", "+• (•••) •••-••••", "1234", "•••••", "••/••/••••"],
      ['Bo "x" •••;••', "K1A 0B1", "•••••", "a•b•c•d•e•"],
    ]);
  });

  it.each([
    [
      ["Name", "CVV"],
      ["Ann", "123"],
      ["Ann", "•••"],
    ],
    [["Name;SSN;City"], ["Ann;1234;Rome"], ["Ann;••••;Rome"]],
    [
      ["Our bank", "Type"],
      ["Ann Lee", "1234", "12"],
      ["Ann Lee", "••••", "12"],
    ],
    [["Bank account 123"], ["Ann"], ["Ann"]],
    [
      ["Name", "Visa", "CID"],
      ["Ann", "739"],
      ["Ann", "•••"],
    ],
    [
      ["Name", "Credit Card", "Verification Code"],
      ["Ann", "739"],
      ["Ann", "•••"],
    ],
    [
      ["Name", "Credit Card"],
      ["Total 2025", "739"],
      ["Total 2025", "739"],
    ],
    [
      ["Name", "CID"],
      ["Ann", "739"],
      ["Ann", "739"],
    ],
    [
      ["Name", "Shoe"],
      ["Ann", "123"],
      ["Ann", "123"],
    ],
  ])(
    "takes three digits for enough with %j anywhere",
    (names, cells, shown) => {
      expect(hideLongNumbers([cells, names])[0]).toEqual(shown);
    },
  );

  it.each([
    ["AB7654321", "•••••••••"],
    ["cfghjk1t2", "•••••••••"],
    ["Ann Lee", "Ann Lee"],
    ["Christine", "Christine"],
  ])("hides %s as %s beside the name of a passport", (cell, shown) => {
    expect(hideLongNumbers([["Name", "Passport"], [cell]])[1]).toEqual([shown]);
    expect(hideLongNumbers([["Name", "Shoe"], ["CFGHJK1T2"]])[1]).toEqual([
      "CFGHJK1T2",
    ]);
  });

  it.each([
    ["NL91ABNA0417164300", "••••••••••••••••••"],
    ["GB29 NWBK 6016 1331 9268 19", "•••• •••• •••• •••• •••• ••"],
    ["Flat 2", "Flat 2"],
  ])("hides %s as %s beside the name of a bank account", (cell, shown) => {
    expect(hideLongNumbers([["Name", "IBAN"], [cell]])[1]).toEqual([shown]);
  });

  it("keeps no heading with that many digits, at the same two thresholds", () => {
    expect(
      keptHeadings(["Name", "Gift 2025", "12345", "Tel 555 0100"], []),
    ).toEqual(["Name", "Gift 2025", null, null]);
    expect(
      keptHeadings(["Name", "Gift 2025", "SSN", "Bank account 123"], []),
    ).toEqual(["Name", null, "SSN", null]);
    expect(keptHeadings(["Ann", "123"], [["Name", "CVV"]])).toEqual([
      "Ann",
      null,
    ]);
  });
});

describe("the version of the rules", () => {
  it("is raised with every change of a rule", () => {
    const files = [
      ...readdirSync("packages/lib/import/cells").map(
        (file) => `packages/lib/import/cells/${file}`,
      ),
      "packages/lib/import/text/row.ts",
    ].sort();

    const digest = createHash("sha256");

    for (const file of files) {
      digest.update(`${file}\n${readFileSync(file, "utf-8")}`);
    }

    expect(
      { version: CELL_RULES_VERSION, digest: digest.digest("hex") },
      "A rule file changed. Raise CELL_RULES_VERSION, so that plans made with the old reading are checked again, and write the new digest here.",
    ).toEqual({
      version: "2",
      digest:
        "b1d759f67e91c409cf64eae1d55976257e5239fd2e2d5a0fdb4a5b0544c4b1ed",
    });
  });
});
