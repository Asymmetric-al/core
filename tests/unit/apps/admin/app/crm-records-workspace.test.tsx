// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/crm"}
import { useSyncExternalStore } from "react";
import { RecordDrawerHost } from "../../../../../apps/admin/app/(app)/crm/record-drawer-host";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { NuqsTestingAdapter } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import type { OnUrlUpdateFunction } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import CrmLoading from "../../../../../apps/admin/app/(app)/crm/loading";
import { buildCrmLinks } from "../../../../../apps/admin/features/support-hub/components/detail/conversation-crm-links";
import {
  partyRow,
  partyQuery,
} from "../../../packages/database/party-list-fixtures";
import type { PartyListRow, PartyScope } from "@asym/database/types";
import {
  PartyGrid,
  usePartyList,
} from "../../../../../apps/admin/app/(app)/crm/party-grid";

const open = vi.fn<(id: string) => void>();
const changed = vi.fn<OnUrlUpdateFunction>();

const router = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  prefetch: vi.fn(),
  refresh: vi.fn(),
  bfcacheId: "crm",
};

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

function cursor(page: number) {
  return Buffer.from(
    JSON.stringify({
      scope: "all",
      field: "name",
      direction: "asc",
      value: `Row ${page}`,
      id: "b35aee0b-525b-4b31-b3fa-38bf11daa913",
    }),
  ).toString("base64url");
}

function List({ scope }: { scope: PartyScope }) {
  const list = usePartyList(scope);

  return <PartyGrid list={list} onOpen={open} />;
}

function show(
  rows: PartyListRow[],
  searchParams = "",
  scope: PartyScope = "all",
  read?: (params: URLSearchParams) => Promise<Response>,
  lifecycleStatuses: string[] = ["active", "archived"],
  preferences: (init?: RequestInit) => Promise<Response> = async () =>
    Response.json({}, { status: 503 }),
) {
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.includes("/table-preferences")) {
      return await preferences(init);
    }

    if (path.includes("/facets?")) {
      return Response.json({
        tags: ["Across pages"],
        lifecycleStatuses,
        kinds: ["person", null],
        orgTypes: ["school", null],
      });
    }

    if (read) {
      return await read(new URL(path, location.origin).searchParams);
    }

    return Response.json({ rows, hasMore: false, nextCursor: null, limit: 50 });
  });

  vi.stubGlobal("fetch", request);
  render(
    <AppRouterContext.Provider value={router}>
      <QueryProvider>
        <NuqsTestingAdapter
          hasMemory
          searchParams={searchParams}
          onUrlUpdate={changed}
        >
          <List scope={scope} />
        </NuqsTestingAdapter>
      </QueryProvider>
    </AppRouterContext.Provider>,
  );

  return request;
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(6000);
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("uses party ids, opens by donor id and never renders a board or enriches the server projection", async () => {
  const request = show(
    [
      {
        ...partyRow,
        kind: null,
        displayName: "Donor with unknown kind",
        tags: null,
        isWorker: true,
      },
    ],
    "view=board",
  );

  const record = await screen.findByRole("button", {
    name: "Donor with unknown kind",
  });

  expect(record.closest("tr")?.dataset.rowId).toBe("party-1");
  expect(screen.getByText("Kind not known")).toBeTruthy();
  expect(screen.getByRole("table").getAttribute("aria-rowcount")).toBe("2");
  expect(
    screen
      .getByRole("columnheader", { name: /Name/ })
      .getAttribute("aria-sort"),
  ).toBe("ascending");
  expect(screen.queryByText(/board by status/i)).toBeNull();
  expect(
    screen.queryByText(/giving|last gift/i, { selector: "th" }),
  ).toBeNull();
  expect(
    request.mock.calls
      .map(([path]) => path.split("?")[0] ?? "")
      .toSorted((a, b) => a.localeCompare(b)),
  ).toEqual([
    "/api/admin/crm/parties",
    "/api/admin/crm/parties/facets",
    "/api/admin/crm/table-preferences/views",
  ]);
  fireEvent.click(record);
  expect(open).toHaveBeenCalledExactlyOnceWith("donor-1");
});

test("links a worker by assignment and renders unlinked households without a broken relationships link", async () => {
  show([
    { ...partyRow, donorId: null, kind: "household" },
    {
      ...partyRow,
      id: "worker",
      donorId: null,
      displayName: "Public alias",
      isWorker: true,
      workerId: "assignment",
    },
  ]);
  expect(
    (await screen.findByRole("link", { name: /Public alias/ })).getAttribute(
      "href",
    ),
  ).toBe("/workers/assignment");
  expect(screen.getByText(partyRow.displayName)).toBeTruthy();
  expect(screen.queryByRole("link", { name: /Show relationships/ })).toBeNull();
  expect(
    screen.queryByRole("link", { name: new RegExp(partyRow.displayName) }),
  ).toBeNull();
});

test("moves keyboard focus with arrow keys through an unlinked household row between linked rows", async () => {
  show([
    {
      ...partyRow,
      id: "donor-row",
      donorId: "donor-1",
      displayName: "Avery Donor",
    },
    {
      ...partyRow,
      id: "household-row",
      donorId: null,
      workerId: null,
      kind: "household",
      displayName: "Cedar Household",
    },
    {
      ...partyRow,
      id: "worker-row",
      donorId: null,
      isWorker: true,
      workerId: "worker-1",
      displayName: "Jordan Worker",
    },
  ]);

  const donorButton = await screen.findByRole("button", {
    name: "Avery Donor",
  });

  const workerLink = screen.getByRole("link", { name: /Jordan Worker/ });

  donorButton.focus();
  expect(document.activeElement).toBe(donorButton);

  fireEvent.keyDown(donorButton, { key: "ArrowDown" });
  await waitFor(() =>
    expect(document.activeElement?.textContent).toContain("Cedar Household"),
  );
  expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
  expect(document.activeElement?.hasAttribute("data-grid-row-primary")).toBe(
    true,
  );

  if (document.activeElement) {
    fireEvent.keyDown(document.activeElement, { key: "Enter" });
  }

  expect(open).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();

  if (document.activeElement) {
    fireEvent.keyDown(document.activeElement, { key: "ArrowDown" });
  }

  await waitFor(() => expect(document.activeElement).toBe(workerLink));

  fireEvent.keyDown(workerLink, { key: "ArrowUp" });
  await waitFor(() =>
    expect(document.activeElement?.textContent).toContain("Cedar Household"),
  );

  if (document.activeElement) {
    fireEvent.keyDown(document.activeElement, { key: "ArrowUp" });
  }

  await waitFor(() => expect(document.activeElement).toBe(donorButton));
});

