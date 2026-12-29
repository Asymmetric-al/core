// @vitest-environment jsdom

import { MCProvider } from "@asym/lib/mission-control/context";
import { CRM_GIFT_HISTORY_TABLE_ID } from "@asym/api/admin/crm/table-preferences";
import {
  ADMIN_CRM_NAMED_VIEWS_QUERY_KEY,
  ADMIN_CRM_TABLE_PREFERENCES_QUERY_KEY,
  ADMIN_CRM_RECORD_DETAIL_QUERY_KEY,
  MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY,
} from "@asym/database/hooks";
import {
  CrmRecordsSource,
  CrmWorkspace,
} from "../../../../../apps/admin/app/(app)/crm/page-client";
import type { CrmSelection } from "../../../../../apps/admin/app/(app)/crm/page-client";
import { DetailDrawer as CrmDetailDrawer } from "../../../../../apps/admin/app/(app)/crm/detail-drawer";

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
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
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { CrmDonorDetailResponse, CrmGridRow } from "@asym/database/types";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import { useMemo, useSyncExternalStore } from "react";

import { NuqsTestingAdapter } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";

let ContributionsPage: ComponentType;
let MissionControlCRM: ComponentType;

const route = {
  pathname: "/contributions",
  get search() {
    return window.location.search.slice(1);
  },
  set search(search: string) {
    window.history.replaceState(
      null,
      "",
      search ? `${this.pathname}?${search}` : this.pathname,
    );
  },
  listeners: new Set<() => void>(),
  push: vi.fn<(url: string) => void>(),
  replace: vi.fn<(url: string) => void>(),
};

const queries = {
  grid: vi.fn<() => SelectionGrid>(),
  detail: vi.fn<
    (id: string | null) => {
      data: CrmDonorDetailResponse | undefined;
      dataUpdatedAt?: number;
      isPending?: boolean;
      isError?: boolean;
      isSuccess?: boolean;
      isFetching?: boolean;
    }
  >(),
};

function navigate(search: string) {
  route.search = search;

  for (const listener of route.listeners) {
    listener();
  }
}

function subscribe(listener: () => void) {
  route.listeners.add(listener);

  return () => {
    route.listeners.delete(listener);
  };
}

const router = {
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  push: route.push,
  replace: route.replace,
  bfcacheId: "selection",
};

const client = new QueryClient();

const failures: unknown[] = [];

const unexpected = vi
  .fn<typeof fetch>()
  .mockRejectedValue(new Error("Unexpected selection request"));

function ContributionsMainBody({
  onOpenContributionById,
}: {
  onOpenContributionById?: (id: string) => void;
}) {
  function open(id: string) {
    assert.isDefined(onOpenContributionById);
    onOpenContributionById(id);
  }

  return (
    <>
      <button type="button" onClick={() => open(GIFT_A)}>
        Open gift A
      </button>
      <button type="button" onClick={() => open(GIFT_B)}>
        Open gift B
      </button>
    </>
  );
}

// A closing drawer (open=false, sliding out) is no longer the selection;
// the records workspace suite covers its slide-out lifecycle.
function DetailDrawer({
  contact,
  open = true,
  onClose,
  onOpenGift,
}: {
  contact: CrmGridRow;
  open?: boolean;
  onClose: () => void;
  onOpenGift: (id: string) => void;
}) {
  return open ? (
    <>
      <div role="dialog" aria-label="Donor details">
        <span>{contact.displayName}</span>
        <span>{contact.email}</span>
        <span>{contact.phone}</span>
        <span> · </span>
        <span>Lifetime giving: {contact.lifetimeGiving}</span>
      </div>
      <button type="button" onClick={onClose}>
        Close donor
      </button>
      <button type="button" onClick={() => onOpenGift(GIFT_A)}>
        Open donor gift A
      </button>
      <button type="button" onClick={() => onOpenGift(GIFT_B)}>
        Open donor gift B
      </button>
    </>
  ) : null;
}

