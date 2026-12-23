// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/"}

import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import {
  onTestFinished,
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

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const reportPath = "/api/admin/crm/reports?slice=funds";
const filteredPath = "/api/admin/crm/reports?slice=funds&fundKind=organization";
const missionaryPath = "/api/admin/crm/reports?slice=missionaries";
const summaryPath = "/api/admin/organization-funds/summary";

const exportPath =
  "/api/admin/crm/reports/export?slice=funds&fundKind=organization";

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

function renderWithUrl(
  reports: string[],
  ui: ReactElement,
  searchParams = "",
  onUrlUpdate?: OnUrlUpdateFunction,
  funds = summary.funds,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const expected = [summaryPath, ...reports];
  const unexpected: string[] = [];

  const requests = vi.fn(async (path: string, init: RequestInit) => {
    const index = expected.indexOf(path);

    if (index === -1 || (init.method ?? "GET") !== "GET") {
      unexpected.push(path);
      throw new Error(`Unexpected report request ${path}`);
    }

    expected.splice(index, 1);

    if (path === summaryPath) {
      return Response.json({ ...summary, funds });
    }

    if (path === exportPath) {
      return new Response("gift,amount", {
        headers: { "content-disposition": 'attachment; filename="giving.csv"' },
      });
    }

    if (path === missionaryPath) {
      return Response.json({ ...fundReport(), slice: "missionaries" });
    }

    return Response.json(
      fundReport(path === filteredPath ? "organization" : null),
    );
  });

  vi.stubGlobal("fetch", requests);
  onTestFinished(() => {
    client.clear();
    expect(unexpected).toEqual([]);
    expect(expected).toEqual([]);
  });

  const view = render(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>
        <NuqsTestingAdapter
          hasMemory
          searchParams={searchParams}
          onUrlUpdate={onUrlUpdate}
        >
          {children}
        </NuqsTestingAdapter>
      </QueryClientProvider>
    ),
  });

  return { ...view, requests, client };
}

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
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AL-2681 WP8d PR 2: Reports, organization funds", () => {
  it("offers All funds and Organization funds, keeps the choice in the URL and asks for organization funds only", async () => {
    const onUrlUpdate = vi.fn<() => void>();

    const view = renderWithUrl(
      [reportPath, filteredPath],
      <ReportsPage />,
      "",
      onUrlUpdate,
    );

    const filter = view.getByRole("group", { name: "Funds shown" });
    fireEvent.click(
      within(filter).getByRole("button", { name: "Organization funds" }),
    );

    expect(
      view.client.getQueryState([
        "admin",
        "crm",
        "report",
        {
          slice: "funds",
          dateFrom: null,
          dateTo: null,
          fundKind: "organization",
        },
      ]),
    ).toBeDefined();
    expect(view.requests).toHaveBeenCalledWith(
      filteredPath,
      expect.objectContaining({ credentials: "same-origin" }),
    );
    await waitFor(() =>
      expect(onUrlUpdate).toHaveBeenLastCalledWith(
        expect.objectContaining({ queryString: "?funds=organization" }),
      ),
    );
  });

  it("opens the organization-funds filter named in the URL and exports what the server applied", async () => {
    const downloads: string[] = [];

    const download = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function captureDownload(this: HTMLAnchorElement) {
        downloads.push(this.download);
      });

    const view = renderWithUrl(
      [filteredPath, exportPath],
      <ReportsPage />,
      "?funds=organization",
    );

    expect(
      view.client.getQueryState([
        "admin",
        "crm",
        "report",
        {
          slice: "funds",
          dateFrom: null,
          dateTo: null,
          fundKind: "organization",
        },
      ]),
    ).toBeDefined();
    expect(view.requests).toHaveBeenCalledWith(
      filteredPath,
      expect.objectContaining({ credentials: "same-origin" }),
    );
    await view.findByText("General Fund");
    await waitFor(() =>
      expect(view.getByRole("button", { name: "Export CSV" })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    fireEvent.click(view.getByRole("button", { name: "Export CSV" }));
    expect(view.requests).toHaveBeenCalledWith(
      exportPath,
      expect.objectContaining({ signal: undefined }),
    );
    await waitFor(() => expect(download).toHaveBeenCalledOnce());
    expect(downloads).toEqual(["giving.csv"]);
  });

  it("offers no fund filter when grouping by missionary", () => {
    const view = renderWithUrl(
      [missionaryPath],
      <ReportsPage />,
      "?group=missionaries",
    );

    expect(view.queryByRole("group", { name: "Funds shown" })).toBeNull();
    expect(
      view.client.getQueryState([
        "admin",
        "crm",
        "report",
        { slice: "missionaries", dateFrom: null, dateTo: null, fundKind: null },
      ]),
    ).toBeDefined();
    expect(view.requests).toHaveBeenCalledWith(
      missionaryPath,
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });

  it("shows pinned organization funds for the same period as the report", async () => {
    const view = renderWithUrl([reportPath], <ReportsPage />);

    expect(
      view.client.getQueryState([
        "admin",
        "organization-funds",
        "summary",
        {
          dateFrom: null,
          dateTo: null,
        },
      ]),
    ).toBeDefined();

    const strip = await view.findByRole("region", {
      name: "Organization funds",
    });

    expect(within(strip).getByText("General Fund")).toBeTruthy();
  });

  it("shows the pinned cards, and no error, when the gifts awaiting review couldn't be read", async () => {
    const view = renderWithUrl(
      [reportPath],
      <ReportsPage />,
      "",
      undefined,
      summary.funds.map((entry) => ({ ...entry, awaitingReview: null })),
    );

    const strip = await view.findByRole("region", {
      name: "Organization funds",
    });

    expect(within(strip).getByText("General Fund")).toBeTruthy();
    expect(within(strip).getByText("$85.00")).toBeTruthy();
    expect(
      view.queryByText("Couldn’t load the pinned organization funds."),
    ).toBeNull();
  });

  it("shows neither a strip nor an error line when nothing is pinned", async () => {
    const view = renderWithUrl(
      [reportPath],
      <ReportsPage />,
      "",
      undefined,
      summary.funds.map((entry) => ({ ...entry, shortcutRank: null })),
    );

    await waitFor(() =>
      expect(
        view.client.getQueryState([
          "admin",
          "organization-funds",
          "summary",
          { dateFrom: null, dateTo: null },
        ])?.status,
      ).toBe("success"),
    );
    expect(
      view.queryByRole("region", { name: "Organization funds" }),
    ).toBeNull();
    expect(
      view.queryByText("Couldn’t load the pinned organization funds."),
    ).toBeNull();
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
