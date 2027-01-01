import { describe, expect, it } from "vitest";

import { compileQuickBooksJournals } from "../../../../../packages/api/src/admin/accounting/quickbooks-journal";
import { stripeBalanceOn } from "../../../../../packages/api/src/admin/accounting/journal-stripe-balance";
import { compileXeroJournals } from "../../../../../packages/api/src/admin/accounting/xero-journal";

import {
  CHECKING,
  NOTHING_AT_START,
  compiled,
  monthOfReleases,
  quickBooks,
  xero,
} from "./journal-fixture";

const LINK = "https://admin.example.test/accounting/releases/12";

const inQuickBooks = () =>
  monthOfReleases.map((one) =>
    compiled(compileQuickBooksJournals(one, quickBooks())),
  );

const inXero = () =>
  monthOfReleases.map((one) => compiled(compileXeroJournals(one, xero())));

const bodies = (outcomes: ReturnType<typeof inQuickBooks>) =>
  outcomes.flatMap(({ journals }) => journals.map(({ body }) => body));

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
) =>
  `{"TxnDate":"${date}","DocNumber":"${reference}","PrivateNote":"${title}. Asym release ${reference.split("-")[1]}. ${LINK}","Line":[${lines.join(",")}]}`;

const xeroLine = (
  amount: string,
  code: string,
  description: string,
  option: string,
) =>
  `{"LineAmount":${amount},"AccountCode":"${code}","Description":"${description}","TaxType":"NONE","Tracking":[{"Name":"Fund","Option":"${option === "501" ? "Clean Water" : "General"}"}]}`;

const xeroEntry = (date: string, narration: string, lines: string[]) =>
  `{"ManualJournals":[{"Narration":"${narration}","Date":"${date}","Status":"POSTED","LineAmountTypes":"NoTax","ShowOnCashBasisReports":true,"Url":"${LINK}","JournalLines":[${lines.join(",")}]}]}`;

describe("one month in QuickBooks", () => {
  it("writes exactly the entries a bookkeeper would write", () => {
    expect(bodies(inQuickBooks())).toEqual([
      quickBooksEntry(
        "2027-12-15",
        "QNV6-11-2712F1",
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
      quickBooksEntry(
        "2027-12-28",
        "QNV6-13-2712R1",
        "Refunds and disputes, December 2027",
        [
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
        ],
      ),
      quickBooksEntry("2027-12-16", "QNV6-14-2712P1", "Payout, December 2027", [
        quickBooksLine("Debit", "60.00", "10", "Payout to the bank"),
        quickBooksLine("Credit", "60.00", "90", "Stripe balance"),
      ]),
      quickBooksEntry("2027-12-18", "QNV6-15-2712P1", "Payout, December 2027", [
        quickBooksLine("Debit", "20.05", "10", "Payout to the bank"),
        quickBooksLine("Credit", "20.05", "90", "Stripe balance"),
      ]),
      quickBooksEntry(
        "2027-12-21",
        "QNV6-16-2712P1",
        "Payout that came back, December 2027",
        [
          quickBooksLine("Debit", "20.05", "90", "Stripe balance"),
          quickBooksLine("Credit", "20.05", "10", "Payout that came back"),
        ],
      ),
      quickBooksEntry("2028-01-03", "QNV6-17-2801P1", "Payout, January 2028", [
        quickBooksLine("Debit", "107.89", "10", "Payout to the bank"),
        quickBooksLine("Credit", "107.89", "90", "Stripe balance"),
      ]),
    ]);
  });

  it("leaves in Stripe balance what Core's three accounts hold", () => {
    const figureOn = (lastDay: string) =>
      stripeBalanceOn(monthOfReleases, {
        provider: "quickbooks",
        currency: "USD",
        lastDay,
        start: NOTHING_AT_START,
      });

    const inBooksOn = (day: string) =>
      inQuickBooks()
        .flatMap(({ journals }) => journals)
        .filter(({ date }) => date <= day)
        .flatMap(({ lines }) => lines)
        .filter(({ accountId }) => accountId === "90")
        .reduce(
          (sum, { side, cents }) => sum + (side === "debit" ? cents : -cents),
          0,
        );

    expect(figureOn("2027-12-31")).toEqual({
      outcome: "counted",
      atStripe: 9135,
      onItsWay: 10_789,
      inDisputes: 0,
      total: 19_924,
      assumedNotOnStatement: [],
      beforeTheStart: [],
    });
    expect(figureOn("2028-01-31")).toEqual({
      outcome: "counted",
      atStripe: 9135,
      onItsWay: 0,
      inDisputes: 0,
      total: 9135,
      assumedNotOnStatement: [],
      beforeTheStart: [],
    });
    expect(figureOn("2027-12-15")).toEqual({
      outcome: "counted",
      atStripe: 23_204,
      onItsWay: 0,
      inDisputes: 10_050,
      total: 33_254,
      assumedNotOnStatement: [],
      beforeTheStart: [],
    });
    expect(inBooksOn("2027-12-31")).toBe(19_924);
    expect(inBooksOn("2028-01-31")).toBe(9135);
  });

  it("says what only moved inside Stripe balance", () => {
    expect(
      inQuickBooks().flatMap(({ withoutJournal }) => withoutJournal),
    ).toEqual(
      [
        "dispute-1:1",
        "po-instant:payout_left",
        "po-failed:payout_left",
        "po-month-end:payout_left",
      ].map((factId) => ({ factId, because: "only_inside_stripe_balance" })),
    );
    expect(inQuickBooks().flatMap(({ bankLines }) => bankLines)).toEqual([]);
  });
});

describe("one month in Xero", () => {
  it("writes the entries with the same tracking on both sides and no payout", () => {
    expect(bodies(inXero())).toEqual([
      xeroEntry(
        "2027-12-15",
        "QNV6-11-2712F1 Processing fees, December 2027. Asym release 11",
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
        "QNV6-13-2712R1 Refunds and disputes, December 2027. Asym release 13",
        [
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
        ],
      ),
    ]);
  });

  it("names every bank line the bookkeeper will see instead", () => {
    expect(inXero().flatMap(({ bankLines }) => bankLines)).toEqual([
      {
        factId: "po-instant:payout_arrived",
        payoutId: "po-instant",
        destinationId: CHECKING,
        date: "2027-12-16",
        countedOn: "2027-12-16",
        cents: 6000,
      },
      {
        factId: "po-failed:payout_arrived",
        payoutId: "po-failed",
        destinationId: CHECKING,
        date: "2027-12-18",
        countedOn: "2027-12-18",
        cents: 2005,
      },
      {
        factId: "po-failed:payout_returned",
        payoutId: "po-failed",
        destinationId: CHECKING,
        date: "2027-12-21",
        countedOn: "2027-12-21",
        cents: -2005,
      },
      {
        factId: "po-month-end:payout_arrived",
        payoutId: "po-month-end",
        destinationId: CHECKING,
        date: "2028-01-03",
        countedOn: "2028-01-03",
        cents: 10_789,
      },
    ]);
  });

  it("accounts for every source once", () => {
    for (const [index, { journals, withoutJournal }] of inXero().entries()) {
      expect(
        [
          ...journals.flatMap(({ sources }) => sources),
          ...withoutJournal.map(({ factId }) => factId),
        ].toSorted(),
      ).toEqual(
        monthOfReleases[index]?.effects.map(({ factId }) => factId).toSorted(),
      );
    }
  });
});
