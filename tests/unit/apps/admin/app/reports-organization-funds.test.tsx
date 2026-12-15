/** @vitest-environment jsdom */
/** @vitest-environment-options {"url": "http://localhost/"} */

import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { NuqsTestingAdapter } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type { OnUrlUpdateFunction } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";

import type {
  AdminCrmReportResponse,
  OrganizationFundsSummaryResponse,
} from "@asym/database/types";
import type { ReactElement, ReactNode } from "react";
import ReportsPage, {
  ReportsPageView,
} from "../../../../../apps/admin/app/(app)/reports/page-client";

const mocks = vi.hoisted(() => ({
  useAdminCrmReport: vi.fn(),
  useOrganizationFundsSummary: vi.fn(),
  ownApiDownload: vi.fn(async () => undefined),
}));

vi.mock("@asym/database/own-api", () => ({
  ownApiDownload: mocks.ownApiDownload,
  ownApiFetch: vi.fn(),
}));

vi.mock("@asym/database/hooks", async () => ({
  ...(await vi.importActual(
    "../../../../../packages/database/hooks/admin-crm-report",
  )),
  useAdminCrmReport: mocks.useAdminCrmReport,
  useOrganizationFundsSummary: mocks.useOrganizationFundsSummary,
}));

vi.mock("@asym/auth/tenant-navigation", () => ({
  TenantLink: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children: ReactNode;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

function renderWithUrl(
  ui: ReactElement,
  searchParams = "",
  onUrlUpdate?: OnUrlUpdateFunction,
) {
  return render(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <NuqsTestingAdapter
        hasMemory
        searchParams={searchParams}
        onUrlUpdate={onUrlUpdate}
      >
        {children}
      </NuqsTestingAdapter>
    ),
  });
}

function fundReport(
  fundKind: "organization" | null = null,
): AdminCrmReportResponse {
  return {
    audit: {
      exportRequired: true,
      loggedEvents: ["actor", "tenant", "filters", "rowCount", "timestamp"],
    },
    completeness: {
      complete: true,
      donationLimit: 50_000,
      includedGiftCount: 4,
    },
    filters: { dateFrom: null, dateTo: null, search: null, fundKind },
    rows: [
      {
        amountCents: 10_000,
        donorCount: 1,
        giftCount: 1,
        id: "fund-building",
        label: "Building Fund",
        lastGiftAt: null,
        metadata: {
          currencies: ["usd"],
          fundKind: "organization",
          restrictionClass: "purpose_restricted",
        },
        status: null,
      },
      {
        amountCents: 5000,
        donorCount: 1,
        giftCount: 1,
        id: "fund-mina",
        label: "Mina's support",
        lastGiftAt: null,
        metadata: { currencies: ["usd"] },
        status: null,
      },
    ],
    slice: "funds",
    totals: { amountCents: 15_000, donorCount: 2, giftCount: 2, rowCount: 2 },
  };
}

const summary: OrganizationFundsSummaryResponse = {
  completeness: { complete: true, donationLimit: 50_000, includedGiftCount: 4 },
  filters: { dateFrom: null, dateTo: null },
  funds: [
    {
      id: "fund-general",
      name: "General Fund",
      restrictionClass: "unrestricted",
      publicVisibility: "listed",
      shortcutRank: 1,
      netGivingCents: 8500,
      currencies: ["usd"],
      giftCount: 2,
      donorCount: 2,
      awaitingReview: { giftCount: 0, amountCents: 0, currencies: [] },
    },
  ],
};

beforeEach(() => {
  document.body.replaceChildren();
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Object.defineProperty(globalThis.window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  mocks.useOrganizationFundsSummary.mockReturnValue({
    summary,
    isError: false,
    isLoading: false,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AL-2681 WP8d PR 2: Reports, organization funds", () => {
  it("offers All funds and Organization funds, keeps the choice in the URL and asks for organization funds only", async () => {
    mocks.useAdminCrmReport.mockReturnValue({
      report: fundReport(),
      isError: false,
      isLoading: false,
      isUpdating: false,
    });
    const onUrlUpdate = vi.fn<() => void>();
    const view = renderWithUrl(<ReportsPage />, "", onUrlUpdate);

    const filter = view.getByRole("group", { name: "Funds shown" });
    fireEvent.click(
      within(filter).getByRole("button", { name: "Organization funds" }),
    );

    expect(mocks.useAdminCrmReport).toHaveBeenLastCalledWith("funds", {
      dateFrom: null,
      dateTo: null,
      fundKind: "organization",
    });
    await waitFor(() =>
      expect(onUrlUpdate).toHaveBeenLastCalledWith(
        expect.objectContaining({ queryString: "?funds=organization" }),
      ),
    );
  });

  it("opens the organization-funds filter named in the URL and exports what the server applied", () => {
    mocks.useAdminCrmReport.mockReturnValue({
      report: fundReport("organization"),
      isError: false,
      isLoading: false,
      isUpdating: false,
    });
    const view = renderWithUrl(<ReportsPage />, "?funds=organization");

    expect(mocks.useAdminCrmReport).toHaveBeenLastCalledWith("funds", {
      dateFrom: null,
      dateTo: null,
      fundKind: "organization",
    });
    fireEvent.click(view.getByRole("button", { name: "Export CSV" }));
    expect(mocks.ownApiDownload).toHaveBeenCalledWith(
      "/api/admin/crm/reports/export?slice=funds&fundKind=organization",
      {},
    );
  });

  it("offers no fund filter when grouping by missionary", () => {
    mocks.useAdminCrmReport.mockReturnValue({
      report: { ...fundReport(), slice: "missionaries" },
      isError: false,
      isLoading: false,
      isUpdating: false,
    });
    const view = renderWithUrl(<ReportsPage />, "?group=missionaries");

    expect(view.queryByRole("group", { name: "Funds shown" })).toBeNull();
    expect(mocks.useAdminCrmReport).toHaveBeenLastCalledWith("missionaries", {
      dateFrom: null,
      dateTo: null,
    });
  });

  it("shows pinned organization funds for the same period as the report", () => {
    mocks.useAdminCrmReport.mockReturnValue({
      report: fundReport(),
      isError: false,
      isLoading: false,
      isUpdating: false,
    });
    const view = renderWithUrl(<ReportsPage />);

    expect(mocks.useOrganizationFundsSummary.mock.lastCall?.[0]).toEqual({
      dateFrom: null,
      dateTo: null,
    });
    const strip = view.getByRole("region", { name: "Organization funds" });
    expect(within(strip).getByText("General Fund")).toBeTruthy();
  });

  it("names the restriction class of organization funds only", () => {
    const view = render(
      <ReportsPageView
        isError={false}
        isLoading={false}
        report={fundReport()}
      />,
    );

    const grid = view.getByRole("region", { name: "Funds" });
    const classes = within(grid).getAllByText(/restricted/i);
    expect(classes.length).toBeGreaterThan(0);

    for (const label of classes) {
      expect(label.textContent).toBe("Purpose-restricted");
    }

    expect(within(grid).queryByText("Unrestricted")).toBeNull();
  });

  it("never adds up a fund's gifts in different currencies", () => {
    const report = fundReport();
    const row = report.rows[0];
    assert.isDefined(row);
    const row1 = report.rows[0];
    assert.isDefined(row1);
    row.metadata = {
      ...row1.metadata,
      currencies: ["eur", "usd"],
    };

    const view = render(
      <ReportsPageView isError={false} isLoading={false} report={report} />,
    );

    const grid = view.getByRole("region", { name: "Funds" });
    expect(within(grid).getAllByText("EUR and USD").length).toBeGreaterThan(0);
    expect(within(grid).queryByText("$100.00")).toBeNull();
    expect(
      view.getAllByText(
        "Gifts in this period are in more than one currency (EUR and USD), so net giving can't be added together.",
      ).length,
    ).toBeGreaterThan(0);
  });

  function twoCurrencyReport() {
    const report = fundReport();
    const row2 = report.rows[1];
    assert.isDefined(row2);
    row2.metadata = { currencies: ["eur"] };

    return report;
  }

  it("adds nothing across currencies in the plain-text summary: the notice, no added figure, no average, no top fund or share", async () => {
    const { buildGivingSummaryText } =
      await import("../../../../../apps/admin/app/(app)/reports/report-model");

    const text = buildGivingSummaryText(twoCurrencyReport());

    expect(text?.split("\n")).toEqual([
      "Giving summary, all time",
      "Gifts in this period are in more than one currency (EUR and USD), so net giving can't be added together.",
      "2 gifts by 2 donors.",
      "Gifts in different currencies can't be averaged.",
    ]);
    expect(text).not.toMatch(/\$|%/);
  });

  it("draws no giving chart across currencies: the giving card shows the notice and prints no amount, and the donors chart stays", () => {
    const view = render(
      <ReportsPageView
        isError={false}
        isLoading={false}
        report={twoCurrencyReport()}
      />,
    );

    const giving = view.getByRole("region", { name: "Giving by fund" });
    expect(
      within(giving).getAllByText(
        "Gifts in this period are in more than one currency (EUR and USD), so net giving can't be added together.",
      ).length,
    ).toBeGreaterThan(0);
    expect(giving.textContent).not.toMatch(/\$/);
    expect(view.getByRole("region", { name: "Donors by fund" })).toBeTruthy();
  });

  it("shows no fund's share of giving across currencies, even for a fund given in one currency", () => {
    const view = render(
      <ReportsPageView
        isError={false}
        isLoading={false}
        report={twoCurrencyReport()}
      />,
    );

    const grid = view.getByRole("region", { name: "Funds" });
    expect(grid.textContent).not.toMatch(/%/);
  });
});
