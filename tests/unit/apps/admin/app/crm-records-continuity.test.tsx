// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/crm"}
import { MCProvider } from "@asym/lib/mission-control/context";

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
  vi,
} from "vitest";

import type { CrmDonorDetailResponse } from "@asym/database/types";
import type { ComponentType } from "react";

import { useMemo, useSyncExternalStore } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";

import { NuqsTestingAdapter } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import {
  partyQuery,
  partyRow,
} from "../../../packages/database/party-list-fixtures";
import { toast } from "sonner";

const route = {
  search: "",
  listeners: new Set<() => void>(),
  push: vi.fn(),
  replace: vi.fn(),
};

type GridState = ReturnType<typeof gridState>;

let grid: GridState;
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

function Workspace() {
  const search = useSyncExternalStore(subscribe, () => route.search);
  const searchParams = useMemo(() => new URLSearchParams(search), [search]);

  return (
    <AppRouterContext.Provider value={router}>
      <PathnameContext.Provider value="/crm">
        <SearchParamsContext.Provider value={searchParams}>
          <QueryProvider>
            <NuqsTestingAdapter searchParams={search}>
              <MCProvider>
                <CrmWorkspace />
              </MCProvider>
            </NuqsTestingAdapter>
          </QueryProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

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

const activePartyQuery = {
  ...partyQuery,
  filters: {
    and: [
      {
        field: "lifecycleStatus" as const,
        op: "in" as const,
        value: ["active" as const],
      },
    ],
  },
};

const saveNote = vi.fn<() => Promise<Response>>();

const transport = vi.fn(async (path: string, init: RequestInit) => {
  if (path === "/api/auth/session" && init.method === "GET") {
    return Response.json({ user: { id: "crm-staff", email: null } });
  }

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

  if (path === "/api/admin/crm/table-preferences/views?tableId=crm.records") {
    const id = "0fb0c757-e743-463c-9b44-a82282c9772b";

    return Response.json({
      tableId: "crm.records",
      defaultViewId: id,
      userDefaultViewId: null,
      tenantDefaultViewId: null,
      canManageTenantDefaults: false,
      views: [
        {
          id,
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
            filters: activePartyQuery.filters,
            sort: [activePartyQuery.sort],
            columns: ["name"],
          },
        },
      ],
    });
  }

  if (path === "/api/admin/crm/reports/export?slice=donors") {
    return await reportRequest(path, init);
  }

  if (path.startsWith("/api/admin/crm/parties/facets?")) {
    return Response.json({
      lifecycleStatuses: [],
      orgTypes: [],
      tags: [],
      kinds: [],
    });
  }

  if (path.startsWith("/api/admin/crm/parties?")) {
    recordRequests(path);

    if (grid.isLoading || path.includes("after=")) {
      return await pending.promise;
    }

    if (grid.tableError) {
      return Response.json({ error: grid.tableError.message }, { status: 500 });
    }

    return Response.json({
      rows: grid.rows,
      limit: 50,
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

function seed(next: GridState) {
  grid = next;
  const queryKey = ["admin", "crm", "records", "listing", activePartyQuery];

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
        limit: 50,
        hasMore: next.hasMore,
        nextCursor: next.hasMore ? "next" : null,
      },
    ],
    pageParams: [{ after: null, earlier: [] }],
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

function makeRow(index: number) {
  const number = String(index + 1).padStart(2, "0");

  return {
    ...partyRow,
    id: `party-${number}`,
    donorId: `record-${number}`,
    displayName: `Record person ${number}`,
  };
}

function recordDetail(id: string): CrmDonorDetailResponse {
  return {
    donor: {
      id,
      name: `Record person ${id.slice(-2)}`,
      title: null,
      email: null,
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

const SIXTY_ROWS = Array.from({ length: 60 }, (_, index) => makeRow(index));

function gridState(
  overrides: {
    rows?: ReturnType<typeof makeRow>[];
    hasMore?: boolean;
    isLoading?: boolean;
    tableError?: Error | null;
  } = {},
) {
  return {
    hasMore: false,
    isLoading: false,
    rows: SIXTY_ROWS,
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

    for (const id of ["record-01", "record-02"]) {
      client.setQueryData(
        ["admin", "crm", "records", "detail", id],
        recordDetail(id),
        { updatedAt: 1 },
      );
    }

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
      Response.json({
        rows: [makeRow(0)],
        limit: 50,
        hasMore: false,
        nextCursor: null,
      }),
    );
    await within(region).findByRole("button", { name: "Record person 01" });
    expect(region.querySelector("tbody [data-slot='skeleton']")).toBeNull();
  });

  it("renders every loaded record instead of a ten-row page", async () => {
    renderWorkspace();
    await waitFor(() => expect(recordButtons()).toHaveLength(60));
    expect(screen.getByRole("region", { name: "CRM records" })).toBeTruthy();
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

    expect(region.textContent).not.toMatch(/records? loaded/);
  });

  it("offers no dead record controls and exports the donor report", async () => {
    renderWorkspace();
    await waitFor(() => expect(recordButtons().length).toBeGreaterThan(0));
    expect(screen.queryByRole("button", { name: /new record/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /archive/i })).toBeNull();

    const exportLink = screen.getByRole("button", {
      name: "Export donor report",
    });

    expect(exportLink.textContent).toBe("Export donor report");
    await expectDonorReportDownload(exportLink);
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
    seed(gridState({ rows: [] }));
    renderWorkspace();
    await screen.findByText("No records yet");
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

  it("names a dropped connection only when the browser reports one", async () => {
    seed(gridState({ rows: [], tableError: new TypeError("Failed to fetch") }));
    renderWorkspace();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Check your connection, then retry.");
    expect(alert.textContent).not.toContain("Failed to fetch");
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

  describe("a linked record that can't be loaded", () => {
    it("says so, without naming a cause it can't know, and Dismiss clears the link", async () => {
      route.search = "donor=gone&q=hale";
      detailStatus = 404;
      renderWorkspace();

      const alert = await screen.findByRole("alert");
      expect(within(alert).getByText("Couldn't open that record")).toBeTruthy();
      expect(alert.textContent).toMatch(/may have been removed/);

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
      seed(gridState({ rows: [makeRow(0)] }));
      renderWorkspace();

      const alert = await screen.findByRole("alert", {}, { timeout: 5000 });
      expect(details.mock.calls).toEqual(
        Array.from({ length: 4 }, () => ["d-1"]),
      );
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

    await act(async () => {
      fireEvent.transitionEnd(reopened);
    });
    expect(
      screen
        .getByRole("dialog", { name: /^Record person / })
        .hasAttribute("data-open"),
    ).toBe(true);
  });
});
