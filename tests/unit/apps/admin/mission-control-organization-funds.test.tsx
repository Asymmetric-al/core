// @vitest-environment jsdom

import { adaptForAppRouterInstance } from "next/dist/shared/lib/router/adapters";
import pagesRouter from "next/router";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { setPlatform } from "../../../../packages/ui/node_modules/@ui-sdk/core/dist/testing.js";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  test,
  vi,
} from "vitest";

import type {
  OrganizationFundSummary,
  OrganizationFundsSummaryResponse,
} from "@asym/database/types";
import { MissionControlNavigationSearch } from "../../../../apps/admin/features/mission-control/components/navigation-search";
import {
  ALL_TIME_PERIOD,
  OrganizationFundShortcuts,
} from "../../../../apps/admin/features/mission-control/components/organization-fund-shortcuts";
import { MissionControlHome } from "../../../../apps/admin/features/mission-control/components/tiles/mission-control-home";
import { getQueryClient } from "../../../../packages/database/providers/query-client";

import { MCProvider } from "@asym/lib/mission-control/context";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

let client: QueryClient;
const summaryCalls = vi.fn<(path: string) => Promise<Response>>();

const summaryBaseKey = ["admin", "organization-funds", "summary"];
const summaryKey = [...summaryBaseKey, { dateFrom: null, dateTo: null }];

function showHome(capabilities: string[]) {
  return render(
    <AppRouterContext value={adaptForAppRouterInstance(pagesRouter)}>
      <QueryClientProvider client={client}>
        <MCProvider
          initialState={{
            role: "admin",
            user: null,
            tenant: null,
            capabilities,
          }}
        >
          <MissionControlHome />
        </MCProvider>
      </QueryClientProvider>
    </AppRouterContext>,
  );
}

function fund(
  id: string,
  name: string,
  overrides: Partial<OrganizationFundSummary> = {},
): OrganizationFundSummary {
  return {
    id,
    name,
    restrictionClass: "unrestricted",
    publicVisibility: "hidden",
    shortcutRank: null,
    netGivingCents: 8500,
    currencies: ["usd"],
    giftCount: 2,
    donorCount: 2,
    awaitingReview: { giftCount: 0, amountCents: 0, currencies: [] },
    ...overrides,
  };
}

function summary(
  funds: OrganizationFundSummary[],
): OrganizationFundsSummaryResponse {
  return {
    completeness: {
      complete: true,
      donationLimit: 50_000,
      includedGiftCount: 3,
    },
    filters: { dateFrom: null, dateTo: null },
    funds,
  };
}

const FUNDS = [
  fund("mercy", "Mercy Fund", { shortcutRank: 2 }),
  fund("building", "Building Fund", {
    shortcutRank: 1,
    restrictionClass: "purpose_restricted",
    netGivingCents: 1_000_000,
  }),
  fund("general", "General Fund"),
];

beforeEach(() => {
  setPlatform("other");
  client = new QueryClient();
  summaryCalls
    .mockReset()
    .mockImplementation(async () => Response.json(summary(FUNDS)));
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "/api/auth/session") {
      return Response.json({ user: null });
    }

    if (url === "/api/admin/workers/unreviewed-count") {
      return Response.json({ count: 0 });
    }

    if (url === "/api/admin/mission-control/needs-attention") {
      return Response.json({ items: [], groups: [] });
    }

    if (url.startsWith("/api/admin/organization-funds/summary")) {
      return await summaryCalls(url);
    }

    throw new Error("Unexpected home request");
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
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
  client.clear();
  vi.unstubAllGlobals();
});

function shortcutsPage(queryClient: QueryClient) {
  return (
    <QueryClientProvider client={queryClient}>
      <h1>Reports</h1>
      <OrganizationFundShortcuts
        period={ALL_TIME_PERIOD}
        periodLabel="All time"
      />
    </QueryClientProvider>
  );
}

