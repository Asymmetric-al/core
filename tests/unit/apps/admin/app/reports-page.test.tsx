// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/"}

import { readFileSync } from "node:fs";
import path from "node:path";

import {
  act,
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
  test,
  vi,
} from "vitest";

// nuqs is installed in the admin workspace, not hoisted to the repo root.
import { NuqsTestingAdapter } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type { OnUrlUpdateFunction } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";

import type { ReactElement, ReactNode } from "react";

import type { AdminCrmReportResponse } from "@asym/database/types";

import { getQueryClient, QueryProvider } from "@asym/database/providers";

const client = getQueryClient();
const defaults = client.getDefaultOptions();

const requests =
  vi.fn<
    (
      slice: string,
      period: { dateFrom: string | null; dateTo: string | null },
    ) => void
  >();

let reportResponse: Response;
let deferred: ReturnType<typeof Promise.withResolvers<Response>>;
let delay = false;

const transport = vi.fn(async (address: string, init: RequestInit) => {
  if ((init.method ?? "GET") !== "GET") {
    throw new Error("Unexpected report write");
  }

  const url = new URL(address, window.location.origin);
  const slice = url.searchParams.get("slice");

  const filters = {
    dateFrom: url.searchParams.get("dateFrom"),
    dateTo: url.searchParams.get("dateTo"),
  };

  if (url.pathname === "/api/admin/organization-funds/summary") {
    return Response.json({
      filters,
      completeness: {
        complete: true,
        includedGiftCount: 0,
        donationLimit: null,
      },
      funds: [],
    });
  }

  if (address === "/api/admin/crm/reports/export?slice=funds") {
    return new Response("fund,amount", {
      headers: {
        "content-type": "text/csv",
        "content-disposition": 'attachment; filename="funds.csv"',
      },
    });
  }

  if (
    url.pathname === "/api/admin/crm/reports" &&
    slice &&
    ["funds", "donors", "missionaries"].includes(slice)
  ) {
    requests(slice, filters);

    if (delay) {
      return await deferred.promise;
    }

    return reportResponse.clone();
  }

  throw new Error(`Unexpected report path: ${address}`);
});

const repoRoot = process.cwd();
const dateString: unknown = expect.any(String);

type ReportsPageComponent =
  typeof import("../../../../../apps/admin/app/(app)/reports/page-client").default;

type ReportsPageViewComponent =
  typeof import("../../../../../apps/admin/app/(app)/reports/page-client").ReportsPageView;

type DeriveReportKpis =
  typeof import("../../../../../apps/admin/app/(app)/reports/report-model").deriveReportKpis;

type DescribeReportPeriod =
  typeof import("../../../../../apps/admin/app/(app)/reports/report-model").describeReportPeriod;

type DeriveGivingByFund =
  typeof import("../../../../../apps/admin/app/(app)/reports/report-model").deriveGivingByFund;

type DeriveDonorsByFund =
  typeof import("../../../../../apps/admin/app/(app)/reports/report-model").deriveDonorsByFund;

let ReportsPage: ReportsPageComponent;
let ReportsPageView: ReportsPageViewComponent;
let deriveReportKpis: DeriveReportKpis;
let describeReportPeriod: DescribeReportPeriod;
let deriveGivingByFund: DeriveGivingByFund;
let deriveDonorsByFund: DeriveDonorsByFund;

/** Renders under a URL, as the route does, so grouping and period can live in it. */
async function renderWithUrl(
  ui: ReactElement,
  searchParams = "",
  onUrlUpdate?: OnUrlUpdateFunction,
) {
  const view = render(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryProvider>
        <NuqsTestingAdapter
          hasMemory
          searchParams={searchParams}
          onUrlUpdate={onUrlUpdate}
        >
          {children}
        </NuqsTestingAdapter>
      </QueryProvider>
    ),
  });

  if (!delay) {
    await waitFor(() => {
      if (client.isFetching()) {
        throw new Error("Reports still loading");
      }
    });
    view.rerender(ui);
  }

  return view;
}

function readRepoFile(file: string) {
  return readFileSync(path.join(repoRoot, file), "utf-8");
}

function createReport(
  overrides: Partial<AdminCrmReportResponse> = {},
): AdminCrmReportResponse {
  return {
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
        id: "fund_water",
        label: "Clean Water Initiative",
        lastGiftAt: "2026-06-01T00:00:00.000Z",
        metadata: {},
        status: null,
      },
      {
        amountCents: 300_000,
        donorCount: 9,
        giftCount: 15,
        id: "fund_food",
        label: "Food Bank",
        lastGiftAt: null,
        metadata: {},
        status: null,
      },
    ],
    slice: "funds",
    totals: {
      amountCents: 800_000,
      donorCount: 21,
      giftCount: 35,
      rowCount: 2,
    },
    ...overrides,
  };
}

const emptyReport = createReport({
  rows: [],
  totals: { amountCents: 0, donorCount: 0, giftCount: 0, rowCount: 0 },
});

function delayedRefusal(status: number) {
  const body = Promise.withResolvers<string>();

  const response = new Response(
    new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(new TextEncoder().encode(await body.promise));
        controller.close();
      },
    }),
    { status },
  );

  return { response, body };
}

