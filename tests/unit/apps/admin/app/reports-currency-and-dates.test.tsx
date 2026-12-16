// @vitest-environment jsdom

import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FundsGrid } from "../../../../../apps/admin/app/(app)/reports/funds-grid";
import { ReportsPageView } from "../../../../../apps/admin/app/(app)/reports/page-client";
import {
  buildGivingSummaryText,
  deriveFundRows,
  deriveGivingByFund,
  deriveReportKpis,
} from "../../../../../apps/admin/app/(app)/reports/report-model";
import { ReportsCharts } from "../../../../../apps/admin/app/(app)/reports/reports-charts";

import type {
  AdminCrmReportResponse,
  CrmReportSlice,
} from "@asym/database/types";

const send = vi.fn<typeof fetch>(() => {
  throw new Error("Unexpected reports request");
});

beforeEach(() => {
  vi.stubGlobal("fetch", send);

  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function makeReport(
  slice: CrmReportSlice,
  rows: AdminCrmReportResponse["rows"],
  totals: AdminCrmReportResponse["totals"],
): AdminCrmReportResponse {
  return {
    audit: {
      exportRequired: true,
      loggedEvents: ["actor", "tenant", "filters", "rowCount", "timestamp"],
    },
    completeness: {
      complete: true,
      donationLimit: 50_000,
      includedGiftCount: totals.giftCount,
    },
    filters: { dateFrom: null, dateTo: null, search: null },
    rows,
    slice,
    totals,
  };
}

describe("Mission Control Reports currency and lastGiftAt accuracy", () => {
  it.each(["funds", "missionaries", "donors"] as const)(
    "formats EUR-only %s reports in EUR across KPIs, grid, chart summary, and copied summary without USD symbols",
    (slice) => {
      const report = makeReport(
        slice,
        [
          {
            id: "row-1",
            label: "Europe Ministry",
            amountCents: 10_000,
            giftCount: 1,
            donorCount: 1,
            lastGiftAt: "2026-04-01T00:00:00.000Z",
            status: null,
            metadata: {
              currencies: ["eur"],
              currency: "EUR",
              hasMixedCurrencies: false,
              hasUnknownCurrency: false,
            },
          },
          {
            id: "row-2",
            label: "Alpine Relief",
            amountCents: 5000,
            giftCount: 1,
            donorCount: 1,
            lastGiftAt: "2026-04-02T00:00:00.000Z",
            status: null,
            metadata: {
              currencies: ["eur"],
              currency: "EUR",
              hasMixedCurrencies: false,
              hasUnknownCurrency: false,
            },
          },
        ],
        {
          amountCents: 15_000,
          giftCount: 2,
          donorCount: 2,
          rowCount: 2,
        },
      );

      const kpis = deriveReportKpis(report);
      expect(kpis[0]?.value).toBe("€150.00");
      expect(kpis[0]?.unavailableReason).toBeUndefined();
      expect(kpis[2]?.value).toBe("€75.00");

      const summary = buildGivingSummaryText(report);
      expect(summary).toContain("€150.00");
      expect(summary).toContain("€75.00");
      expect(summary).toContain("€100.00");
      expect(summary).not.toContain("$");

      const view = render(
        <ReportsPageView isError={false} isLoading={false} report={report} />,
      );

      expect(view.container.textContent).toContain("€150.00");
      expect(view.container.textContent).toContain("€100.00");
      expect(view.container.textContent).not.toContain("$");
    },
  );

  it.each(["funds", "missionaries", "donors"] as const)(
    "formats zero-decimal JPY %s reports without dividing by 100",
    (slice) => {
      const report = makeReport(
        slice,
        [
          {
            id: "row-jp-1",
            label: "Tokyo Outreach",
            amountCents: 5000,
            giftCount: 1,
            donorCount: 1,
            lastGiftAt: "2026-05-01T00:00:00.000Z",
            status: null,
            metadata: {
              currencies: ["jpy"],
              currency: "JPY",
              hasMixedCurrencies: false,
              hasUnknownCurrency: false,
            },
          },
          {
            id: "row-jp-2",
            label: "Osaka Team",
            amountCents: 3000,
            giftCount: 1,
            donorCount: 1,
            lastGiftAt: "2026-05-02T00:00:00.000Z",
            status: null,
            metadata: {
              currencies: ["jpy"],
              currency: "JPY",
              hasMixedCurrencies: false,
              hasUnknownCurrency: false,
            },
          },
        ],
        {
          amountCents: 8000,
          giftCount: 2,
          donorCount: 2,
          rowCount: 2,
        },
      );

      expect(deriveGivingByFund(report)).toEqual([
        { amount: 5000, label: "Tokyo Outreach" },
        { amount: 3000, label: "Osaka Team" },
      ]);
      const kpis = deriveReportKpis(report);
      expect(kpis[0]?.value).toBe("¥8,000");
      expect(kpis[2]?.value).toBe("¥4,000");

      const summary = buildGivingSummaryText(report);
      expect(summary).toContain("¥8,000");
      expect(summary).toContain("¥4,000");
      expect(summary).toContain("¥5,000");
      expect(summary).not.toContain("$");
      expect(summary).not.toContain("80.00");

      const view = render(
        <ReportsPageView isError={false} isLoading={false} report={report} />,
      );

      expect(view.container.textContent).toContain("¥8,000");
      expect(view.container.textContent).toContain("¥5,000");
      expect(view.container.textContent).not.toContain("$");
    },
  );

  it.each(["funds", "missionaries", "donors"] as const)(
    "never fabricates a USD total for mixed USD and EUR giving on %s while preserving counts",
    (slice) => {
      const report = makeReport(
        slice,
        [
          {
            id: "row-mixed",
            label: "Global Partner",
            amountCents: 20_000,
            giftCount: 2,
            donorCount: 1,
            lastGiftAt: "2026-05-01T00:00:00.000Z",
            status: null,
            metadata: {
              currencies: ["eur", "usd"],
              currency: null,
              hasMixedCurrencies: true,
              hasUnknownCurrency: false,
            },
          },
        ],
        {
          amountCents: 20_000,
          giftCount: 2,
          donorCount: 1,
          rowCount: 1,
        },
      );

      const kpis = deriveReportKpis(report);
      expect(kpis[0]?.unavailableReason).toContain("EUR and USD");
      expect(kpis[0]?.value).not.toContain("$");
      expect(kpis[1]?.value).toBe("2");
      expect(kpis[2]?.unavailableReason).toBeTruthy();
      expect(kpis[2]?.value).not.toContain("$");
      expect(kpis[3]?.value).toBe("1");

      const summary = buildGivingSummaryText(report);
      expect(summary).toContain("EUR and USD");
      expect(summary).toContain("2 gifts by 1 donor.");
      expect(summary).not.toContain("$");
    },
  );

  it("refuses to format unknown-currency totals as USD across KPIs, grid, and summary", () => {
    const report = makeReport(
      "funds",
      [
        {
          id: "row-unknown",
          label: "Legacy Fund",
          amountCents: 10_000,
          giftCount: 1,
          donorCount: 1,
          lastGiftAt: "2026-05-01T00:00:00.000Z",
          status: null,
          metadata: {
            currencies: ["unknown"],
            currency: null,
            hasMixedCurrencies: false,
            hasUnknownCurrency: true,
          },
        },
      ],
      {
        amountCents: 10_000,
        giftCount: 1,
        donorCount: 1,
        rowCount: 1,
      },
    );

    const kpis = deriveReportKpis(report);
    expect(kpis[0]?.unavailableReason).toMatch(/no currency recorded/i);
    expect(kpis[0]?.value).not.toContain("$");
    expect(kpis[1]?.value).toBe("1");
    expect(kpis[2]?.unavailableReason).toBeTruthy();

    const summary = buildGivingSummaryText(report);
    expect(summary).toMatch(/no currency recorded/i);
    expect(summary).not.toContain("$");

    const view = render(
      <ReportsPageView isError={false} isLoading={false} report={report} />,
    );

    const grid = view.getByRole("region", { name: "Funds" });
    expect(within(grid).queryByText("$100.00")).toBeNull();
    expect(
      within(grid).getAllByText(/Currency unavailable/i).length,
    ).toBeGreaterThan(0);
  });

  it("formats ReportsCharts figure summaries with the supplied non-USD currency", () => {
    const view = render(
      <ReportsCharts
        currency="JPY"
        giving={[{ label: "Tokyo Outreach", amount: 5000 }]}
        donors={[{ label: "Tokyo Outreach", donors: 3 }]}
        coverage="The one fund with giving."
        period="All time"
        isEmpty={false}
      />,
    );

    const figure = view.getByRole("figure", { name: "Giving by fund" });
    const summaryId = figure.getAttribute("aria-describedby")?.split(" ")[0];

    const summaryText = summaryId
      ? document.querySelector(`[id="${summaryId}"]`)?.textContent
      : "";

    expect(summaryText).toContain("Tokyo Outreach: ¥5,000");
    expect(summaryText).not.toContain("$");
  });

  it("sorts FundsGrid by canonical lastGiftAt date so newer gift dates rank ahead of older backdated gifts", () => {
    const report = makeReport(
      "funds",
      [
        {
          id: "fund-backdated",
          label: "Backdated Fund",
          amountCents: 20_000,
          giftCount: 1,
          donorCount: 1,
          lastGiftAt: "2026-01-15T00:00:00.000Z",
          status: null,
          metadata: { currencies: ["usd"], currency: "USD" },
        },
        {
          id: "fund-february",
          label: "February Fund",
          amountCents: 5000,
          giftCount: 1,
          donorCount: 1,
          lastGiftAt: "2026-02-10T00:00:00.000Z",
          status: null,
          metadata: { currencies: ["usd"], currency: "USD" },
        },
      ],
      {
        amountCents: 25_000,
        giftCount: 2,
        donorCount: 2,
        rowCount: 2,
      },
    );

    const view = render(<FundsGrid funds={deriveFundRows(report)} />);
    const lastGiftButton = view.getByRole("button", { name: /Last gift/i });
    fireEvent.click(lastGiftButton);
    fireEvent.click(lastGiftButton);

    const rows = view.getAllByRole("row").slice(1);
    expect(rows[0]?.textContent).toContain("February Fund");
    expect(rows[1]?.textContent).toContain("Backdated Fund");
    expect(send).not.toHaveBeenCalled();
  });
});
