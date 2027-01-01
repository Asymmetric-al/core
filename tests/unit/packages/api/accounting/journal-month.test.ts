import { describe, expect, it } from "vitest";

import { compileQuickBooksJournals } from "../../../../../packages/api/src/admin/accounting/quickbooks-journal";
import { compileXeroJournals } from "../../../../../packages/api/src/admin/accounting/xero-journal";

import {
  CHECKING,
  TRACKED,
  compiled,
  december,
  january,
  quickBooks,
  release,
  xero,
} from "./journal-fixture";

const LINK = "https://admin.example.test/accounting/releases/12";

const inQuickBooks = () =>
  compiled(compileQuickBooksJournals(release(december), quickBooks()));

const nextInQuickBooks = () =>
  compiled(compileQuickBooksJournals(release(january, 13), quickBooks()));

const inXero = () => compiled(compileXeroJournals(release(december), xero()));

const nextInXero = () =>
  compiled(compileXeroJournals(release(january, 13), xero()));

const quickBooksLine = (
  type: "Debit" | "Credit",
  amount: string,
  account: string,
  description: string,
  fundClass?: string,
) =>
  `{"Description":"${description}","Amount":${amount},"DetailType":"JournalEntryLineDetail","JournalEntryLineDetail":{"PostingType":"${type}","AccountRef":{"value":"${account}"}${
    fundClass === undefined ? "" : `,"ClassRef":{"value":"${fundClass}"}`
  }}}`;

const quickBooksEntry = (
  date: string,
  reference: string,
  title: string,
  lines: string[],
  sequence = 12,
) =>
  `{"TxnDate":"${date}","DocNumber":"${reference}","PrivateNote":"${title}. Asym release ${sequence}. ${LINK}","Line":[${lines.join(",")}]}`;

const xeroLine = (
  amount: string,
  code: string,
  description: string,
  option: string,
) =>
  `{"LineAmount":${amount},"AccountCode":"${code}","Description":"${description}","TaxType":"NONE","Tracking":[{"TrackingCategoryID":"${TRACKED}","TrackingOptionID":"eeeeeeee-0000-4000-8000-000000000${option}"}]}`;

const xeroEntry = (date: string, narration: string, lines: string[]) =>
  `{"ManualJournals":[{"Narration":"${narration}","Date":"${date}","Status":"POSTED","LineAmountTypes":"NoTax","ShowOnCashBasisReports":true,"Url":"${LINK}","JournalLines":[${lines.join(",")}]}]}`;

describe("one month in QuickBooks", () => {
  it("writes exactly the entries a bookkeeper would write", () => {
    expect(inQuickBooks().journals.map(({ body }) => body)).toEqual([
      quickBooksEntry(
        "2027-12-15",
        "QNV6-12-2712F1",
        "Processing fees, December 2027",
        [
          quickBooksLine(
            "Debit",
            "3.21",
            "60",
            "Processing fees: General",
            "502",
          ),
          quickBooksLine(
            "Debit",
            "15.00",
            "61",
            "Dispute fees: General",
            "502",
          ),
          quickBooksLine("Credit", "18.21", "90", "Stripe balance"),
        ],
      ),
      quickBooksEntry("2027-12-31", "QNV6-12-2712G1", "Gifts, December 2027", [
        quickBooksLine("Debit", "428.20", "90", "Stripe balance"),
        quickBooksLine(
          "Credit",
          "250.70",
          "40",
          "Gifts: Clean Water, with donor restrictions",
          "501",
        ),
        quickBooksLine(
          "Credit",
          "177.50",
          "40",
          "Gifts: General, without donor restrictions",
          "502",
        ),
      ]),
      quickBooksEntry("2027-12-16", "QNV6-12-2712P1", "Payout, December 2027", [
        quickBooksLine("Debit", "60.00", "10", "Payout to the bank"),
        quickBooksLine("Credit", "60.00", "90", "Stripe balance"),
      ]),
      quickBooksEntry("2027-12-18", "QNV6-12-2712P2", "Payout, December 2027", [
        quickBooksLine("Debit", "20.05", "10", "Payout to the bank"),
        quickBooksLine("Credit", "20.05", "90", "Stripe balance"),
      ]),
      quickBooksEntry(
        "2027-12-21",
        "QNV6-12-2712P3",
        "Payout that came back, December 2027",
        [
          quickBooksLine("Debit", "20.05", "90", "Stripe balance"),
          quickBooksLine("Credit", "20.05", "10", "Payout that came back"),
        ],
      ),
      quickBooksEntry(
        "2027-12-28",
        "QNV6-12-2712R1",
        "Refunds and disputes, December 2027",
        [
          quickBooksLine(
            "Debit",
            "100.50",
            "91",
            "Money held in disputes: Clean Water",
            "501",
          ),
          quickBooksLine(
            "Debit",
            "50.25",
            "41",
            "Refunds: Clean Water, with donor restrictions",
            "501",
          ),
          quickBooksLine(
            "Debit",
            "100.50",
            "42",
            "Lost disputes: Clean Water, with donor restrictions",
            "501",
          ),
          quickBooksLine("Credit", "150.75", "90", "Stripe balance"),
          quickBooksLine(
            "Credit",
            "100.50",
            "91",
            "Money held in disputes: Clean Water",
            "501",
          ),
        ],
      ),
    ]);
  });

  it("writes the payout over the month's end in the month it arrives", () => {
    expect(nextInQuickBooks().journals.map(({ body }) => body)).toEqual([
      quickBooksEntry(
        "2028-01-03",
        "QNV6-13-2801P1",
        "Payout, January 2028",
        [
          quickBooksLine("Debit", "177.89", "10", "Payout to the bank"),
          quickBooksLine("Credit", "177.89", "90", "Stripe balance"),
        ],
        13,
      ),
    ]);
  });

  it("leaves in Stripe balance what is at Stripe and what is on its way", () => {
    const balances = new Map<string, number>();

    for (const { month, lines } of [
      ...inQuickBooks().journals,
      ...nextInQuickBooks().journals,
    ]) {
      for (const { accountId, side, cents } of lines) {
        if (accountId === "90") {
          balances.set(
            month,
            (balances.get(month) ?? 0) + (side === "debit" ? cents : -cents),
          );
        }
      }
    }

    expect(Object.fromEntries(balances)).toEqual({
      "2027-12": 2135 + 17_789,
      "2028-01": -17_789,
    });
  });

  it("says which steps of a payout need no entry", () => {
    expect(inQuickBooks().withoutJournal).toEqual([
      { factId: "po-failed:payout_left", because: "bank_account_not_moved" },
      { factId: "po-instant:payout_left", because: "bank_account_not_moved" },
      { factId: "po-month-end:payout_left", because: "bank_account_not_moved" },
    ]);
    expect(inQuickBooks().bankLines).toEqual([]);
  });
});

