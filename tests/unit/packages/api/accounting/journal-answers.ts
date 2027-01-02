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
  gifts,
  only,
  quickBooks,
  release,
  xero,
} from "./journal-fixture";

import type { JsonObject } from "@asym/database/types";
import type {
  JournalReading,
  ObservedJournal,
} from "../../../../../packages/api/src/admin/accounting/journal-entry";

export const giftsOnly = release(gifts);

export const sentToQuickBooks = only(
  compileQuickBooksJournals(giftsOnly, quickBooks()),
);

export const sentToXero = only(compileXeroJournals(giftsOnly, xero()));

export const qboLine = (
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

export const inQuickBooks = {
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

export const xeroLine = (
  amount: number,
  code: string,
  option: string | null,
) => ({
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

export const inXero = {
  ManualJournalID: "ffffffff-0000-4000-8000-000000000001",
  Narration: "QNV6-12-2712G1 Gifts, December 2027. Asym release 12",
  Date: "/Date(1830211200000+0000)/",
  Status: "POSTED",
  LineAmountTypes: "NoTax",
  ShowOnCashBasisReports: true,
  UpdatedDateUTC: "/Date(1830297600000+0000)/",
  JournalLines: [
    xeroLine(-177.5, "400", "502"),
    xeroLine(-250.7, "400", "501"),
    xeroLine(177.5, "900", "502"),
    xeroLine(250.7, "900", "501"),
  ],
};

export const read = (reading: JournalReading): ObservedJournal => {
  if (reading.state !== "read") {
    throw new Error(JSON.stringify(reading));
  }

  return reading.journal;
};

export const qboReading = (changes: JsonObject = {}) =>
  readQuickBooksJournal({ ...inQuickBooks, ...changes });

export const xeroReading = (changes: JsonObject = {}) =>
  readXeroJournal({ ...inXero, ...changes }, { currency: "USD" });

export const fromQuickBooks = (changes: JsonObject = {}) =>
  read(qboReading(changes));

export const fromXero = (changes: JsonObject = {}) =>
  read(xeroReading(changes));

export const changedLine = (index: number, line: JsonObject) => ({
  Line: inQuickBooks.Line.map((kept, place) => (place === index ? line : kept)),
});