test.each([
  { status: "success", error: null, expected: "Building Fund", reads: 0 },
  {
    status: "error",
    error: new Error("Refresh failed"),
    expected: "Couldn’t refresh the pinned organization funds",
    reads: 1,
  },
])(
  "preserves the server heading when a fund summary $status is cached before hydration",
  async ({ status, error, expected, reads }) => {
    const server = new QueryClient();
    const host = document.createElement("div");
    host.innerHTML = renderToString(shortcutsPage(server));
    server.clear();
    const page = within(host);
    const heading = page.getByRole("heading", { name: "Reports" });
    expect(host.textContent).toBe("Reports");

    client.setQueryData(summaryKey, summary(FUNDS));

    if (error) {
      client.setDefaultOptions({ queries: { retry: false } });
      summaryCalls.mockResolvedValue(new Response(null, { status: 503 }));

      await client
        .query({
          queryKey: summaryKey,
          queryFn: vi.fn<() => Promise<never>>().mockRejectedValue(error),
        })
        .catch(() => undefined);
    }

    expect(client.getQueryState(summaryKey)).toMatchObject({ status, error });

    const onRecoverableError = vi.fn<(error: unknown) => void>();

    const root = await act(async () =>
      hydrateRoot(host, shortcutsPage(client), { onRecoverableError }),
    );

    try {
      await waitFor(() =>
        expect(client.getQueryState(summaryKey)?.fetchStatus).toBe("idle"),
      );
      expect(summaryCalls).toHaveBeenCalledTimes(reads);
      expect(page.getByText(expected)).toBeTruthy();
      expect.soft(onRecoverableError).not.toHaveBeenCalled();
      expect(page.getByRole("heading", { name: "Reports" })).toBe(heading);
    } finally {
      await act(async () => root.unmount());
    }
  },
);