describe("one month in Xero", () => {
  it("writes the entries with the same tracking on both sides and no payout", () => {
    expect(inXero().journals.map(({ body }) => body)).toEqual([
      xeroEntry(
        "2027-12-15",
        "QNV6-12-2712F1 Processing fees, December 2027. Asym release 12",
        [
          xeroLine("3.21", "600", "Processing fees: General", "502"),
          xeroLine("15.00", "610", "Dispute fees: General", "502"),
          xeroLine("-18.21", "900", "Stripe balance: General", "502"),
        ],
      ),
      xeroEntry(
        "2027-12-31",
        "QNV6-12-2712G1 Gifts, December 2027. Asym release 12",
        [
          xeroLine("250.70", "900", "Stripe balance: Clean Water", "501"),
          xeroLine("177.50", "900", "Stripe balance: General", "502"),
          xeroLine(
            "-250.70",
            "400",
            "Gifts: Clean Water, with donor restrictions",
            "501",
          ),
          xeroLine(
            "-177.50",
            "400",
            "Gifts: General, without donor restrictions",
            "502",
          ),
        ],
      ),
      xeroEntry(
        "2027-12-28",
        "QNV6-12-2712R1 Refunds and disputes, December 2027. Asym release 12",
        [
          xeroLine(
            "100.50",
            "910",
            "Money held in disputes: Clean Water",
            "501",
          ),
          xeroLine(
            "50.25",
            "410",
            "Refunds: Clean Water, with donor restrictions",
            "501",
          ),
          xeroLine(
            "100.50",
            "420",
            "Lost disputes: Clean Water, with donor restrictions",
            "501",
          ),
          xeroLine("-150.75", "900", "Stripe balance: Clean Water", "501"),
          xeroLine(
            "-100.50",
            "910",
            "Money held in disputes: Clean Water",
            "501",
          ),
        ],
      ),
    ]);
  });

  it("names every bank line the bookkeeper will see instead", () => {
    expect(inXero().bankLines).toEqual([
      {
        factId: "po-instant:payout_arrived",
        payoutId: "po-instant",
        destinationId: CHECKING,
        date: "2027-12-16",
        cents: 6000,
      },
      {
        factId: "po-failed:payout_arrived",
        payoutId: "po-failed",
        destinationId: CHECKING,
        date: "2027-12-18",
        cents: 2005,
      },
      {
        factId: "po-failed:payout_returned",
        payoutId: "po-failed",
        destinationId: CHECKING,
        date: "2027-12-21",
        cents: -2005,
      },
    ]);
    expect(nextInXero().journals).toEqual([]);
    expect(nextInXero().bankLines).toEqual([
      {
        factId: "po-month-end:payout_arrived",
        payoutId: "po-month-end",
        destinationId: CHECKING,
        date: "2028-01-03",
        cents: 17_789,
      },
    ]);
  });

  it("accounts for every source once", () => {
    const { journals, withoutJournal } = inXero();

    expect(
      [
        ...journals.flatMap(({ sources }) => sources),
        ...withoutJournal.map(({ factId }) => factId),
      ].toSorted(),
    ).toEqual(december.map(({ factId }) => factId).toSorted());
  });
});
