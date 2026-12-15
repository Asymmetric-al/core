/** @vitest-environment jsdom */

import { setPlatform } from "@ui-sdk/core/testing";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type {
  OrganizationFundSummary,
  OrganizationFundsSummaryResponse,
} from "@asym/database/types";
import { MissionControlNavigationSearch } from "../../../../apps/admin/features/mission-control/components/navigation-search";
import { MissionControlHome } from "../../../../apps/admin/features/mission-control/components/tiles/mission-control-home";

const state = vi.hoisted(() => ({
  workspace: { role: "admin", capabilities: [] as string[] },
  summaryHook: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

vi.mock("@asym/database/hooks", () => ({
  useMissionControlNeedsAttention: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useUnreviewedWorkersCount: () => ({
    data: 0,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useOrganizationFundsSummary: state.summaryHook,
}));

vi.mock("@asym/lib/mission-control/context", () => ({
  useMC: () => state.workspace,
}));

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

function summary(funds: OrganizationFundSummary[]): {
  summary: OrganizationFundsSummaryResponse;
  isError: false;
  isLoading: false;
} {
  return {
    summary: {
      completeness: {
        complete: true,
        donationLimit: 50_000,
        includedGiftCount: 3,
      },
      filters: { dateFrom: null, dateTo: null },
      funds,
    },
    isError: false,
    isLoading: false,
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
  state.workspace.role = "admin";
  state.workspace.capabilities = [];
  state.summaryHook.mockReset();
  state.summaryHook.mockReturnValue(summary(FUNDS));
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
  vi.unstubAllGlobals();
});

describe("AL-2681 WP8d PR 2: the Home organization-funds strip", () => {
  it("shows the pinned funds beside Quick actions for admin.reports.view, all time", () => {
    state.workspace.capabilities = ["admin.reports.view"];
    const view = render(<MissionControlHome />);

    const strip = view.getByRole("region", { name: "Organization funds" });
    const cards = strip.querySelectorAll('[data-slot="metric-card"]');
    expect(cards).toHaveLength(2);
    expect(cards[0]?.textContent).toContain("Building Fund");
    expect(cards[1]?.textContent).toContain("Mercy Fund");
    expect(state.summaryHook.mock.lastCall?.[0]).toEqual({
      dateFrom: null,
      dateTo: null,
    });

    const quickActions = view.getByRole("region", { name: "Quick actions" });
    expect(
      quickActions.compareDocumentPosition(strip) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("asks for nothing and shows nothing without admin.reports.view", () => {
    state.workspace.capabilities = ["care.access"];
    const view = render(<MissionControlHome />);
    expect(
      view.queryByRole("region", { name: "Organization funds" }),
    ).toBeNull();
    expect(state.summaryHook).not.toHaveBeenCalled();
  });

  it("omits the strip at zero pins and keeps Quick actions", () => {
    state.workspace.capabilities = ["admin.reports.view"];
    state.summaryHook.mockReturnValue(
      summary([fund("general", "General Fund")]),
    );
    const view = render(<MissionControlHome />);
    expect(
      view.queryByRole("region", { name: "Organization funds" }),
    ).toBeNull();
    expect(view.getByRole("region", { name: "Quick actions" })).toBeTruthy();
  });
});

describe("AL-2681 WP8d PR 2: Mod+K organization funds", () => {
  async function openSearch(
    capabilities: string[],
    navigate = vi.fn<(url: string) => void>(),
  ) {
    const view = render(
      <MissionControlNavigationSearch
        role="admin"
        capabilities={capabilities}
        onNavigate={navigate}
      />,
    );

    const entry = view.getAllByRole("button", {
      name: "Open Mission Control search",
    })[0];

    assert.isDefined(entry);
    fireEvent.click(entry);

    const input = await view.findByRole("combobox", {
      name: "Search Mission Control pages",
    });

    return { view, input, navigate };
  }

  it("lists pinned funds first, in pin order, and opens a fund's gifts", async () => {
    const { view, navigate } = await openSearch(["admin.reports.view"]);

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

  it("finds an unpinned active fund by name, as 'general fund'", async () => {
    const { view, input } = await openSearch(["admin.reports.view"]);
    expect(view.queryByRole("option", { name: /General Fund/ })).toBeNull();

    fireEvent.change(input, { target: { value: "general fund" } });
    const option = await view.findByRole("option", { name: /General Fund/ });
    expect(within(option).getByText("General Fund")).toBeTruthy();
  });

  it("offers no fund and asks nothing without admin.reports.view", async () => {
    const { view, input } = await openSearch(["admin.crm.manage"]);
    fireEvent.change(input, { target: { value: "fund" } });
    expect(view.queryByRole("option", { name: /Building Fund/ })).toBeNull();
    expect(state.summaryHook).not.toHaveBeenCalled();
  });
});
