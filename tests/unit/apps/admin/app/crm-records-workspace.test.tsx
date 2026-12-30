// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/crm"}

import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { hasUnsavedWork } from "@asym/database/unsaved-work";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import type { CrmDonorDetailResponse, CrmGridRow } from "@asym/database/types";
import type { ComponentType } from "react";

/**
 * CRM records workspace (/crm): the ReUI grid shows every loaded record and
 * keeps loading pages, money is integer cents, and every control is honest.
 */

import { useMemo, useSyncExternalStore } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  readCrmUrlState,
  writeCrmUrlState,
} from "../../../../../apps/admin/app/(app)/crm/crm-url-state";
import { toast } from "sonner";

const boardViewButtonName = "Show CRM kanban board by status";

const route = {
  search: "",
  listeners: new Set<() => void>(),
  push: vi.fn(),
  replace: vi.fn(),
};

type Grid = ReturnType<
  typeof import("@asym/database/hooks").useAdminCrmRecordsInfiniteGrid
>;

type GridState = ReturnType<typeof gridState>;

type IncompleteGridState = Omit<GridState, "rows"> & {
  hasIncompleteRows: true;
  rows: Pick<CrmGridRow, "id" | "displayName">[];
};

let grid: GridState | IncompleteGridState;
let detailStatus: number | null;
const client = getQueryClient();
const defaults = client.getDefaultOptions();
let pending: ReturnType<typeof Promise.withResolvers<Response>>;
const recordRequests = vi.fn<(url: string) => void>();
const details = vi.fn<(id: string) => void>();

const router = {
  push: route.push,
  replace: route.replace,
  bfcacheId: "crm",
  refresh: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
};

function subscribe(listener: () => void) {
  route.listeners.add(listener);

  return () => {
    route.listeners.delete(listener);
  };
}

function deliverSearchParams(search: string) {
  route.search = search;

  for (const listener of route.listeners) {
    listener();
  }
}

function placeBrowserAtSearchParams() {
  const { pathname } = window.location;
  window.history.pushState(
    null,
    "",
    route.search ? `${pathname}?${route.search}` : pathname,
  );
}

function openAddress(address: string) {
  window.history.pushState(null, "", address);
  deliverSearchParams(window.location.search.slice(1));
}

function followReplaceState() {
  const write = window.history.replaceState.bind(window.history);

  return vi
    .spyOn(window.history, "replaceState")
    .mockImplementation((data, unused, url) => {
      write(data, unused, url);
      deliverSearchParams(window.location.search.slice(1));
    });
}

