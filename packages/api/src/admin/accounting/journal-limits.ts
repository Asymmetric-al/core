const LIMITS_QBO =
  "https://developer.intuit.com/app/developer/qbo/docs/learn/limits-and-throttles";

const JOURNAL_QBO =
  "https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/journalentry";

const JOURNAL_XERO =
  "https://developer.xero.com/documentation/api/accounting/manualjournals";

const TRACKING_XERO =
  "https://developer.xero.com/documentation/api/accounting/trackingcategories";

interface JournalLimit {
  readonly max: number;
  readonly page: string;
  readonly standing: "documented" | "measure_in_the_sandbox";
}

export const QUICKBOOKS_LIMITS = {
  reference: { max: 21, page: JOURNAL_QBO, standing: "documented" },
  note: { max: 4000, page: JOURNAL_QBO, standing: "documented" },
  description: {
    max: 1000,
    page: JOURNAL_QBO,
    standing: "measure_in_the_sandbox",
  },
  lines: { max: 100, page: LIMITS_QBO, standing: "measure_in_the_sandbox" },
  decimals: { max: 2, page: JOURNAL_QBO, standing: "measure_in_the_sandbox" },
} as const satisfies Record<string, JournalLimit>;

export const XERO_LIMITS = {
  narration: {
    max: 200,
    page: JOURNAL_XERO,
    standing: "measure_in_the_sandbox",
  },
  description: {
    max: 1000,
    page: JOURNAL_XERO,
    standing: "measure_in_the_sandbox",
  },
  lines: { max: 200, page: JOURNAL_XERO, standing: "measure_in_the_sandbox" },
  decimals: { max: 2, page: JOURNAL_XERO, standing: "measure_in_the_sandbox" },
  trackingPerLine: { max: 2, page: TRACKING_XERO, standing: "documented" },
} as const satisfies Record<string, JournalLimit>;

export const LARGEST_TOTAL = 999_999_999_999_999;