test("shows a merged protected name and the same empty household as any unlinked person", async () => {
  show(
    [
      {
        ...partyRow,
        displayName: "Name withheld",
        donorId: null,
        lifecycleStatus: "merged",
        isWorker: true,
        workerId: "assignment",
        tags: null,
      },
      { ...partyRow, id: "other", donorId: "other-donor" },
    ],
    '?filter={"and":[]}',
    "people",
  );

  const protectedName = await screen.findByRole("link", {
    name: /Name withheld/,
  });

  expect(protectedName.getAttribute("title")).toBe("Name withheld");
  const headers = screen.getAllByRole("columnheader");

  const index = headers.indexOf(
    screen.getByRole("columnheader", { name: /Household/ }),
  );

  const cells = screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[index]);

  expect(cells).toHaveLength(2);
  expect(cells[0]?.innerHTML).toBe(cells[1]?.innerHTML);

  for (const cell of cells) {
    expect(cell?.textContent).toBe("—Not set");
    expect(cell?.getAttribute("aria-label")).toBeNull();
    expect(cell?.getAttribute("title")).toBeNull();
    expect(
      cell?.querySelector("a, [title], [aria-label], [aria-describedby]"),
    ).toBeNull();
  }
});

test("shares and clears the filter for an organization without a type", async () => {
  const request = show([partyRow]);
  await screen.findByRole("button", { name: "Ada" });
  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  const group = screen.getByRole("group", { name: "Organization type" });
  fireEvent.click(within(group).getByText("Type not known"));

  const filter = JSON.stringify({
    and: [
      { field: "lifecycleStatus", op: "in", value: ["active"] },
      { field: "orgType", op: "in", value: [null] },
    ],
  });

  await waitFor(() =>
    expect(changed.mock.lastCall?.[0].searchParams.get("filter")).toBe(filter),
  );
  expect(
    request.mock.calls.some(
      ([path]) =>
        new URL(path, location.origin).searchParams.get("filter") === filter,
    ),
  ).toBe(true);
  fireEvent.click(
    screen.getByRole("button", {
      name: /Remove Organization type.*Type not known/,
    }),
  );
  await waitFor(() =>
    expect(changed.mock.lastCall?.[0].searchParams.has("filter")).toBe(false),
  );
});

test.each([
  ["hasLogin", "Portal access"],
  ["isWorker", "Worker"],
])(
  "toggles the %s order by its column and sends the engine field",
  async (field, title) => {
    const request = show([partyRow], `?sort=${field}:desc`);
    await screen.findByRole("button", { name: "Ada" });

    const header = () =>
      screen.getByRole("columnheader", { name: new RegExp(title) });

    expect(header().getAttribute("aria-sort")).toBe("descending");
    fireEvent.click(within(header()).getByRole("button"));
    await waitFor(() =>
      expect(header().getAttribute("aria-sort")).toBe("ascending"),
    );
    expect(changed.mock.lastCall?.[0].searchParams.get("sort")).toBe(
      `${field}:asc`,
    );
    expect(
      request.mock.calls.some(([path]) =>
        path.includes(`sort=${field}&dir=asc`),
      ),
    ).toBe(true);
  },
);

test.each([
  "view=board",
  "tag=old&status=new&portal=linked",
  "q=first&q=second",
  "limit=abc",
  "sort=wrong:asc&after=YQ&filter=bad",
])("sends only the known page and facet parameters for %s", async (address) => {
  const request = show([partyRow], `?${address}`);
  await screen.findByRole("button", { name: "Ada" });

  const queries = request.mock.calls
    .map(([path]) => new URL(path, location.origin))
    .map((url) => [
      url.pathname,
      [...url.searchParams.keys()].toSorted(),
      url.searchParams.get("limit"),
    ]);

  expect(queries).toContainEqual([
    "/api/admin/crm/parties",
    ["dir", "filter", "limit", "scope", "sort"],
    "50",
  ]);
  expect(queries).toContainEqual([
    "/api/admin/crm/parties/facets",
    ["scope"],
    null,
  ]);
  expect(queries).toContainEqual([
    "/api/admin/crm/table-preferences/views",
    ["tableId"],
    null,
  ]);
  expect(queries).toHaveLength(3);
});

test("shows exactly the first hundred trimmed code points from a link and from a paste", async () => {
  const previous = "🌱".repeat(100);

  const request = show(
    [partyRow],
    `?q=${encodeURIComponent(`   ${previous}extra`)}`,
  );

  const input = await screen.findByRole("searchbox");
  await screen.findByRole("button", { name: "Ada" });

  const searched = (term: string) =>
    request.mock.calls.some(
      ([path]) => new URL(path, location.origin).searchParams.get("q") === term,
    );

  expect(input).toHaveProperty("value", previous);
  expect(searched(previous)).toBe(true);
  const pasted = `${"A".repeat(99)}🚀`;
  fireEvent.change(input, { target: { value: `   ${pasted}extra ` } });
  expect(input).toHaveProperty("value", pasted);
  await waitFor(() => expect(searched(pasted)).toBe(true));
  expect(changed.mock.lastCall?.[0].searchParams.get("q")).toBe(pasted);
});

test("offers only the server's tags and keeps filters visible when collapsed", async () => {
  show([partyRow]);
  await screen.findByRole("button", { name: "Ada" });
  const button = screen.getByRole("button", { name: "Filters" });
  fireEvent.click(button);
  const filters = screen.getByRole("group", { name: "Tags" });
  expect(within(filters).queryByText("volunteer")).toBeNull();
  fireEvent.click(within(filters).getByText("Across pages"));
  fireEvent.click(button);
  fireEvent.click(
    screen.getByRole("button", { name: /Remove Tags.*Across pages/ }),
  );
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /Remove Tags/ })).toBeNull(),
  );
});

test("separates no matches from no records and clears search and filters with one action", async () => {
  show([], "?q=missing");
  fireEvent.click(
    await screen.findByRole("button", { name: "Clear search and filters" }),
  );
  await screen.findByText("No records yet");
  expect(
    screen
      .getByRole("button", { name: "Export donor report" })
      .hasAttribute("disabled"),
  ).toBe(false);
});

test("keeps search literal, debounces replacement and cancels pending text when cleared", async () => {
  const request = show([partyRow]);
  const search = await screen.findByRole("searchbox");
  fireEvent.change(search, { target: { value: "wrong" } });
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  fireEvent.change(search, { target: { value: "Jr. (Bob) 100%" } });
  await waitFor(() =>
    expect(request.mock.calls.some(([path]) => path.includes("100%25"))).toBe(
      true,
    ),
  );
  expect(request.mock.calls.some(([path]) => path.includes("wrong"))).toBe(
    false,
  );
  expect(changed.mock.lastCall?.[0].options.history).toBe("replace");
});

test("keeps a note typed while waiting for the record without guessing its giving or owner", async () => {
  const props = {
    Drawer: () => null,
    onClose: vi.fn(),
    onOpenGift: vi.fn(),
    open: false,
    record: null,
  };

  const view = render(
    <RecordDrawerHost
      {...props}
      pending={{ donorId: "donor-1", name: "Ada" }}
      refusedDonorId={null}
    />,
  );

  const note = await screen.findByRole("textbox", { name: "Add a note" });
  expect(screen.queryByText(/giving|owner/i)).toBeNull();
  fireEvent.change(note, { target: { value: "Call next week" } });
  view.rerender(<RecordDrawerHost {...props} refusedDonorId="donor-1" />);
  await screen.findByDisplayValue("Call next week");
});

