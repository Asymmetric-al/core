import type { JsonObject } from "./json";

export type CrmReportSlice =
  | "funds"
  | "missionaries"
  | "donors"
  | "sync-failures";

export type CrmReportFundKind = "organization";

export interface CrmReportFilters {
  dateFrom: string | null;
  dateTo: string | null;
  search: string | null;
  fundKind?: CrmReportFundKind | null;
}

export interface CrmReportAmount {
  currency: string | null;
  amountCents: number;
}

export interface CrmReportRowAmount extends CrmReportAmount {
  giftCount: number;
  donorCount: number;
  lastGiftAt: string | null;
}

export interface CrmReportRow {
  id: string;
  label: string;
  amountCents: number | null;
  amounts?: CrmReportRowAmount[];
  giftCount: number;
  donorCount: number;
  lastGiftAt: string | null;
  status: string | null;
  metadata: JsonObject;
}

/**
 * Whether a giving report read every gift in its period. A report reads at
 * most `donationLimit` gifts (newest first); past that, totals cover only the
 * most recent `includedGiftCount` gifts and must not read as the whole period.
 */
export interface AdminCrmReportCompleteness {
  complete: boolean;
  withinLimit?: boolean;
  /** Gifts read before settlement, refund and correction rules applied. */
  includedGiftCount: number;
  /** The read bound, or null when the slice is not a giving report. */
  donationLimit: number | null;
}

export interface AdminCrmReportResponse {
  slice: CrmReportSlice;
  filters: CrmReportFilters;
  rows: CrmReportRow[];
  rowsTruncated?: boolean;
  completeness: AdminCrmReportCompleteness;
  totals: {
    /**
     * Settled giving net of refunds, after approved corrections to amount
     * and designation.
     */
    amountCents: number | null;
    amounts?: CrmReportAmount[];
    giftCount: number;
    donorCount: number;
    rowCount: number;
    currency?: string | null;
    currencies?: string[];
    hasMixedCurrencies?: boolean;
    hasUnknownCurrency?: boolean;
  };
  audit: {
    exportRequired: true;
    loggedEvents: readonly [
      "actor",
      "tenant",
      "filters",
      "rowCount",
      "timestamp",
    ];
  };
}