function ContributionDetailOverlay({
  donationId,
  onClose,
}: {
  donationId: string | null;
  onClose: () => void;
}) {
  return donationId ? (
    <div role="dialog" aria-label="Gift details">
      {donationId}
      <button type="button" onClick={onClose}>
        Close gift
      </button>
    </div>
  ) : null;
}

const GIFT_A = "00000000-0000-4000-8000-000000000101";
const GIFT_B = "00000000-0000-4000-8000-000000000102";

const donorRow = {
  id: "donor-a",
  displayName: "Alice Donor",
  recordType: "individual",
  title: null,
  primaryOrganization: null,
  primaryContactLine: null,
  location: "Madison, WI",
  lifecycleStatus: "active",
  lastGiftAt: null,
  lifetimeGiving: 0,
  fundsGivenToSummary: null,
  lastTouchAt: "2026-05-05T00:00:00.000Z",
  nextTaskSummary: "Send a welcome note",
  portalAccessLabel: "none",
  linkedAuthUserId: null,
  tags: [],
  assignedMissionaryName: null,
  ownerAssignmentId: null,
  avatarUrl: null,
  email: null,
  phone: null,
  notesPreview: null,
  createdAt: "2026-05-01T00:00:00.000Z",
  updatedAt: "2026-05-05T00:00:00.000Z",
} satisfies CrmGridRow;

type SelectionGrid = {
  rows: CrmGridRow[];
  columnFilters: never[];
  sorting: never[];
  isLoading: boolean;
};

function latestGrid() {
  const last = queries.grid.mock.results.at(-1);
  assert.isDefined(last);

  if (last.type !== "return") {
    throw new Error("Missing grid result");
  }

  return last.value;
}

function makeCrmDetail(
  name = "Alice Detail",
  email = "alice.detail@example.test",
): CrmDonorDetailResponse {
  return {
    donor: {
      id: "donor-a",
      name,
      title: null,
      email,
      phone: null,
      primaryOrganization: null,
      location: null,
      status: "active",
      kind: "person",
      orgType: null,
      detailsWithheld: false,
      hasLogin: false,
      profileId: null,
      ownerAssignmentId: null,
      notesPreview: null,
      tags: [],
      avatarUrl: null,
      createdAt: null,
      updatedAt: null,
    },
    giftHistory: [],
    giftHistoryTruncated: false,
    timelineActivityTruncated: false,
    timelineCommunicationTruncated: false,
    timeline: [],
    duplicateWarnings: [],
    support: {
      lifetimeGivingCents: 0,
      lastGiftAt: null,
      activeRecurringCommitments: 0,
      lapsedCommitments: 0,
      atRiskCommitments: 0,
      byFund: [],
      byMissionary: [],
    },
    privacy: {
      roleGate: "staff",
      restrictedNotesVisible: false,
      missionaryContactDataExposed: false,
    },
    reconciliation: {
      crmWriteMode: "disabled",
      platformPaymentTruth: true,
    },
  };
}

function renderRecords(
  selection: CrmSelection,
  Drawer: ComponentProps<typeof CrmWorkspace>["Drawer"] = DetailDrawer,
) {
  const grid = queries.grid();
  const detail = queries.detail(selection.selectedDonorId);

  return (
    <CrmWorkspace
      selection={selection}
      detail={{
        error: null,
        isError: false,
        isFetching: false,
        dataUpdatedAt: 0,
        refetch: vi.fn(),
        ...detail,
      }}
      Drawer={Drawer}
      Overlay={ContributionDetailOverlay}
    >
      {(open) =>
        grid.rows.map((row) => (
          <button type="button" key={row.id} onClick={() => open(row.id)}>
            {row.displayName}
          </button>
        ))
      }
    </CrmWorkspace>
  );
}

function Router({ children }: { children: ReactNode }) {
  const search = useSyncExternalStore(subscribe, () => route.search);
  const params = useMemo(() => new URLSearchParams(search), [search]);

  return (
    <QueryClientProvider client={client}>
      <AppRouterContext.Provider value={router}>
        <PathnameContext.Provider value={route.pathname}>
          <SearchParamsContext.Provider value={params}>
            {children}
          </SearchParamsContext.Provider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>
    </QueryClientProvider>
  );
}