test("toggles a descending header back to ascending and keeps both clicks in history", async () => {
  show([partyRow]);
  const header = () => screen.getByRole("columnheader", { name: /Name/ });
  await screen.findByRole("button", { name: "Ada" });
  const sort = () => within(header()).getByRole("button");
  fireEvent.click(sort());
  await screen.findByRole("button", { name: "Ada" });
  await waitFor(() =>
    expect(header().getAttribute("aria-sort")).toBe("descending"),
  );
  fireEvent.click(sort());
  await screen.findByRole("button", { name: "Ada" });
  await waitFor(() =>
    expect(header().getAttribute("aria-sort")).toBe("ascending"),
  );
  expect(changed.mock.lastCall?.[0].options.history).toBe("push");
});

const builtIn = {
  id: "90d39da8-cd85-43cd-97af-751f84d77ab5",
  name: "Active churches",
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
      and: [{ field: "lifecycleStatus", op: "in", value: ["active"] }],
    },
    sort: [{ field: "name", dir: "asc" }],
    columns: ["name", "lifecycleStatus"],
  },
};

const privateView = {
  ...builtIn,
  id: "2132683b-713b-4453-bd0c-c38258f6085d",
  name: "My district",
  position: null,
  systemKey: null,
  isSystem: false,
  definition: {
    ...builtIn.definition,
    filters: { and: [] },
    sort: [{ field: "lastTouchAt", dir: "desc" }],
    columns: ["name", "phone", "lastTouchAt"],
  },
};

const choices = {
  tableId: "crm.churches",
  views: [builtIn, privateView],
  defaultViewId: privateView.id,
  userDefaultViewId: privateView.id,
  tenantDefaultViewId: builtIn.id,
  canManageTenantDefaults: false,
};

const switcher = () => screen.getByRole("button", { name: /List views/ });

test("Find in CRM finds an archived person even with an active personal default", async () => {
  const email = "ada+contact@example.org";

  const address = new URL(
    buildCrmLinks(null, email)[0]?.href ?? "",
    location.origin,
  );

  const archived = { ...partyRow, email, lifecycleStatus: "archived" };
  show(
    [],
    address.search,
    "all",
    async (params) =>
      Response.json({
        rows:
          params.get("q") === email && params.get("filter") === '{"and":[]}'
            ? [archived]
            : [],
        hasMore: false,
        nextCursor: null,
        limit: 50,
      }),
    undefined,
    async () =>
      Response.json({
        ...choices,
        tableId: "crm.records",
        views: [
          { ...builtIn, name: "Active records" },
          { ...privateView, definition: builtIn.definition },
        ],
      }),
  );
  await screen.findByRole("button", { name: /List views/ });
  await expect(screen.findByText(archived.displayName)).resolves.toBeTruthy();
  expect(screen.getByRole("searchbox")).toHaveProperty("value", email);
});

test("applies only the caller's default within the church scope, including order and columns", async () => {
  const request = show(
    [partyRow],
    "",
    "churches",
    undefined,
    undefined,
    async () => Response.json(choices),
  );

  await screen.findByRole("button", { name: /List views.*My district/ });
  await screen.findByRole("columnheader", { name: /Phone/ });
  expect(screen.queryByRole("columnheader", { name: /Contacts/ })).toBeNull();
  expect(
    request.mock.calls.some(([path]) =>
      path.includes("/views?tableId=crm.churches"),
    ),
  ).toBe(true);

  const sent = request.mock.calls
    .filter(([path]) => path.includes("/parties?"))
    .map(([path]) => new URL(path, location.origin).searchParams);

  expect(sent.length).toBeGreaterThan(0);
  expect(sent.every((params) => params.get("scope") === "churches")).toBe(true);
  expect(sent.at(-1)?.get("sort")).toBe("lastTouchAt");
  expect(sent.at(-1)?.get("filter")).toBe('{"and":[]}');
  fireEvent.click(switcher());
  await screen.findByText("Chosen for the organization");
  expect(screen.queryByText(/Use for everyone/)).toBeNull();
  expect(screen.getByText("My default")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("menuitemradio", { name: /Active churches/ }),
  );
  await waitFor(() =>
    expect(switcher().textContent).toContain("Active churches"),
  );
  expect(changed.mock.lastCall?.[0].searchParams.get("view")).toBe(builtIn.id);
  expect(changed.mock.lastCall?.[0].searchParams.has("filter")).toBe(false);
});