function Workspace() {
  const search = useSyncExternalStore(subscribe, () => route.search);
  const searchParams = useMemo(() => new URLSearchParams(search), [search]);

  return (
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value="/crm">
        <SearchParamsContext.Provider value={searchParams}>
          <QueryProvider>
            <CrmWorkspace />
          </QueryProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

// WP2b, AL-2675: the donor report is an own-API download that carries the
// document's tenant and assignment, not a link (a page load carries no
// header). Each assertion that read the link's href now clicks the control
// and reads the address it downloads.
const reportRequest = vi.fn<typeof fetch>();

async function expectDonorReportDownload(control: HTMLElement) {
  const create = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  const revoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
  Object.defineProperties(URL, {
    createObjectURL: { configurable: true, value: () => "blob:offline-report" },
    revokeObjectURL: { configurable: true, value: () => {} },
  });
  reportRequest.mockClear();
  const handedOff = vi.fn<(name: string) => void>();

  const onDownload = (event: MouseEvent) => {
    const link = event.target;

    if (link instanceof HTMLAnchorElement && link.download) {
      event.preventDefault();
      handedOff(link.download);
    }
  };

  document.addEventListener("click", onDownload);

  try {
    fireEvent.click(control);
    expect(reportRequest).toHaveBeenCalledExactlyOnceWith(
      "/api/admin/crm/reports/export?slice=donors",
      {
        credentials: "same-origin",
        cache: "no-store",
        headers: new Headers(),
        signal: undefined,
      },
    );
    await waitFor(() =>
      expect(handedOff).toHaveBeenCalledExactlyOnceWith("donors.csv"),
    );
  } finally {
    document.removeEventListener("click", onDownload);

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
}

const saveNote = vi.fn<() => Promise<Response>>();

const transport = vi.fn(async (path: string, init: RequestInit) => {
  if (path === "/api/admin/crm/notes" && init.method === "POST") {
    return await saveNote();
  }

  if ((init.method ?? "GET") !== "GET") {
    throw new Error("Unexpected CRM write");
  }

  if (path === "/api/admin/crm/table-preferences?tableId=crm.giftHistory") {
    return Response.json({
      tableId: "crm.giftHistory",
      schemaVersion: 1,
      user: null,
      tenantDefault: null,
    });
  }

  if (
    path === "/api/admin/crm/table-preferences/views?tableId=crm.giftHistory"
  ) {
    return Response.json({ tableId: "crm.giftHistory", views: [] });
  }

  if (path === "/api/admin/crm/reports/export?slice=donors") {
    return await reportRequest(path, init);
  }

  if (path.startsWith("/api/admin/crm/records?")) {
    recordRequests(path);

    if (grid.isLoading || path.includes("after=")) {
      return await pending.promise;
    }

    if (grid.tableError) {
      return Response.json({ error: grid.tableError.message }, { status: 500 });
    }

    return Response.json({
      rows: grid.rows,
      hasMore: grid.hasMore,
      nextCursor: grid.hasMore ? "next" : null,
    });
  }

  const record = /^\/api\/admin\/crm\/records\/(record-\d+|d-1|gone)$/.exec(
    path,
  )?.[1];

  if (record) {
    details(record);

    return detailStatus === null
      ? await pending.promise
      : Response.json({ error: "Failed" }, { status: detailStatus });
  }

  throw new Error(`Unexpected CRM request: ${path}`);
});

function seed(next: GridState | IncompleteGridState) {
  grid = next;
  const address = new URLSearchParams(route.search);

  if (next.columnFilters.length || next.sorting[0]?.id !== "lastTouchAt") {
    route.search = writeCrmUrlState(address, {
      columnFilters: next.columnFilters,
      sorting: next.sorting,
      view: "table",
    }).toString();
    placeBrowserAtSearchParams();
  }

  const { columnFilters: filters, sorting } = readCrmUrlState(
    new URLSearchParams(route.search),
  );

  const queryKey = [
    "admin",
    "crm",
    "records",
    "infinite",
    { filters, sorting },
  ];

  const query = client
    .getQueryCache()
    .build(client, client.defaultQueryOptions({ queryKey }));

  if (next.isLoading) {
    query.reset();

    return;
  }

  client.setQueryData(queryKey, {
    pages: [
      {
        rows: next.rows,
        hasMore: next.hasMore,
        nextCursor: next.hasMore ? "next" : null,
      },
    ],
    pageParams: [null],
  });

  if (next.tableError) {
    query.setState({
      status: "error",
      error: next.tableError,
      errorUpdatedAt: Date.now(),
      errorUpdateCount: 1,
    });
  }
}

function currentList() {
  return client
    .getQueryCache()
    .findAll({
      queryKey: ["admin", "crm", "records", "infinite"],
      type: "active",
    })
    .map((query) => query.queryKey.at(-1));
}

function addressState() {
  return readCrmUrlState(new URLSearchParams(window.location.search));
}

function makeRow(index: number, overrides: Partial<CrmGridRow> = {}) {
  const number = String(index + 1).padStart(2, "0");

  return {
    id: `record-${number}`,
    recordType: "individual",
    displayName: `Record person ${number}`,
    title: null,
    primaryOrganization: null,
    primaryContactLine: null,
    location: "Austin, TX",
    lifecycleStatus: index % 5 === 0 ? "prospect" : "active",
    lastGiftAt: "2026-10-01T12:00:00.000Z",
    lifetimeGiving: 10_000,
    fundsGivenToSummary: null,
    lastTouchAt: "2026-10-02T12:00:00.000Z",
    nextTaskSummary: null,
    portalAccessLabel: "none",
    linkedAuthUserId: null,
    tags: [],
    assignedMissionaryName: null,
    avatarUrl: null,
    email: `person${number}@example.org`,
    phone: null,
    notesPreview: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-10-02T12:00:00.000Z",
    ...overrides,
  } satisfies CrmGridRow;
}

function recordDetail(id: string): CrmDonorDetailResponse {
  return {
    donor: {
      id,
      name: "Record person 01",
      title: null,
      email: null,
      phone: null,
      organization: null,
      location: null,
      status: "active",
      type: "individual",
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

const SIXTY_ROWS = Array.from({ length: 60 }, (_, index) => makeRow(index));

function ownerRows() {
  return [
    makeRow(1, {
      ownerAssignmentId: "worker-a",
      assignedMissionaryName: "Priya Nair",
    }),
    makeRow(2, { ownerAssignmentId: "worker-b" }),
    makeRow(3, { ownerAssignmentId: null }),
    makeRow(4, {
      ownerAssignmentId: "worker-c",
      assignedMissionaryName: "   ",
    }),
  ];
}

function gridState(
  overrides: Partial<
    Pick<
      Grid,
      | "columnFilters"
      | "sorting"
      | "isLoading"
      | "hasMore"
      | "isFetchingMore"
      | "tableError"
    >
  > & { rows?: CrmGridRow[] } = {},
) {
  return {
    columnFilters: [],
    hasMore: false,
    isFetchingMore: false,
    isLoading: false,
    rows: SIXTY_ROWS,
    sorting: [{ id: "lastTouchAt", desc: true }],
    tableError: null,
    ...overrides,
  };
}

let CrmWorkspace: ComponentType;

const clientHeight = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "clientHeight",
);

function renderWorkspace() {
  placeBrowserAtSearchParams();

  return render(<Workspace />);
}

function viewFrom(timeZone: string) {
  vi.stubEnv("TZ", timeZone);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
}

const zones = [
  {
    timeZone: "America/Los_Angeles",
    changedAt: "2026-10-31T03:00:00.000Z",
    changedOn: "Oct 30, 2026",
  },
  {
    timeZone: "Asia/Bangkok",
    changedAt: "2026-10-31T20:00:00.000Z",
    changedOn: "Nov 1, 2026",
  },
];

function requiredParent(element: HTMLElement) {
  const parent = element.parentElement;
  assert.isNotNull(parent);

  return parent;
}

function recordButtons() {
  return screen.getAllByRole("button", { name: /^Record person \d+/ });
}

describe("CRM records workspace", () => {
  beforeAll(async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
    CrmWorkspace = (
      await import("../../../../../apps/admin/app/(app)/crm/page-client")
    ).default;
  }, 120_000);

  beforeEach(() => {
    reportRequest.mockImplementation(
      async () =>
        new Response("name\nAlice", {
          headers: {
            "content-disposition": 'attachment; filename="donors.csv"',
          },
        }),
    );
    pending = Promise.withResolvers<Response>();
    client.clear();
    client.setQueryData(["admin-crm-tag-options"], []);
    client.setDefaultOptions({
      queries: {
        ...client.getDefaultOptions().queries,
        retry: false,
        retryOnMount: false,
        retryDelay: 0,
      },
    });
    vi.stubGlobal("fetch", transport);
    route.search = "";
    route.push.mockImplementation(openAddress);
    route.replace.mockImplementation(openAddress);
    seed(gridState());
    detailStatus = null;
    // A desktop viewport: wide enough for the full default column set.
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("min-width: 1280px"),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };

    if (
      Element.prototype.scrollIntoView === undefined ||
      Element.prototype.scrollIntoView === null
    ) {
      Object.defineProperty(Element.prototype, "scrollIntoView", {
        configurable: true,
        enumerable: true,
        writable: true,
        value: () => {},
      });
    }

    // jsdom has no layout: give the virtualized grid body a tall viewport so
    // every loaded row is inside the rendered window.
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get: () => 6000,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    client.clear();
    client.setDefaultOptions(defaults);
    pending.resolve(Response.json({}));
    toast.dismiss();
    window.history.replaceState(null, "", "/crm");

    for (const result of transport.mock.settledResults) {
      if (result.type === "rejected") {
        throw result.value;
      }
    }

    route.listeners.clear();
  });

  afterAll(() => {
    if (clientHeight) {
      Object.defineProperty(
        HTMLElement.prototype,
        "clientHeight",
        clientHeight,
      );
    }
  });

  it("reports an incomplete CRM record and leaves missing contact and money fields blank", async () => {
    seed({
      ...gridState(),
      rows: [{ id: "r1", displayName: "Ada" }],
      hasIncompleteRows: true,
    });
    renderWorkspace();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't load CRM records");
    expect(screen.queryByText("$0.00")).toBeNull();
  });

  it("replaces desktop table placeholders with records when the first page arrives", async () => {
    seed(gridState({ rows: [], isLoading: true }));
    renderWorkspace();
    const region = await screen.findByRole("region", { name: "CRM records" });
    const cells = region.querySelectorAll("tbody td");
    expect(cells.length).toBeGreaterThan(0);
    expect(
      region.querySelectorAll("tbody td:has([data-slot='skeleton'])"),
    ).toHaveLength(cells.length);

    pending.resolve(
      Response.json({ rows: [makeRow(0)], hasMore: false, nextCursor: null }),
    );
    await within(region).findByRole("button", { name: "Record person 01" });
    expect(region.querySelector("tbody [data-slot='skeleton']")).toBeNull();
  });

  it("renders every loaded record instead of a ten-row page", async () => {
    renderWorkspace();
    await waitFor(() => expect(recordButtons()).toHaveLength(60));
    expect(screen.getByRole("region", { name: "CRM records" })).toBeTruthy();
  });

  it("describes the searchable fields even for prospects without gifts", async () => {
    const prospect = makeRow(0, {
      lifecycleStatus: "prospect",
      lifetimeGiving: 0,
      lastGiftAt: null,
    });

    seed(gridState({ rows: [prospect] }));
    renderWorkspace();

    await screen.findByText("Prospect");
    const heading = screen.getByRole("heading", { level: 1, name: "CRM" });
    expect(requiredParent(heading).textContent).toContain(
      "Search records by name, email, phone or organization.",
    );
  });

  it("says how many records are listed in the toolbar, not only at the end", async () => {
    renderWorkspace();
    const region = await screen.findByRole("region", { name: "CRM records" });

    const toolbar = region.querySelector(
      "[data-slot='data-grid-panel-toolbar']",
    );

    assert.isNotNull(toolbar);

    await waitFor(() => expect(toolbar.textContent).toContain("60 records"));
  });

  it("says that more records match while more remain to load (FR-76)", async () => {
    seed(gridState({ hasMore: true }));
    renderWorkspace();
    const region = await screen.findByRole("region", { name: "CRM records" });

    const toolbar = region.querySelector(
      "[data-slot='data-grid-panel-toolbar']",
    );

    assert.isNotNull(toolbar);

    await waitFor(() => expect(toolbar.textContent).toContain("60+ records"));
  });

  it("says the count once when every record is loaded", async () => {
    seed(
      gridState({
        columnFilters: [{ id: "displayName", value: "Record person 01" }],
        rows: [makeRow(0)],
      }),
    );
    renderWorkspace();
    const region = await screen.findByRole("region", { name: "CRM records" });

    const toolbar = region.querySelector(
      "[data-slot='data-grid-panel-toolbar']",
    );

    assert.isNotNull(toolbar);

    await waitFor(() => expect(toolbar.textContent).toContain("1 record"));
    // The toolbar holds the count; the list end does not repeat it.
    expect(region.textContent).not.toMatch(/records? loaded/);
  });

  it("names Reset in visible text so it is not mistaken for clearing search", async () => {
    const state = gridState({
      columnFilters: [{ id: "displayName", value: "Record" }],
    });

    seed(state);
    renderWorkspace();
    const reset = await screen.findByRole("button", { name: "Reset" });
    // The search box has its own clear ×; Reset says what it does.
    expect(reset.textContent?.trim()).toBe("Reset");
    fireEvent.click(reset);
    expect(addressState().columnFilters).toEqual([]);
  });

  it("keeps the desktop Tags slot while search is active and tags are pending", async () => {
    const columnFilters = [{ id: "displayName", value: "Record" }];
    seed(gridState({ rows: [], isLoading: true, columnFilters }));
    const view = renderWorkspace();
    const reset = await screen.findByRole("button", { name: "Reset" });
    const filters = within(requiredParent(reset));
    const tags = filters.getByText("Tags");
    expect(filters.queryByRole("button", { name: "Tags" })).toBeNull();

    seed(
      gridState({ rows: [makeRow(0, { tags: ["Volunteer"] })], columnFilters }),
    );
    view.rerender(<Workspace />);

    await expect(filters.findByRole("button", { name: "Tags" })).resolves.toBe(
      tags,
    );
    expect(filters.getByRole("button", { name: "Reset" })).toBe(reset);
  });

  it("loads the next page when the end of the loaded records is reached", async () => {
    const state = gridState({ hasMore: true });
    seed(state);
    renderWorkspace();
    await waitFor(() =>
      expect(recordRequests).toHaveBeenCalledWith(
        expect.stringContaining("after=next"),
      ),
    );
  });

  it.each(["table", "board"])(
    "retries the failed cursor on the %s and appends its records",
    async (view) => {
      route.search = `view=${view}`;
      seed(gridState({ rows: [makeRow(0)], hasMore: true }));
      renderWorkspace();

      if (view === "board") {
        fireEvent.click(
          await screen.findByRole("button", { name: "Load more" }),
        );
      }

      await waitFor(() =>
        expect(recordRequests).toHaveBeenCalledWith(
          expect.stringContaining("after=next"),
        ),
      );
      pending.resolve(Response.json({ error: "Unavailable" }, { status: 503 }));
      const alert = await screen.findByRole("alert");
      expect(screen.getByText("Record person 01")).toBeTruthy();

      pending = Promise.withResolvers<Response>();
      fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
      await waitFor(() => expect(recordRequests).toHaveBeenCalledTimes(2));
      expect(recordRequests).toHaveBeenLastCalledWith(
        expect.stringContaining("after=next"),
      );
      pending.resolve(
        Response.json({ rows: [makeRow(1)], hasMore: false, nextCursor: null }),
      );
      await expect(screen.findByText("Record person 02")).resolves.toBeTruthy();
      expect(screen.getByText("Record person 01")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("formats lifetime giving from integer cents", async () => {
    seed(
      gridState({
        rows: [
          makeRow(0, {
            displayName: "Record person Theodore",
            lifetimeGiving: 241_000,
          }),
        ],
      }),
    );
    renderWorkspace();
    await expect(screen.findByText("$2,410.00")).resolves.toBeTruthy();
    expect(screen.queryByText("$241,000.00")).toBeNull();
  });

  it("distinguishes an unnamed assignment from no visible owner in the table", async () => {
    seed(gridState({ rows: ownerRows() }));
    renderWorkspace();
    const table = await screen.findByRole("table");
    const header = within(table).getByText("Owner").closest("th");
    assert.isNotNull(header);

    const cells = (await waitFor(() => recordButtons())).map((button) => {
      const cell = button.closest("tr")?.cells[header.cellIndex];
      assert.isDefined(cell);

      return cell;
    });

    expect(cells).toHaveLength(4);
    const cell1 = cells[0];
    assert.isDefined(cell1);
    expect(within(cell1).getByText("Priya Nair")).toBeTruthy();
    const cell2 = cells[2];
    assert.isDefined(cell2);
    expect(cell2.textContent).toBe("No owner shown");

    for (const cell of [cells[1], cells[3]]) {
      assert.isDefined(cell);
      expect(
        within(cell).getByText("Assigned (name unavailable)"),
      ).toBeTruthy();
    }

    expect(table.innerHTML).not.toContain("worker-");
  });

  it("says a missing record type is not known, in the table and on the board (AL-3544)", async () => {
    seed(
      gridState({
        rows: [
          makeRow(0, { recordType: "church" }),
          makeRow(1, { recordType: null }),
          makeRow(2, { recordType: " " }),
        ],
      }),
    );
    renderWorkspace();
    const table = await screen.findByRole("table");
    const header = within(table).getByText("Type").closest("th");
    assert.isNotNull(header);

    const cells = (await waitFor(() => recordButtons())).map(
      (button) => button.closest("tr")?.cells[header.cellIndex]?.textContent,
    );

    expect(cells).toEqual(["Church", "Not known", "Not known"]);

    fireEvent.click(
      await screen.findByRole("button", { name: boardViewButtonName }),
    );
    const board = await screen.findByRole("region", { name: "CRM board" });
    expect(within(board).getByText("Church")).toBeTruthy();
    expect(within(board).getAllByText("Type not known")).toHaveLength(2);
  });

  it("opens a record from its row primary through the donor URL contract", async () => {
    renderWorkspace();
    const [first] = await waitFor(() => recordButtons());
    assert.isDefined(first);
    fireEvent.click(first);
    expect(route.replace).toHaveBeenLastCalledWith("/crm?donor=record-01", {
      scroll: false,
    });
    expect(
      screen.getByRole("dialog", { name: /^Record person / }).textContent,
    ).toContain("Record person 01");
  });

  it("keeps each row's button through an address change and opens with the latest address", async () => {
    renderWorkspace();
    const [first] = await waitFor(() => recordButtons());
    assert.isDefined(first);
    fireEvent.click(first);

    act(() => openAddress("/crm?donor=record-01&q=hale"));

    const [afterOpen, second] = screen.getAllByRole("button", {
      name: /^Record person \d+/,
      hidden: true,
    });

    expect(afterOpen).toBe(first);
    assert.isDefined(second);
    fireEvent.click(second);
    expect(route.replace).toHaveBeenLastCalledWith(
      "/crm?donor=record-02&q=hale",
      { scroll: false },
    );
  });

  it("offers no dead record controls and exports the donor report", async () => {
    renderWorkspace();
    await waitFor(() => expect(recordButtons().length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: /new record/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /archive/i })).toBeNull();

    // The report ignores the grid search and filters, so its label names the
    // report rather than reading as "export this view".
    const exportLink = screen.getByRole("button", {
      name: "Export donor report",
    });

    expect(exportLink.textContent).toBe("Export donor report");
    await expectDonorReportDownload(exportLink);
  });

  it("does not repeat an organization's name as its own subline", async () => {
    seed(
      gridState({
        rows: [
          makeRow(0, {
            displayName: "Record person 01 Bank",
            primaryOrganization: "Record person 01 Bank",
            recordType: "Organization",
          }),
        ],
      }),
    );
    renderWorkspace();
    // The row primary's name is the record name alone, with no repeated
    // organization subline.
    await expect(
      screen.findByRole("button", { name: "Record person 01 Bank" }),
    ).resolves.toBeTruthy();
  });

  it("replaces the generic load failure with a cause-neutral next step", async () => {
    seed(
      gridState({
        rows: [],
        tableError: new Error("Failed to load CRM records (500)"),
      }),
    );
    renderWorkspace();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't load CRM records");
    // A 500 or a failed query is not a connection problem; never guess one.
    expect(alert.textContent).toContain(
      "Something went wrong while loading. Retry, or try again in a few minutes.",
    );
    expect(alert.textContent).not.toMatch(/connection/i);
    expect(alert.textContent).not.toContain("Failed to load CRM records");
  });

  function describedText(element: HTMLElement) {
    return (element.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.querySelector(`[id="${id}"]`)?.textContent ?? "")
      .join(" ");
  }

  it("disables the donor report while records cannot load, and says why", async () => {
    seed(
      gridState({
        rows: [],
        tableError: new Error("Failed to load CRM records (500)"),
      }),
    );
    renderWorkspace();
    await screen.findByRole("alert");
    expect(screen.queryByRole("link", { name: /export/i })).toBeNull();
    const report = screen.getByRole("button", { name: "Export donor report" });
    expect(report.getAttribute("aria-disabled")).toBe("true");
    expect(describedText(report)).toContain(
      "Unavailable while CRM records can't load.",
    );
  });

  it("keeps the donor report when the CRM list is empty", async () => {
    // The report is built on the server from donations, including ones with
    // no donor record, so an empty CRM list does not mean an empty report.
    seed(gridState({ rows: [] }));
    renderWorkspace();
    await screen.findByText("No CRM records");
    expect(
      screen.getByRole("button", { name: "Export donor report" }),
    ).toBeTruthy();
  });

  it("keeps the donor report when a later page fails but records are loaded", async () => {
    seed(
      gridState({
        rows: [makeRow(0)],
        tableError: new Error("Failed to load CRM records (500)"),
      }),
    );
    renderWorkspace();
    expect(
      screen.getByRole("button", { name: "Export donor report" }),
    ).toBeTruthy();
  });

  it("keeps loaded records beside a failed refresh, with a working Retry", async () => {
    seed(
      gridState({
        rows: [makeRow(0)],
        tableError: Object.assign(
          new Error("Failed to load CRM records (503)"),
          { status: 503 },
        ),
      }),
    );
    renderWorkspace();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't refresh CRM records");
    expect(alert.textContent).toContain(
      "Showing the CRM records loaded before.",
    );
    expect(recordButtons()).toHaveLength(1);
    grid = gridState({ rows: [makeRow(1)] });
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await expect(screen.findByText("Record person 02")).resolves.toBeTruthy();
    expect(screen.queryByText("Record person 01")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(recordRequests).toHaveBeenCalledOnce();
    expect(recordRequests).not.toHaveBeenCalledWith(
      expect.stringContaining("after="),
    );
  });

  it.each(["table", "board"])(
    "withdraws loaded records without Retry on the %s when CRM access ends",
    async (view) => {
      route.search = `view=${view}`;
      seed(
        gridState({
          rows: [makeRow(0)],
          tableError: Object.assign(new Error("Cannot read records"), {
            status: 403,
          }),
        }),
      );
      renderWorkspace();
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("Access required");
      expect(within(alert).queryByRole("button", { name: "Retry" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: /^Record person/ }),
      ).toBeNull();
      expect(screen.queryByText("Couldn't refresh CRM records")).toBeNull();
    },
  );

  it("withdraws an open donor immediately when a retained list is refused", async () => {
    seed(
      gridState({
        rows: [makeRow(0)],
        tableError: Object.assign(new Error("Temporary failure"), {
          status: 503,
        }),
      }),
    );
    renderWorkspace();
    fireEvent.click(
      await screen.findByRole("button", { name: /^Record person 01/ }),
    );

    const drawer = await screen.findByRole("dialog", {
      name: /^Record person/,
    });

    act(() =>
      seed(
        gridState({
          rows: [],
          tableError: Object.assign(new Error("Forbidden"), { status: 403 }),
        }),
      ),
    );
    await screen.findByText("Access required");
    expect(drawer.isConnected).toBe(false);
    expect(screen.queryByText("Record person 01")).toBeNull();

    act(() =>
      seed(
        gridState({
          rows: [],
          tableError: Object.assign(new Error("Server busy"), { status: 503 }),
        }),
      ),
    );
    await screen.findByText("Server busy");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([401, 403, 404, 410])(
    "withdraws a selected donor when the detail read returns %i",
    async (status) => {
      route.search = "donor=record-01";
      seed(gridState({ rows: [makeRow(0)] }));
      renderWorkspace();

      const drawer = await screen.findByRole("dialog", {
        name: /^Record person/,
      });

      await act(async () => {
        pending.resolve(
          Response.json({ error: "Cannot read record" }, { status }),
        );
      });
      await waitFor(() => expect(drawer.isConnected).toBe(false));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("Couldn't open that record");
      expect(within(alert).queryByRole("button", { name: "Retry" })).toBeNull();

      detailStatus = 503;
      await act(async () => {
        await client.refetchQueries({
          queryKey: ["admin", "crm", "records", "detail", "record-01"],
        });
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.getByText("Couldn't open that record")).toBeTruthy();
    },
  );

  describe("a note being typed when the record is refused (AL-2671, FR-197)", () => {
    const NOTE = "Rang her on Tuesday; she asked for";
    const KEPT = "Your unsaved text";
    const detailKey = ["admin", "crm", "records", "detail", "record-01"];

    async function openAndType(note = NOTE) {
      route.search = "donor=record-01";
      seed(gridState({ rows: [makeRow(0), makeRow(1)] }));
      renderWorkspace();

      const drawer = await screen.findByRole("dialog", {
        name: /^Record person/,
      });

      fireEvent.change(within(drawer).getByLabelText("Add a note"), {
        target: { value: note },
      });

      return drawer;
    }

    async function refuseTheRecord(drawer: HTMLElement, status = 403) {
      await act(async () => {
        pending.resolve(
          Response.json({ error: "Cannot read record" }, { status }),
        );
      });
      await waitFor(() => expect(drawer.isConnected).toBe(false));
    }

    const press = (name: string) =>
      fireEvent.click(screen.getByRole("button", { name }));

    it.each([401, 403, 404, 410])(
      "keeps the note, and nothing of the record, when the detail read returns %i",
      async (status) => {
        await refuseTheRecord(await openAndType(), status);

        const kept = screen.getByLabelText<HTMLTextAreaElement>(KEPT);
        expect(kept.value).toBe(NOTE);
        expect(kept.readOnly).toBe(true);
        expect(kept.closest('[role="alert"]')?.textContent).not.toContain(
          "Record person",
        );
        expect(hasUnsavedWork()).toBe(true);

        press("Dismiss");
        await waitFor(() =>
          expect(screen.queryByText("Couldn't open that record")).toBeNull(),
        );
        expect(screen.getByLabelText<HTMLTextAreaElement>(KEPT).value).toBe(
          NOTE,
        );

        press("Dismiss my text");
        expect(screen.queryByLabelText(KEPT)).toBeNull();
        expect(hasUnsavedWork()).toBe(false);
      },
    );

    it("keeps the note when the whole list is refused", async () => {
      const drawer = await openAndType();

      act(() =>
        seed(
          gridState({
            rows: [],
            tableError: Object.assign(new Error("Forbidden"), { status: 403 }),
          }),
        ),
      );
      await screen.findByText("Access required");

      expect(drawer.isConnected).toBe(false);
      expect(screen.queryByText(/Record person/)).toBeNull();
      expect(screen.getByLabelText<HTMLTextAreaElement>(KEPT).value).toBe(NOTE);
    });

    it("puts the note back in the drawer when the record can be read again", async () => {
      await refuseTheRecord(await openAndType());

      act(() => {
        client.setQueryData(detailKey, recordDetail("record-01"));
      });

      const drawer = await screen.findByRole("dialog", {
        name: /^Record person/,
      });

      const field =
        within(drawer).getByLabelText<HTMLTextAreaElement>("Add a note");

      expect(field.value).toBe(NOTE);
      expect(screen.queryByLabelText(KEPT)).toBeNull();
      expect(hasUnsavedWork()).toBe(true);

      fireEvent.change(field, { target: { value: "" } });
      expect(hasUnsavedWork()).toBe(false);
      fireEvent.click(
        within(drawer).getByRole("button", {
          name: "Close CRM record details",
        }),
      );
      await act(async () => {
        fireEvent.transitionEnd(drawer);
      });
      await waitFor(() => expect(drawer.isConnected).toBe(false));
      expect(screen.queryByLabelText(KEPT)).toBeNull();
    });

    it("drops the kept note once a save that was still running succeeds", async () => {
      const saved = Promise.withResolvers<Response>();
      const drawer = await openAndType();
      saveNote.mockReturnValueOnce(saved.promise);
      fireEvent.click(
        within(drawer).getByRole("button", { name: "Save note" }),
      );
      await waitFor(() => expect(saveNote).toHaveBeenCalledOnce());
      await refuseTheRecord(drawer);
      expect(screen.getByLabelText<HTMLTextAreaElement>(KEPT).value).toBe(NOTE);

      await act(async () => {
        saved.resolve(
          Response.json({ note: { id: "note-1" } }, { status: 201 }),
        );
      });

      await waitFor(() => expect(screen.queryByLabelText(KEPT)).toBeNull());
    });

    it("opens another record's drawer without the words typed for the first", async () => {
      await openAndType();

      act(() => deliverSearchParams("donor=record-02"));

      const drawer = await screen.findByRole("dialog", {
        name: "Record person 02",
      });

      expect(
        within(drawer).getByLabelText<HTMLTextAreaElement>("Add a note").value,
      ).toBe("");
      expect(screen.queryByLabelText(KEPT)).toBeNull();
    });

    it("shows no note when only spaces were typed", async () => {
      await refuseTheRecord(await openAndType("   "));

      expect(screen.getByText("Couldn't open that record")).toBeTruthy();
      expect(screen.queryByLabelText(KEPT)).toBeNull();
    });

    it("drops the note, as before, when the person closes the record", async () => {
      const drawer = await openAndType();

      fireEvent.click(
        within(drawer).getByRole("button", {
          name: "Close CRM record details",
        }),
      );
      await act(async () => {
        fireEvent.transitionEnd(drawer);
      });
      await waitFor(() => expect(drawer.isConnected).toBe(false));
      expect(screen.queryByLabelText(KEPT)).toBeNull();
    });
  });

  it("keeps the donor report when only a search or filter is empty", async () => {
    // The report ignores search and filters, so it still has rows to export.
    seed(
      gridState({
        rows: [],
        columnFilters: [{ id: "displayName", value: "nobody" }],
      }),
    );
    renderWorkspace();

    const report = await screen.findByRole("button", {
      name: "Export donor report",
    });

    expect(report).toBeTruthy();
    await expectDonorReportDownload(report);
  });

  it("names a dropped connection only when the browser reports one", async () => {
    seed(gridState({ rows: [], tableError: new TypeError("Failed to fetch") }));
    renderWorkspace();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Check your connection, then retry.");
    expect(alert.textContent).not.toContain("Failed to fetch");
  });

  it("keeps a row menu press from reaching the row's own click handler", async () => {
    const { CrmRecordActions } =
      await import("../../../../../apps/admin/app/(app)/crm/columns");

    const rowClick = vi.fn<() => void>();
    const openRecord = vi.fn<() => void>();
    render(
      // The grid row opens the record on click (ReUI onRowClick).
      <div
        role="row"
        onClick={rowClick}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            rowClick();
          }
        }}
      >
        <CrmRecordActions record={makeRow(0)} onViewRecord={openRecord} />
      </div>,
    );

    const trigger = screen.getByRole("button", {
      name: "CRM actions for Record person 01",
    });

    fireEvent.pointerDown(trigger, { pointerType: "mouse", button: 0 });
    fireEvent.mouseDown(trigger, { button: 0 });
    fireEvent.mouseUp(trigger, { button: 0 });
    fireEvent.click(trigger, { detail: 1, button: 0 });
    // Enter on a focused button dispatches a click with detail 0.
    fireEvent.click(trigger, { detail: 0 });
    expect(rowClick).not.toHaveBeenCalled();
    expect(openRecord).not.toHaveBeenCalled();
  });

  it("opens the row menu without opening the record behind it", async () => {
    renderWorkspace();
    await waitFor(() => expect(recordButtons().length).toBeGreaterThan(0));

    const trigger = within(screen.getByRole("table")).getByRole("button", {
      name: "CRM actions for Record person 01",
    });

    // A mouse press as a browser dispatches it (the menu opens on mousedown,
    // then the click bubbles to the row), then a keyboard Enter's click.
    const mousePress = () => {
      fireEvent.pointerDown(trigger, { pointerType: "mouse", button: 0 });
      fireEvent.mouseDown(trigger, { button: 0 });
      fireEvent.pointerUp(trigger, { pointerType: "mouse", button: 0 });
      fireEvent.mouseUp(trigger, { button: 0 });
      fireEvent.click(trigger, { detail: 1, button: 0 });
    };

    const keyboardPress = () => {
      fireEvent.keyDown(trigger, { key: "Enter" });
      fireEvent.click(trigger, { detail: 0 });
      fireEvent.keyUp(trigger, { key: "Enter" });
    };

    for (const press of [mousePress, keyboardPress]) {
      press();
      const menu = await screen.findByRole("menu");
      const group = within(menu).getByRole("group", { name: "Actions" });
      expect(
        within(group).getByRole("menuitem", { name: "Copy email" }),
      ).toBeTruthy();
      expect(
        within(group).getByRole("menuitem", { name: "Open details" }),
      ).toBeTruthy();
      expect(route.replace).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("dialog", { name: /^Record person / }),
      ).toBeNull();
      fireEvent.keyDown(menu, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    }
  });

  it.each(zones)(
    "lists the day of the last gift and the viewer's own day of the last change in $timeZone (FR-173)",
    async ({ timeZone, changedAt, changedOn }) => {
      viewFrom(timeZone);
      seed(
        gridState({
          rows: [
            makeRow(0, {
              lastGiftAt: "2026-10-01T00:00:00.000Z",
              lastTouchAt: changedAt,
            }),
            makeRow(1, {
              lastGiftAt: "2026-09-30T17:00:00-07:00",
              lastTouchAt: changedAt,
            }),
          ],
        }),
      );
      renderWorkspace();
      await screen.findByRole("button", { name: "Record person 01" });

      for (const button of recordButtons()) {
        const line = button.closest("tr");
        assert.isNotNull(line);
        expect(line.textContent).toContain("Oct 1, 2026");
        expect(line.textContent).toContain(changedOn);
        expect(line.textContent).not.toContain("Sep 30, 2026");
      }
    },
  );

  describe("below the md breakpoint", () => {
    const innerWidth = window.innerWidth;
    beforeEach(() => {
      window.innerWidth = 390;
    });
    afterEach(() => {
      window.innerWidth = innerWidth;
    });

    it("labels an unnamed owner on phone cards and omits an empty owner", async () => {
      seed(gridState({ rows: ownerRows() }));
      renderWorkspace();
      const list = await screen.findByRole("list", { name: "CRM records" });
      const cards = within(list).getAllByRole("listitem");
      const card1 = cards[0];
      assert.isDefined(card1);
      expect(card1.textContent).toContain("Owner: Priya Nair");
      const card2 = cards[1];
      assert.isDefined(card2);
      expect(card2.textContent).toContain("Owner: Assigned (name unavailable)");
      const card3 = cards[2];
      assert.isDefined(card3);
      expect(card3.textContent).not.toContain("Owner:");
      expect(list.innerHTML).not.toContain("worker-");
    });

    it("gives a long record name its own line, apart from the status badge", async () => {
      seed(
        gridState({
          rows: [
            makeRow(0, {
              displayName: "St. Andrew's Presbyterian Church of the Lakes",
              recordType: "Church",
              lifecycleStatus: "active",
            }),
          ],
        }),
      );
      renderWorkspace();
      const list = await screen.findByRole("list", { name: "CRM records" });
      const [card] = within(list).getAllByRole("listitem");
      assert.isDefined(card);

      const primary = within(card).getByRole("button", {
        name: "St. Andrew's Presbyterian Church of the Lakes",
      });

      // The name's line holds the name alone; the badge sits on the next line.
      expect(requiredParent(primary).textContent).toBe(
        "St. Andrew's Presbyterian Church of the Lakes",
      );
      expect(within(card).getByText("Active")).toBeTruthy();
    });

    it("says on a phone card that the record type is not known (AL-3544)", async () => {
      seed(gridState({ rows: [makeRow(0, { recordType: null })] }));
      renderWorkspace();
      const list = await screen.findByRole("list", { name: "CRM records" });
      expect(within(list).getByText("Type not known")).toBeTruthy();
    });

    it("orders the card's line as the table does: type, owner, then the title", async () => {
      seed(
        gridState({
          rows: [
            makeRow(0, {
              displayName: "Theodore Lindqvist",
              primaryOrganization: null,
              title: "High school chemistry teacher and robotics club advisor",
              recordType: "Individual",
              assignedMissionaryName: "Priya Nair",
            }),
          ],
        }),
      );
      renderWorkspace();
      const list = await screen.findByRole("list", { name: "CRM records" });
      const [card] = within(list).getAllByRole("listitem");
      assert.isDefined(card);

      const title = within(card).getByTitle(
        "High school chemistry teacher and robotics club advisor",
      );

      const line = requiredParent(title);
      // The table's order, but on a phone the title takes its own line
      // (up to two) so neither it nor the owner is cut to a few letters.
      expect(line.textContent).toMatch(
        /^Individual.*Owner: Priya Nair.*High school chemistry/,
      );
      expect(line.lastElementChild).toBe(title);
      const owner = within(line).getByText("Priya Nair", { exact: false });
      expect(
        owner.closest("span[data-slot='crm-subline-meta']"),
      ).not.toBeNull();
      expect(title.className).toMatch(/(^|\s)line-clamp-2(\s|$)/);
      expect(title.className).not.toMatch(/(^|\s)truncate(\s|$)/);
      // The date has its own line, apart from the owner.
      expect(line.textContent).not.toContain("Updated");
      expect(card.textContent).toContain("Updated Oct 2, 2026");
    });

    it("offers server sorting on phones, where the table headers are gone", async () => {
      const state = gridState();
      seed(state);
      renderWorkspace();

      const sort = await screen.findByRole("combobox", {
        name: "Sort records",
      });

      expect(sort.textContent).toContain("Updated: newest");
      fireEvent.click(sort);
      fireEvent.pointerDown(screen.getByRole("option", { name: "Name: A–Z" }), {
        pointerType: "mouse",
      });
      fireEvent.click(screen.getByRole("option", { name: "Name: A–Z" }));
      await waitFor(() =>
        expect(addressState().sorting).toEqual([
          { id: "displayName", desc: false },
        ]),
      );
    });

    it("keeps the phone sort and count together as tags and Reset become available", async () => {
      seed(gridState({ rows: [], isLoading: true }));
      const view = renderWorkspace();

      const sort = await screen.findByRole("combobox", {
        name: "Sort records",
      });

      expect(screen.queryByRole("button", { name: "Tags" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();

      seed(
        gridState({
          rows: [makeRow(0, { tags: ["Volunteer"] })],
          columnFilters: [{ id: "displayName", value: "Volunteer" }],
        }),
      );
      view.rerender(<Workspace />);

      const count = await screen.findByText("1 record");
      const tags = screen.getByRole("button", { name: "Tags" });
      const reset = screen.getByRole("button", { name: "Reset" });
      expect(screen.getByRole("combobox", { name: "Sort records" })).toBe(sort);
      expect(sort.parentElement?.contains(count)).toBe(true);
      expect(sort.parentElement?.contains(tags)).toBe(false);
      expect(sort.parentElement?.contains(reset)).toBe(false);
    });

    it("shows the active sort's date and the owner on each card", async () => {
      const row = makeRow(0, {
        assignedMissionaryName: "Priya Nair",
        lastGiftAt: "2026-10-25T12:00:00.000Z",
        lastTouchAt: "2026-10-31T12:00:00.000Z",
      });

      seed(gridState({ rows: [row] }));
      const view = renderWorkspace();

      let card = within(
        await screen.findByRole("list", { name: "CRM records" }),
      ).getAllByRole("listitem")[0];

      assert.isDefined(card);

      // Default order is last updated, newest first: the card says when.
      expect(card.textContent).toContain("Updated Oct 31, 2026");
      expect(card.textContent).toContain("Owner: Priya Nair");

      seed(
        gridState({
          rows: [row],
          sorting: [{ id: "lastGiftAt", desc: true }],
        }),
      );
      view.rerender(<Workspace />);
      card = within(
        screen.getByRole("list", { name: "CRM records" }),
      ).getAllByRole("listitem")[0];
      assert.isDefined(card);
      expect(card.textContent).toContain("Last gift Oct 25, 2026");
      expect(card.textContent).not.toContain("Updated");
    });

    it.each(zones)(
      "gives a card the day of the last gift, and the viewer's own day of the last change, in $timeZone (FR-173)",
      async ({ timeZone, changedAt, changedOn }) => {
        viewFrom(timeZone);

        const rows = [
          makeRow(0, {
            lastGiftAt: "2026-10-01T00:00:00.000Z",
            lastTouchAt: changedAt,
          }),
        ];

        seed(gridState({ rows }));
        const view = renderWorkspace();
        const list = await screen.findByRole("list", { name: "CRM records" });
        expect(list.textContent).toContain(`Updated ${changedOn}`);

        seed(gridState({ rows, sorting: [{ id: "lastGiftAt", desc: true }] }));
        view.rerender(<Workspace />);
        expect(
          screen.getByRole("list", { name: "CRM records" }).textContent,
        ).toContain("Last gift Oct 1, 2026");
      },
    );

    it("says a record has no gift yet when sorted by last gift", async () => {
      seed(
        gridState({
          rows: [makeRow(0, { lastGiftAt: null })],
          sorting: [{ id: "lastGiftAt", desc: true }],
        }),
      );
      renderWorkspace();

      const card = within(
        await screen.findByRole("list", { name: "CRM records" }),
      ).getAllByRole("listitem")[0];

      assert.isDefined(card);

      expect(card.textContent).toContain("No gift yet");
      expect(card.textContent).not.toContain("Owner:");
    });

    it("keeps refresh and the donor report on phones as named icon buttons", async () => {
      const state = gridState();
      seed(state);
      renderWorkspace();
      const refresh = await screen.findByRole("button", { name: "Refresh" });
      fireEvent.click(refresh);
      expect(recordRequests).toHaveBeenCalledOnce();

      const report = screen.getByRole("button", {
        name: "Export donor report",
      });

      expect(report).toBeTruthy();
      await expectDonorReportDownload(report);
    });

    it("says how many records are listed on phones too", async () => {
      renderWorkspace();

      const region = await screen.findByRole("region", {
        name: "CRM records",
      });

      const toolbar = region.querySelector(
        "[data-slot='data-grid-panel-toolbar']",
      );

      assert.isNotNull(toolbar);

      await waitFor(() => expect(toolbar.textContent).toContain("60 records"));
    });

    it("keeps each card's row actions reachable", async () => {
      renderWorkspace();
      const list = await screen.findByRole("list", { name: "CRM records" });
      const [firstCard] = within(list).getAllByRole("listitem");
      assert.isDefined(firstCard);
      expect(
        within(firstCard).getByRole("button", { name: /^Record person 01/ }),
      ).toBeTruthy();
      expect(
        within(firstCard).getByRole("button", {
          name: "CRM actions for Record person 01",
        }),
      ).toBeTruthy();
    });
  });

  describe("on a 1024px-wide viewport", () => {
    beforeEach(() => {
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 0, 760, 0),
      );
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    function headers() {
      return within(screen.getByRole("table"))
        .getAllByRole("columnheader")
        .map((header) => header.textContent?.trim())
        .filter(Boolean);
    }

    it("keeps the sorted column visible", async () => {
      renderWorkspace();
      await waitFor(() => expect(recordButtons().length).toBeGreaterThan(0));
      // Sorted by last update (the default), so Updated stays on screen.
      expect(headers()).toContain("Updated");
      expect(headers()).not.toContain("Tags");
    });

    it("includes an unnamed owner in the record button when the Owner column is hidden", async () => {
      seed(gridState({ rows: ownerRows() }));
      renderWorkspace();
      await waitFor(() => recordButtons());
      expect(headers()).not.toContain("Owner");
      expect(
        screen.getByRole("button", {
          name: /Record person 03.*Owner:\s*Assigned \(name unavailable\)/,
        }),
      ).toBeTruthy();
      const entry = recordButtons()[2];
      assert.isDefined(entry);
      expect(entry.textContent).not.toContain("Owner:");
    });

    it("moves the hidden type and owner under the record name", async () => {
      seed(
        gridState({
          rows: [
            makeRow(0, {
              recordType: "Church",
              title: "Mission partner",
              assignedMissionaryName: "Priya Nair",
            }),
          ],
        }),
      );
      renderWorkspace();
      const [primary] = await waitFor(() => recordButtons());
      assert.isDefined(primary);
      expect(headers()).not.toContain("Type");
      expect(headers()).not.toContain("Owner");
      expect(primary.textContent).toContain("Mission partner");
      expect(primary.textContent).toContain("Church");
      expect(primary.textContent).toContain("Owner: Priya Nair");

      // On a tight line the title yields first, so the owner keeps room. A
      // finite shrink weight is not enough: flex weights shrink by basis, so
      // the owner would still give up a sliver and show an ellipsis. The
      // title starts from a zero basis and grows only into spare room, up to
      // its own width, so it takes none of the overflow.
      // A truncated title keeps its full text on hover, and it ends the
      // line, so its ellipsis never leaves a gap before the type or owner.
      const title = primary.querySelector<HTMLElement>(
        '[title="Mission partner"]',
      );

      assert.isNotNull(title);

      expect(title).toBeTruthy();
      expect(title.textContent).toContain("Mission partner");
      expect(requiredParent(title).lastElementChild).toBe(title);
      expect(requiredParent(title).className).not.toMatch(/(^|\s)gap-/);
      expect(primary.textContent).toMatch(
        /Church.*Priya Nair.*Mission partner/,
      );
      expect(title.className).toMatch(/(^|\s)basis-0(\s|$)/);
      expect(title.className).toMatch(/(^|\s)grow(\s|$)/);
      expect(title.className).toMatch(/(^|\s)max-w-fit(\s|$)/);
      expect(title.className).not.toMatch(/(^|\s)shrink-[1-9]\d*(\s|$)/);

      const owner = within(primary).getByText("Priya Nair", {
        exact: false,
      }).parentElement;

      assert.isNotNull(owner);

      expect(owner.className).not.toMatch(/(^|\s)shrink-[1-9]\d*(\s|$)/);
    });

    it("does not repeat a type kept in its column for sorting", async () => {
      seed(
        gridState({
          rows: [makeRow(0, { recordType: "Church" })],
          sorting: [{ id: "recordType", desc: false }],
        }),
      );
      renderWorkspace();
      const [primary] = await waitFor(() => recordButtons());
      assert.isDefined(primary);
      expect(headers()).toContain("Type");
      expect(primary.textContent).not.toContain("Church");
    });

    it("shows a filtered column, so filtered rows carry their cue", async () => {
      seed(
        gridState({
          columnFilters: [{ id: "portalAccessLabel", value: ["linked"] }],
          rows: [makeRow(0, { portalAccessLabel: "linked" })],
        }),
      );
      renderWorkspace();
      await waitFor(() => expect(recordButtons().length).toBeGreaterThan(0));
      expect(headers()).toContain("Portal");
      expect(
        within(screen.getByRole("table")).getByText("Linked"),
      ).toBeTruthy();
    });
  });

  it("offers a skip link that lands on the first record", async () => {
    renderWorkspace();
    await waitFor(() => expect(recordButtons().length).toBeGreaterThan(0));
    const link = screen.getByRole("link", { name: "Skip to records" });
    expect(link.className.split(" ")).toEqual(
      expect.arrayContaining([
        "opacity-0",
        "focus:opacity-100",
        "focus:ring-2",
        "focus:ring-ring",
      ]),
    );
    fireEvent.click(link);
    expect(document.activeElement).toBe(recordButtons()[0]);
  });

  it("skips past the board's search and filters to its first card", async () => {
    seed(
      gridState({
        rows: [
          makeRow(0, {
            displayName: "Record person Theodore",
            lifecycleStatus: "active",
          }),
          makeRow(1, { lifecycleStatus: "inactive" }),
        ],
      }),
    );
    renderWorkspace();
    fireEvent.click(
      await screen.findByRole("button", { name: boardViewButtonName }),
    );
    const board = await screen.findByRole("region", { name: "CRM board" });
    fireEvent.click(screen.getByRole("link", { name: "Skip to records" }));
    // The board's search is already the next Tab stop: skipping must land
    // past it, on the first card's open control.
    expect(document.activeElement).toBe(
      within(board).getByRole("button", { name: /Record person Theodore/ }),
    );
    expect(document.activeElement?.className.split(" ")).toEqual(
      expect.arrayContaining([
        "focus-visible:after:ring-3",
        "focus-visible:after:ring-ring/50",
      ]),
    );
    expect(document.activeElement?.className.split(" ")).not.toContain(
      "outline-none",
    );
  });

  it("keeps the filtered desktop toolbar to one row, with no spacer gap", async () => {
    seed(
      gridState({
        rows: [makeRow(0)],
        columnFilters: [{ id: "displayName", value: "Record" }],
      }),
    );
    renderWorkspace();
    const region = await screen.findByRole("region", { name: "CRM records" });

    const toolbar = region.querySelector<HTMLElement>(
      "[data-slot='data-grid-panel-toolbar']",
    );

    assert.isNotNull(toolbar);

    // The actions push right with ms-auto; an empty grow spacer between
    // them and the filters only costs a gap and wraps the row at 1440.
    expect(toolbar.querySelector(".grow[aria-hidden='true']")).toBeNull();

    const search = within(toolbar).getByRole("searchbox", {
      name: "Search CRM records",
    });

    // A slightly narrower box leaves room for the filters and actions.
    expect(search.closest('[class~="sm:w-60"]')).toBeTruthy();
  });

  it("says what the donor report covers to keyboard and screen-reader users", async () => {
    renderWorkspace();
    await waitFor(() => expect(recordButtons().length).toBeGreaterThan(0));

    const exportLink = screen.getByRole("button", {
      name: "Export donor report",
    });

    const describedBy = exportLink.getAttribute("aria-describedby") ?? "";

    const description = describedBy
      .split(" ")
      .map((id) => document.querySelector(`[id="${id}"]`)?.textContent ?? "")
      .join(" ");

    expect(description).toContain("The CSV shows giving by donor.");
    expect(description).toContain("Search and filters don't apply");
  });

  it("applies a Support Hub ?email= link as the record search", async () => {
    route.search = "email=alice%40example.org";
    const state = gridState();
    seed(state);
    renderWorkspace();

    await waitFor(() =>
      expect(currentList()).toEqual([
        {
          filters: [{ id: "displayName", value: "alice@example.org" }],
          sorting: [{ id: "lastTouchAt", desc: true }],
        },
      ]),
    );
    expect(
      screen.getByRole<HTMLInputElement>("searchbox", {
        name: "Search CRM records",
      }).value,
    ).toBe("alice@example.org");
    expect(addressState().columnFilters).toEqual([
      { id: "displayName", value: "alice@example.org" },
    ]);
  });

  describe("list state in the address", () => {
    function holdSearchParamsBack() {
      const write = window.history.replaceState.bind(window.history);
      const held: string[] = [];
      vi.spyOn(window.history, "replaceState").mockImplementation(
        (data, unused, url) => {
          write(data, unused, url);
          held.push(window.location.search.slice(1));
        },
      );

      return {
        deliverNext: () => {
          const next = held.shift();
          assert.isDefined(next);
          act(() => deliverSearchParams(next));
        },
        deliverAll: () => {
          for (const search of held.splice(0)) {
            act(() => deliverSearchParams(search));
          }
        },
      };
    }

    async function openWorkspaceAheadOfSearchParams(address: string) {
      openAddress(address);
      seed(gridState({ rows: SIXTY_ROWS.slice(0, 2) }));
      renderWorkspace();
      const searchParams = holdSearchParamsBack();
      await screen.findByRole("searchbox", { name: "Search CRM records" });

      return searchParams;
    }

    function liveAddress() {
      return `${window.location.pathname}${window.location.search}`;
    }

    function searchFor(value: string) {
      fireEvent.change(
        screen.getByRole("searchbox", { name: "Search CRM records" }),
        { target: { value } },
      );
    }

    function searchBoxText() {
      return screen.getByRole<HTMLInputElement>("searchbox", {
        name: "Search CRM records",
      }).value;
    }

    it("restores search, filters, sort and the board view from the address", async () => {
      route.search =
        "q=hale&status=at_risk&sort=displayName&dir=asc&view=board";
      renderWorkspace();

      expect(currentList()).toContainEqual({
        filters: [
          { id: "displayName", value: "hale" },
          { id: "lifecycleStatus", value: ["at_risk"] },
        ],
        sorting: [{ id: "displayName", desc: false }],
      });
      await expect(
        screen.findByRole("region", { name: /^Active/ }),
      ).resolves.toBeTruthy();
    });

    it("writes list changes to the address and keeps the open donor", async () => {
      const replaceState = followReplaceState();
      openAddress("/crm?donor=record-01");
      renderWorkspace();

      const search = await screen.findByRole("searchbox", {
        name: "Search CRM records",
        hidden: true,
      });

      fireEvent.change(search, { target: { value: "hale" } });

      const sort = screen.getByRole("button", {
        name: /^Lifetime giving/,
        hidden: true,
      });

      fireEvent.click(sort);
      await waitFor(() => expect(route.search).toContain("dir=asc"));
      fireEvent.click(
        screen.getByRole("button", { name: /^Lifetime giving/, hidden: true }),
      );
      await waitFor(() =>
        expect(replaceState).toHaveBeenLastCalledWith(
          null,
          "",
          "/crm?donor=record-01&q=hale&sort=lifetimeGiving&dir=desc",
        ),
      );
      fireEvent.click(
        screen.getByRole("button", {
          name: boardViewButtonName,
          hidden: true,
        }),
      );
      await waitFor(() => expect(route.search).toContain("view=board"));
      // Writing the address does not echo back into the list state.
      await waitFor(() =>
        expect(currentList()).toEqual([
          {
            filters: [{ id: "displayName", value: "hale" }],
            sorting: [{ id: "lifetimeGiving", desc: true }],
          },
        ]),
      );
      expect(
        recordRequests.mock.calls.filter(([url]) => url.includes("q=hale")),
      ).toHaveLength(1);
    });

    // Council round 2, AR1: the route path has no tenant prefix; the address
    // written is the live one, prefix included, or the document reloads.
    it("writes list changes to the live address, keeping the tenant prefix", async () => {
      const tenantCrm = "/00000000-0000-0000-0000-000000000002/crm";
      window.history.pushState(null, "", tenantCrm);

      try {
        const replaceState = followReplaceState();
        renderWorkspace();
        fireEvent.change(
          await screen.findByRole("searchbox", { name: "Search CRM records" }),
          { target: { value: "hale" } },
        );
        await waitFor(() =>
          expect(replaceState).toHaveBeenLastCalledWith(
            null,
            "",
            `${tenantCrm}?q=hale`,
          ),
        );
      } finally {
        vi.restoreAllMocks();
        window.history.pushState(null, "", "/crm");
      }
    });

    it.each([
      { moment: "before", inStep: false },
      { moment: "after", inStep: true },
    ])(
      "keeps a search cleared when Clear is pressed $moment useSearchParams has it",
      async ({ inStep }) => {
        const tenantCrm = "/00000000-0000-0000-0000-000000000002/crm";

        const searchParams = await openWorkspaceAheadOfSearchParams(
          `${tenantCrm}?ref=welcome`,
        );

        searchFor("missing");
        expect(liveAddress()).toBe(`${tenantCrm}?ref=welcome&q=missing`);

        if (inStep) {
          searchParams.deliverAll();
        }

        fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
        const cleared = { address: liveAddress(), text: searchBoxText() };
        searchParams.deliverAll();
        const settled = { address: liveAddress(), text: searchBoxText() };

        const expected = { address: `${tenantCrm}?ref=welcome`, text: "" };
        expect({ cleared, settled }).toEqual({
          cleared: expected,
          settled: expected,
        });
      },
    );

    it("keeps the newest search when useSearchParams arrives with an older one, and still clears it", async () => {
      const searchParams =
        await openWorkspaceAheadOfSearchParams("/crm?ref=welcome");

      searchFor("hale");
      searchFor("nair");
      searchParams.deliverNext();
      expect(route.search).toBe("ref=welcome&q=hale");
      expect(searchBoxText()).toBe("nair");
      expect(liveAddress()).toBe("/crm?ref=welcome&q=nair");

      fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
      searchParams.deliverNext();
      expect(route.search).toBe("ref=welcome&q=nair");
      expect(searchBoxText()).toBe("");
      expect(liveAddress()).toBe("/crm?ref=welcome");

      searchParams.deliverAll();
      expect(route.search).toBe("ref=welcome");
      expect(searchBoxText()).toBe("");
      expect(liveAddress()).toBe("/crm?ref=welcome");
    });

    it("keeps a filter, sort and view changed before useSearchParams has the search", async () => {
      const searchParams = await openWorkspaceAheadOfSearchParams(
        "/crm?ref=welcome&status=active",
      );

      searchFor("person");
      fireEvent.click(screen.getByRole("button", { name: /^Lifetime giving/ }));
      fireEvent.click(
        screen.getByRole("button", { name: boardViewButtonName }),
      );

      const boardViewPressed = () =>
        screen
          .getByRole("button", { name: boardViewButtonName })
          .getAttribute("aria-pressed");

      const chosen =
        "/crm?ref=welcome&q=person&status=active&sort=lifetimeGiving&dir=asc&view=board";

      expect(liveAddress()).toBe(chosen);
      searchParams.deliverNext();
      expect(route.search).toBe("ref=welcome&q=person&status=active");
      expect(boardViewPressed()).toBe("true");
      searchParams.deliverAll();
      expect(liveAddress()).toBe(chosen);
      await waitFor(() =>
        expect(currentList()).toEqual([
          {
            filters: [
              { id: "lifecycleStatus", value: ["active"] },
              { id: "displayName", value: "person" },
            ],
            sorting: [{ id: "lifetimeGiving", desc: false }],
          },
        ]),
      );
      expect(boardViewPressed()).toBe("true");
    });

    it("keeps a parameter that reached the address before useSearchParams", async () => {
      await openWorkspaceAheadOfSearchParams("/crm");

      window.history.replaceState(null, "", "/crm?ref=welcome");
      searchFor("hale");
      expect(liveAddress()).toBe("/crm?ref=welcome&q=hale");
    });

    it.each([
      { change: "a search", clear: false, opened: "&q=person" },
      { change: "a Clear", clear: true, opened: "" },
    ])(
      "opens a record with the list $change left, before useSearchParams has it",
      async ({ clear, opened }) => {
        const searchParams =
          await openWorkspaceAheadOfSearchParams("/crm?ref=welcome");

        searchFor("person");

        if (clear) {
          searchParams.deliverAll();
          fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
        }

        const [record] = recordButtons();
        assert.isDefined(record);
        fireEvent.click(record);
        expect(route.replace).toHaveBeenLastCalledWith(
          `/crm?ref=welcome${opened}&donor=record-01`,
          { scroll: false },
        );
      },
    );

    it("follows a navigation to another search, and to none, after its own search", async () => {
      const searchParams = await openWorkspaceAheadOfSearchParams("/crm");
      searchFor("hale");
      searchParams.deliverAll();

      act(() => openAddress("/crm?q=nair&status=active"));
      expect(searchBoxText()).toBe("nair");
      await waitFor(() =>
        expect(currentList()).toEqual([
          {
            filters: [
              { id: "displayName", value: "nair" },
              { id: "lifecycleStatus", value: ["active"] },
            ],
            sorting: [{ id: "lastTouchAt", desc: true }],
          },
        ]),
      );
      expect(liveAddress()).toBe("/crm?q=nair&status=active");

      act(() => openAddress("/crm"));
      expect(searchBoxText()).toBe("");
      await waitFor(() =>
        expect(currentList()).toEqual([
          { filters: [], sorting: [{ id: "lastTouchAt", desc: true }] },
        ]),
      );
      expect(liveAddress()).toBe("/crm");
    });

    describe("opened from a Support Hub email link (ISM-09)", () => {
      const emailLink = "/crm?email=alice%40example.org";

      async function expectSearch(value: string) {
        await waitFor(() =>
          expect(currentList()).toEqual([
            {
              filters: value ? [{ id: "displayName", value }] : [],
              sorting: [{ id: "lastTouchAt", desc: true }],
            },
          ]),
        );
        expect(searchBoxText()).toBe(value);
      }

      async function openEmailLink() {
        followReplaceState();
        openAddress(emailLink);
        renderWorkspace();
        await screen.findByRole("searchbox", { name: "Search CRM records" });
        await expectSearch("alice@example.org");
      }

      it.each([
        "/crm?email=alice%2Bcare%40example.org",
        "/crm?q=alice%2Bcare%40example.org&ref=one",
      ])(
        "restores %s on Back before the edit reaches useSearchParams",
        async (previous) => {
          const search = "alice+care@example.org";
          const current = "/crm?q=alice%2Bcare%40example.org";
          await openWorkspaceAheadOfSearchParams(current);
          await expectSearch(search);

          searchFor("hale");
          expect(liveAddress()).toBe("/crm?q=hale");
          expect(route.search).toBe(current.slice("/crm?".length));

          act(() => openAddress(previous));
          expect(liveAddress()).toBe(previous);
          await expectSearch(search);

          act(() => openAddress("/crm?q=hale"));
          await expectSearch("hale");
        },
      );

      it("restores a repeated address on Back even if Next keeps the same search params", async () => {
        const crm = "/00000000-0000-0000-0000-000000000002/crm";
        const original = `${crm}?q=alice%2Bcare%40example.org`;
        await openWorkspaceAheadOfSearchParams(original);
        searchFor("hale");
        expect(liveAddress()).toBe(`${crm}?q=hale`);

        window.history.pushState(null, "", original);
        fireEvent.popState(window);
        await expectSearch("alice+care@example.org");
        expect(liveAddress()).toBe(original);

        window.history.pushState(null, "", `${crm}?q=hale`);
        fireEvent.popState(window);
        await expectSearch("hale");
      });

      it("ignores history events for a different route", async () => {
        await openWorkspaceAheadOfSearchParams("/crm?q=alice");
        window.history.pushState(null, "", "/support?q=unrelated");
        fireEvent.popState(window);
        expect(liveAddress()).toBe("/support?q=unrelated");
        await expectSearch("alice");
      });

      it("keeps a later search, in the address and after a reload", async () => {
        await openEmailLink();
        searchFor("hale");
        await expectSearch("hale");
        expect(liveAddress()).toBe("/crm?q=hale");

        cleanup();
        client.clear();
        client.setQueryData(["admin-crm-tag-options"], []);
        renderWorkspace();
        await screen.findByRole("searchbox", { name: "Search CRM records" });
        await expectSearch("hale");
        expect(liveAddress()).toBe("/crm?q=hale");
      });

      it("keeps the search from an address that still carries both", async () => {
        followReplaceState();
        openAddress(`${emailLink}&q=hale`);
        renderWorkspace();
        await screen.findByRole("searchbox", { name: "Search CRM records" });
        await expectSearch("hale");
        expect(searchBoxText()).toBe("hale");
      });

      it("leaves a clean address when the search is cleared", async () => {
        await openEmailLink();
        fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
        await expectSearch("");
        expect(liveAddress()).toBe("/crm");
      });

      it.each([
        { link: "another", email: "bob@example.org" },
        { link: "the same", email: "alice@example.org" },
      ])("applies $link email link after a later search", async ({ email }) => {
        await openEmailLink();
        searchFor("hale");
        await expectSearch("hale");

        act(() => openAddress(`/crm?email=${encodeURIComponent(email)}`));
        await expectSearch(email);
        expect(searchBoxText()).toBe(email);
      });
    });

    it("follows Back and Forward to another list state", async () => {
      const state = gridState();
      seed(state);
      renderWorkspace();
      await screen.findByRole("searchbox", { name: "Search CRM records" });

      act(() => openAddress("/crm?q=back&sort=lastGiftAt&dir=asc&view=board"));

      await waitFor(() =>
        expect(currentList()).toContainEqual({
          filters: [{ id: "displayName", value: "back" }],
          sorting: [{ id: "lastGiftAt", desc: false }],
        }),
      );
      await expect(
        screen.findByRole("region", { name: /^Active/ }),
      ).resolves.toBeTruthy();
    });
  });

  describe("a linked record that can't be loaded", () => {
    it("says so, without naming a cause it can't know, and Dismiss clears the link", async () => {
      route.search = "donor=gone&q=hale";
      detailStatus = 404;
      renderWorkspace();

      const alert = await screen.findByRole("alert");
      expect(within(alert).getByText("Couldn't open that record")).toBeTruthy();
      expect(alert.textContent).toMatch(/may have been removed/);
      // Trying again can't bring back a record that isn't there.
      expect(within(alert).queryByRole("button", { name: "Retry" })).toBeNull();

      fireEvent.click(within(alert).getByRole("button", { name: "Dismiss" }));
      expect(route.replace).toHaveBeenLastCalledWith("/crm?q=hale", {
        scroll: false,
      });
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    });

    it("offers Retry when the read failed for another reason", async () => {
      route.search = "donor=d-1";
      detailStatus = 500;
      renderWorkspace();

      await waitFor(() => expect(details).toHaveBeenCalledTimes(4));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).not.toMatch(/removed/);
      fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
      expect(details.mock.calls).toEqual(
        Array.from({ length: 5 }, () => ["d-1"]),
      );
    });

    it("keeps showing a loaded record when only its refresh fails", async () => {
      route.search = "donor=record-01";
      detailStatus = 500;
      renderWorkspace();

      await expect(
        screen.findByRole("dialog", { name: /^Record person / }),
      ).resolves.toBeTruthy();
      expect(screen.queryByText("Couldn't open that record")).toBeNull();
    });
  });

  it("keeps the record drawer mounted while it animates closed", async () => {
    route.search = "donor=record-01";
    renderWorkspace();

    const drawer = await screen.findByRole("dialog", {
      name: /^Record person /,
    });

    expect(drawer.hasAttribute("data-open")).toBe(true);

    fireEvent.click(
      within(drawer).getByRole("button", { name: "Close CRM record details" }),
    );
    expect(route.replace).toHaveBeenLastCalledWith("/crm", { scroll: false });
    // Still on screen, closed, with the record it showed.
    const closing = drawer;
    expect(closing.isConnected).toBe(true);
    expect(closing.hasAttribute("data-closed")).toBe(true);
    expect(closing.textContent).toContain("Record person 01");

    await act(async () => {
      fireEvent.transitionEnd(closing);
    });
    await waitFor(() => expect(closing.isConnected).toBe(false));
    expect(
      screen.queryByRole("dialog", { name: /^Record person / }),
    ).toBeNull();
  });

  it("opens a record chosen while another is still closing", async () => {
    route.search = "donor=record-01";
    renderWorkspace();

    const drawer = await screen.findByRole("dialog", {
      name: /^Record person /,
    });

    fireEvent.click(
      within(drawer).getByRole("button", { name: "Close CRM record details" }),
    );

    act(() => {
      route.search = "donor=record-02";

      for (const listener of route.listeners) {
        listener();
      }
    });
    const reopened = screen.getByRole("dialog", { name: /^Record person / });
    expect(reopened.hasAttribute("data-open")).toBe(true);
    expect(reopened.textContent).toContain("Record person 02");
    // A late completion from the first close changes nothing.
    await act(async () => {
      fireEvent.transitionEnd(reopened);
    });
    expect(
      screen
        .getByRole("dialog", { name: /^Record person / })
        .hasAttribute("data-open"),
    ).toBe(true);
  });

  it("shows the active server search in the search box", async () => {
    seed(
      gridState({
        columnFilters: [{ id: "displayName", value: "alice@example.org" }],
      }),
    );
    renderWorkspace();

    const search = await screen.findByRole<HTMLInputElement>("searchbox", {
      name: "Search CRM records",
    });

    expect(search.value).toBe("alice@example.org");
  });

  it("only offers sorting on fields the records API can sort", async () => {
    const state = gridState();
    seed(state);
    renderWorkspace();
    await waitFor(() => expect(recordButtons().length).toBeGreaterThan(0));
    const table = screen.getByRole("table");
    expect(within(table).getByText("Owner")).toBeTruthy();
    expect(within(table).queryByRole("button", { name: /^Owner/ })).toBeNull();
    expect(within(table).queryByRole("button", { name: /^Tags/ })).toBeNull();
    fireEvent.click(
      within(table).getByRole("button", { name: /^Lifetime giving/ }),
    );
    expect(addressState().sorting).toEqual([
      { id: "lifetimeGiving", desc: false },
    ]);
  });

  it("shows an inline error with a working Retry", async () => {
    const state = gridState({
      rows: [],
      tableError: new Error("CRM records are unavailable."),
    });

    seed(state);
    renderWorkspace();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("CRM records are unavailable.");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(recordRequests).toHaveBeenCalledOnce();
    // Retry is the one way to try again; no Refresh beside it.
    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
  });

  it("gives the board the table's Refresh and donor report", async () => {
    const state = gridState();
    seed(state);
    renderWorkspace();
    fireEvent.click(
      await screen.findByRole("button", { name: boardViewButtonName }),
    );
    const board = await screen.findByRole("region", { name: "CRM board" });
    fireEvent.click(within(board).getByRole("button", { name: "Refresh" }));
    expect(recordRequests).toHaveBeenCalledOnce();
    await expectDonorReportDownload(
      within(board).getByRole("button", { name: "Export donor report" }),
    );
  });

  it("keeps the board's count, Load more, Refresh and report together at the row's end", async () => {
    route.search = "view=board";
    seed(gridState({ hasMore: true }));
    renderWorkspace();
    const board = await screen.findByRole("region", { name: "CRM board" });
    // The table's short count, so the actions fit beside the filters.
    const count = await within(board).findByText("60+ records");
    const actions = requiredParent(count);
    expect(actions.className.split(" ")).toContain("ms-auto");

    for (const control of [
      within(board).getByRole("button", { name: "Load more" }),
      within(board).getByRole("button", { name: "Refresh" }),
      within(board).getByRole("button", { name: "Export donor report" }),
    ]) {
      expect(actions.contains(control)).toBe(true);
    }
  });

  it("leaves only Retry on the board when records can't load", async () => {
    seed(
      gridState({
        rows: [],
        tableError: new Error("CRM records are unavailable."),
      }),
    );
    renderWorkspace();
    fireEvent.click(
      await screen.findByRole("button", { name: boardViewButtonName }),
    );
    const board = await screen.findByRole("region", { name: "CRM board" });
    expect(within(board).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(within(board).queryByRole("button", { name: "Refresh" })).toBeNull();
  });

  it("shows an honest empty state", async () => {
    seed(gridState({ rows: [] }));
    renderWorkspace();
    await expect(screen.findByText("No CRM records")).resolves.toBeTruthy();
  });

  it.each([
    ["CRM records", "q=nonexistent"],
    ["CRM board", "q=nonexistent&view=board"],
  ])(
    "guides staff when a search finds no matches in %s",
    async (name, query) => {
      route.search = query;
      seed(gridState({ rows: [] }));
      renderWorkspace();

      const results = within(await screen.findByRole("region", { name }));
      expect(results.getByText("No matching records")).toBeTruthy();
      expect(
        results.getByText("Try a different search or change your filters."),
      ).toBeTruthy();
    },
  );

  it("describes only the visible owner on the board when the API omits an assignment", async () => {
    seed(gridState({ rows: ownerRows() }));
    renderWorkspace();
    fireEvent.click(
      await screen.findByRole("button", { name: boardViewButtonName }),
    );
    const active = await screen.findByRole("region", { name: /^Active/ });
    const cards = within(active).getAllByRole("listitem");
    const card4 = cards[0];
    assert.isDefined(card4);
    expect(within(card4).getByText("Priya Nair")).toBeTruthy();
    const card5 = cards[1];
    assert.isDefined(card5);
    expect(within(card5).getByText("Assigned (name unavailable)")).toBeTruthy();
    const card6 = cards[2];
    assert.isDefined(card6);
    expect(within(card6).getByText("No owner shown")).toBeTruthy();
    expect(within(active).getAllByText("No owner shown")).toHaveLength(1);
    expect(
      within(active).getAllByText("Assigned (name unavailable)"),
    ).toHaveLength(2);
    expect(active.innerHTML).not.toContain("worker-");
  });

  it("groups loaded records by status on the kanban board and opens them", async () => {
    seed(
      gridState({
        rows: [
          makeRow(0, {
            displayName: "Record person Theodore",
            lifecycleStatus: "active",
            lifetimeGiving: 241_000,
          }),
          makeRow(1, { lifecycleStatus: "inactive" }),
          makeRow(2, { lifecycleStatus: "active" }),
        ],
      }),
    );
    followReplaceState();
    renderWorkspace();
    fireEvent.click(
      await screen.findByRole("button", { name: boardViewButtonName }),
    );
    const active = await screen.findByRole("region", { name: /^Active/ });
    expect(within(active).getAllByRole("listitem")).toHaveLength(2);
    expect(within(active).getByText("$2,410.00")).toBeTruthy();
    const inactive = screen.getByRole("region", { name: /^Inactive/ });
    expect(within(inactive).getAllByRole("listitem")).toHaveLength(1);
    act(() => {
      fireEvent.click(
        within(active).getByRole("button", { name: /Record person Theodore/ }),
      );
    });
    expect(route.replace).toHaveBeenLastCalledWith(
      "/crm?view=board&donor=record-01",
      { scroll: false },
    );
  });

  it("puts every spelling of a status in one board lane", async () => {
    seed(
      gridState({
        rows: [
          makeRow(0, { lifecycleStatus: "at_risk" }),
          makeRow(1, { lifecycleStatus: "At Risk" }),
          makeRow(2, { lifecycleStatus: "at-risk" }),
          makeRow(3, { lifecycleStatus: "Active" }),
        ],
      }),
    );
    renderWorkspace();
    fireEvent.click(
      await screen.findByRole("button", { name: boardViewButtonName }),
    );
    const atRisk = await screen.findByRole("region", { name: /^At risk/ });
    expect(within(atRisk).getAllByRole("listitem")).toHaveLength(3);
    const board = screen.getByRole("region", { name: "CRM board" });

    const laneNames = within(board)
      .getAllByRole("heading", { level: 3 })
      .map((heading) => heading.firstChild?.textContent);

    expect(laneNames).toEqual(["Active", "At risk"]);
  });

  it("tells phone viewers which board lanes are off to the side", async () => {
    seed(
      gridState({
        rows: [
          makeRow(0, { lifecycleStatus: "active" }),
          makeRow(1, { lifecycleStatus: "prospect" }),
          makeRow(2, { lifecycleStatus: "inactive" }),
        ],
      }),
    );
    renderWorkspace();
    fireEvent.click(
      await screen.findByRole("button", { name: boardViewButtonName }),
    );
    const board = await screen.findByRole("region", { name: "CRM board" });

    const cue = within(board).getByText(
      "Scroll sideways for Prospect and Inactive",
    );

    // Phones and small tablets only; wider boards show the lanes side by side.
    expect(cue.closest("p")?.className.split(" ")).toContain("md:hidden");
  });

  it("gives a one-lane board no sideways cue", async () => {
    seed(gridState({ rows: [makeRow(0, { lifecycleStatus: "active" })] }));
    renderWorkspace();
    fireEvent.click(
      await screen.findByRole("button", { name: boardViewButtonName }),
    );
    const board = await screen.findByRole("region", { name: "CRM board" });
    expect(within(board).queryByText(/Scroll sideways/)).toBeNull();
  });

  it("filters the board with the table's own controls and server filters", async () => {
    const state = gridState({
      columnFilters: [
        { id: "recordType", value: ["Organization", "Church"] },
        { id: "displayName", value: "bank" },
      ],
    });

    seed(state);
    renderWorkspace();
    fireEvent.click(
      await screen.findByRole("button", { name: boardViewButtonName }),
    );
    const board = await screen.findByRole("region", { name: "CRM board" });

    // The same faceted filters as the table, so filters can be added here.
    for (const name of [/^Type/, /^Status/, /^Portal/]) {
      expect(within(board).getByRole("button", { name })).toBeTruthy();
    }

    fireEvent.click(within(board).getByRole("button", { name: /^Status/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Inactive/ }));

    const next = addressState().columnFilters;
    expect(next).toEqual(
      expect.arrayContaining([
        { id: "recordType", value: ["Organization", "Church"] },
        { id: "displayName", value: "bank" },
        { id: "lifecycleStatus", value: ["inactive"] },
      ]),
    );
    fireEvent.click(
      within(board).getByRole("button", { name: "Clear search and filters" }),
    );
    expect(addressState().columnFilters).toEqual([]);
  });

  it("titles the board under the page heading before its status columns", async () => {
    renderWorkspace();
    fireEvent.click(
      await screen.findByRole("button", { name: boardViewButtonName }),
    );
    const board = await screen.findByRole("region", { name: "CRM board" });
    expect(within(board).getByRole("heading", { level: 2 }).textContent).toBe(
      "CRM board",
    );
    const columnHeadings = within(board).getAllByRole("heading", { level: 3 });
    expect(columnHeadings.length).toBeGreaterThan(0);
  });

  it("says board column counts cover loaded records while more pages exist", async () => {
    seed(
      gridState({
        hasMore: true,
        rows: [
          makeRow(0, { lifecycleStatus: "active" }),
          makeRow(1, { lifecycleStatus: "active" }),
        ],
      }),
    );
    renderWorkspace();
    fireEvent.click(
      await screen.findByRole("button", { name: boardViewButtonName }),
    );
    await expect(
      screen.findByRole("region", { name: "Active, 2 loaded records" }),
    ).resolves.toBeTruthy();
  });

  it.each(["table", "board"])(
    "says the records are updating on the %s while new filters settle over the previous rows (ISM-05)",
    async (view) => {
      route.search = `view=${view}`;
      seed(gridState({ hasMore: true }));
      renderWorkspace();
      expect(
        (await screen.findAllByText("60+ records")).length,
      ).toBeGreaterThan(0);
      await waitFor(() =>
        expect(
          screen.getAllByRole("button", {
            name: /^Record person \d+/,
            hidden: true,
          }),
        ).toHaveLength(60),
      );

      const held = Promise.withResolvers<undefined>();
      onTestFinished(() => held.resolve(undefined));
      vi.stubGlobal("fetch", async (path: string) => {
        if (
          path.startsWith("/api/admin/crm/records?") &&
          !path.includes("after=")
        ) {
          recordRequests(path);
          await held.promise;

          return Response.json({ rows: [], hasMore: false, nextCursor: null });
        }

        if (
          path === "/api/admin/crm/table-preferences?tableId=crm.giftHistory"
        ) {
          return Response.json({
            tableId: "crm.giftHistory",
            schemaVersion: 1,
            user: null,
            tenantDefault: null,
          });
        }

        if (
          path ===
          "/api/admin/crm/table-preferences/views?tableId=crm.giftHistory"
        ) {
          return Response.json({ tableId: "crm.giftHistory", views: [] });
        }

        throw new Error(`Unexpected CRM request: ${path}`);
      });

      const searchBox = screen.getByRole("searchbox", {
        name: "Search CRM records",
      });

      fireEvent.change(searchBox, { target: { value: "zzz" } });
      await screen.findByText("Updating records…");

      const statuses = screen.getAllByText("Updating records…");

      expect(statuses.length).toBeGreaterThan(0);
      expect(statuses[0]?.getAttribute("role")).toBe("status");
      expect(screen.queryAllByText(/^(60 loaded|60\+ records)$/)).toHaveLength(
        0,
      );

      const refreshButtons = screen.getAllByRole("button", {
        name: /Refresh$/,
      });

      for (const button of refreshButtons) {
        expect(button.hasAttribute("disabled")).toBe(true);
      }
    },
  );

  it("does not say there are no records while clearing a search that found none (ISM-05)", async () => {
    seed(
      gridState({
        rows: [],
        columnFilters: [{ id: "displayName", value: "zzz" }],
      }),
    );
    renderWorkspace();
    await screen.findByText("No matching records");

    const searchBox = screen.getByRole("searchbox", {
      name: "Search CRM records",
    });

    const held = Promise.withResolvers<undefined>();
    onTestFinished(() => held.resolve(undefined));
    vi.stubGlobal("fetch", async (path: string) => {
      if (path.startsWith("/api/admin/crm/records?")) {
        recordRequests(path);
        await held.promise;

        return Response.json({
          rows: SIXTY_ROWS,
          hasMore: false,
          nextCursor: null,
        });
      }

      if (path === "/api/admin/crm/table-preferences?tableId=crm.giftHistory") {
        return Response.json({
          tableId: "crm.giftHistory",
          schemaVersion: 1,
          user: null,
          tenantDefault: null,
        });
      }

      if (
        path ===
        "/api/admin/crm/table-preferences/views?tableId=crm.giftHistory"
      ) {
        return Response.json({ tableId: "crm.giftHistory", views: [] });
      }

      throw new Error(`Unexpected CRM request: ${path}`);
    });

    client.removeQueries({
      queryKey: ["admin", "crm", "records", "infinite"],
    });
    fireEvent.change(searchBox, { target: { value: "" } });

    await waitFor(() =>
      expect(screen.queryByText("No matching records")).toBeNull(),
    );
    expect(screen.queryByText("No CRM records")).toBeNull();
    expect(
      screen.queryByText(
        "Donors appear here after their first gift or import.",
      ),
    ).toBeNull();
  });

  it("starts at the first record and can load more after a sort returns the same rows mid-load", async () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    seed(gridState({ hasMore: true }));
    renderWorkspace();
    await waitFor(() => expect(recordButtons().length).toBeGreaterThan(0));

    const table = screen.getByRole("table");
    const scroller = table.closest('div[style*="overflow: auto"]');
    assert.isNotNull(scroller);

    const nextPages = () =>
      recordRequests.mock.calls.filter(([path]) => path.includes("after="));

    const scrollToEnd = () =>
      fireEvent.scroll(scroller, { target: { scrollTop: 100_000 } });

    scrollToEnd();
    expect(nextPages()).toHaveLength(1);

    const header = within(table).getByRole("button", { name: /^Updated/ });
    header.focus();
    fireEvent.click(header);
    await waitFor(() => expect(scroller.scrollTop).toBe(0));
    expect(document.activeElement).toBe(header);
    expect(nextPages()).toHaveLength(1);

    scrollToEnd();
    expect(nextPages()).toHaveLength(2);
  });
});