function RouteProvider({ children }: { children: ReactNode }) {
  return (
    <Router>
      <CrmRecordsSource value={(selection) => renderRecords(selection)}>
        {children}
      </CrmRecordsSource>
    </Router>
  );
}

function RealDrawerProvider({ children }: { children: ReactNode }) {
  return (
    <Router>
      <CrmRecordsSource
        value={(selection) => renderRecords(selection, CrmDetailDrawer)}
      >
        {children}
      </CrmRecordsSource>
    </Router>
  );
}

const surfaces = [
  {
    name: "Contribution Hub",
    Page: () => <ContributionsPage />,
    pathname: "/contributions",
  },
  { name: "donor CRM", Page: () => <MissionControlCRM />, pathname: "/crm" },
];

describe("route-owned detail selection", () => {
  beforeAll(async () => {
    const [contributions, crm] = await Promise.all([
      import("../../../../../apps/admin/app/(app)/contributions/page-client"),
      import("../../../../../apps/admin/app/(app)/crm/page-client"),
    ]);

    ContributionsPage = () => (
      <contributions.ContributionsPageContent
        MainBody={ContributionsMainBody}
        Overlay={ContributionDetailOverlay}
      />
    );
    MissionControlCRM = crm.default;
  });

  beforeEach(() => {
    client.setQueryData(MISSION_CONTROL_NEEDS_ATTENTION_QUERY_KEY, {
      groups: [],
      items: [],
    });
    client.setQueryData(["admin", "contributions"], {
      pageParams: [null],
      pages: [{ rows: [], hasMore: false, nextCursor: null }],
    });
    vi.stubGlobal("fetch", unexpected);
    vi.stubGlobal("innerWidth", 390);

    route.pathname = "/contributions";
    route.search = "";
    route.push.mockImplementation((url: string) =>
      navigate(url.split("?")[1] ?? ""),
    );
    route.replace.mockImplementation((url: string) =>
      navigate(url.split("?")[1] ?? ""),
    );
    queries.grid.mockReturnValue({
      rows: [donorRow],
      columnFilters: [],
      sorting: [],
      isLoading: false,
    });
    queries.detail.mockReturnValue({
      data: makeCrmDetail("Alice Donor", donorRow.email ?? ""),
    });
    // jsdom has no matchMedia; the CRM toolbar reads the phone breakpoint.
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
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    client.clear();
    route.listeners.clear();

    const errors = failures.splice(0);
    assert.deepEqual(errors, [], errors.join(" "));

    if (unexpected.mock.calls.length > 0) {
      throw new Error("Unexpected selection request");
    }
  });

  it.each(surfaces)(
    "restores gift selections through back and forward changes in $name",
    ({ Page, pathname }) => {
      route.pathname = pathname;
      route.search = `search=alice&gift=${GIFT_A}`;
      const view = render(<Page />, { wrapper: RouteProvider });
      expect(
        view.getByRole("dialog", { name: "Gift details" }).textContent,
      ).toContain(GIFT_A);

      act(() => navigate(`search=alice&gift=${GIFT_B}`));
      expect(
        view.getByRole("dialog", { name: "Gift details" }).textContent,
      ).toContain(GIFT_B);
      act(() => navigate("search=alice"));
      expect(view.queryByRole("dialog", { name: "Gift details" })).toBeNull();
      act(() => navigate(`search=alice&gift=${GIFT_A}`));
      expect(
        view.getByRole("dialog", { name: "Gift details" }).textContent,
      ).toContain(GIFT_A);

      fireEvent.click(view.getByRole("button", { name: "Close gift" }));
      expect(route.replace).toHaveBeenCalledWith(`${pathname}?search=alice`, {
        scroll: false,
      });
      expect(view.queryByRole("dialog", { name: "Gift details" })).toBeNull();
    },
  );

  it.each(surfaces)(
    "closes gift details immediately before navigation commits in $name",
    ({ Page, pathname }) => {
      route.pathname = pathname;
      route.search = `search=alice&gift=${GIFT_A}`;
      route.replace.mockImplementation(() => {});
      const view = render(<Page />, { wrapper: RouteProvider });

      fireEvent.click(view.getByRole("button", { name: "Close gift" }));
      expect(view.queryByRole("dialog", { name: "Gift details" })).toBeNull();
      expect(route.search).toBe(`search=alice&gift=${GIFT_A}`);
      view.rerender(<Page />);
      expect(view.queryByRole("dialog", { name: "Gift details" })).toBeNull();

      act(() => navigate("search=alice"));
      act(() => navigate(`search=alice&gift=${GIFT_A}`));
      expect(
        view.getByRole("dialog", { name: "Gift details" }).textContent,
      ).toContain(GIFT_A);
    },
  );

  it.each(surfaces)(
    "opens and switches gifts immediately before navigation commits in $name",
    ({ Page, pathname }) => {
      route.pathname = pathname;
      route.search =
        pathname === "/crm" ? "donor=donor-a&search=alice" : "search=alice";
      route.push.mockImplementation(() => {});
      const view = render(<Page />, { wrapper: RouteProvider });

      const buttonPrefix =
        pathname === "/crm" ? "Open donor gift" : "Open gift";

      fireEvent.click(view.getByRole("button", { name: `${buttonPrefix} A` }));
      expect(
        view.getByRole("dialog", { name: "Gift details" }).textContent,
      ).toContain(GIFT_A);
      fireEvent.click(view.getByRole("button", { name: `${buttonPrefix} B` }));
      expect(
        view.getByRole("dialog", { name: "Gift details" }).textContent,
      ).toContain(GIFT_B);
      view.rerender(<Page />);
      expect(
        view.getByRole("dialog", { name: "Gift details" }).textContent,
      ).toContain(GIFT_B);

      const target = route.push.mock.lastCall?.[0];
      assert.isDefined(target);
      const search = target.split("?")[1];
      assert.isDefined(search);
      act(() => navigate(search));
      expect(
        view.getByRole("dialog", { name: "Gift details" }).textContent,
      ).toContain(GIFT_B);
      act(() => navigate(route.search.replace(GIFT_B, GIFT_A)));
      expect(
        view.getByRole("dialog", { name: "Gift details" }).textContent,
      ).toContain(GIFT_A);
    },
  );

  it("opens, switches and closes donors immediately before navigation commits", () => {
    route.pathname = "/crm";
    route.search = "search=alice";
    route.replace.mockImplementation(() => {});
    const aliceDetail = makeCrmDetail("Alice Donor", "");
    const bobDetail = makeCrmDetail("Bob Donor", "");
    bobDetail.donor.id = "donor-b";
    queries.detail.mockImplementation((id) => ({
      data: id === "donor-b" ? bobDetail : aliceDetail,
    }));
    queries.grid.mockReturnValue({
      columnFilters: [],
      sorting: [],
      isLoading: false,
      rows: [
        donorRow,
        { ...donorRow, id: "donor-b", displayName: "Bob Donor" },
      ],
    });
    const view = render(<MissionControlCRM />, { wrapper: RouteProvider });

    fireEvent.click(view.getByRole("button", { name: /^Alice Donor/ }));
    expect(
      view.getByRole("dialog", { name: "Donor details" }).textContent,
    ).toBe("Alice Donor · Lifetime giving: 0");
    fireEvent.click(view.getByRole("button", { name: /^Bob Donor/ }));
    expect(
      view.getByRole("dialog", { name: "Donor details" }).textContent,
    ).toBe("Bob Donor · Lifetime giving: 0");
    view.rerender(<MissionControlCRM />);
    expect(
      view.getByRole("dialog", { name: "Donor details" }).textContent,
    ).toBe("Bob Donor · Lifetime giving: 0");

    act(() => navigate("search=alice&donor=donor-b"));
    fireEvent.click(view.getByRole("button", { name: "Close donor" }));
    expect(view.queryByRole("dialog", { name: "Donor details" })).toBeNull();
    expect(route.search).toBe("search=alice&donor=donor-b");
    view.rerender(<MissionControlCRM />);
    expect(view.queryByRole("dialog", { name: "Donor details" })).toBeNull();

    act(() => navigate("search=alice"));
    act(() => navigate("search=alice&donor=donor-a"));
    expect(
      view.getByRole("dialog", { name: "Donor details" }).textContent,
    ).toBe("Alice Donor · Lifetime giving: 0");
  });

  it("opens another donor without the filter and the note of the one before (AL-561)", () => {
    const tableId = CRM_GIFT_HISTORY_TABLE_ID;
    client.setQueryData([...ADMIN_CRM_NAMED_VIEWS_QUERY_KEY, tableId], {
      tableId,
      views: [],
    });
    client.setQueryData([...ADMIN_CRM_TABLE_PREFERENCES_QUERY_KEY, tableId], {
      tableId,
      schemaVersion: 1,
      user: null,
      tenantDefault: null,
    });

    for (const id of ["donor-a", "donor-b"]) {
      const detail = makeCrmDetail();

      client.setQueryData([...ADMIN_CRM_RECORD_DETAIL_QUERY_KEY, id], {
        ...detail,
        donor: { ...detail.donor, id },
        timeline: [
          {
            id: `gift:${id}`,
            kind: "gift",
            occurredAt: "2026-12-25",
            title: `Gift of ${id}`,
            description: null,
            amountCents: null,
            currencyCode: null,
            paymentStatus: "completed",
            source: "platform",
            visibility: "standard",
          },
        ],
      } satisfies CrmDonorDetailResponse);
    }

    route.pathname = "/crm";
    route.search = "donor=donor-a";
    const aliceDetail = makeCrmDetail("Alice Donor", "");
    const bobDetail = makeCrmDetail("Bob Donor", "");
    bobDetail.donor.id = "donor-b";
    queries.detail.mockImplementation((id) => ({
      data: id === "donor-b" ? bobDetail : aliceDetail,
    }));
    queries.grid.mockReturnValue({
      columnFilters: [],
      sorting: [],
      isLoading: false,
      rows: [
        donorRow,
        { ...donorRow, id: "donor-b", displayName: "Bob Donor" },
      ],
    });

    const view = render(<MissionControlCRM />, { wrapper: RealDrawerProvider });
    const alice = within(view.getByRole("dialog", { name: "Alice Donor" }));
    fireEvent.click(alice.getByRole("button", { name: "Communication" }));
    fireEvent.change(alice.getByRole("textbox"), {
      target: { value: "Only about Alice" },
    });
    expect(alice.queryByText("Gift of donor-a")).toBeNull();
    expect(alice.getByDisplayValue("Only about Alice")).toBeTruthy();

    act(() => navigate("donor=donor-b"));

    const bob = within(view.getByRole("dialog", { name: "Bob Donor" }));
    expect(
      bob.getByRole("button", { name: "All" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(bob.getByText("Gift of donor-b")).toBeTruthy();
    expect(bob.getByRole("textbox")).toHaveProperty("value", "");
  });

  it("preserves the pending local donor context when opening and closing its gift", () => {
    route.pathname = "/crm";
    route.search = "search=alice";
    route.push.mockImplementation(() => {});
    route.replace.mockImplementation(() => {});
    const view = render(<MissionControlCRM />, { wrapper: RouteProvider });

    fireEvent.click(view.getByRole("button", { name: /^Alice Donor/ }));
    fireEvent.click(view.getByRole("button", { name: "Open donor gift A" }));
    expect(route.push).toHaveBeenLastCalledWith(
      `/crm?search=alice&donor=donor-a&gift=${GIFT_A}`,
      { scroll: false },
    );
    fireEvent.click(view.getByRole("button", { name: "Close gift" }));
    expect(route.replace).toHaveBeenLastCalledWith(
      "/crm?search=alice&donor=donor-a",
      { scroll: false },
    );
    expect(view.queryByRole("dialog", { name: "Gift details" })).toBeNull();
    expect(
      view.getByRole("dialog", { name: "Donor details" }).textContent,
    ).toBe("Alice Donor · Lifetime giving: 0");
  });

  it("opens and closes a gift from the address the browser shows before useSearchParams has it", () => {
    route.pathname = "/crm";
    route.search = "donor=donor-a";
    const view = render(<MissionControlCRM />, { wrapper: RouteProvider });

    window.history.replaceState(null, "", "/crm?donor=donor-a&ref=welcome");
    fireEvent.click(view.getByRole("button", { name: "Open donor gift A" }));
    expect(route.push).toHaveBeenLastCalledWith(
      `/crm?donor=donor-a&ref=welcome&gift=${GIFT_A}`,
      { scroll: false },
    );

    window.history.replaceState(
      null,
      "",
      `/crm?donor=donor-a&ref=thanks&gift=${GIFT_A}`,
    );
    fireEvent.click(view.getByRole("button", { name: "Close gift" }));
    expect(route.replace).toHaveBeenLastCalledWith(
      "/crm?donor=donor-a&ref=thanks",
      { scroll: false },
    );
  });

  it.each(surfaces)(
    "clears malformed gift selections and preserves other route context in $name",
    ({ Page, pathname }) => {
      route.pathname = pathname;
      route.search = `donor=donor-a&search=alice&gift=${GIFT_A}`;
      const view = render(<Page />, { wrapper: RouteProvider });

      act(() => navigate("donor=donor-a&search=alice&gift=invalid"));
      expect(view.queryByRole("dialog", { name: "Gift details" })).toBeNull();
      expect(route.replace).toHaveBeenCalledWith(
        `${pathname}?donor=donor-a&search=alice`,
        { scroll: false },
      );
    },
  );

  it("queries only the selected donor on the connected CRM route and stops on clear", async () => {
    route.pathname = "/crm";
    const tableId = CRM_GIFT_HISTORY_TABLE_ID;
    client.setQueryData([...ADMIN_CRM_NAMED_VIEWS_QUERY_KEY, tableId], {
      tableId,
      views: [],
    });
    client.setQueryData([...ADMIN_CRM_TABLE_PREFERENCES_QUERY_KEY, tableId], {
      tableId,
      schemaVersion: 1,
      user: null,
      tenantDefault: null,
    });
    const records = "/api/admin/crm/records";
    const grid = "/api/admin/crm/parties";
    const alice = makeCrmDetail();
    const bob = makeCrmDetail("Bob Detail", "bob.detail@example.test");

    const responses = new Map<string, CrmDonorDetailResponse>([
      [`${records}/donor-a`, alice],
      [
        `${records}/donor-b`,
        { ...bob, donor: { ...bob.donor, id: "donor-b" } },
      ],
    ]);

    const reads: string[] = [];
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      try {
        const method = init?.method ?? "GET";

        if (method === "GET" && path === "/api/auth/session") {
          return Response.json({ user: { id: "crm-staff", email: null } });
        }

        if (
          method === "GET" &&
          path === "/api/admin/crm/table-preferences/views?tableId=crm.records"
        ) {
          return Response.json({
            tableId: "crm.records",
            views: [
              {
                id: "90d39da8-cd85-43cd-97af-751f84d77ab5",
                name: "Active records",
                isSystem: true,
                position: 1,
                systemKey: "active",
                updatedAt: "2026-01-05T10:00:00.000123Z",
                visibility: "private",
                viewType: "table",
                definition: {
                  version: 1,
                  viewType: "table",
                  filters: {
                    and: [
                      {
                        field: "lifecycleStatus",
                        op: "in",
                        value: ["active"],
                      },
                    ],
                  },
                  sort: [{ field: "name", dir: "asc" }],
                  columns: ["name", "lifecycleStatus"],
                },
              },
            ],
            defaultViewId: "90d39da8-cd85-43cd-97af-751f84d77ab5",
            userDefaultViewId: null,
            tenantDefaultViewId: null,
            canManageTenantDefaults: false,
          });
        }

        if (method === "GET" && path === `${grid}/facets?scope=all`) {
          return Response.json({
            kinds: [],
            tags: [],
            orgTypes: [],
            lifecycleStatuses: [],
          });
        }

        if (method === "GET" && path.startsWith(`${grid}?`)) {
          return Response.json({
            rows: [],
            nextCursor: null,
            hasMore: false,
            limit: 50,
          });
        }

        const response = responses.get(path);

        if (method !== "GET" || !response) {
          throw new Error(`Unexpected CRM request: ${method} ${path}`);
        }

        reads.push(path);

        return Response.json(response);
      } catch (error) {
        failures.push(error);
        throw error;
      }
    });

    function observedDonors() {
      return client
        .getQueryCache()
        .findAll({
          queryKey: ADMIN_CRM_RECORD_DETAIL_QUERY_KEY,
        })
        .filter((query) => query.getObserversCount() > 0)
        .map((query) => query.queryKey.at(-1));
    }

    const view = render(
      <NuqsTestingAdapter>
        <MCProvider>
          <MissionControlCRM />
        </MCProvider>
      </NuqsTestingAdapter>,
      { wrapper: Router },
    );

    expect(observedDonors()).toEqual([null]);
    expect(reads).toEqual([]);
    act(() => navigate("donor=donor-a"));
    await expect(view.findByText("Alice Detail")).resolves.toBeTruthy();
    expect(observedDonors()).toEqual(["donor-a"]);
    expect(reads).toEqual([`${records}/donor-a`]);

    act(() => navigate("donor=donor-b"));
    await expect(view.findByText("Bob Detail")).resolves.toBeTruthy();
    expect(view.queryByText("Alice Detail")).toBeNull();
    expect(observedDonors()).toEqual(["donor-b"]);
    expect(reads).toEqual([`${records}/donor-a`, `${records}/donor-b`]);

    act(() => navigate(""));
    await waitFor(() => expect(observedDonors()).toEqual([null]));
    expect(reads).toEqual([`${records}/donor-a`, `${records}/donor-b`]);
  });

  it("does not retain the previous donor when navigation changes the selected donor", () => {
    route.pathname = "/crm";
    route.search = "donor=donor-a";
    const view = render(<MissionControlCRM />, { wrapper: RouteProvider });
    expect(
      view.getByRole("dialog", { name: "Donor details" }).textContent,
    ).toBe("Alice Donor · Lifetime giving: 0");

    act(() => navigate("donor=donor-b"));
    expect(view.queryByRole("dialog", { name: "Donor details" })).toBeNull();

    act(() => navigate("donor=donor-a"));
    expect(
      view.getByRole("dialog", { name: "Donor details" }).textContent,
    ).toBe("Alice Donor · Lifetime giving: 0");

    act(() => navigate("search=alice"));
    expect(view.queryByRole("dialog", { name: "Donor details" })).toBeNull();
  });

  it.each([
    { selection: "row click", detailState: "loading" },
    { selection: "row click", detailState: "failed" },
    { selection: "deep link", detailState: "loading" },
    { selection: "deep link", detailState: "failed" },
  ])(
    "keeps the donor drawer after $selection when filtering hides the selected row and detail is $detailState",
    ({ selection, detailState }) => {
      route.pathname = "/crm";
      route.search = selection === "deep link" ? "donor=donor-a" : "";
      const view = render(<MissionControlCRM />, { wrapper: RouteProvider });

      if (selection === "row click") {
        fireEvent.click(view.getByRole("button", { name: /^Alice Donor/ }));
      }

      expect(
        view.getByRole("dialog", { name: "Donor details" }).textContent,
      ).toBe("Alice Donor · Lifetime giving: 0");

      queries.grid.mockReturnValue({
        ...latestGrid(),
        rows: [],
      });
      queries.detail.mockReturnValue({
        data: undefined,
        isPending: detailState === "loading",
        isError: detailState === "failed",
      });
      view.rerender(<MissionControlCRM />);

      expect(
        view.getByRole("dialog", { name: "Donor details" }).textContent,
      ).toBe("Alice Donor · Lifetime giving: 0");
      expect(route.search).toBe("donor=donor-a");

      act(() => navigate("donor=donor-b"));
      expect(view.queryByRole("dialog", { name: "Donor details" })).toBeNull();
    },
  );

  it("keeps refreshed canonical detail values when the next detail read fails", () => {
    route.pathname = "/crm";
    route.search = "donor=donor-a";
    const view = render(<MissionControlCRM />, { wrapper: RouteProvider });
    queries.grid.mockReturnValue({
      ...latestGrid(),
      rows: [],
    });
    const detail = makeCrmDetail();
    queries.detail.mockReturnValue({
      data: detail,
      dataUpdatedAt: 1000,
      isPending: false,
    });
    view.rerender(<MissionControlCRM />);
    expect(view.getByText("Alice Detail")).toBeTruthy();

    const refreshedDetail = {
      ...detail,
      donor: {
        ...detail.donor,
        name: "Alice Canonical Updated",
        email: "alice.canonical.updated@example.test",
      },
    };

    queries.detail.mockReturnValue({
      data: refreshedDetail,
      dataUpdatedAt: 2000,
      isPending: false,
    });
    view.rerender(<MissionControlCRM />);
    expect(view.getByText("Alice Canonical Updated")).toBeTruthy();

    // A fresh response object with unchanged values must settle without
    // repeatedly updating the snapshot as the converter allocates records.
    queries.detail.mockReturnValue({
      data: { ...refreshedDetail, donor: { ...refreshedDetail.donor } },
      dataUpdatedAt: 2000,
      isPending: false,
    });
    view.rerender(<MissionControlCRM />);

    queries.detail.mockReturnValue({ data: undefined, isError: true });
    view.rerender(<MissionControlCRM />);
    const drawer = within(view.getByRole("dialog", { name: "Donor details" }));
    expect(drawer.getByText("Alice Canonical Updated")).toBeTruthy();
    expect(
      drawer.getByText("alice.canonical.updated@example.test"),
    ).toBeTruthy();
    expect(drawer.queryByText("Alice Detail")).toBeNull();
  });

  it.each([0, 1000])(
    "uses detail refreshed before filtering hides the donor, with initial cache time %s",
    (initialCacheTime) => {
      route.pathname = "/crm";
      route.search = "donor=donor-a";
      queries.detail.mockReturnValue({
        data: initialCacheTime ? makeCrmDetail("Alice Cached") : undefined,
        dataUpdatedAt: initialCacheTime,
        isPending: initialCacheTime === 0,
      });
      const view = render(<MissionControlCRM />, { wrapper: RouteProvider });
      const grid = latestGrid();

      expect(
        Boolean(view.queryByRole("dialog", { name: "Donor details" })),
      ).toBe(Boolean(initialCacheTime));
      expect(Boolean(view.queryByText("Alice Cached"))).toBe(
        Boolean(initialCacheTime),
      );

      const freshDetail = makeCrmDetail(
        "Alice Fresh Detail",
        "alice.fresh@example.test",
      );

      freshDetail.donor.phone = "+1 555 0100";
      freshDetail.support.lifetimeGivingCents = 12_500;
      queries.detail.mockReturnValue({
        data: freshDetail,
        dataUpdatedAt: 2000,
        isSuccess: true,
        isPending: false,
      });
      // A recreated row with unchanged values must not consume the fresh
      // detail response's timestamp before filtering removes the row.
      queries.grid.mockReturnValue({ ...grid, rows: [{ ...donorRow }] });
      view.rerender(<MissionControlCRM />);

      queries.grid.mockReturnValue({ ...grid, rows: [] });
      view.rerender(<MissionControlCRM />);

      const drawer = within(
        view.getByRole("dialog", { name: "Donor details" }),
      );

      expect(drawer.getByText("Alice Fresh Detail")).toBeTruthy();
      expect(drawer.getByText("alice.fresh@example.test")).toBeTruthy();
      expect(drawer.getByText("+1 555 0100")).toBeTruthy();
      expect(drawer.getByText("Lifetime giving: 12500")).toBeTruthy();
      expect(drawer.queryByText("Alice Donor")).toBeNull();
    },
  );
});