test("marks changed filters, restores the view and only offers organization defaults to managers on built-ins", async () => {
  show(
    [partyRow],
    `?view=${builtIn.id}`,
    "churches",
    undefined,
    undefined,
    async () =>
      Response.json({
        ...choices,
        canManageTenantDefaults: true,
        tenantDefaultViewId: null,
      }),
  );
  await screen.findByRole("button", { name: /List views.*Active churches/ });
  fireEvent.click(screen.getByRole("button", { name: /Remove .*Active/ }));
  await screen.findByText("Changed");
  expect(screen.getByRole("button", { name: "Save as new" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Reset" }));
  await waitFor(() => expect(screen.queryByText("Changed")).toBeNull());
  expect(screen.getByRole("button", { name: /Remove .*Active/ })).toBeTruthy();
  fireEvent.click(switcher());
  await screen.findByRole("menuitem", { name: /Use for everyone/ });
  expect(screen.queryByRole("menuitem", { name: /Delete|Rename/ })).toBeNull();
});

test("keeps the list usable while views load and after a failure", async () => {
  const pending = Promise.withResolvers<Response>();
  show([partyRow], "", "all", undefined, undefined, () => pending.promise);
  await screen.findByRole("button", { name: "Ada" });
  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  expect(screen.getByRole("group", { name: "Tags" })).toBeTruthy();
  pending.resolve(Response.json({}, { status: 503 }));
  await screen.findByRole("button", { name: "Retry views" });
  expect(screen.getByRole("button", { name: "Ada" })).toBeTruthy();
});

test("keeps an inaccessible link's nested filters without revealing the private view", async () => {
  const filter = JSON.stringify({
    and: [{ or: [{ field: "tags", op: "any", value: ["Smith, (100%)"] }] }],
  });

  const request = show(
    [partyRow],
    `?${new URLSearchParams({ view: privateView.id, filter, sort: "createdAt:desc" })}`,
    "churches",
    undefined,
    undefined,
    async () =>
      Response.json({
        ...choices,
        views: [builtIn],
        defaultViewId: builtIn.id,
        userDefaultViewId: null,
      }),
  );

  await screen.findByText(/filters from the link/i);
  expect(screen.queryByText(privateView.name)).toBeNull();

  const last = request.mock.calls.findLast(([path]) =>
    path.includes("/parties?"),
  );

  const params = new URL(last?.[0] ?? "", location.origin).searchParams;
  expect(params.get("filter")).toBe(filter);
  expect(params.get("sort")).toBe("createdAt");
});

test.each(["deleted", "unusable"])(
  "explains a %s view and applies the first built-in, even if the user chose another default",
  async (reason) => {
    const id = "bbe194f6-aa0c-4719-96bf-bd7fb97698f5";

    const views =
      reason === "deleted"
        ? choices.views
        : [
            ...choices.views,
            {
              ...privateView,
              id,
              definition: null,
              code: "view_unusable",
              error: "This view can't be used any more",
            },
          ];

    const request = show(
      [partyRow],
      `?view=${id}`,
      "churches",
      undefined,
      undefined,
      async () => Response.json({ ...choices, views }),
    );

    await screen.findByText(
      reason === "deleted" ? /deleted/i : /can't be used/i,
    );
    expect(switcher().textContent).toContain("Active churches");

    const last = request.mock.calls.findLast(([path]) =>
      path.includes("/parties?"),
    );

    expect(
      new URL(last?.[0] ?? "", location.origin).searchParams.get("filter"),
    ).toBe(JSON.stringify(builtIn.definition.filters));
  },
);

test("allows a column edit on the first built-in after following a deleted link", async () => {
  show(
    [partyRow],
    "?view=bbe194f6-aa0c-4719-96bf-bd7fb97698f5",
    "churches",
    undefined,
    undefined,
    async () => Response.json(choices),
  );
  await screen.findByText(/deleted/i);
  fireEvent.click(screen.getByRole("button", { name: "Columns" }));
  fireEvent.click(
    await screen.findByRole("menuitemcheckbox", { name: "Phone" }),
  );
  await screen.findByText("Changed");
  expect(changed.mock.lastCall?.[0].searchParams.get("view")).toBe(builtIn.id);
  expect(changed.mock.lastCall?.[0].searchParams.get("columns")).toBe("phone");
});

test("saves column edits with the exact revision and keeps nested predicates", async () => {
  const filters = {
    and: [{ or: [{ field: "tags", op: "any", value: ["Friends, (100%)"] }] }],
  };

  const view = {
    ...privateView,
    definition: { ...privateView.definition, filters },
  };

  const updated = {
    ...view,
    definition: { ...view.definition, columns: ["name", "lastTouchAt"] },
  };

  let stored = view;

  const request = show(
    [partyRow],
    "",
    "churches",
    undefined,
    undefined,
    async (init) => {
      if (init?.method === "PUT") {
        stored = updated;

        return Response.json({ ok: true, view: updated });
      }

      return Response.json({ ...choices, views: [builtIn, stored] });
    },
  );

  await screen.findByRole("button", { name: /List views.*My district/ });
  fireEvent.click(screen.getByRole("button", { name: "Columns" }));
  fireEvent.click(
    await screen.findByRole("menuitemcheckbox", { name: "Phone" }),
  );
  await screen.findByText("Changed");
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  fireEvent.click(await screen.findByRole("button", { name: "Save" }));
  await screen.findByText("View saved.");
  expect(screen.queryByText("Changed")).toBeNull();
  expect(screen.queryByRole("columnheader", { name: /Phone/ })).toBeNull();
  const write = request.mock.calls.find(([, init]) => init?.method === "PUT");
  expect(write?.[0]).toBe(`/api/admin/crm/table-preferences/views/${view.id}`);
  const body = write?.[1]?.body;
  expect(JSON.parse(z.string().parse(body))).toEqual({
    tableId: "crm.churches",
    expectedUpdatedAt: view.updatedAt,
    definition: updated.definition,
  });
});

test("preserves a name, refreshes the revision and lets a second rename succeed after a conflict", async () => {
  const refreshed = {
    ...privateView,
    updatedAt: "2026-01-06T12:00:00.000456Z",
  };

  let puts = 0;
  let reads = 0;

  const request = show(
    [partyRow],
    "",
    "churches",
    undefined,
    undefined,
    async (init) => {
      if (init?.method === "PUT") {
        puts += 1;

        return puts === 1
          ? Response.json({ code: "view_changed" }, { status: 409 })
          : Response.json({
              ok: true,
              view: { ...refreshed, name: "New district" },
            });
      }

      reads += 1;

      return Response.json({
        ...choices,
        views: [builtIn, reads === 1 ? privateView : refreshed],
      });
    },
  );

  fireEvent.click(
    await screen.findByRole("button", { name: /List views.*My district/ }),
  );
  expect(screen.queryByText(/Use for everyone/)).toBeNull();
  fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const input = await screen.findByRole("textbox", { name: "View name" });
  fireEvent.change(input, { target: { value: "New district" } });
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));

  const dialog = screen.getByRole("dialog");

  await within(dialog).findByText(
    "This view was changed in another tab. Try again to replace it, or save yours as a new view.",
  );
  expect(
    within(dialog).getByRole("heading", { name: "Rename view" }),
  ).toBeTruthy();
  expect(input).toHaveProperty("value", "New district");
  expect(
    within(dialog).getByRole("button", { name: "Save as new" }),
  ).toBeTruthy();

  fireEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
  await screen.findByText("View renamed.");

  const writes = request.mock.calls.filter(
    ([, init]) => init?.method === "PUT",
  );

  expect(writes).toHaveLength(2);
  expect(JSON.parse(z.string().parse(writes[0]?.[1]?.body))).toEqual({
    tableId: "crm.churches",
    expectedUpdatedAt: privateView.updatedAt,
    name: "New district",
  });
  expect(JSON.parse(z.string().parse(writes[1]?.[1]?.body))).toEqual({
    tableId: "crm.churches",
    expectedUpdatedAt: refreshed.updatedAt,
    name: "New district",
  });
});

test("the shared loading screen never calls another list All records", () => {
  render(<CrmLoading />);
  expect(screen.queryByText("All records")).toBeNull();
  expect(screen.getByRole("status").getAttribute("aria-label")).not.toMatch(
    /all records/i,
  );
});

test.each([
  ["people", "person", "Person"],
  ["churches", "org", "Organization"],
  ["organizations", "org", "Organization"],
  ["households", "household", "Household"],
] as const)(
  "omits the redundant kind under the name on %s",
  async (scope, kind, label) => {
    show([{ ...partyRow, kind }], "", scope);
    const primary = await screen.findByRole("button", { name: /^Ada/ });
    expect(within(primary).queryByText(label)).toBeNull();
  },
);

test("keeps a space through the pause between first and last name", async () => {
  show([partyRow]);
  const input = await screen.findByRole("searchbox");
  fireEvent.change(input, { target: { value: "Jordan " } });
  await waitFor(() =>
    expect(changed.mock.lastCall?.[0].searchParams.get("q")).toBe("Jordan"),
  );
  expect(input).toHaveProperty("value", "Jordan ");
  fireEvent.change(input, {
    target: { value: `${input.getAttribute("value")}Hale` },
  });
  await waitFor(() =>
    expect(changed.mock.lastCall?.[0].searchParams.get("q")).toBe(
      "Jordan Hale",
    ),
  );
});

test("shows a filtered column, so filtered rows carry their cue", async () => {
  const filter = {
    and: [
      {
        or: [
          { field: "worker", op: "is", value: true },
          { field: "createdAt", op: "after", value: "2026-01-01T00:00:00Z" },
        ],
      },
    ],
  };

  show([partyRow], `?filter=${encodeURIComponent(JSON.stringify(filter))}`);
  await screen.findByRole("button", { name: "Ada" });

  for (const name of [/Worker/, /Created/, /Name/]) {
    expect(screen.getByRole("columnheader", { name })).toBeTruthy();
  }
});

test.each(["search", "filter", "order"])(
  "changing the %s forgets a shared cursor",
  async (action) => {
    const request = show([partyRow], `?after=${cursor(3)}`);
    await screen.findByRole("button", { name: "Ada" });
    expect(request.mock.calls.some(([url]) => url.includes("after="))).toBe(
      true,
    );

    if (action === "search") {
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "Ada" },
      });
    } else if (action === "filter") {
      fireEvent.click(screen.getByRole("button", { name: "Filters" }));
      fireEvent.click(screen.getByText("Across pages"));
    } else {
      fireEvent.click(
        within(screen.getByRole("columnheader", { name: /Name/ })).getByRole(
          "button",
        ),
      );
    }

    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    expect(changed.mock.lastCall?.[0].searchParams.has("after")).toBe(false);
    await waitFor(() =>
      expect(
        request.mock.calls.filter(
          ([path]) => path.includes("parties?") && !path.includes("after="),
        ),
      ).toHaveLength(1),
    );
  },
);