describe("apps/admin/app/(app)/reports/page-client", () => {
  beforeEach(async () => {
    delay = false;
    deferred = Promise.withResolvers<Response>();
    client.clear();
    client.setDefaultOptions({
      queries: { ...client.getDefaultOptions().queries, retry: false },
    });
    vi.stubGlobal("fetch", transport);
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
    // Vitest owns the jsdom Window; its document getter cannot be replaced.
    document.body.replaceChildren();

    globalThis.requestAnimationFrame = (frame) => window.setTimeout(frame, 0);
    globalThis.cancelAnimationFrame = (id) => window.clearTimeout(id);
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
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };

    const pageClient =
      await import("../../../../../apps/admin/app/(app)/reports/page-client");

    const reportModel =
      await import("../../../../../apps/admin/app/(app)/reports/report-model");

    ReportsPage = pageClient.default;
    ReportsPageView = pageClient.ReportsPageView;
    deriveReportKpis = reportModel.deriveReportKpis;
    describeReportPeriod = reportModel.describeReportPeriod;
    deriveGivingByFund = reportModel.deriveGivingByFund;
    deriveDonorsByFund = reportModel.deriveDonorsByFund;
  });

  afterEach(() => {
    cleanup();
    client.clear();
    client.setDefaultOptions(defaults);
    deferred.resolve(Response.json({}));
    vi.unstubAllGlobals();
    vi.restoreAllMocks();

    for (const result of transport.mock.settledResults) {
      if (result.type === "rejected") {
        throw result.value;
      }
    }
  });

  it("reports an incomplete CRM report without presenting empty giving or enabling export", async () => {
    reportResponse = Response.json({
      slice: "funds",
      filters: { dateFrom: null, dateTo: null, search: null },
      rows: [],
    });
    const view = await renderWithUrl(<ReportsPage />);
    expect(view.getByText("Could not load reports")).toBeTruthy();
    expect(view.queryByText("No settled giving to report yet")).toBeNull();
    expect(
      view
        .getByRole("button", { name: /export csv/i })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("discloses a capped report and never shows failed figures as zero", () => {
    const view = render(
      <ReportsPageView
        isLoading={false}
        isError={false}
        report={createReport({
          completeness: {
            complete: false,
            donationLimit: 50_000,
            includedGiftCount: 50_000,
          },
        })}
      />,
    );

    expect(view.getByRole("note").textContent).toContain(
      "only the most recent 50,000 gifts",
    );
    expect(view.queryByRole("figure")).toBeNull();
    expect(
      view.getAllByText("Charts need a complete report").length,
    ).toBeGreaterThan(0);
    expect(view.getByRole("table")).toBeTruthy();
    view.rerender(<ReportsPageView isLoading={false} isError report={null} />);
    expect(view.queryByText("$0.00")).toBeNull();
  });

  it("keeps the page up when a response has no completeness, and says it can't confirm the totals", async () => {
    const { completeness: _omitted, ...withoutCompleteness } = createReport();

    reportResponse = Response.json(withoutCompleteness);
    const view = await renderWithUrl(<ReportsPage />);

    expect(view.getByRole("note").textContent).toContain(
      "Couldn’t confirm that these totals include every gift in this period.",
    );
    // Figures without a known cap are still shown, but not charted as whole.
    expect(view.getByRole("table")).toBeTruthy();
    expect(
      view.getAllByText("Charts need a complete report").length,
    ).toBeGreaterThan(0);
  });

  it("shows the period by its label, not its stored key", async () => {
    reportResponse = Response.json(createReport());
    const view = await renderWithUrl(<ReportsPage />);
    const period = view.getByRole("combobox", { name: "Period" });
    expect(period.textContent).toContain("All time");
    expect(period.textContent).not.toMatch(/\ball\b/);
  });

  it("opens the grouping and period named in the URL", async () => {
    reportResponse = Response.json(createReport({ slice: "donors" }));

    const view = await renderWithUrl(
      <ReportsPage />,
      "?group=donors&period=30d",
    );

    expect(requests).toHaveBeenLastCalledWith("donors", {
      dateFrom: dateString,
      dateTo: null,
    });
    expect(
      view.getByRole("combobox", { name: "Period" }).textContent,
    ).toContain("Last 30 days");
    const grouping = view.getByRole("group", { name: "Group by" });
    expect(
      within(grouping)
        .getByRole("button", { name: "Donor" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("keeps a new grouping and period in the URL, so reloading or sharing keeps them", async () => {
    reportResponse = Response.json(createReport());
    const onUrlUpdate = vi.fn<OnUrlUpdateFunction>();
    const view = await renderWithUrl(<ReportsPage />, "", onUrlUpdate);
    fireEvent.click(view.getByRole("button", { name: "Missionary" }));
    await waitFor(() =>
      expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("group")).toBe(
        "missionaries",
      ),
    );
    fireEvent.click(view.getByRole("combobox", { name: "Period" }));
    fireEvent.keyDown(
      await view.findByRole("option", { name: "Last 90 days" }),
      { key: "Enter" },
    );
    await waitFor(() =>
      expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("period")).toBe(
        "90d",
      ),
    );
    expect(onUrlUpdate.mock.lastCall?.[0].searchParams.get("group")).toBe(
      "missionaries",
    );
  });

  it("falls back to the default report for grouping or period values it does not know", async () => {
    reportResponse = Response.json(createReport());

    const view = await renderWithUrl(
      <ReportsPage />,
      "?group=regions&period=forever",
    );

    expect(requests).toHaveBeenLastCalledWith("funds", {
      dateFrom: null,
      dateTo: null,
    });
    expect(
      view.getByRole("combobox", { name: "Period" }).textContent,
    ).toContain("All time");
  });

  it("opens the default report from an old link to the removed sync-failures report, and says it is gone", async () => {
    reportResponse = Response.json(createReport());

    const view = await renderWithUrl(
      <ReportsPage />,
      "?group=sync-failures&period=30d",
    );

    expect(requests).toHaveBeenLastCalledWith("funds", {
      dateFrom: dateString,
      dateTo: null,
    });
    expect(view.getByText("That report no longer exists.")).toBeTruthy();
    expect(view.queryByText("Could not load reports")).toBeNull();
    expect(
      within(view.getByRole("group", { name: "Group by" }))
        .getByRole("button", { name: "Fund" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(view.getByRole("button", { name: "Donor" }));
    await waitFor(() =>
      expect(view.queryByText("That report no longer exists.")).toBeNull(),
    );
  });

  it("stops saying the old report is gone once the reader sets up the funds report", async () => {
    reportResponse = Response.json(createReport());
    const onUrlUpdate = vi.fn<OnUrlUpdateFunction>();

    const view = await renderWithUrl(
      <ReportsPage />,
      "?group=sync-failures&period=30d",
      onUrlUpdate,
    );

    fireEvent.click(view.getByRole("button", { name: "Organization funds" }));
    await waitFor(() =>
      expect(view.queryByText("That report no longer exists.")).toBeNull(),
    );

    const address = onUrlUpdate.mock.lastCall?.[0].searchParams;
    expect(address?.get("group")).toBeNull();
    expect(address?.get("funds")).toBe("organization");
    expect(address?.get("period")).toBe("30d");
  });

  it("stops saying the old report is gone once the reader picks a period", async () => {
    reportResponse = Response.json(createReport());
    const onUrlUpdate = vi.fn<OnUrlUpdateFunction>();

    const view = await renderWithUrl(
      <ReportsPage />,
      "?group=sync-failures",
      onUrlUpdate,
    );

    fireEvent.click(view.getByRole("combobox", { name: "Period" }));
    fireEvent.keyDown(
      await view.findByRole("option", { name: "Last 90 days" }),
      { key: "Enter" },
    );
    await waitFor(() =>
      expect(view.queryByText("That report no longer exists.")).toBeNull(),
    );

    const address = onUrlUpdate.mock.lastCall?.[0].searchParams;
    expect(address?.get("group")).toBeNull();
    expect(address?.get("period")).toBe("90d");
  });

  it.each(["", "?group=donors", "?group=regions"])(
    "says nothing about a removed report at %j",
    async (search) => {
      reportResponse = Response.json(createReport());
      const view = await renderWithUrl(<ReportsPage />, search);
      expect(view.queryByText("That report no longer exists.")).toBeNull();
    },
  );

  it("feeds grouping and period controls to the hook and exports the applied report", async () => {
    reportResponse = Response.json(createReport());
    const view = await renderWithUrl(<ReportsPage />);
    expect(requests).toHaveBeenLastCalledWith("funds", {
      dateFrom: null,
      dateTo: null,
    });
    // Was a link whose href this asserted; the export is now an own-API
    // download of the same address (WP2b, AL-2675).
    const create = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const revoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

    const download = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    Object.defineProperties(URL, {
      createObjectURL: { configurable: true, value: () => "blob:report" },
      revokeObjectURL: { configurable: true, value: () => {} },
    });

    try {
      fireEvent.click(view.getByRole("button", { name: "Export CSV" }));
      expect(transport).toHaveBeenCalledWith(
        "/api/admin/crm/reports/export?slice=funds",
        {
          credentials: "same-origin",
          cache: "no-store",
          headers: new Headers(),
          signal: undefined,
        },
      );
      await waitFor(() => expect(download).toHaveBeenCalledOnce());
    } finally {
      for (const [name, descriptor] of Object.entries({
        createObjectURL: create,
        revokeObjectURL: revoke,
      })) {
        if (descriptor) {
          Object.defineProperty(URL, name, descriptor);
        } else {
          Reflect.deleteProperty(URL, name);
        }
      }
    }

    fireEvent.click(view.getByRole("button", { name: "Missionary" }));
    expect(requests).toHaveBeenLastCalledWith("missionaries", {
      dateFrom: null,
      dateTo: null,
    });
    fireEvent.click(view.getByRole("combobox", { name: "Period" }));
    fireEvent.keyDown(
      await view.findByRole("option", { name: "Last 30 days" }),
      { key: "Enter" },
    );
    await waitFor(() =>
      expect(requests).toHaveBeenLastCalledWith("missionaries", {
        dateFrom: dateString,
        dateTo: null,
      }),
    );
  });

  it("keeps the applied donor labels while updating and disables export with its reason", async () => {
    reportResponse = Response.json(createReport({ slice: "donors" }));
    const view = await renderWithUrl(<ReportsPage />, "?group=donors");
    delay = true;
    fireEvent.click(view.getByRole("button", { name: "Fund" }));
    expect(view.getByText(/Net giving by donor/)).toBeTruthy();
    expect(view.getByRole("region", { name: "Donors" })).toBeTruthy();
    expect(view.getByText(/Updating report/).getAttribute("role")).toBe(
      "status",
    );
    expect(view.queryByRole("link", { name: "Export CSV" })).toBeNull();
    const button = view.getByRole("button", { name: "Export CSV" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.querySelector(
        `[id="${button.getAttribute("aria-describedby")}"]`,
      )?.textContent,
    ).toContain("Wait for the report to finish updating");
    expect(view.queryByText("Giving by fund")).toBeNull();
  });

  it.each([403, 404])(
    "keeps the same report through a failed refresh, then withdraws it on %i",
    async (status) => {
      reportResponse = Response.json(createReport());
      const view = await renderWithUrl(<ReportsPage />);

      const summary = within(
        view.getByRole("region", { name: "Giving summary" }),
      );

      expect(summary.getByText("$8,000.00")).toBeTruthy();

      reportResponse = new Response(null, { status: 500 });
      await act(() =>
        client.invalidateQueries({ queryKey: ["admin", "crm", "report"] }),
      );
      const retry = await view.findByRole("button", { name: "Retry" });
      expect(view.getByText(/may be out of date/i)).toBeTruthy();
      expect(summary.getByText("$8,000.00")).toBeTruthy();
      expect(view.getByText("Giving by fund")).toBeTruthy();
      expect(view.getByRole("table").textContent).toContain(
        "Clean Water Initiative",
      );
      expect(
        view
          .getByRole("button", { name: "Export CSV" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(view.queryByRole("button", { name: "Summary" })).toBeNull();

      const refusal = delayedRefusal(status);
      reportResponse = refusal.response;

      try {
        fireEvent.click(retry);
        await view.findByText("Could not load reports");
        expect(view.queryByRole("table")).toBeNull();
        expect(view.queryByText(/may be out of date/i)).toBeNull();
        expect(view.container.textContent).not.toMatch(
          /\$8,000|Clean Water Initiative/,
        );
      } finally {
        refusal.body.resolve('{"error":"Report unavailable"}');
      }

      await view.findByText("Report unavailable");

      reportResponse = Response.json(
        { error: "Still offline" },
        { status: 500 },
      );
      fireEvent.click(view.getByRole("button", { name: "Retry" }));
      await view.findByText("Still offline");
      expect(view.container.textContent).not.toMatch(
        /\$8,000|Clean Water Initiative/,
      );
    },
  );

  it("does not restore a refused report when staff retry before the 403 body arrives", async () => {
    reportResponse = Response.json(createReport());
    const view = await renderWithUrl(<ReportsPage />);
    reportResponse = Response.json({ error: "Still offline" }, { status: 500 });
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "crm", "report"] }),
    );
    const retry = await view.findByRole("button", { name: "Retry" });
    expect(view.getByRole("table")).toBeTruthy();

    const refusal = delayedRefusal(403);

    try {
      delay = true;
      fireEvent.click(retry);
      fireEvent.click(retry);
      expect(requests).toHaveBeenCalledTimes(3);
      await act(async () => {
        deferred.resolve(refusal.response);
        await deferred.promise;
      });
      delay = false;
      fireEvent.click(view.getByRole("button", { name: "Retry" }));
      await view.findByText("Still offline");
    } finally {
      await act(async () => {
        refusal.body.resolve('{"error":"Forbidden"}');
        await refusal.body.promise;
      });
    }

    expect(view.getByText("Still offline")).toBeTruthy();
    expect(view.container.textContent).not.toMatch(
      /\$8,000|Clean Water Initiative|may be out of date/,
    );
    expect(view.queryByRole("button", { name: "Summary" })).toBeNull();
    expect(
      view
        .getByRole("button", { name: "Export CSV" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("withholds Summary and CSV while reopening the same report for a recheck", async () => {
    const report = createReport();
    const [fund] = report.rows;
    assert.isDefined(fund);
    reportResponse = Response.json({
      ...report,
      completeness: { ...report.completeness, includedGiftCount: 20 },
      rows: [{ ...fund, amountCents: 8500 }],
      totals: { amountCents: 8500, rowCount: 1, giftCount: 20, donorCount: 12 },
    });
    const first = await renderWithUrl(<ReportsPage />);
    expect(first.getByRole("button", { name: "Summary" })).toBeTruthy();
    expect(first.container.textContent).toContain("$85.00");
    first.unmount();

    await client.invalidateQueries({ queryKey: ["admin", "crm", "report"] });
    delay = true;
    const reopened = await renderWithUrl(<ReportsPage />);
    expect(requests).toHaveBeenCalledTimes(2);
    expect(reopened.queryByRole("button", { name: "Summary" })).toBeNull();
    expect(
      reopened
        .getByRole("button", { name: "Export CSV" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(reopened.queryByText(/previous selection/)).toBeNull();

    deferred.resolve(Response.json(report));
    const summary = await reopened.findByRole("button", { name: "Summary" });
    expect(
      reopened
        .getByRole("button", { name: "Export CSV" })
        .getAttribute("aria-disabled"),
    ).toBe("false");
    fireEvent.click(summary);

    const dialog = await reopened.findByRole("dialog", {
      name: "Giving summary",
    });

    expect(dialog.textContent).toContain("$8,000.00");
    expect(dialog.textContent).not.toContain("$85.00");
  });

  it("keeps the figures for an unreadable refresh and replaces them on Retry", async () => {
    reportResponse = Response.json(createReport());
    const view = await renderWithUrl(<ReportsPage />);
    reportResponse = new Response("not JSON");
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "crm", "report"] }),
    );
    const retry = await view.findByRole("button", { name: "Retry" });
    expect(view.getByRole("table")).toBeTruthy();
    reportResponse = Response.json(emptyReport);
    fireEvent.click(retry);
    await view.findByText("No settled giving to report yet");
    expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      view
        .getByRole("button", { name: "Export CSV" })
        .getAttribute("aria-disabled"),
    ).toBe("false");
  });

  it.each(["Last 30 days", "Donor", "Organization funds"])(
    "blocks the previous report when a new %s selection fails",
    async (choice) => {
      reportResponse = Response.json(createReport());
      const view = await renderWithUrl(<ReportsPage />);
      delay = true;

      if (choice === "Last 30 days") {
        fireEvent.click(view.getByRole("combobox", { name: "Period" }));
        fireEvent.keyDown(await view.findByRole("option", { name: choice }), {
          key: "Enter",
        });
      } else {
        fireEvent.click(view.getByRole("button", { name: choice }));
      }

      await view.findByText(/figures below are from the previous selection/);
      expect(view.getByText(/Net giving by fund, .*All time/)).toBeTruthy();
      expect(
        view
          .getByRole("button", { name: "Export CSV" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      deferred.resolve(new Response(null, { status: 500 }));
      await view.findByText("Could not load reports");
      expect(view.queryByText(/may be out of date/i)).toBeNull();
      expect(view.queryByRole("table")).toBeNull();
      expect(view.container.textContent).not.toMatch(
        /\$8,000|Clean Water Initiative/,
      );
      expect(
        view
          .getByRole("button", { name: "Export CSV" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
    },
  );

  it("asks staff to wait while the first report loads, since the page loads it itself", () => {
    const view = render(
      <ReportsPageView isLoading isError={false} report={null} />,
    );

    const button = view.getByRole("button", { name: "Export CSV" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.querySelector(
        `[id="${button.getAttribute("aria-describedby")}"]`,
      )?.textContent,
    ).toBe("Wait for the report to finish loading.");
  });

  it("derives KPI cards from real report totals", () => {
    const kpis = deriveReportKpis(createReport());

    expect(kpis.map((kpi) => kpi.label)).toEqual([
      "Net giving",
      "Gifts",
      "Average gift",
      "Donors",
    ]);
    // 800000 cents == $8,000.00 ; avg 800000/35 cents == $228.57
    assert.isDefined(kpis[0]);
    expect(kpis[0].value).toBe("$8,000.00");
    assert.isDefined(kpis[1]);
    expect(kpis[1].value).toBe("35");
    assert.isDefined(kpis[2]);
    expect(kpis[2].value).toBe("$228.57");
    assert.isDefined(kpis[3]);
    expect(kpis[3].value).toBe("21");
  });

  it("derives zeroed KPI cards without fabricated numbers when there is no report", () => {
    const kpis = deriveReportKpis(null);

    assert.isDefined(kpis[0]);
    expect(kpis[0].value).toBe("$0.00");
    assert.isDefined(kpis[1]);
    expect(kpis[1].value).toBe("0");
    expect(kpis.some((kpi) => kpi.value.includes("26.4M"))).toBe(false);
    expect(kpis.some((kpi) => kpi.value.includes("88.4"))).toBe(false);
  });

  it("maps report rows to giving-by-fund and donors-by-fund chart series", () => {
    const report = createReport();

    expect(deriveGivingByFund(report)).toEqual([
      { amount: 5000, label: "Clean Water Initiative" },
      { amount: 3000, label: "Food Bank" },
    ]);
    expect(deriveDonorsByFund(report)).toEqual([
      { donors: 12, label: "Clean Water Initiative" },
      { donors: 9, label: "Food Bank" },
    ]);
    expect(deriveGivingByFund(null)).toEqual([]);
  });

  it("names the reporting period from the report filters", () => {
    expect(describeReportPeriod(createReport())).toBe("All time");
    expect(
      describeReportPeriod(
        createReport({
          filters: {
            dateFrom: "2026-01-01",
            dateTo: "2026-03-31",
            search: null,
          },
        }),
      ),
    ).toBe("Jan 1, 2026 – Mar 31, 2026");
    expect(
      describeReportPeriod(
        createReport({
          filters: { dateFrom: "2026-01-01", dateTo: null, search: null },
        }),
      ),
    ).toBe("Since Jan 1, 2026");
  });

  it("lists every fund with exact giving, its share and counts", () => {
    const view = render(
      <ReportsPageView
        hasLoadedData
        isError={false}
        isLoading={false}
        report={createReport()}
      />,
    );

    const funds = view.getByRole("region", { name: "Funds" });

    const water = within(funds)
      .getByText("Clean Water Initiative")
      .closest("tr");

    assert.isNotNull(water);

    expect(within(water).getByText("$5,000.00")).toBeTruthy();
    expect(within(water).getByText("62.5%")).toBeTruthy();
    expect(within(water).getByText("20")).toBeTruthy();
    expect(within(funds).getByText("Food Bank")).toBeTruthy();
  });

  it.each([
    ["funds", "Funds"],
    ["missionaries", "Missionaries"],
    ["donors", "Donors"],
  ] as const)(
    "finds a name in the list of %s with or without its accents (FR-76)",
    (slice, title) => {
      const labels = [
        "Ana Quiñones",
        "Jose Quinones",
        "Luis Quin\u0303ones",
        "Ana Quintero",
        "50% off_road",
      ];

      const view = render(
        <ReportsPageView
          hasLoadedData
          isError={false}
          isLoading={false}
          report={createReport({
            slice,
            rows: labels.map((label, index) => ({
              amountCents: 500_050 - index,
              donorCount: 1,
              giftCount: 1,
              id: `row-${index}`,
              label,
              lastGiftAt: null,
              metadata: {},
              status: null,
            })),
          })}
        />,
      );

      const list = view.getByRole("region", { name: title });

      const found = (typed: string) => {
        fireEvent.change(
          within(list).getByRole("searchbox", { name: `Search ${slice}` }),
          { target: { value: typed } },
        );

        return labels.filter((label) => within(list).queryByText(label));
      };

      for (const typed of ["quinones", " QUIÑONES ", "Quin\u0303ones"]) {
        expect(found(typed), typed).toEqual(labels.slice(0, 3));
      }

      expect(found("quintero")).toEqual(["Ana Quintero"]);
      expect(found("0% OFF_")).toEqual(["50% off_road"]);
      expect(found("quin.ones")).toEqual([]);
      expect(found("  ")).toEqual(labels);
    },
  );

  it("lets phones jump past the charts to the funds list", () => {
    const view = render(
      <ReportsPageView
        hasLoadedData
        isError={false}
        isLoading={false}
        report={createReport()}
      />,
    );

    const jump = view.getByRole("link", { name: "Jump to funds" });
    const heading = view.getByRole("heading", { name: "Funds", level: 2 });
    expect(jump.getAttribute("href")).toBe(`#${heading.id}`);
    expect(heading.id).toBe("report-funds");
    // Wider screens show the funds beside or just below the charts.
    expect(jump.className).toContain("sm:hidden");
  });

  it("offers no jump link while there are no funds to jump to", () => {
    const view = render(
      <ReportsPageView
        hasLoadedData
        isError={false}
        isLoading={false}
        report={emptyReport}
      />,
    );

    expect(view.queryByRole("link", { name: "Jump to funds" })).toBeNull();
  });

  it("lets long fund names wrap on phone cards and offers a phone sort", () => {
    const innerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390,
    });

    try {
      const view = render(
        <ReportsPageView
          hasLoadedData
          isError={false}
          isLoading={false}
          report={createReport()}
        />,
      );

      const name = view.getByText("Clean Water Initiative");
      expect(name.closest("tr")).toBeNull();
      expect(name.className).not.toContain("truncate");
      expect(name.className).toContain("line-clamp-2");
      expect(view.getByRole("combobox", { name: "Sort funds" })).toBeTruthy();
    } finally {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: innerWidth,
      });
    }
  });

  it("wraps a long fund name in the table, so it does not push the other columns off the panel", () => {
    const view = render(
      <ReportsPageView
        hasLoadedData
        isError={false}
        isLoading={false}
        report={createReport()}
      />,
    );

    const name = view.getByText("Clean Water Initiative");
    expect(name.closest("tr")).not.toBeNull();
    expect(name.className).not.toContain("truncate");
    expect(name.className).toContain("whitespace-normal");
    expect(name.className).toContain("wrap-anywhere");
  });

  it("gives each total the full row until two fit side by side, so an amount never breaks inside the number", () => {
    const view = render(
      <ReportsPageView
        hasLoadedData
        isError={false}
        isLoading={false}
        report={createReport()}
      />,
    );

    const summary = view.getByRole("region", { name: "Giving summary" });
    expect(summary.className).toContain("@container/metric-grid");
    const columns = summary.firstElementChild?.classList;
    expect(columns).toContain("grid-cols-1");
    expect(columns).toContain("@md/metric-grid:grid-cols-2");
    expect(columns).not.toContain("grid-cols-2");
  });

  it.each([
    {
      slice: "missionaries",
      plural: "missionaries",
      name: "Missionary",
      title: "Missionaries",
    },
    { slice: "donors", plural: "donors", name: "Donor", title: "Donors" },
  ] as const)(
    "names the $slice phone sort by $name and sorts by that name",
    async ({ slice, plural, name, title }) => {
      const innerWidth = window.innerWidth;
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        value: 390,
      });

      const row = (id: string, label: string, amountCents: number) => ({
        amountCents,
        donorCount: 1,
        giftCount: 1,
        id,
        label,
        lastGiftAt: null,
        metadata: {},
        status: null,
      });

      try {
        const view = render(
          <ReportsPageView
            hasLoadedData
            isError={false}
            isLoading={false}
            report={createReport({
              slice,
              rows: [
                row("b", "Ben Okafor", 300_000),
                row("c", "carla Diaz", 200_000),
                row("a", "Amy Zhou", 100_000),
              ],
            })}
          />,
        );

        fireEvent.click(view.getByRole("combobox", { name: `Sort ${plural}` }));
        const options = await view.findAllByRole("option");
        const labels = options.map((option) => option.textContent?.trim());

        expect(labels).toContain(`${name}: A–Z`);
        expect(labels).toContain(`${name}: Z–A`);
        expect(labels.some((label) => label?.startsWith("Fund:"))).toBe(false);

        const ascending = view.getByRole("option", { name: `${name}: A–Z` });
        fireEvent.pointerDown(ascending, { pointerType: "mouse" });
        fireEvent.click(ascending);

        await waitFor(() =>
          expect(
            within(view.getByRole("list", { name: title }))
              .getAllByText(/^(Ben Okafor|carla Diaz|Amy Zhou)$/)
              .map((element) => element.textContent),
          ).toEqual(["Amy Zhou", "Ben Okafor", "carla Diaz"]),
        );
        expect(
          view.getByText(`Every ${name.toLowerCase()} with net giving`, {
            exact: false,
          }).textContent,
        ).toContain("by name from A to Z");
      } finally {
        Object.defineProperty(window, "innerWidth", {
          configurable: true,
          value: innerWidth,
        });
      }
    },
  );

  it("describes the funds list in the order it is sorted", async () => {
    const { fundsSortDescription } =
      await import("../../../../../apps/admin/app/(app)/reports/funds-grid");

    expect(fundsSortDescription([{ id: "amountCents", desc: true }])).toBe(
      "Every fund with completed giving, largest giving first.",
    );
    expect(fundsSortDescription([{ id: "amountCents", desc: false }])).toBe(
      "Every fund with completed giving, smallest giving first.",
    );
    expect(fundsSortDescription([{ id: "label", desc: false }])).toBe(
      "Every fund with completed giving, by name from A to Z.",
    );
    expect(fundsSortDescription([{ id: "lastGiftAt", desc: true }])).toBe(
      "Every fund with completed giving, most recent gift first.",
    );
    expect(fundsSortDescription([{ id: "share", desc: false }])).toBe(
      "Every fund with completed giving, smallest share first.",
    );
    // No sort, or one it does not know: no order is claimed.
    expect(fundsSortDescription([])).toBe("Every fund with completed giving.");
    expect(fundsSortDescription([{ id: "unknown", desc: true }])).toBe(
      "Every fund with completed giving.",
    );

    const view = render(
      <ReportsPageView
        hasLoadedData
        isError={false}
        isLoading={false}
        report={createReport()}
      />,
    );

    expect(
      view.getByText("Every fund with net giving, largest giving first."),
    ).toBeTruthy();
  });

  it("keys summary lines by position, so repeated lines do not collide", async () => {
    const { GivingSummaryDialog } =
      await import("../../../../../apps/admin/app/(app)/reports/giving-summary-dialog");

    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      const view = render(
        <GivingSummaryDialog text={"Giving summary\nSame line\nSame line"} />,
      );

      fireEvent.click(view.getByRole("button", { name: "Summary" }));

      const dialog = await view.findByRole("dialog", {
        name: "Giving summary",
      });

      expect(within(dialog).getAllByText("Same line")).toHaveLength(2);
      expect(
        consoleError.mock.calls.some((call) =>
          String(call[0]).includes("same key"),
        ),
      ).toBe(false);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("says when the charts leave smaller funds out", () => {
    const rows = Array.from({ length: 10 }, (_, index) => ({
      amountCents: (10 - index) * 10_000,
      donorCount: 1,
      giftCount: 1,
      id: `fund_${index}`,
      label: `Fund ${index}`,
      lastGiftAt: null,
      metadata: {},
      status: null,
    }));

    const view = render(
      <ReportsPageView
        hasLoadedData
        isError={false}
        isLoading={false}
        report={createReport({
          rows,
          totals: {
            amountCents: 550_000,
            donorCount: 10,
            giftCount: 10,
            rowCount: 10,
          },
        })}
      />,
    );

    expect(view.getAllByText(/Top 8 of 10 funds/)).toHaveLength(2);
  });

  it("renders a loading state with no fabricated KPI numbers", () => {
    const view = render(
      <ReportsPageView
        hasLoadedData={false}
        isError={false}
        isLoading
        report={null}
      />,
    );

    expect(view.getByText(/loading reports/i)).toBeTruthy();
    expect(view.queryByText("$26.4M")).toBeNull();
    expect(view.queryByText("88.4%")).toBeNull();
    expect(view.queryByText("Retention Rate")).toBeNull();
  });

  it("renders an honest error state", () => {
    const view = render(
      <ReportsPageView
        errorMessage="Unable to reach reports"
        hasLoadedData={false}
        isError
        isLoading={false}
        report={null}
      />,
    );

    expect(view.getByText("Could not load reports")).toBeTruthy();
    expect(view.getByText("Unable to reach reports")).toBeTruthy();
    expect(view.queryByText("$26.4M")).toBeNull();
  });

  it("offers Retry when the report fails to load", () => {
    const onRetry = vi.fn<() => void>();

    const view = render(
      <ReportsPageView
        errorMessage="Unable to reach reports"
        hasLoadedData={false}
        isError
        isLoading={false}
        onRetry={onRetry}
        report={null}
      />,
    );

    view.getByRole("button", { name: "Retry" }).click();
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("renders an honest empty state when there is no completed giving", () => {
    const view = render(
      <ReportsPageView
        hasLoadedData
        isError={false}
        isLoading={false}
        report={emptyReport}
      />,
    );

    expect(view.getByText("No settled giving to report yet")).toBeTruthy();
  });

  it("renders real KPI values and fund labels from the report", () => {
    const view = render(
      <ReportsPageView
        hasLoadedData
        isError={false}
        isLoading={false}
        report={createReport()}
      />,
    );

    const summary = within(
      view.getByRole("region", { name: "Giving summary" }),
    );

    expect(summary.getByText("Net giving")).toBeTruthy();
    expect(summary.getByText("$8,000.00")).toBeTruthy();
    expect(summary.getByText("Gifts")).toBeTruthy();
    expect(summary.getByText("Donors")).toBeTruthy();
    expect(view.getByText("Giving by fund")).toBeTruthy();
    expect(view.getByText("Donors by fund")).toBeTruthy();
    expect(
      view.getByText(
        "Net giving by fund, after refunds and corrections. Period: All time.",
      ),
    ).toBeTruthy();
    // The cards already carry the totals; no Highlights card repeats them.
    expect(view.queryByRole("heading", { name: "Highlights" })).toBeNull();
  });

  it("builds a plain-text giving summary with exact amounts and the top fund", async () => {
    const { buildGivingSummaryText } =
      await import("../../../../../apps/admin/app/(app)/reports/report-model");

    expect(buildGivingSummaryText(createReport())).toBe(
      [
        "Giving summary, all time",
        "Net giving (after refunds): $8,000.00 from 35 gifts by 21 donors.",
        "Average gift: $228.57.",
        "Top fund: Clean Water Initiative, $5,000.00 (62.5% of giving).",
      ].join("\n"),
    );
    expect(buildGivingSummaryText(emptyReport)).toBeNull();
    expect(buildGivingSummaryText(null)).toBeNull();
  });

  it("shows the giving summary in a dialog and copies it as plain text", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const view = render(
      <ReportsPageView
        hasLoadedData
        isError={false}
        isLoading={false}
        report={createReport()}
      />,
    );

    fireEvent.click(view.getByRole("button", { name: "Summary" }));
    const dialog = await view.findByRole("dialog", { name: "Giving summary" });
    expect(
      within(dialog).getByText(
        "Net giving (after refunds): $8,000.00 from 35 gifts by 21 donors.",
      ),
    ).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Copy summary" }),
    );
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        expect.stringContaining("Top fund: Clean Water Initiative"),
      ),
    );
    await expect(within(dialog).findByText("Copied")).resolves.toBeTruthy();
  });

  it("offers no summary while there is no giving to summarize", () => {
    const view = render(
      <ReportsPageView
        hasLoadedData
        isError={false}
        isLoading={false}
        report={emptyReport}
      />,
    );

    expect(view.queryByRole("button", { name: "Summary" })).toBeNull();
  });

  it("places the giving trend after the funds list, so the list is not pushed down, whatever the report state", () => {
    const trend = <section aria-label="Net giving by month">Trend</section>;

    const view = render(
      <ReportsPageView
        hasLoadedData
        isError={false}
        isLoading={false}
        report={createReport()}
        givingTrend={trend}
      />,
    );

    const trendRegion = view.getByRole("region", {
      name: "Net giving by month",
    });

    const byFund = view.getByRole("region", { name: "Giving by fund" });
    const funds = view.getByRole("heading", { name: "Funds", level: 2 });
    expect(
      byFund.compareDocumentPosition(funds) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // It has its own fixed period, so it follows the selection's figures.
    expect(
      funds.compareDocumentPosition(trendRegion) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Its own read: a failed or empty report does not hide it.
    view.rerender(
      <ReportsPageView
        isError
        isLoading={false}
        report={null}
        givingTrend={trend}
      />,
    );
    expect(
      view.getByRole("region", { name: "Net giving by month" }),
    ).toBeTruthy();
    view.rerender(
      <ReportsPageView
        hasLoadedData
        isError={false}
        isLoading={false}
        report={emptyReport}
        givingTrend={trend}
      />,
    );
    expect(
      view.getByRole("region", { name: "Net giving by month" }),
    ).toBeTruthy();
  });

  it("passes the server-streamed giving trend through the default export", async () => {
    delay = true;

    const view = await renderWithUrl(
      <ReportsPage
        givingTrend={<p data-testid="giving-trend">Trend slot</p>}
      />,
    );

    expect(view.getByTestId("giving-trend")).toBeTruthy();
  });

  it("streams the giving trend behind its own Suspense boundary with a loading chart", () => {
    const page = readRepoFile("apps/admin/app/(app)/reports/page.tsx");
    expect(page).toMatch(
      /<Suspense\s+fallback={<GivingTrendCard isLoading \/>}\s*>\s*<ReportsGivingTrend \/>/,
    );
  });

  it("drives the default export from the useAdminCrmReport hook", async () => {
    reportResponse = Response.json(
      { error: "Server returned a string failure" },
      { status: 503 },
    );

    const view = await renderWithUrl(<ReportsPage />);

    // The URL adapter may render twice; what matters is the report it asks for.
    expect(requests).toHaveBeenLastCalledWith("funds", {
      dateFrom: null,
      dateTo: null,
    });
    expect(view.getByText("Could not load reports")).toBeTruthy();
    expect(view.getByText("Server returned a string failure")).toBeTruthy();
  });

  it("says a period is too large to add up, with no figure beside it", async () => {
    const tooLarge =
      "This period holds too much giving to add up at once. Choose a shorter period.";

    reportResponse = Response.json({ error: tooLarge }, { status: 422 });

    const view = await renderWithUrl(<ReportsPage />);

    expect(view.getByText(tooLarge)).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/\$\d/);
  });

  it("does not keep mock report data or fake AI generation in the page source", () => {
    const source = readRepoFile("apps/admin/app/(app)/reports/page-client.tsx");

    for (const banned of [
      "DONATION_DATA",
      "ENGAGEMENT_DATA",
      "_DONOR_TYPE_DATA",
      "setTimeout",
      "26.4M",
      "88.4%",
      "Report Library",
      "Summarizing",
    ]) {
      expect(source).not.toContain(banned);
    }
  });

  it("keeps an open Giving summary dialog mounted and keeps focus on Export CSV during a background refresh", async () => {
    reportResponse = Response.json(createReport());
    const view = await renderWithUrl(<ReportsPage />);
    fireEvent.click(view.getByRole("button", { name: "Summary" }));

    const dialog = await view.findByRole("dialog", { name: "Giving summary" });

    const copyButton = within(dialog).getByRole("button", {
      name: "Copy summary",
    });

    copyButton.focus();
    expect(document.activeElement).toBe(copyButton);

    delay = true;
    deferred = Promise.withResolvers<Response>();

    const refresh = client.invalidateQueries({
      queryKey: ["admin", "crm", "report"],
    });

    await waitFor(() => expect(requests).toHaveBeenCalledTimes(2));
    expect(view.getByRole("dialog", { name: "Giving summary" })).toBeTruthy();
    expect(document.activeElement).toBe(copyButton);

    deferred.resolve(Response.json(createReport()));
    await refresh;
    delay = false;

    const [closeButton] = within(dialog).getAllByRole("button", {
      name: "Close",
    });

    assert.isDefined(closeButton);
    fireEvent.click(closeButton);
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());

    const exportButton = view.getByRole("button", { name: "Export CSV" });
    exportButton.focus();
    expect(document.activeElement).toBe(exportButton);

    delay = true;
    deferred = Promise.withResolvers<Response>();

    const secondRefresh = client.invalidateQueries({
      queryKey: ["admin", "crm", "report"],
    });

    await waitFor(() =>
      expect(exportButton.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(view.getByRole("button", { name: "Export CSV" })).toBe(exportButton);
    expect(document.activeElement).toBe(exportButton);
    fireEvent.click(exportButton);
    expect(
      transport.mock.calls.some(([address]) => address.includes("/export")),
    ).toBe(false);

    deferred.resolve(Response.json(createReport()));
    await secondRefresh;
  });

  it("moves focus to the Reports heading when refresh Retry recovers while focused, without stealing focus moved elsewhere", async () => {
    reportResponse = Response.json(createReport());
    const view = await renderWithUrl(<ReportsPage />);

    reportResponse = new Response(null, { status: 500 });
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "crm", "report"] }),
    );
    const retry = await view.findByRole("button", { name: "Retry" });
    retry.focus();
    expect(document.activeElement).toBe(retry);

    reportResponse = Response.json(createReport());
    fireEvent.click(retry);
    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Retry" })).toBeNull(),
    );
    expect(document.activeElement).toBe(
      view.getByRole("heading", { name: "Reports", level: 1 }),
    );

    reportResponse = new Response(null, { status: 500 });
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "crm", "report"] }),
    );
    await view.findByRole("button", { name: "Retry" });

    const period = view.getByRole("combobox", { name: "Period" });
    period.focus();
    expect(document.activeElement).toBe(period);

    reportResponse = Response.json(createReport());
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "crm", "report"] }),
    );
    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Retry" })).toBeNull(),
    );
    expect(document.activeElement).toBe(period);
  });

  it("does not resurrect evicted report figures as previous selection after cache expiry and a 403 refusal", async () => {
    reportResponse = Response.json(createReport());
    const view = await renderWithUrl(<ReportsPage />);
    expect(view.container.textContent).toContain("$8,000.00");

    reportResponse = new Response(null, { status: 500 });
    fireEvent.click(view.getByRole("button", { name: "Donor" }));
    await view.findByText("Could not load reports");

    const fundsQuery = client.getQueryCache().find({
      queryKey: [
        "admin",
        "crm",
        "report",
        { slice: "funds", dateFrom: null, dateTo: null, fundKind: null },
      ],
      exact: true,
    });

    assert.isDefined(fundsQuery);
    client.getQueryCache().remove(fundsQuery);

    reportResponse = Response.json({ error: "Forbidden" }, { status: 403 });
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await view.findByText("Forbidden");

    delay = true;
    deferred = Promise.withResolvers<Response>();
    fireEvent.click(view.getByRole("button", { name: "Missionary" }));
    await waitFor(() => expect(requests).toHaveBeenCalledTimes(4));
    expect(view.queryByText(/previous selection/)).toBeNull();
    expect(view.container.textContent).not.toMatch(
      /\$8,000|Clean Water Initiative/,
    );
  });

  it("hands focus to the Reports heading when a focused Summary trigger hides on refresh or refusal and when an open dialog closes or is refused", async () => {
    reportResponse = Response.json(createReport());
    const view = await renderWithUrl(<ReportsPage />);
    const heading = view.getByRole("heading", { name: "Reports", level: 1 });

    const trigger = view.getByRole("button", { name: "Summary" });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    delay = true;
    deferred = Promise.withResolvers<Response>();

    const firstRefresh = client.invalidateQueries({
      queryKey: ["admin", "crm", "report"],
    });

    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Summary" })).toBeNull(),
    );
    expect(document.activeElement).toBe(heading);

    deferred.resolve(Response.json(createReport()));
    await firstRefresh;
    delay = false;

    const reopenedTrigger = await view.findByRole("button", {
      name: "Summary",
    });

    fireEvent.click(reopenedTrigger);
    const dialog = await view.findByRole("dialog", { name: "Giving summary" });

    const copyButton = within(dialog).getByRole("button", {
      name: "Copy summary",
    });

    copyButton.focus();

    delay = true;
    deferred = Promise.withResolvers<Response>();

    const secondRefresh = client.invalidateQueries({
      queryKey: ["admin", "crm", "report"],
    });

    await waitFor(() => expect(requests).toHaveBeenCalledTimes(3));

    const [closeButton] = within(dialog).getAllByRole("button", {
      name: "Close",
    });

    assert.isDefined(closeButton);
    fireEvent.click(closeButton);
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(heading);

    deferred.resolve(Response.json(createReport()));
    await secondRefresh;
    delay = false;

    fireEvent.click(await view.findByRole("button", { name: "Summary" }));

    const refusedDialog = await view.findByRole("dialog", {
      name: "Giving summary",
    });

    within(refusedDialog).getByRole("button", { name: "Copy summary" }).focus();

    reportResponse = Response.json({ error: "Forbidden" }, { status: 403 });
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "crm", "report"] }),
    );
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(heading);
  });

  it("warns inside an open Giving summary and disables Copy summary on a failed refresh until recovery", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    reportResponse = Response.json(createReport());
    const view = await renderWithUrl(<ReportsPage />);
    fireEvent.click(view.getByRole("button", { name: "Summary" }));

    const dialog = await view.findByRole("dialog", { name: "Giving summary" });

    const copyButton = within(dialog).getByRole("button", {
      name: "Copy summary",
    });

    copyButton.focus();
    expect(document.activeElement).toBe(copyButton);

    reportResponse = new Response(null, { status: 500 });
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "crm", "report"] }),
    );

    const retryButton = await within(dialog).findByRole("button", {
      name: "Retry",
    });

    expect(
      within(dialog).getByText("Couldn’t refresh this report"),
    ).toBeTruthy();
    expect(
      within(dialog).getByText(
        "These are the last loaded figures. They may be out of date.",
      ),
    ).toBeTruthy();
    expect(copyButton.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.querySelector(
        `[id="${copyButton.getAttribute("aria-describedby")}"]`,
      )?.textContent,
    ).toBe("Refresh the report before copying.");
    expect(document.activeElement).toBe(copyButton);

    fireEvent.click(copyButton);
    expect(writeText).not.toHaveBeenCalled();

    retryButton.focus();
    expect(document.activeElement).toBe(retryButton);

    reportResponse = Response.json(createReport());
    fireEvent.click(retryButton);

    await waitFor(() =>
      expect(
        within(dialog).queryByRole("button", { name: "Retry" }),
      ).toBeNull(),
    );
    expect(copyButton.getAttribute("aria-disabled")).toBe("false");
    expect(copyButton.getAttribute("aria-describedby")).toBeNull();
    expect(document.activeElement).toBe(copyButton);

    fireEvent.click(copyButton);
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        expect.stringContaining("Top fund: Clean Water Initiative"),
      ),
    );
    await expect(within(dialog).findByText("Copied")).resolves.toBeTruthy();

    reportResponse = new Response(null, { status: 500 });
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "crm", "report"] }),
    );
    await within(dialog).findByRole("button", { name: "Retry" });

    const [closeButton] = within(dialog).getAllByRole("button", {
      name: "Close",
    });

    assert.isDefined(closeButton);
    closeButton.focus();
    expect(document.activeElement).toBe(closeButton);

    reportResponse = Response.json(createReport());
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "crm", "report"] }),
    );
    await waitFor(() =>
      expect(
        within(dialog).queryByRole("button", { name: "Retry" }),
      ).toBeNull(),
    );
    expect(document.activeElement).toBe(closeButton);
    expect(within(dialog).queryByText("Copied")).toBeNull();
  });

  it("ignores a pending Copy summary completion after copying becomes unavailable and new figures load", async () => {
    const pendingCopy = Promise.withResolvers<undefined>();
    const writeText = vi.fn(() => pendingCopy.promise);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    reportResponse = Response.json(createReport());
    const view = await renderWithUrl(<ReportsPage />);
    fireEvent.click(view.getByRole("button", { name: "Summary" }));

    const dialog = await view.findByRole("dialog", { name: "Giving summary" });

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Copy summary" }),
    );
    expect(writeText).toHaveBeenCalledOnce();

    reportResponse = Response.json(
      createReport({
        totals: {
          amountCents: 950_000,
          donorCount: 25,
          giftCount: 40,
          rowCount: 2,
        },
      }),
    );
    await act(() =>
      client.invalidateQueries({ queryKey: ["admin", "crm", "report"] }),
    );
    await within(dialog).findByText(
      "Net giving (after refunds): $9,500.00 from 40 gifts by 25 donors.",
    );

    await act(async () => {
      pendingCopy.resolve(undefined);
      await pendingCopy.promise;
    });

    expect(within(dialog).queryByText("Copied")).toBeNull();
  });
});

test("keeps capped and unknown completeness warnings in copied giving summaries", async () => {
  const { buildGivingSummaryText } =
    await import("../../../../../apps/admin/app/(app)/reports/report-model");

  const report = createReport();
  report.completeness = {
    ...report.completeness,
    complete: false,
    donationLimit: 50_000,
  };
  expect(buildGivingSummaryText(report)).toContain(
    "Incomplete report: totals cover only the most recent 50,000 gifts in this period.",
  );
  report.completeness.donationLimit = null;
  expect(buildGivingSummaryText(report)).toContain(
    "Incomplete report: these totals may omit gifts from this period.",
  );
  Reflect.deleteProperty(report, "completeness");
  expect(buildGivingSummaryText(report)).toContain(
    "Couldn’t confirm that these totals include every gift in this period.",
  );
});
