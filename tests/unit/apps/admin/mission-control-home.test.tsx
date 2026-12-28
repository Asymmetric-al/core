// @vitest-environment jsdom

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY as attentionKey,
  UNREVIEWED_WORKERS_COUNT_QUERY_KEY as reviewKey,
} from "@asym/database/hooks";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";
import type { Role } from "@asym/config/navigation";
import { navigation } from "@asym/config/navigation";
import { isTileAllowed, quickActionsForRole, tiles } from "@asym/config/tiles";
import { resolveMissionControlHref } from "@asym/lib/mission-control/routes";
import { WORKFLOWS } from "@asym/lib/mission-control/tiles";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import { getIcon } from "../../../../apps/admin/features/mission-control/components/icon-map";
import { MissionControlHome } from "../../../../apps/admin/features/mission-control/components/tiles/mission-control-home";
import { NeedsAttentionSummary } from "../../../../apps/admin/features/mission-control/components/tiles/needs-attention-summary";
import { getQueryClient } from "../../../../packages/database/providers/query-client";

import { STAFF_PERSONAS } from "../../../fixtures/staff-personas";

import type { GivingTrend } from "@asym/api/reads/dashboard-stats";

const personas = Object.entries(STAFF_PERSONAS);

const everyModule = STAFF_PERSONAS.member_care_tenant_admin;

function linkHref(link: HTMLAnchorElement) {
  const href = link.getAttribute("href");
  assert.isNotNull(href);

  return href;
}

function givingTrend(netCents = 0): GivingTrend {
  return {
    periodStart: "2025-11-01T00:00:00.000Z",
    asOf: "2026-11-11T12:00:00.000Z",
    currency: netCents ? "USD" : null,
    currencies: netCents ? ["USD"] : [],
    months: Array.from({ length: 13 }, (_, index) => ({
      month: new Date(Date.UTC(2025, 10 + index, 1)).toISOString().slice(0, 7),
      soFar: index === 12,
      giftCount: netCents ? 1 : 0,
      netCents,
    })),
  };
}

interface Workspace {
  role: Role;
  capabilities: readonly string[];
}

const workspace: Workspace = {
  role: everyModule.role,
  capabilities: everyModule.capabilities,
};

function signInAs({ role, capabilities }: Workspace) {
  workspace.role = role;
  workspace.capabilities = capabilities;
}

const NO_FUNDS = {
  completeness: { complete: true, donationLimit: 50_000, includedGiftCount: 0 },
  filters: { dateFrom: null, dateTo: null },
  funds: [],
};

const refresh = vi.fn<() => void>();

interface AttentionState {
  isError: boolean;
  data?: {
    groups: {
      key: string;
      title: string;
      urgency: "normal" | "high" | "critical";
      count: number;
      items: unknown[];
    }[];
    items: unknown[];
    hasMore?: boolean;
  };
}

const attention: AttentionState = { isError: false };

const workerReview = { count: 0 };
const checkAttention = vi.fn();
const clients: QueryClient[] = [];

const router = {
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  refresh,
  push: vi.fn<() => void>(),
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  bfcacheId: "admin",
};

function mountHome(ui: React.ReactElement) {
  const user = { id: "staff", email: "staff@example.test" };

  const client = new QueryClient({
    defaultOptions: {
      queries: { refetchOnMount: attention.isError, retry: false },
    },
  });

  clients.push(client);
  client.setQueryData(reviewKey, workerReview.count);
  client.setQueryDefaults(attentionKey, {
    enabled: attention.data !== undefined,
  });

  if (attention.data) {
    client.setQueryData(attentionKey, attention.data, {
      updatedAt: attention.isError ? 1 : Date.now(),
    });
  }

  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") {
      if (url === "/api/auth/session") {
        return Response.json({ user });
      }

      if (
        url === "/api/admin/mission-control/needs-attention" &&
        attention.isError
      ) {
        checkAttention();

        return Response.json({ error: "Check failed" }, { status: 500 });
      }

      if (url === "/api/admin/workers/unreviewed-count") {
        return Response.json({ count: workerReview.count });
      }

      if (url === "/api/admin/organization-funds/summary") {
        return Response.json(NO_FUNDS);
      }
    }

    unexpected = new Error(`Unexpected request: ${url}`);

    throw unexpected;
  });

  const initialState = createMCBootstrapState({
    ...workspace,
    userId: user.id,
    tenantId: "tenant-1",
    email: user.email,
  });

  const view = render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <AppRouterContext.Provider value={router}>
          <MCProvider initialState={initialState}>{children}</MCProvider>
        </AppRouterContext.Provider>
      </QueryClientProvider>
    ),
  });

  return { ...view, client };
}