test("opening a donor menu does not open the donor row", async () => {
  show([partyRow]);
  fireEvent.click(
    await screen.findByRole("button", { name: "CRM actions for Ada" }),
  );
  await screen.findByRole("menuitem", { name: "Open details" });
  expect(open).not.toHaveBeenCalled();
});

test("clearing a failed search never announces an empty organization during the next request", async () => {
  const pending = Promise.withResolvers<Response>();

  const page = (rows: PartyListRow[]) =>
    Response.json({ rows, hasMore: false, nextCursor: null, limit: 50 });

  show([], "?q=missing", "all", async (params) =>
    params.has("q") ? page([]) : await pending.promise,
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Clear search and filters" }),
  );
  await waitFor(() =>
    expect(screen.getByRole("searchbox")).toHaveProperty("value", ""),
  );
  expect(screen.queryByText("No records yet")).toBeNull();
  pending.resolve(page([partyRow]));
  await screen.findByRole("button", { name: "Ada" });
  expect(screen.queryByText("No records yet")).toBeNull();
});

test("rejects partial years and out-of-range dates without sending filters or history", async () => {
  const request = show([partyRow]);
  await screen.findByRole("button", { name: "Ada" });
  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  const date = screen.getByLabelText("Created after");

  for (const label of ["Created (UTC)", "Updated (UTC)"]) {
    expect(screen.getByText(label).classList.contains("mb-1")).toBe(true);
  }

  expect(date.getAttribute("min")).toBe("1900-01-01");
  expect(date.getAttribute("max")).toBe("2100-12-31");

  for (const value of ["0002", "0020", "0202", "1899", "2101"]) {
    fireEvent.change(date, { target: { value: `${value}-12-01` } });
    expect(date.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toMatch(/1900.*2100/);
  }

  expect(changed).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledTimes(3);
  fireEvent.change(date, { target: { value: "2026-12-01" } });
  await screen.findByRole("button", {
    name: "Remove Created after Dec 1, 2026",
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(changed).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledTimes(4);
});

test("uses the UTC date for the chip and its accessible name across a midnight offset", async () => {
  const filter = {
    and: [
      {
        field: "lastTouchAt",
        op: "before",
        value: "2026-12-02T00:30:00+02:00",
      },
    ],
  };

  show([partyRow], `?filter=${encodeURIComponent(JSON.stringify(filter))}`);

  const chip = await screen.findByRole("button", {
    name: "Remove Updated before Dec 1, 2026",
  });

  expect(chip.textContent).toContain("Dec 1, 2026");
});

test("sends a protected row, name and actions to its safe destination on a table or card", async () => {
  const records = [
    {
      ...partyRow,
      id: "worker",
      donorId: null,
      isWorker: true,
      workerId: "job",
      displayName: "Public alias",
      tags: null,
    },
    {
      ...partyRow,
      id: "merged",
      donorId: null,
      email: null,
      displayName: "Name withheld",
      tags: null,
      lifecycleStatus: "merged" as const,
    },
  ];

  for (const width of [1440, 390]) {
    vi.stubGlobal("innerWidth", width);
    show(records);
    const link = await screen.findByRole("link", { name: /Public alias/ });
    expect(link.getAttribute("href")).toBe("/workers/job");
    expect(link.title).toBe("Public alias");

    if (width === 1440) {
      const row = link.closest("tr");

      if (!row) {
        throw new Error("Missing table row");
      }

      const cell = within(row).getAllByRole("cell")[1];

      if (!cell) {
        throw new Error("Missing table cell");
      }

      fireEvent.click(cell);
    }

    expect(router.push.mock.lastCall?.[0]).toBe(
      width === 1440 ? "/workers/job" : undefined,
    );
    router.push.mockClear();
    fireEvent.click(
      screen.getByRole("button", { name: "CRM actions for Public alias" }),
    );
    const item = await screen.findByRole("menuitem", { name: "Open worker" });
    expect(item.getAttribute("href")).toBe("/workers/job");
    expect(screen.queryByRole("menuitem", { name: "Open details" })).toBeNull();
    fireEvent.keyDown(item, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(open).not.toHaveBeenCalled();

    const unlinked = screen.getByText("Name withheld");
    expect(screen.queryByRole("link", { name: /Name withheld/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "CRM actions for Name withheld" }),
    ).toBeNull();

    if (width === 1440) {
      const unlinkedRow = unlinked.closest("tr");

      if (!unlinkedRow) {
        throw new Error("Missing unlinked table row");
      }

      const cell = within(unlinkedRow).getAllByRole("cell")[1];

      if (!cell) {
        throw new Error("Missing unlinked table cell");
      }

      fireEvent.click(cell);
    }

    expect(router.push).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();

    cleanup();
  }
});

test.each([
  ["Portal: linked first", "hasLogin:desc", "Portal linked"],
  ["Workers first", "isWorker:desc", "Worker"],
  ["Created: oldest", "createdAt:asc", "Created Jan 1, 2026"],
  ["Updated: newest", "lastTouchAt:desc", "Updated Jan 3, 2026"],
])(
  "orders phone cards by %s with a matching line",
  async (label, order, line) => {
    vi.stubGlobal("innerWidth", 390);
    show([
      {
        ...partyRow,
        isWorker: true,
        hasLogin: true,
        lastTouchAt: "2026-01-03T12:00:00Z",
      },
    ]);
    await screen.findByRole("list", { name: "CRM records" });
    fireEvent.click(screen.getByRole("combobox", { name: "Sort records" }));
    const option = await screen.findByRole("option", { name: label });
    fireEvent.pointerDown(option, { pointerType: "mouse", buttons: 1 });
    fireEvent.click(option);
    await waitFor(() =>
      expect(changed.mock.lastCall?.[0].searchParams.get("sort")).toBe(order),
    );
    await screen.findByText(line);
  },
);

test("says one member on a household card", async () => {
  vi.stubGlobal("innerWidth", 390);
  show([{ ...partyRow, kind: "household", memberCount: 1 }], "", "households");
  await screen.findByRole("list", { name: "CRM records" });
  expect(screen.getByText("1 member")).toBeTruthy();
});

test("a full window starts again at the preceding page when moving earlier", async () => {
  const after = cursor(20);

  const pages = Array.from({ length: 20 }, (_, i) => ({
    rows: [{ ...partyRow, id: `p-${i}`, displayName: `Row ${i + 20}` }],
    limit: 50,
    hasMore: true,
    nextCursor: cursor(21 + i),
  }));

  getQueryClient().setQueryData(
    ["admin", "crm", "records", "listing", { ...activePartyQuery, after }],
    {
      pages,
      pageParams: pages.map((_, i) => ({
        after: cursor(i + 20),
        earlier: i === 0 ? [cursor(18), cursor(19)] : [],
      })),
    },
  );

  const request = show([], `?after=${after}`, "all", async (params) => {
    const page = params.get("after") === cursor(19) ? 19 : 18;

    return Response.json({
      rows: [{ ...partyRow, displayName: `Row ${page}`, id: `p-${page}` }],
      limit: 50,
      hasMore: page === 18,
      nextCursor: page === 18 ? cursor(19) : null,
    });
  });

  const earlier = () =>
    screen.getByRole("button", { name: "Show earlier records" });

  await screen.findByRole("button", { name: "Show the next records" });
  fireEvent.click(earlier());
  const previous = await screen.findByRole("button", { name: "Row 19" });
  await waitFor(() => expect(document.activeElement).toBe(previous));
  expect(screen.queryByText("Row 20")).toBeNull();
  expect(changed.mock.lastCall?.[0].searchParams.get("after")).toBe(cursor(19));
  fireEvent.click(earlier());
  const first = await screen.findByRole("button", { name: "Row 18" });
  await waitFor(() => expect(document.activeElement).toBe(first));
  expect(screen.getByRole("button", { name: "Row 19" })).toBeTruthy();
  expect(
    request.mock.calls.some(([path]) => path.includes(`after=${cursor(18)}`)),
  ).toBe(true);
  expect(changed.mock.lastCall?.[0].searchParams.get("after")).toBe(cursor(18));
});

test.each([1440, 390])(
  "ends twenty pages with a manual window change and focuses its first record at %i",
  async (width) => {
    vi.stubGlobal("innerWidth", width);

    const pages = Array.from({ length: 20 }, (_, i) => ({
      rows: [{ ...partyRow, id: `party-${i}`, displayName: `Row ${i}` }],
      limit: 50,
      hasMore: true,
      nextCursor: cursor(i + 1),
    }));

    getQueryClient().setQueryData(
      ["admin", "crm", "records", "listing", activePartyQuery],
      {
        pages,
        pageParams: pages.map((_, i) => ({
          after: i === 0 ? null : cursor(i),
          earlier: [],
        })),
      },
    );

    const request = show([partyRow], "", "all", async (params) => {
      const nextWindow = params.get("after") === cursor(20);

      const row = nextWindow
        ? partyRow
        : { ...partyRow, id: "preceding", displayName: "Previous" };

      return Response.json({
        rows: [row],
        limit: 50,
        hasMore: !nextWindow,
        nextCursor: nextWindow ? null : cursor(20),
      });
    });

    const next = await screen.findByRole("button", {
      name: "Show the next records",
    });

    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(screen.getByText("20 records shown")).toBeTruthy();
    expect(request.mock.calls.some(([path]) => path.includes("parties?"))).toBe(
      false,
    );
    fireEvent.click(next);
    const first = await screen.findByRole("button", { name: "Ada" });
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(changed.mock.lastCall?.[0].options.history).toBe("push");
    expect(changed.mock.lastCall?.[0].searchParams.get("after")).toBe(
      cursor(20),
    );
    expect(
      request.mock.calls.some(([path]) => path.includes(`after=${cursor(20)}`)),
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Show earlier records" }),
    );
    const previous = await screen.findByRole("button", { name: "Previous" });
    await waitFor(() => expect(document.activeElement).toBe(previous));
    expect(changed.mock.lastCall?.[0].searchParams.get("after")).toBe(
      cursor(19),
    );
    expect(screen.getByRole("button", { name: "Ada" })).toBeTruthy();
  },
);

test.each([
  "all",
  "people",
  "churches",
  "organizations",
  "households",
] as const)(
  "offers relevant search terms and worker filters on %s",
  async (scope) => {
    const filter = JSON.stringify({
      and: [{ field: "worker", op: "is", value: true }],
    });

    show([partyRow], `?filter=${encodeURIComponent(filter)}`, scope);
    await screen.findByRole("button", { name: "Remove Worker: Yes" });
    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    expect(Boolean(screen.queryByRole("group", { name: "Worker" }))).toBe(
      scope === "all" || scope === "people",
    );
    expect(screen.getByRole("searchbox").getAttribute("placeholder")).toBe(
      scope === "households" ? "Household name" : "Name, email or phone",
    );
  },
);

test.each([
  ["all", "records"],
  ["people", "people"],
  ["churches", "churches"],
  ["organizations", "organizations"],
  ["households", "households"],
] as const)(
  "distinguishes an empty %s list from a user filter",
  async (scope, noun) => {
    show([], "", scope, undefined, []);
    await screen.findByText(`No ${noun} yet`);
    expect(
      screen.queryByRole("button", {
        name: /Reset|Clear filters|Clear search|Remove Status|Show all/,
      }),
    ).toBeNull();
    expect(screen.queryByText("No matching records")).toBeNull();
  },
);

test("offers all churches when the only records are archived", async () => {
  const request = show([], "", "churches", undefined, ["archived"]);
  await screen.findByText("No active churches");
  fireEvent.click(screen.getByRole("button", { name: "Show all churches" }));
  await waitFor(() =>
    expect(changed.mock.lastCall?.[0].searchParams.get("filter")).toBe(
      '{"and":[]}',
    ),
  );
  expect(
    request.mock.calls.some(
      ([url]) =>
        url.includes("parties?") &&
        new URL(url, location.origin).searchParams.get("filter") ===
          '{"and":[]}',
    ),
  ).toBe(true);
});

test("still offers to clear a typed search when the scope has no records", async () => {
  show([], "?q=Park", "churches", undefined, []);
  await screen.findByText("No matching records");
  expect(
    screen.getByRole("button", { name: "Clear search and filters" }),
  ).toBeTruthy();
});

function pause(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

test.each([
  ["700 ms late", 700, false],
  ["900 ms late", 900, false],
  ["failed", 0, true],
])(
  "keeps focus in the search box while typing after Show earlier records (%s)",
  async (_label, delay, fail) => {
    const client = getQueryClient();
    const original = client.getDefaultOptions();
    client.setDefaultOptions({
      ...original,
      queries: { ...original.queries, retry: false },
    });

    try {
      let shouldFail = fail;

      show([], `?after=${cursor(1)}`, "all", async (params) => {
        if (params.get("after") === cursor(1)) {
          return Response.json({
            rows: [{ ...partyRow, id: "second", displayName: "Second" }],
            limit: 50,
            hasMore: false,
            nextCursor: null,
          });
        }

        if (shouldFail) {
          return Response.json({ error: "Unavailable" }, { status: 500 });
        }

        if (delay && !params.get("q")) {
          await pause(delay);
        }

        const label = params.get("q") || "First";

        return Response.json({
          rows: [{ ...partyRow, id: `row-${label}`, displayName: label }],
          limit: 50,
          hasMore: false,
          nextCursor: null,
        });
      });

      await screen.findByRole("button", { name: "Second" });

      const earlier = screen.getByRole("button", {
        name: "Show earlier records",
      });

      earlier.focus();
      fireEvent.click(earlier);

      if (fail) {
        await screen.findByRole("alert");
        shouldFail = false;
      }

      const box = screen.getByRole<HTMLInputElement>("searchbox");
      box.focus();

      let typed = "";

      for (const character of "Row 0001") {
        if (document.activeElement === box) {
          typed += character;
          fireEvent.change(box, { target: { value: typed } });
        }

        await pause(120);
      }

      await screen.findByRole("button", { name: "Row 0001" });
      await pause(150);
      expect(box.value).toBe("Row 0001");
      expect(document.activeElement).toBe(box);
      expect(changed.mock.lastCall?.[0].searchParams.get("q")).toBe("Row 0001");
    } finally {
      client.setDefaultOptions(original);
    }
  },
);

test("drops the focus target when focus moves elsewhere, a filter changes, or the request fails", async () => {
  const client = getQueryClient();
  const original = client.getDefaultOptions();
  client.setDefaultOptions({
    ...original,
    queries: { ...original.queries, retry: false },
  });

  try {
    const late = Promise.withResolvers<Response>();

    show([], `?after=${cursor(1)}`, "all", async (params) => {
      if (params.get("after") === cursor(1)) {
        return Response.json({
          rows: [{ ...partyRow, id: "second", displayName: "Second" }],
          limit: 50,
          hasMore: false,
          nextCursor: null,
        });
      }

      return await late.promise;
    });

    await screen.findByRole("button", { name: "Second" });

    const earlier = screen.getByRole("button", {
      name: "Show earlier records",
    });

    earlier.focus();
    fireEvent.click(earlier);

    const filters = screen.getByRole("button", { name: "Filters" });
    filters.focus();
    late.resolve(
      Response.json({
        rows: [{ ...partyRow, id: "first", displayName: "First" }],
        limit: 50,
        hasMore: false,
        nextCursor: null,
      }),
    );
    await screen.findByRole("button", { name: "First" });
    expect(document.activeElement).toBe(filters);

    cleanup();
    getQueryClient().clear();

    let failFirst = true;

    show([], `?after=${cursor(1)}`, "all", async (params) => {
      if (params.get("after") === cursor(1)) {
        return Response.json({
          rows: [{ ...partyRow, id: "second", displayName: "Second" }],
          limit: 50,
          hasMore: false,
          nextCursor: null,
        });
      }

      if (failFirst) {
        return Response.json({ error: "Unavailable" }, { status: 500 });
      }

      return Response.json({
        rows: [{ ...partyRow, id: "first", displayName: "First" }],
        limit: 50,
        hasMore: false,
        nextCursor: null,
      });
    });

    await screen.findByRole("button", { name: "Second" });

    const earlierAgain = screen.getByRole("button", {
      name: "Show earlier records",
    });

    earlierAgain.focus();
    fireEvent.click(earlierAgain);
    await screen.findByRole("alert");

    failFirst = false;
    const retry = screen.getByRole("button", { name: "Retry" });
    fireEvent.click(retry);
    const first = await screen.findByRole("button", { name: "First" });
    expect(document.activeElement).not.toBe(first);

    cleanup();
    getQueryClient().clear();

    const slow = Promise.withResolvers<Response>();

    show([], `?after=${cursor(1)}`, "all", async (params) => {
      if (params.get("after") === cursor(1)) {
        return Response.json({
          rows: [{ ...partyRow, id: "second", displayName: "Second" }],
          limit: 50,
          hasMore: false,
          nextCursor: null,
        });
      }

      if (params.get("filter")?.includes("Across pages")) {
        return Response.json({
          rows: [{ ...partyRow, id: "filtered", displayName: "Filtered" }],
          limit: 50,
          hasMore: false,
          nextCursor: null,
        });
      }

      return await slow.promise;
    });

    await screen.findByRole("button", { name: "Second" });

    const earlierThird = screen.getByRole("button", {
      name: "Show earlier records",
    });

    earlierThird.focus();
    fireEvent.click(earlierThird);
    fireEvent.click(screen.getByRole("button", { name: "Filters" }));
    fireEvent.click(screen.getByText("Across pages"));
    const filtered = await screen.findByRole("button", { name: "Filtered" });
    expect(document.activeElement).not.toBe(filtered);
  } finally {
    client.setDefaultOptions(original);
  }
});

function showWithHistory(
  initial: string,
  read: (params: URLSearchParams) => Promise<Response>,
  scope: PartyScope = "all",
) {
  const history = { entries: [initial], index: 0 };
  const listeners = new Set<() => void>();

  function notify() {
    for (const listener of listeners) {
      listener();
    }
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  }

  const request = vi.fn(async (path: string) => {
    if (path.includes("/table-preferences")) {
      return Response.json({}, { status: 503 });
    }

    if (path.includes("/facets?")) {
      return Response.json({
        tags: ["Across pages"],
        lifecycleStatuses: ["active", "archived"],
        kinds: ["person", null],
        orgTypes: ["school", null],
      });
    }

    return await read(new URL(path, location.origin).searchParams);
  });

  vi.stubGlobal("fetch", request);

  function Navigated() {
    const address = useSyncExternalStore(
      subscribe,
      () => history.entries[history.index] ?? "",
    );

    return (
      <AppRouterContext.Provider value={router}>
        <QueryProvider>
          <NuqsTestingAdapter
            hasMemory
            searchParams={address}
            onUrlUpdate={(event) => {
              changed(event);

              if (event.options.history === "replace") {
                history.entries[history.index] = event.queryString;
              } else {
                history.entries = [
                  ...history.entries.slice(0, history.index + 1),
                  event.queryString,
                ];
                history.index = history.entries.length - 1;
              }

              notify();
            }}
          >
            <List scope={scope} />
          </NuqsTestingAdapter>
        </QueryProvider>
      </AppRouterContext.Provider>
    );
  }

  render(<Navigated />);

  return {
    request,
    back: () => {
      history.index = Math.max(0, history.index - 1);
      act(notify);
    },
    forward: () => {
      history.index = Math.min(history.entries.length - 1, history.index + 1);
      act(notify);
    },
  };
}

function fullWindowPages(startPage: number) {
  return Array.from({ length: 20 }, (_, i) => ({
    rows: [
      {
        ...partyRow,
        id: `p-${startPage + i}`,
        displayName: `Row ${startPage + i}`,
      },
    ],
    limit: 50,
    hasMore: true,
    nextCursor: cursor(startPage + i + 1),
  }));
}

function pageByCursor(params: URLSearchParams, lastPage = 40) {
  const after = params.get("after");

  const index = after
    ? Array.from({ length: lastPage + 5 }, (_, i) => i).find(
        (i) => cursor(i) === after,
      )
    : 0;

  const page = index ?? 0;

  return Response.json({
    rows: [{ ...partyRow, id: `p-${page}`, displayName: `Row ${page}` }],
    limit: 50,
    hasMore: page < lastPage,
    nextCursor: page < lastPage ? cursor(page + 1) : null,
  });
}

async function clickEarlier() {
  const button = await screen.findByRole("button", {
    name: "Show earlier records",
  });

  await waitFor(() => expect(button).toHaveProperty("disabled", false));
  fireEvent.click(button);
}

test("scrolling behind a dead link does not publish a cursor", async () => {
  const pages = fullWindowPages(0);
  getQueryClient().setQueryData(
    ["admin", "crm", "records", "listing", activePartyQuery],
    {
      pages,
      pageParams: pages.map((_, i) => ({
        after: i === 0 ? null : cursor(i),
        earlier: [],
      })),
    },
  );

  vi.stubGlobal("fetch", async (path: string) =>
    path.includes("/table-preferences")
      ? Response.json({ ...choices, tableId: "crm.records" })
      : Response.json({
          tags: [],
          lifecycleStatuses: [],
          kinds: [],
          orgTypes: [],
        }),
  );

  const { result } = renderHook(() => usePartyList("all"), {
    wrapper: ({ children }) => (
      <QueryProvider>
        <NuqsTestingAdapter
          hasMemory
          searchParams="?view=11111111-2222-4333-8444-555555555555"
          onUrlUpdate={changed}
        >
          {children}
        </NuqsTestingAdapter>
      </QueryProvider>
    ),
  });

  await waitFor(() => expect(result.current.views.fallback).toBe(true));
  expect(result.current.grid.cursorFor(1)).toBe(cursor(1));
  vi.useFakeTimers();

  try {
    await act(async () => {
      result.current.scroll(1);
      await vi.runOnlyPendingTimersAsync();
    });
    expect(changed).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test.each(["a deleted link", "an unusable default"])(
  "opens the next window behind %s",
  async (reason) => {
    const pages = fullWindowPages(0);
    getQueryClient().setQueryData(
      ["admin", "crm", "records", "listing", activePartyQuery],
      {
        pages,
        pageParams: pages.map((_, i) => ({
          after: i === 0 ? null : cursor(i),
          earlier: [],
        })),
      },
    );

    const unavailable = {
      ...privateView,
      definition: null,
      code: "view_unusable",
      error: "This view can't be used any more",
    };

    show(
      [],
      reason === "a deleted link"
        ? "?view=11111111-2222-4333-8444-555555555555&columns=-email"
        : "",
      "all",
      async (params) => pageByCursor(params, 20),
      undefined,
      async () =>
        Response.json({
          ...choices,
          tableId: "crm.records",
          views: [builtIn, unavailable],
        }),
    );
    await screen.findByText(
      reason === "a deleted link" ? /deleted/i : /can't be used/i,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Show the next records" }),
    );
    await screen.findByRole("button", { name: "Row 20" });
    const address = changed.mock.lastCall?.[0].searchParams;
    expect(address?.get("view")).toBe(builtIn.id);
    expect(address?.get("after")).toBe(cursor(20));
    expect(address?.has("columns")).toBe(false);
  },
);

test("returns to the preceding page after Back and Forward, and empties known starts on filter change", async () => {
  const pages = fullWindowPages(0);

  getQueryClient().setQueryData(
    ["admin", "crm", "records", "listing", activePartyQuery],
    {
      pages,
      pageParams: pages.map((_, i) => ({
        after: i === 0 ? null : cursor(i),
        earlier: [],
      })),
    },
  );

  const nav = showWithHistory("", async (params) => pageByCursor(params, 20));

  fireEvent.click(
    await screen.findByRole("button", { name: "Show the next records" }),
  );
  await screen.findByRole("button", { name: "Row 20" });

  nav.back();
  await screen.findByRole("button", { name: "Row 0" });

  nav.forward();
  await screen.findByRole("button", { name: "Row 20" });

  await clickEarlier();
  await screen.findByRole("button", { name: "Row 19" });
  expect(changed.mock.lastCall?.[0].searchParams.get("after")).toBe(cursor(19));

  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  fireEvent.click(screen.getByText("Across pages"));
  await waitFor(() =>
    expect(changed.mock.lastCall?.[0].searchParams.has("filter")).toBe(true),
  );

  nav.back();
  await screen.findByRole("button", { name: "Row 19" });

  await clickEarlier();
  await screen.findByRole("button", { name: "Row 0" });
  expect(changed.mock.lastCall?.[0].searchParams.has("after")).toBe(false);
});

test("keeps positions before window two across window three and slices them on Back", async () => {
  const pages = fullWindowPages(0);

  getQueryClient().setQueryData(
    ["admin", "crm", "records", "listing", activePartyQuery],
    {
      pages,
      pageParams: pages.map((_, i) => ({
        after: i === 0 ? null : cursor(i),
        earlier: [],
      })),
    },
  );

  const nav = showWithHistory("", async (params) => pageByCursor(params, 40));

  fireEvent.click(
    await screen.findByRole("button", { name: "Show the next records" }),
  );
  await screen.findByRole("button", { name: "Row 20" });

  const viewport = document.querySelector(
    '[data-slot="data-grid-table-viewport"]',
  );

  for (let page = 21; page <= 39; page += 1) {
    if (viewport) {
      fireEvent.scroll(viewport, { target: { scrollTop: 0 } });
    }

    await screen.findByRole("button", { name: `Row ${page}` });
  }

  fireEvent.click(
    await screen.findByRole("button", { name: "Show the next records" }),
  );
  await screen.findByRole("button", { name: "Row 40" });

  nav.back();
  await screen.findByRole("button", { name: "Row 20" });

  nav.forward();
  await screen.findByRole("button", { name: "Row 40" });

  await clickEarlier();
  await screen.findByRole("button", { name: "Row 39" });
  expect(changed.mock.lastCall?.[0].searchParams.get("after")).toBe(cursor(39));

  nav.back();
  await screen.findByRole("button", { name: "Row 20" });

  await clickEarlier();
  await screen.findByRole("button", { name: "Row 19" });
  expect(changed.mock.lastCall?.[0].searchParams.get("after")).toBe(cursor(19));
});

test("disables Show the next records while the list is updating", async () => {
  const pages = fullWindowPages(0);

  getQueryClient().setQueryData(
    ["admin", "crm", "records", "listing", activePartyQuery],
    {
      pages,
      pageParams: pages.map((_, i) => ({
        after: i === 0 ? null : cursor(i),
        earlier: [],
      })),
    },
  );

  const pendingRefresh = Promise.withResolvers<Response>();

  const request = show([], "", "all", async (params) => {
    if (params.get("after") === null) {
      return await pendingRefresh.promise;
    }

    return pageByCursor(params);
  });

  const next = await screen.findByRole("button", {
    name: "Show the next records",
  });

  expect(next).toHaveProperty("disabled", false);
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await screen.findByText("Updating records…");
  expect(next).toHaveProperty("disabled", true);
  fireEvent.click(next);
  expect(changed).not.toHaveBeenCalled();
  expect(
    request.mock.calls.some(([path]) => path.includes(`after=${cursor(20)}`)),
  ).toBe(false);

  pendingRefresh.resolve(
    Response.json({
      rows: [{ ...partyRow, id: "p-0", displayName: "Row 0" }],
      limit: 50,
      hasMore: true,
      nextCursor: cursor(1),
    }),
  );
  await waitFor(() =>
    expect(screen.queryByText("Updating records…")).toBeNull(),
  );
  expect(
    screen.getByRole("button", { name: "Show the next records" }),
  ).toHaveProperty("disabled", false);
});
