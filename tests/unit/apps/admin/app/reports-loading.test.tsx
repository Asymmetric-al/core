// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { AdminCrmReportResponse } from "@asym/database/types";

import ReportsLoading from "../../../../../apps/admin/app/(app)/reports/loading";
import { ReportsPageView } from "../../../../../apps/admin/app/(app)/reports/page-client";

const donorsReport: AdminCrmReportResponse = {
  completeness: {
    complete: true,
    donationLimit: 50_000,
    includedGiftCount: 35,
  },
  audit: {
    exportRequired: true,
    loggedEvents: ["actor", "tenant", "filters", "rowCount", "timestamp"],
  },
  filters: { dateFrom: null, dateTo: null, search: null },
  rows: [
    {
      amountCents: 500_000,
      donorCount: 12,
      giftCount: 20,
      id: "donor_1",
      label: "Jordan Lee",
      lastGiftAt: "2026-06-01T00:00:00.000Z",
      metadata: {},
      status: null,
    },
  ],
  slice: "donors",
  totals: {
    amountCents: 500_000,
    donorCount: 12,
    giftCount: 20,
    rowCount: 1,
  },
};

beforeEach(() => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("keeps the net giving description until a report supplies its grouping and period", () => {
  const view = render(<ReportsLoading />);
  const description = "Net giving, after refunds and corrections.";

  expect(view.getByText(description)).toBeTruthy();
  view.rerender(<ReportsPageView isLoading isError={false} report={null} />);
  expect(view.getByText(description)).toBeTruthy();
  view.rerender(
    <ReportsPageView isLoading={false} isError={false} report={donorsReport} />,
  );
  expect(
    view.getByText(
      "Net giving by donor, after refunds and corrections. Period: All time.",
    ),
  ).toBeTruthy();
});