describe("AL-2681 WP8d PR 2: the Home organization-funds strip", () => {
  it("shows the pinned funds beside Quick actions for admin.reports.view, all time", async () => {
    const view = showHome(["admin.reports.view"]);

    const strip = await view.findByRole("region", {
      name: "Organization funds",
    });

    const cards = strip.querySelectorAll('[data-slot="metric-card"]');
    expect(cards).toHaveLength(2);
    expect(cards[0]?.textContent).toContain("Building Fund");
    expect(cards[1]?.textContent).toContain("Mercy Fund");
    expect(summaryCalls).toHaveBeenCalledExactlyOnceWith(
      "/api/admin/organization-funds/summary",
    );
    expect(client.getQueryState(summaryKey)?.status).toBe("success");

    const quickActions = view.getByRole("region", { name: "Quick actions" });
    expect(
      quickActions.compareDocumentPosition(strip) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("asks for nothing and shows nothing without admin.reports.view", () => {
    const view = showHome(["care.access"]);
    expect(
      view.queryByRole("region", { name: "Organization funds" }),
    ).toBeNull();
    expect(summaryCalls).not.toHaveBeenCalled();
    expect(
      client
        .getQueryCache()
        .findAll({ queryKey: ["admin", "organization-funds", "summary"] }),
    ).toEqual([]);
  });

  it("omits the strip at zero pins and keeps Quick actions", async () => {
    summaryCalls.mockResolvedValueOnce(
      Response.json(summary([fund("general", "General Fund")])),
    );
    const view = showHome(["admin.reports.view"]);
    await waitFor(() =>
      expect(client.getQueryState(summaryKey)?.status).toBe("success"),
    );
    expect(
      view.queryByRole("region", { name: "Organization funds" }),
    ).toBeNull();
    expect(view.getByRole("region", { name: "Quick actions" })).toBeTruthy();
    expect(view.queryByText(/organization funds/i)).toBeNull();
  });

  it("shows the pinned cards, and no error, when the server couldn't read the gifts awaiting review", async () => {
    summaryCalls.mockResolvedValueOnce(
      Response.json(
        summary(FUNDS.map((entry) => ({ ...entry, awaitingReview: null }))),
      ),
    );
    const view = showHome(["admin.reports.view"]);

    const strip = await view.findByRole("region", {
      name: "Organization funds",
    });

    expect(strip.querySelectorAll('[data-slot="metric-card"]')).toHaveLength(2);
    expect(strip.textContent).toContain("$10,000.00");
    expect(
      view.queryByText("Couldn’t load the pinned organization funds."),
    ).toBeNull();
  });

  it("shows no error line when a later read fails and the last one found nothing pinned", async () => {
    client.setDefaultOptions({ queries: { retry: false } });
    client.setQueryData(summaryKey, summary([fund("general", "General Fund")]));
    summaryCalls.mockResolvedValue(new Response(null, { status: 503 }));
    const view = showHome(["admin.reports.view"]);
    await client.invalidateQueries({ queryKey: summaryKey });
    await waitFor(() =>
      expect(client.getQueryState(summaryKey)?.status).toBe("error"),
    );

    expect(view.getByRole("region", { name: "Quick actions" })).toBeTruthy();
    expect(view.queryByText(/organization funds/i)).toBeNull();
  });

  it("still says so when the funds were never read, because a pin may be missing from the page", async () => {
    client.setDefaultOptions({ queries: { retry: false } });
    summaryCalls.mockResolvedValue(new Response(null, { status: 503 }));
    const view = showHome(["admin.reports.view"]);

    await expect(
      view.findByText("Couldn’t load the pinned organization funds."),
    ).resolves.toBeTruthy();
  });
});

describe("AL-2681 WP8d PR 2: Mod+K organization funds", () => {
  async function openSearch(
    capabilities: string[],
    navigate = vi.fn<(url: string) => void>(),
  ) {
    const requestsBeforeOpen = summaryCalls.mock.calls.length;

    const view = render(
      <QueryClientProvider client={client}>
        <MissionControlNavigationSearch
          role="admin"
          capabilities={capabilities}
          onNavigate={navigate}
        />
      </QueryClientProvider>,
    );

    const entry = view.getAllByRole("button", {
      name: "Search pages in Mission Control",
    })[0];

    assert.isDefined(entry);
    expect(summaryCalls).toHaveBeenCalledTimes(requestsBeforeOpen);
    fireEvent.click(entry);

    const input = await view.findByRole("combobox", {
      name: "Search Mission Control pages",
    });

    return { view, input, navigate };
  }

  it("lists pinned funds first, in pin order, and opens a fund's gifts", async () => {
    const { view, navigate } = await openSearch(["admin.reports.view"]);

    await view.findByRole("option", { name: /Building Fund/ });
    const options = await view.findAllByRole("option");
    const names = options.map((option) => option.textContent ?? "");
    const building = names.findIndex((name) => name.includes("Building Fund"));
    const mercy = names.findIndex((name) => name.includes("Mercy Fund"));
    expect(building).toBe(0);
    expect(mercy).toBe(1);
    expect(names[0]).toContain("Purpose-restricted");
    expect(names[0]).toContain("$10,000.00");

    const option1 = options[0];
    assert.isDefined(option1);
    fireEvent.click(option1);
    expect(navigate).toHaveBeenCalledWith("/contributions?fundId=building");
  });

  it("warns about stale amounts and joins a pending refresh when Retry has keyboard focus", async () => {
    client.setDefaultOptions({ queries: { retry: false } });
    const { view, input, navigate } = await openSearch(["admin.reports.view"]);
    fireEvent.change(input, { target: { value: "general fund" } });
    const general = await view.findByRole("option", { name: /General Fund/ });
    expect(general.textContent).toContain("$85.00 all time");
    summaryCalls.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await act(() => client.invalidateQueries({ queryKey: summaryKey }));

    const warning = await view.findByRole("alert");
    expect(warning.textContent).toMatch(/fund amounts may be out of date/i);
    expect(view.getByRole("option", { name: /General Fund/ })).toBe(general);
    expect(general.textContent).toContain("$85.00 all time");
    expect(input.getAttribute("aria-activedescendant")).toBe(general.id);
    const retry = view.getByRole("button", { name: "Retry" });
    expect(retry.getAttribute("aria-describedby")).toBe(warning.id);
    expect(view.getByRole("listbox").contains(retry)).toBe(false);
    const recovery = Promise.withResolvers<Response>();
    summaryCalls.mockReturnValueOnce(recovery.promise);
    const pending = client.invalidateQueries({ queryKey: summaryKey });
    act(() => retry.focus());
    expect(fireEvent.keyDown(retry, { key: "Enter" })).toBe(true);
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(navigate).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-busy")).toBe("true");
    expect(summaryCalls).toHaveBeenCalledTimes(3);
    recovery.resolve(
      Response.json(
        summary([fund("general", "General Fund", { netGivingCents: 12_345 })]),
      ),
    );
    await act(() => pending);
    await waitFor(() =>
      expect(general.textContent).toContain("$123.45 all time"),
    );
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(input.getAttribute("aria-activedescendant")).toBe(general.id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      "/contributions?fundId=general",
    );
  });

  it("keeps Retry focused after another outage and withdraws refused funds without interrupting page search", async () => {
    client = getQueryClient();
    const defaults = client.getQueryDefaults(summaryBaseKey);
    client.setQueryDefaults(summaryBaseKey, { retry: false });
    onTestFinished(() => client.setQueryDefaults(summaryBaseKey, defaults));
    const { view, input, navigate } = await openSearch(["admin.reports.view"]);
    const building = await view.findByRole("option", { name: /Building Fund/ });
    summaryCalls
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    await act(() => client.invalidateQueries({ queryKey: summaryKey }));
    await view.findByRole("alert");
    expect(view.getByRole("option", { name: /Building Fund/ })).toBe(building);
    expect(building.textContent).toContain("$10,000.00 all time");
    fireEvent.change(input, { target: { value: "Reports" } });
    expect(view.queryByRole("alert")).toBeNull();
    expect(
      view.getByRole("option", { name: "Reports", selected: true }),
    ).toBeTruthy();
    fireEvent.change(input, { target: { value: "" } });
    const retry = view.getByRole("button", { name: "Retry" });
    act(() => retry.focus());
    fireEvent.click(retry);
    await waitFor(() => expect(retry.getAttribute("aria-busy")).toBe("false"));
    expect(summaryCalls).toHaveBeenCalledTimes(3);
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(view.queryByRole("option", { name: /Building Fund/ })).toBeNull();
    expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
    await act(() => client.invalidateQueries({ queryKey: summaryKey }));
    expect(summaryCalls).toHaveBeenCalledTimes(5);
    expect(view.queryByText(/\$10,000\.00/)).toBeNull();
    fireEvent.change(input, { target: { value: "general fund" } });
    expect(view.queryByRole("option", { name: /General Fund/ })).toBeNull();
    fireEvent.change(input, { target: { value: "Reports" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/reports");
  });

  it("keeps page search available without a stale warning on a first failure and stops reading when closed", async () => {
    client.setDefaultOptions({ queries: { retry: false } });
    summaryCalls.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const { view, input, navigate } = await openSearch(["admin.reports.view"]);
    await waitFor(() =>
      expect(client.getQueryState(summaryKey)?.status).toBe("error"),
    );
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.change(input, { target: { value: "Reports" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/reports");
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    await act(() => client.invalidateQueries({ queryKey: summaryKey }));
    expect(summaryCalls).toHaveBeenCalledOnce();
  });

  it("says a fund's giving covers only recent gifts when the summary is incomplete", async () => {
    const whole = await openSearch(["admin.reports.view"]);
    expect(
      (await whole.view.findByRole("option", { name: /Building Fund/ }))
        .textContent,
    ).toContain("$10,000.00 all time");
    cleanup();
    client.clear();

    const capped = summary(FUNDS);
    capped.completeness.complete = false;
    capped.completeness.withinLimit = false;
    summaryCalls.mockResolvedValueOnce(Response.json(capped));

    const { view } = await openSearch(["admin.reports.view"]);

    expect(
      (await view.findByRole("option", { name: /Building Fund/ })).textContent,
    ).toContain("$10,000.00 in the most recent gifts");
    cleanup();
    client.clear();

    const unread = summary(FUNDS);
    unread.completeness.complete = false;
    unread.completeness.withinLimit = true;
    summaryCalls.mockResolvedValueOnce(Response.json(unread));

    const partial = await openSearch(["admin.reports.view"]);

    expect(
      (await partial.view.findByRole("option", { name: /Building Fund/ }))
        .textContent,
      "FR-147: every gift was read, but a name was not, so this is not about recent gifts",
    ).toContain("$10,000.00 all time, may be incomplete");
  });

  it("ranks a matching page ahead of a pinned fund prefix and restores pins on clear", async () => {
    summaryCalls.mockResolvedValueOnce(
      Response.json(
        summary([
          fund("reports", "Reports Outreach", { shortcutRank: 1 }),
          fund("general", "General Fund"),
        ]),
      ),
    );
    const { view, input, navigate } = await openSearch(["admin.reports.view"]);
    await view.findByRole("option", { name: /Reports Outreach/ });

    fireEvent.change(input, { target: { value: "General Fund" } });

    const general = view.getByRole("option", {
      selected: true,
      name: /General Fund/,
    });

    expect(input.getAttribute("aria-activedescendant")).toBe(general.id);
    fireEvent.change(input, { target: { value: "Reports" } });
    const page = view.getByRole("option", { name: "Reports", selected: true });
    expect(view.getAllByRole("option")[0]).toBe(page);
    expect(input.getAttribute("aria-activedescendant")).toBe(page.id);
    expect(view.getByRole("option", { name: /Reports Outreach/ })).toBeTruthy();
    fireEvent.change(input, { target: { value: "" } });
    expect(view.getAllByRole("option")[0]?.textContent).toContain(
      "Reports Outreach",
    );
    expect(view.queryByRole("option", { name: /General Fund/ })).toBeNull();

    const pin = view.getByRole("option", {
      selected: true,
      name: /Reports Outreach/,
    });

    expect(input.getAttribute("aria-activedescendant")).toBe(pin.id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      "/contributions?fundId=reports",
    );
  });

  it("opens an exact sub-page name before a fund prefix", async () => {
    summaryCalls.mockResolvedValueOnce(
      Response.json(
        summary([fund("notes", "Notes for Schools", { shortcutRank: 1 })]),
      ),
    );

    const { view, input, navigate } = await openSearch([
      "admin.crm.manage",
      "admin.reports.view",
    ]);

    await view.findByRole("option", { name: /Notes for Schools/ });
    fireEvent.change(input, { target: { value: "notes" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/crm/notes");
  });

  it("finds an unpinned active fund by name, as 'general fund'", async () => {
    const { view, input } = await openSearch(["admin.reports.view"]);
    expect(view.queryByRole("option", { name: /General Fund/ })).toBeNull();

    fireEvent.change(input, { target: { value: "general fund" } });
    const option = await view.findByRole("option", { name: /General Fund/ });
    expect(within(option).getByText("General Fund")).toBeTruthy();
  });

  it.each(["quinones", "Quiñones", "QUIÑONES", "Quin\u0303ones"])(
    "finds pinned and other funds with or without accents, typed as %s (FR-76)",
    async (typed) => {
      summaryCalls.mockResolvedValueOnce(
        Response.json(
          summary([
            fund("f1", "Quiñones Family Fund", { shortcutRank: 1 }),
            fund("f2", "Quinones Relief"),
            fund("f3", "Quin\u0303ones School"),
            fund("f4", "Water Wells"),
          ]),
        ),
      );
      const { view, input } = await openSearch(["admin.reports.view"]);
      await view.findByRole("option", { name: /Quiñones Family Fund/ });
      fireEvent.change(input, { target: { value: typed } });

      const names = view
        .getAllByRole("option")
        .map((option) => option.textContent.normalize("NFC"));

      expect(names).toHaveLength(3);
      expect(names).toEqual(
        expect.arrayContaining([
          expect.stringContaining("Quiñones Family Fund"),
          expect.stringContaining("Quinones Relief"),
          expect.stringContaining("Quiñones School"),
        ]),
      );
    },
  );

  it("puts the fund whose whole name was typed first, also without its accents (FR-76)", async () => {
    summaryCalls.mockResolvedValueOnce(
      Response.json(
        summary([
          fund("f1", "Josephine House"),
          fund("f2", "José Relief"),
          fund("e3", "José"),
        ]),
      ),
    );
    const { view, input } = await openSearch(["admin.reports.view"]);
    fireEvent.change(input, { target: { value: "jose" } });
    const options = await view.findAllByRole("option");

    expect(
      options.map(
        (option) =>
          /^(?<name>.+)Unrestricted/.exec(option.textContent)?.groups?.name,
      ),
    ).toEqual(["José", "Josephine House", "José Relief"]);
  });

  it.each(["report", "Report"])(
    "keeps a page ahead of a pinned fund that matches equally well, typed as %s",
    async (typed) => {
      summaryCalls.mockResolvedValueOnce(
        Response.json(
          summary([fund("f1", "Reports Outreach", { shortcutRank: 1 })]),
        ),
      );
      const { view, input } = await openSearch(["admin.reports.view"]);
      await view.findByRole("option", { name: /Reports Outreach/ });
      fireEvent.change(input, { target: { value: typed } });

      expect(view.getAllByRole("option")[0]).toBe(
        view.getByRole("option", { name: "Reports" }),
      );
      expect(
        view.getByRole("option", { name: /Reports Outreach/ }),
      ).toBeTruthy();
    },
  );

  it("offers no fund and asks nothing without admin.reports.view", async () => {
    const { view, input } = await openSearch(["admin.crm.manage"]);
    fireEvent.change(input, { target: { value: "fund" } });
    expect(view.queryByRole("option", { name: /Building Fund/ })).toBeNull();
    expect(summaryCalls).not.toHaveBeenCalled();
    expect(
      client
        .getQueryCache()
        .findAll({ queryKey: ["admin", "organization-funds", "summary"] }),
    ).toEqual([]);
  });
});
