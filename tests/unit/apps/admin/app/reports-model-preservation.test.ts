import { describe, expect, it } from "vitest";

import type { AdminCrmReportResponse } from "@asym/database/types";

import {
  buildGivingSummaryText,
  deriveFundRows,
  deriveReportKpis,
  readReportCompleteness,
  reportCurrency,
  reportGroupLabels,
} from "../../../../../apps/admin/app/(app)/reports/report-model";

function makeReport(
  overrides: Partial<AdminCrmReportResponse> = {},
): AdminCrmReportResponse {
  return {
    slice: "funds",
    filters: {
      dateFrom: "2026-01-01",
      dateTo: "2026-06-30",
      search: null,
    },
    rows: [
      {
        id: "fund-a",
        label: "General Fund",
        amountCents: 12_550,
        giftCount: 2,
        donorCount: 2,
        lastGiftAt: "2026-06-01T00:00:00Z",
        status: "active",
        metadata: {
          currencies: ["USD"],
          fundKind: "organization",
          restrictionClass: "unrestricted",
        },
      },
      {
        id: "fund-b",
        label: "Relief Fund",
        amountCents: 30_050,
        giftCount: 1,
        donorCount: 1,
        lastGiftAt: "2026-06-15T00:00:00Z",
        status: "active",
        metadata: {
          currencies: ["USD"],
          fundKind: "organization",
          restrictionClass: "purpose_restricted",
        },
      },
    ],
    completeness: {
      complete: true,
      includedGiftCount: 3,
      donationLimit: 50_000,
    },
    totals: {
      amountCents: 42_600,
      giftCount: 3,
      donorCount: 3,
      rowCount: 2,
      currency: "USD",
      currencies: ["USD"],
      hasMixedCurrencies: false,
      hasUnknownCurrency: false,
    },
    audit: {
      exportRequired: true,
      loggedEvents: ["actor", "tenant", "filters", "rowCount", "timestamp"],
    },
    ...overrides,
  };
}

describe("reports report-model preservation", () => {
  it("picks the highest-giving fund in summary text and formats exact cents", () => {
    const summary = buildGivingSummaryText(makeReport());

    expect(summary).toContain("$426.00 from 3 gifts by 3 donors");
    expect(summary).toContain("Top fund: Relief Fund, $300.50");
  });

  it("distinguishes missing completeness from false completeness", () => {
    const base = makeReport();

    const withoutCompleteness = {
      ...base,
      completeness: undefined,
    };

    expect(readReportCompleteness(base)?.complete).toBe(true);
    expect(readReportCompleteness(withoutCompleteness)).toBeUndefined();

    const cappedSummary = buildGivingSummaryText(
      makeReport({
        completeness: {
          complete: false,
          includedGiftCount: 500,
          donationLimit: 500,
        },
      }),
    );

    expect(cappedSummary).toContain("only the most recent 500 gifts");
  });

  it("refuses to average or sum mixed currencies and computes fund restriction labels", () => {
    const mixed = makeReport({
      totals: {
        amountCents: 42_600,
        giftCount: 3,
        donorCount: 3,
        rowCount: 2,
        currencies: ["USD", "EUR"],
        hasMixedCurrencies: true,
        hasUnknownCurrency: false,
      },
    });

    expect(reportCurrency(mixed)).toBeNull();
    const kpis = deriveReportKpis(mixed);
    expect(kpis[0]?.value).toBe("—");
    expect(kpis[2]?.unavailableReason).toContain("different currencies");

    const rows = deriveFundRows(makeReport());
    expect(rows[0]?.restrictionClass).toBe("Unrestricted");
    expect(rows[1]?.restrictionClass).toBe("Purpose-restricted");
    expect(reportGroupLabels(makeReport({ slice: "donors" })).singular).toBe(
      "donor",
    );
    expect(
      reportGroupLabels(makeReport({ slice: "sync-failures" })).singular,
    ).toBe("fund");
  });
});