let unexpected: Error | undefined;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();

  signInAs(everyModule);
  attention.data = undefined;
  attention.isError = false;

  for (const client of clients.splice(0)) {
    client.clear();
  }

  workerReview.count = 0;
  const failure = unexpected;
  unexpected = undefined;

  if (failure) {
    throw failure;
  }
});

describe("Mission Control overview", () => {
  it("keeps the module directory ahead of the asynchronously loaded worker review notice", () => {
    const view = mountHome(<MissionControlHome />);
    const directory = screen.getByRole("list", { name: "Workspace modules" });
    expect(
      screen.queryByRole("link", { name: /security level unreviewed/i }),
    ).toBeNull();

    workerReview.count = 1;
    view.client.setQueryData(reviewKey, workerReview.count);
    view.rerender(<MissionControlHome />);

    const notice = screen.getByRole("link", {
      name: "Security level unreviewed: 1 worker",
    });

    expect(
      directory.compareDocumentPosition(notice) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("puts open follow-ups before general shortcuts", () => {
    attention.data = {
      groups: [
        {
          key: "receipt",
          title: "Receipt",
          urgency: "high",
          count: 2,
          items: [],
        },
      ],
      items: [],
    };
    mountHome(<MissionControlHome />);
    const followUps = screen.getByRole("region", { name: "Needs attention" });
    const shortcuts = screen.getByRole("heading", { name: "Quick actions" });
    expect(
      followUps.compareDocumentPosition(shortcuts) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows the whole module directory on wider screens and folds it only on phones", () => {
    mountHome(<MissionControlHome />);
    const directory = screen.getByRole("list", { name: "Workspace modules" });

    const count = tiles.filter((tile) => !tile.unavailableReason).length;

    // Administration's shortcuts were always visible before; no cap hides them.
    expect(within(directory).getAllByRole("listitem")).toHaveLength(count);

    const toggle = screen.getByRole("button", {
      name: `Show all ${count} modules`,
    });

    expect(toggle.closest(".sm\\:hidden")).not.toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe(directory.id);
    expect(directory.className.split(" ")).toContain("max-sm:hidden");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("Show fewer modules");
    expect(directory.className.split(" ")).not.toContain("max-sm:hidden");
    expect(within(directory).getAllByRole("listitem")).toHaveLength(count);
  });

  it("keeps each module's shortcuts on their own row, so its text keeps the card's width", () => {
    mountHome(<MissionControlHome />);
    const directory = screen.getByRole("list", { name: "Workspace modules" });
    // Grid items stretch, so cards in one row share a height.
    expect(directory.className.split(" ")).not.toContain("items-start");
    const groups = within(directory).getAllByRole("group");
    expect(groups.length).toBeGreaterThan(0);
    const viewportRule = /^(sm|md|lg|xl|2xl):/;

    for (const group of groups) {
      const actions = group.closest('[data-slot="item-actions"]');
      assert.isNotNull(actions);
      const actionClasses = actions.className.split(" ");
      expect(actionClasses).toContain("basis-full");
      // A viewport rule put shortcuts beside the text in ~350px grid cards.
      expect(actionClasses.filter((name) => viewportRule.test(name))).toEqual(
        [],
      );
      expect(
        group.className.split(" ").filter((name) => viewportRule.test(name)),
      ).toEqual([]);
    }
  });

  it("reports a failed attention check even with cached groups and retries it", async () => {
    attention.isError = true;
    attention.data = {
      groups: [
        {
          key: "receipt",
          title: "Receipt",
          urgency: "high",
          count: 5,
          items: [],
        },
      ],
      items: [],
    };
    mountHome(<MissionControlHome />);
    await expect(
      screen.findByText("Couldn't check Needs attention."),
    ).resolves.toBeTruthy();
    expect(
      screen.queryByRole("region", { name: "Needs attention" }),
    ).toBeNull();
    expect(checkAttention).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(checkAttention).toHaveBeenCalledTimes(2);
  });

  it("hides failed attention checks and withdraws the shared follow-ups on refusal", async () => {
    const client = getQueryClient();
    clients.push(client);

    const payload = {
      groups: [
        {
          key: "receipt",
          title: "Receipt",
          urgency: "high",
          count: 5,
          items: [],
        },
      ],
      items: [],
    };

    client.setQueryData(attentionKey, payload, { updatedAt: 1 });
    const refusal = Promise.withResolvers<Response>();

    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockReturnValueOnce(refusal.promise)
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(Response.json(payload));

    vi.stubGlobal("fetch", request);
    render(
      <QueryClientProvider client={client}>
        <NeedsAttentionSummary />
      </QueryClientProvider>,
    );

    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.queryByText("Receipt")).toBeNull();
    expect(client.getQueryData(attentionKey)).toEqual(payload);
    act(() => retry.focus());
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    refusal.resolve(new Response(null, { status: 403 }));
    expect(request).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(client.getQueryData(attentionKey)).toBeUndefined(),
    );
    expect(screen.queryByText("Receipt")).toBeNull();

    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    await waitFor(() =>
      expect(retry.getAttribute("aria-disabled")).not.toBe("true"),
    );
    expect(request).toHaveBeenCalledTimes(3);
    expect(client.getQueryData(attentionKey)).toBeUndefined();
    expect(screen.queryByText("Receipt")).toBeNull();
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    await screen.findByText("Receipt");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Needs attention" }),
    );
  });

  it.each([401, 403] as const)(
    "withdraws cached Needs attention follow-ups immediately on a %i refusal whose body stays open",
    async (status) => {
      const client = getQueryClient();
      clients.push(client);

      const payload = {
        groups: [
          {
            key: "receipt",
            title: "Receipt",
            urgency: "high",
            count: 5,
            items: [],
          },
        ],
        items: [],
      };

      client.setQueryData(attentionKey, payload, { updatedAt: 1 });

      const request = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(new ReadableStream(), { status }));

      vi.stubGlobal("fetch", request);
      render(
        <QueryClientProvider client={client}>
          <NeedsAttentionSummary />
        </QueryClientProvider>,
      );

      await waitFor(() =>
        expect(client.getQueryData(attentionKey)).toBeUndefined(),
      );
      expect(screen.queryByText("Receipt")).toBeNull();
      expect(request).toHaveBeenCalledOnce();
    },
  );

  it("keeps exact large financial amounts", () => {
    mountHome(
      <MissionControlHome
        stats={{
          crmRecordCount: 999_999_999,
          totalMissionaries: 246,
          totalDonationsThisMonth: 123_456_789,
          revenueThisMonthCents: 98_765_432_109_800,
          activeFundsCount: 32,
          givingTrend: givingTrend(),
        }}
      />,
    );
    expect(screen.getByText("$987,654,321,098.00")).toBeTruthy();
    expect(screen.getByText("123,456,789")).toBeTruthy();
  });

  it.each([
    [123_456, "$1,234.56"],
    [49, "$0.49"],
    // One $50 gift is 5,000 cents and must read $50.00, not $5,000.00.
    [5000, "$50.00"],
  ])("formats revenue of %s cents as dollars", (revenue, expected) => {
    mountHome(
      <MissionControlHome
        stats={{
          crmRecordCount: 1,
          totalMissionaries: 1,
          totalDonationsThisMonth: 1,
          revenueThisMonthCents: revenue,
          activeFundsCount: 1,
          givingTrend: givingTrend(),
        }}
      />,
    );
    expect(screen.getByText(expected)).toBeTruthy();
  });

  it.each(personas)(
    "keeps four working role shortcuts for %s",
    (_, persona) => {
      signInAs(persona);
      mountHome(<MissionControlHome />);

      const section = screen
        .getByRole("heading", { name: "Quick actions" })
        .closest("section");

      assert.isNotNull(section);

      const links = [...section.querySelectorAll("a")];
      expect(links).toHaveLength(4);

      const permitted = new Set(
        tiles
          .filter(
            (tile) =>
              isTileAllowed(tile, persona.role, persona.capabilities) &&
              !tile.unavailableReason,
          )
          .flatMap((tile) => tile.quickActions.map((action) => action.href)),
      );

      expect(links.every((link) => permitted.has(linkHref(link)))).toBe(true);
    },
  );

  it("says once that the dashboard figures couldn't load, naming what is missing", () => {
    mountHome(<MissionControlHome />);
    expect(
      screen.getByRole("heading", { name: "Mission Control", level: 1 }),
    ).toBeTruthy();
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    const alert = alerts[0];
    assert.isDefined(alert);
    expect(alert.textContent).toContain("Dashboard figures couldn't load");
    const alert1 = alerts[0];
    assert.isDefined(alert1);
    expect(alert1.textContent).toContain(
      "Net giving, gift counts, the CRM total and net giving by month",
    );
    // No row of "Couldn't load" tiles or empty chart card repeating it.
    expect(screen.queryByText("Couldn't load")).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Tenant overview" }),
    ).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Net giving by month" }),
    ).toBeNull();
    expect(screen.queryByText(/ministry health/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refresh).toHaveBeenCalledOnce();
    expect(screen.queryByText(/while tenant metrics load/)).toBeNull();
    expect(screen.queryByText("Live", { exact: true })).toBeNull();
  });

  it("keeps the financial metric labels when the figures load", () => {
    mountHome(
      <MissionControlHome
        stats={{
          crmRecordCount: 3,
          totalMissionaries: 0,
          totalDonationsThisMonth: 0,
          revenueThisMonthCents: 0,
          activeFundsCount: 0,
          givingTrend: givingTrend(),
        }}
      />,
    );
    expect(screen.getByText("Net giving this month")).toBeTruthy();
    expect(screen.getByText("Gifts this month")).toBeTruthy();
    expect(screen.getByText("In CRM")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("distinguishes zero recorded activity from unavailable metrics", () => {
    mountHome(
      <MissionControlHome
        stats={{
          crmRecordCount: 0,
          totalMissionaries: 0,
          totalDonationsThisMonth: 0,
          revenueThisMonthCents: 0,
          activeFundsCount: 0,
          givingTrend: givingTrend(),
        }}
      />,
    );
    expect(screen.getByText("$0.00")).toBeTruthy();
    expect(screen.queryByText(/Tenant metrics are unavailable/)).toBeNull();
    expect(
      screen.getByText("Settled gifts since the 1st (UTC), after refunds"),
    ).toBeTruthy();
  });

  it.each([
    [
      ["EUR", "USD"],
      "Gifts in this period are in more than one currency (EUR and USD), so this month's total can't be added together.",
    ],
    [
      ["USD", "unknown"],
      "Some gifts in this period have no currency recorded, so this month's total can't be added together.",
    ],
  ])(
    "does not add up net giving across currencies %j",
    (currencies, notice) => {
      mountHome(
        <MissionControlHome
          stats={{
            crmRecordCount: 1,
            totalMissionaries: 1,
            totalDonationsThisMonth: 2,
            // 10.00 EUR + 15.00 USD summed by the read: a meaningless 25.00.
            revenueThisMonthCents: 2500,
            activeFundsCount: 1,
            givingTrend: { ...givingTrend(), currency: null, currencies },
          }}
        />,
      );
      const overview = screen.getByRole("region", { name: "Tenant overview" });
      expect(overview.textContent).not.toContain("$25.00");
      expect(overview.textContent).toContain(notice);
      expect(
        overview.querySelectorAll('[data-state="unavailable"]'),
      ).toHaveLength(1);
      // The other figures are counts, so they still show.
      expect(overview.textContent).toContain("Gifts this month");
      expect(screen.getByText("2")).toBeTruthy();
    },
  );

  it("formats net giving in the one currency the gifts share", () => {
    mountHome(
      <MissionControlHome
        stats={{
          crmRecordCount: 1,
          totalMissionaries: 1,
          totalDonationsThisMonth: 1,
          revenueThisMonthCents: 2500,
          activeFundsCount: 1,
          givingTrend: {
            ...givingTrend(2500),
            currency: "EUR",
            currencies: ["EUR"],
          },
        }}
      />,
    );
    const overview = screen.getByRole("region", { name: "Tenant overview" });
    expect(overview.textContent).toContain("€25.00");
    expect(overview.textContent).not.toContain("$25.00");
  });

  it.each([
    ["JPY", 10_000, "¥10,000"],
    ["KWD", 1230, "KWD\u00A01.230"],
  ])(
    "preserves %s minor-unit precision in the monthly total",
    (currency, minorUnits, expected) => {
      mountHome(
        <MissionControlHome
          stats={{
            crmRecordCount: 1,
            totalMissionaries: 1,
            totalDonationsThisMonth: 1,
            revenueThisMonthCents: minorUnits,
            activeFundsCount: 1,
            givingTrend: {
              ...givingTrend(minorUnits),
              currency,
              currencies: [currency],
            },
          }}
        />,
      );
      const overview = screen.getByRole("region", { name: "Tenant overview" });
      expect(overview.textContent).toContain(expected);
    },
  );

  it("charts net giving by month right after the overview figures", () => {
    mountHome(
      <MissionControlHome
        stats={{
          crmRecordCount: 1,
          totalMissionaries: 1,
          totalDonationsThisMonth: 1,
          revenueThisMonthCents: 2500,
          activeFundsCount: 1,
          givingTrend: givingTrend(2500),
        }}
      />,
    );
    const trend = screen.getByRole("region", { name: "Net giving by month" });
    expect(trend.textContent).toContain(
      "Period: November 2025 to November 11, 2026 (UTC)",
    );
    expect(trend.querySelector("figcaption")?.textContent).toContain(
      "November 2026 so far: $25.00 from 1 gift",
    );
    const overview = screen.getByRole("region", { name: "Tenant overview" });
    expect(
      overview.compareDocumentPosition(trend) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps one Try again for the figures and the trend that load together", () => {
    mountHome(<MissionControlHome />);
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(
      1,
    );
  });

  it("resolves icons for the current configured actions", () => {
    for (const tile of tiles) {
      for (const action of tile.quickActions) {
        if (!action.icon || action.icon === "Settings") {
          continue;
        }

        expect(getIcon(action.icon), action.label).not.toBe(
          getIcon("Settings"),
        );
      }
    }
  });

  it.each(personas)(
    "reaches every configured destination of each enabled module once for %s",
    (_, persona) => {
      signInAs(persona);
      mountHome(<MissionControlHome />);
      fireEvent.click(
        screen.getByRole("button", { name: /Show all .* modules/ }),
      );
      const directory = screen.getByRole("list", { name: "Workspace modules" });

      const expected = new Set(
        tiles
          .filter(
            (tile) =>
              isTileAllowed(tile, persona.role, persona.capabilities) &&
              !tile.unavailableReason,
          )
          .flatMap((tile) => [
            tile.route,
            // Shortcuts narrower than their tile (Eve: admins) follow role.
            ...quickActionsForRole(tile, persona.role).map(
              (action) => action.href,
            ),
          ])
          .map(resolveMissionControlHref),
      );

      const hrefs = [...directory.querySelectorAll("a")].map(linkHref);

      expect(new Set(hrefs)).toEqual(expected);
      expect(hrefs).toHaveLength(expected.size);
    },
  );

  it("lists every module the sidebar offers, including Ministry Updates and Tasks", () => {
    signInAs(STAFF_PERSONAS.mobilizer);
    mountHome(<MissionControlHome />);
    fireEvent.click(
      screen.getByRole("button", { name: /Show all .* modules/ }),
    );
    const directory = screen.getByRole("list", { name: "Workspace modules" });

    const hrefs = [...directory.querySelectorAll("a")].map((link) =>
      link.getAttribute("href"),
    );

    expect(hrefs).toContain("/feed");
    expect(hrefs).toContain("/tasks");
  });

  it("lists modules in the sidebar's order, so both read the same way", () => {
    mountHome(<MissionControlHome />);
    fireEvent.click(
      screen.getByRole("button", { name: /Show all .* modules/ }),
    );
    const directory = screen.getByRole("list", { name: "Workspace modules" });

    const listed = [...directory.querySelectorAll("a")].flatMap((link) => {
      const href = linkHref(link);

      return navigation.some((item) => item.href === href) ? [href] : [];
    });

    const sidebar = navigation
      .map((item) => item.href)
      .filter((href) => listed.includes(href));

    expect([...new Set(listed)]).toEqual(sidebar);
  });

  it("offers the module catalog from the module directory section", () => {
    mountHome(<MissionControlHome />);
    const trigger = screen.getByRole("button", { name: "Explore modules" });
    const section = trigger.closest("section");
    assert.isNotNull(section);
    expect(
      section.querySelector("h2")?.textContent,
      "catalog trigger section heading",
    ).toBe("Your modules");
    expect(
      section.querySelector('ul[aria-label="Workspace modules"]'),
    ).toBeTruthy();
  });

  it("explains the module count instead of a bare catalog number", () => {
    mountHome(<MissionControlHome />);
    fireEvent.click(
      screen.getByRole("button", { name: /Show all .* modules/ }),
    );

    const section = screen
      .getByRole("heading", { name: "Your modules" })
      .closest("section");

    assert.isNotNull(section);

    expect(section.textContent).not.toMatch(/in catalog/);

    const listed = within(
      screen.getByRole("list", { name: "Workspace modules" }),
    ).getAllByRole("link", { name: /^Open / }).length;

    expect(section.textContent).toContain(
      `You can open ${listed} of ${tiles.length} modules.`,
    );
  });

  it("does not blame the role for modules that are only not set up yet", () => {
    expect(
      tiles.every((tile) =>
        isTileAllowed(tile, everyModule.role, everyModule.capabilities),
      ),
    ).toBe(true);
    const notSetUp = tiles.filter((tile) => tile.unavailableReason).length;
    expect(notSetUp).toBeGreaterThan(0);
    mountHome(<MissionControlHome />);

    const section = screen
      .getByRole("heading", { name: "Your modules" })
      .closest("section");

    assert.isNotNull(section);

    expect(section.textContent).not.toMatch(/your role/i);
    expect(section.textContent).toContain(
      notSetUp === 1
        ? "1 is not set up yet."
        : `${notSetUp} are not set up yet.`,
    );
  });

  it("names role limits only for modules the role cannot open", () => {
    const { role, capabilities } = STAFF_PERSONAS.finance;
    signInAs(STAFF_PERSONAS.finance);

    const outsideRole = tiles.filter(
      (tile) => !isTileAllowed(tile, role, capabilities),
    ).length;

    const notSetUp = tiles.filter(
      (tile) =>
        isTileAllowed(tile, role, capabilities) &&
        Boolean(tile.unavailableReason),
    ).length;

    expect(outsideRole).toBeGreaterThan(1);
    mountHome(<MissionControlHome />);

    const section = screen
      .getByRole("heading", { name: "Your modules" })
      .closest("section");

    assert.isNotNull(section);

    expect(section.textContent).toContain(
      `${outsideRole} are not part of your role.`,
    );

    expect(section.textContent.includes("not set up yet")).toBe(notSetUp > 0);
  });

  it("opens the phone catalog without expanding the directory", () => {
    mountHome(<MissionControlHome />);
    const trigger = screen.getByRole("button", { name: "Explore modules" });
    expect(trigger.closest(".max-sm\\:hidden")).toBeNull();
    fireEvent.click(trigger);
    expect(
      screen.getByRole("dialog", { name: "Mission Control modules" }),
    ).toBeTruthy();
  });

  it("marks the most urgent kind with the strongest shared badge", () => {
    attention.data = {
      groups: [
        {
          key: "receipt",
          title: "Receipt",
          urgency: "critical",
          count: 1,
          items: [],
        },
      ],
      items: [],
    };
    mountHome(<MissionControlHome />);
    // Solid, so Critical reads stronger than High's amber, not weaker.
    expect(screen.getByText("Critical").getAttribute("data-variant")).toBe(
      "destructive",
    );
  });

  it("uses the same page heading scale as other Mission Control pages", () => {
    mountHome(<MissionControlHome />);

    const heading = screen.getByRole("heading", {
      level: 1,
      name: "Mission Control",
    });

    // Matches PageShell's compact heading used across admin pages.
    for (const token of ["text-2xl", "sm:text-3xl", "lg:text-4xl"]) {
      expect(heading.className.split(" ")).toContain(token);
    }
  });

  it("offers each task once across shortcuts and common tasks, keeping its context", () => {
    mountHome(<MissionControlHome />);

    const quick = screen.getByRole("region", { name: "Quick actions" });
    const section = screen.getByRole("region", { name: "Common tasks" });
    expect([...quick.querySelectorAll("a")].map(linkHref)).toEqual([
      "/crm",
      "/contributions",
      "/reports",
      "/settings",
    ]);
    expect([...section.querySelectorAll("a")].map(linkHref)).toEqual([
      "/support",
      "/mobilize/locations",
      "/care",
    ]);
    expect(
      within(quick)
        .getByRole("link", {
          name: "Review gifts and receipts",
          description:
            "Contributions: new gifts, receipts to send and corrections.",
        })
        .getAttribute("href"),
    ).toBe("/contributions");

    for (const workflow of WORKFLOWS.filter(
      (entry) => entry.route !== "/contributions",
    )) {
      const link = within(section).getByRole("link", {
        name: new RegExp(workflow.title),
      });

      expect(link.textContent).toContain(workflow.description);
      expect(link.getAttribute("href")).toBe(
        resolveMissionControlHref(workflow.route),
      );
    }

    expect(section.querySelector('[data-slot="card"]')).toBeNull();
  });

  it.each(personas)(
    "only suggests eligible workflows once for %s",
    (_, persona) => {
      signInAs(persona);
      mountHome(<MissionControlHome />);

      const quick = screen.getByRole("region", { name: "Quick actions" });
      const tasks = screen.queryByRole("region", { name: "Common tasks" });

      const destinations = [
        ...quick.querySelectorAll("a"),
        ...(tasks?.querySelectorAll("a") ?? []),
      ].map(linkHref);

      expect(new Set(destinations).size).toBe(destinations.length);

      const allowed = new Set(
        tiles
          .filter(
            (tile) =>
              isTileAllowed(tile, persona.role, persona.capabilities) &&
              !tile.unavailableReason,
          )
          .map((tile) => tile.id),
      );

      for (const workflow of WORKFLOWS) {
        expect(
          Boolean(
            screen.queryByRole("link", { name: new RegExp(workflow.title) }),
          ),
          workflow.title,
        ).toBe(allowed.has(workflow.primaryTile));
      }
    },
  );

  it("says what needs attention today, with a link to where it is handled", () => {
    attention.data = {
      groups: [
        {
          key: "receipt",
          title: "Receipt",
          urgency: "critical",
          count: 2,
          items: [],
        },
        {
          key: "correction",
          title: "Correction review",
          urgency: "high",
          count: 1,
          items: [],
        },
      ],
      items: [],
    };
    mountHome(<MissionControlHome />);
    const section = screen.getByRole("region", { name: "Needs attention" });
    expect(section.textContent).toContain("3 items");
    expect(section.textContent).toContain("Receipt");
    expect(
      screen
        .getByRole("link", { name: /Open Contributions/ })
        .getAttribute("href"),
    ).toBe("/contributions");
  });

  it.each([
    [true, "More than 3 items in Contributions."],
    [false, "3 items in Contributions."],
    [undefined, "3 items in Contributions."],
  ])("says when more is open than it counts: %s", (hasMore, counted) => {
    attention.data = {
      groups: [
        {
          key: "receipt",
          title: "Receipt",
          urgency: "critical",
          count: 3,
          items: [],
        },
      ],
      items: [],
      hasMore,
    };
    mountHome(<MissionControlHome />);
    const section = screen.getByRole("region", { name: "Needs attention" });

    expect(
      within(section).getByText(`${counted} Most urgent first.`),
    ).toBeTruthy();
    expect(
      within(section).queryAllByText(
        "More follow-ups are open than are counted here. The most urgent and the oldest waiting receipts are counted first.",
      ),
    ).toHaveLength(hasMore ? 1 : 0);
  });

  it("links each needs-attention kind to Contributions filtered to it", () => {
    attention.data = {
      groups: [
        {
          key: "critical:receipt_failed",
          title: "Receipt",
          urgency: "critical",
          count: 2,
          items: [],
        },
      ],
      items: [],
    };
    mountHome(<MissionControlHome />);
    const section = screen.getByRole("region", { name: "Needs attention" });
    const link = within(section).getByRole("link", { name: /Receipt/ });
    expect(link.getAttribute("href")).toBe(
      "/contributions?attention=critical%3Areceipt_failed",
    );
  });

  it("puts each urgency badge beside its title, not at the far edge", () => {
    attention.data = {
      groups: [
        {
          key: "critical:receipt_failed",
          title: "Receipt",
          urgency: "critical",
          count: 2,
          items: [],
        },
      ],
      items: [],
    };
    mountHome(<MissionControlHome />);
    const section = screen.getByRole("region", { name: "Needs attention" });

    const title = within(section)
      .getByText("Receipt")
      .closest('[data-slot="item-title"]');

    // At 1440 a trailing badge sat about 1,000px from its title.
    expect(title?.querySelector('[data-slot="badge"]')).not.toBeNull();
  });

  it("says when only the most urgent kinds are listed", () => {
    attention.data = {
      groups: ["a", "b", "c", "d"].map((key, index) => ({
        key: `high:${key}`,
        title: `Kind ${key}`,
        urgency: "high",
        count: index + 1,
        items: [],
      })),
      items: [],
    };
    mountHome(<MissionControlHome />);
    const section = screen.getByRole("region", { name: "Needs attention" });
    expect(section.textContent).toContain("10 items");
    expect(section.textContent).toContain("3 most urgent of 4 kinds");
    expect(within(section).queryByText("Kind d")).toBeNull();
  });

  it("stays quiet when nothing needs attention, and for sessions without Contributions", () => {
    attention.data = { groups: [], items: [] };
    mountHome(<MissionControlHome />);
    expect(
      screen.queryByRole("region", { name: "Needs attention" }),
    ).toBeNull();
    cleanup();
    signInAs({
      role: "staff",
      capabilities: STAFF_PERSONAS.finance.capabilities.filter(
        (capability) => capability !== "admin.gifts.manage",
      ),
    });
    attention.data = {
      groups: [
        {
          key: "receipt",
          title: "Receipt",
          urgency: "critical",
          count: 2,
          items: [],
        },
      ],
      items: [],
    };
    mountHome(<MissionControlHome />);
    expect(
      screen.queryByRole("region", { name: "Needs attention" }),
    ).toBeNull();
  });
});
