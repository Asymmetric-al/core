// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/crm"}
import { Activity, useSyncExternalStore } from "react";
import { MCProvider } from "@asym/lib/mission-control/context";
import { Toaster } from "@asym/ui/components/shadcn/sonner";
import { toast } from "sonner";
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
import type { ReactNode } from "react";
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
import { useKindSelection } from "../../../../../apps/admin/app/(app)/crm/use-kind-selection";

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
  {
    manage = true,
    post,
    read,
    lifecycleStatuses = ["active", "archived"],
    preferences = async () => Response.json({}, { status: 503 }),
  }: {
    manage?: boolean;
    post?: (body: string) => Response | Promise<Response>;
    read?: (params: URLSearchParams) => Promise<Response>;
    lifecycleStatuses?: string[];
    preferences?: (init?: RequestInit) => Promise<Response>;
  } = {},
) {
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.includes("/table-preferences")) {
      return await preferences(init);
    }

    if (
      path.endsWith("/kind") &&
      post &&
      init?.body !== undefined &&
      init.method === "POST"
    ) {
      return await post(z.string().parse(init.body));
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

  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path === "/api/auth/session" && init?.method === "GET"
      ? Response.json({ user: { id: "crm-staff", email: null } })
      : request(path, init),
  );
  render(
    <AppRouterContext.Provider value={router}>
      <QueryProvider>
        <NuqsTestingAdapter
          hasMemory
          searchParams={searchParams}
          onUrlUpdate={changed}
        >
          <MCProvider
            initialState={{
              user: null,
              tenant: null,
              role: "staff",
              capabilities: manage ? ["admin.crm.manage"] : [],
            }}
          >
            <List scope={scope} />
          </MCProvider>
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
  toast.dismiss();
  cleanup();

  for (const region of document.querySelectorAll("[data-ui-sdk-announcer]")) {
    region.remove();
  }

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

test("links a household to relationships and a worker by assignment", async () => {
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
    (
      await screen.findByRole("link", { name: /Show relationships/ })
    ).getAttribute("href"),
  ).toBe("/crm/relationships?party=party-1");
  expect(
    screen.getByRole("link", { name: /Public alias/ }).getAttribute("href"),
  ).toBe("/workers/assignment");
});

test("moves keyboard focus with arrow keys across donor, household, and worker rows", async () => {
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

  const householdLink = screen.getByRole("link", {
    name: /Cedar Household/,
  });

  const workerLink = screen.getByRole("link", { name: /Jordan Worker/ });

  expect(householdLink.getAttribute("href")).toBe(
    "/crm/relationships?party=household-row",
  );

  donorButton.focus();
  expect(document.activeElement).toBe(donorButton);

  fireEvent.keyDown(donorButton, { key: "ArrowDown" });
  await waitFor(() => expect(document.activeElement).toBe(householdLink));
  expect(householdLink.hasAttribute("data-grid-row-primary")).toBe(true);

  fireEvent.keyDown(householdLink, { key: "ArrowDown" });
  await waitFor(() => expect(document.activeElement).toBe(workerLink));

  fireEvent.keyDown(workerLink, { key: "ArrowUp" });
  await waitFor(() => expect(document.activeElement).toBe(householdLink));

  fireEvent.keyDown(householdLink, { key: "ArrowUp" });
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
  show([], address.search, "all", {
    read: async (params) =>
      Response.json({
        rows:
          params.get("q") === email && params.get("filter") === '{"and":[]}'
            ? [archived]
            : [],
        hasMore: false,
        nextCursor: null,
        limit: 50,
      }),
    preferences: async () =>
      Response.json({
        ...choices,
        tableId: "crm.records",
        views: [
          { ...builtIn, name: "Active records" },
          { ...privateView, definition: builtIn.definition },
        ],
      }),
  });
  await screen.findByRole("button", { name: /List views/ });
  await expect(screen.findByText(archived.displayName)).resolves.toBeTruthy();
  expect(screen.getByRole("searchbox")).toHaveProperty("value", email);
});

test("applies only the caller's default within the church scope, including order and columns", async () => {
  const request = show([partyRow], "", "churches", {
    preferences: async () => Response.json(choices),
  });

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
  show([partyRow], `?view=${builtIn.id}`, "churches", {
    preferences: async () =>
      Response.json({
        ...choices,
        canManageTenantDefaults: true,
        tenantDefaultViewId: null,
      }),
  });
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
  show([partyRow], "", "all", { preferences: () => pending.promise });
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
    {
      preferences: async () =>
        Response.json({
          ...choices,
          views: [builtIn],
          defaultViewId: builtIn.id,
          userDefaultViewId: null,
        }),
    },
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

    const request = show([partyRow], `?view=${id}`, "churches", {
      preferences: async () => Response.json({ ...choices, views }),
    });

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
  show([partyRow], "?view=bbe194f6-aa0c-4719-96bf-bd7fb97698f5", "churches", {
    preferences: async () => Response.json(choices),
  });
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

  const request = show([partyRow], "", "churches", {
    preferences: async (init) => {
      if (init?.method === "PUT") {
        stored = updated;

        return Response.json({ ok: true, view: updated });
      }

      return Response.json({ ...choices, views: [builtIn, stored] });
    },
  });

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

  const request = show([partyRow], "", "churches", {
    preferences: async (init) => {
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
  });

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

const unclassified = [
  { ...partyRow, kind: null, id: "57000000-0000-4000-8000-000000000001" },
  {
    ...partyRow,
    kind: null,
    id: "57000000-0000-4000-8000-000000000002",
    displayName: "River",
  },
] satisfies [PartyListRow, PartyListRow];

const unknownKind = { field: "kind", op: "in", value: [null] };
const kindAddress = `?filter=${JSON.stringify({ and: [unknownKind] })}`;

test("announces every answer even when two consecutive single-record saves read the same", async () => {
  show(unclassified, kindAddress, "all", {
    post: (body) => {
      const { partyIds } = z
        .object({ partyIds: z.array(z.string()) })
        .parse(JSON.parse(body));

      return Response.json({
        outcome: "done",
        records: partyIds.map((partyId) => ({ partyId, outcome: "changed" })),
      });
    },
  });

  await screen.findByRole("checkbox", { name: "Select Ada" });

  const announcer = document.querySelector('[data-ui-sdk-announcer=""]');

  if (!announcer) {
    throw new Error("Missing polite status announcer");
  }

  const spoken: string[] = [];

  const observer = new MutationObserver(() => {
    const text = announcer.textContent?.trim();

    if (text) {
      spoken.push(text);
    }
  });

  observer.observe(announcer, {
    childList: true,
    characterData: true,
    subtree: true,
  });

  try {
    fireEvent.click(
      screen.getByRole("button", { name: "CRM actions for Ada" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Mark as a person" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark as a person" }),
    );
    await waitFor(
      () =>
        expect(
          spoken.filter((entry) => entry === "1 record is a person now."),
        ).toHaveLength(1),
      { timeout: 3000 },
    );

    fireEvent.click(
      screen.getByRole("button", { name: "CRM actions for River" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Mark as a person" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark as a person" }),
    );
    await waitFor(
      () =>
        expect(
          spoken.filter((entry) => entry === "1 record is a person now."),
        ).toHaveLength(2),
      { timeout: 4000 },
    );
  } finally {
    observer.disconnect();
  }
});

test("closes an unsent bulk or row-menu question when one of its records leaves the list, while keeping a saving question open", async () => {
  const sage = {
    ...unclassified[0],
    id: crypto.randomUUID(),
    displayName: "Sage",
  };

  let currentRows = [unclassified[0], unclassified[1], sage];
  const held = Promise.withResolvers<Response>();
  const post = vi.fn(() => held.promise);
  const spoken: string[] = [];

  const observer = new MutationObserver(() => {
    const region = document.querySelector('[data-ui-sdk-announcer=""]');
    const text = region?.textContent?.trim();

    if (text && spoken.at(-1) !== text) {
      spoken.push(text);
    }
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  try {
    show([], kindAddress, "all", {
      post,
      read: async () =>
        Response.json({
          rows: currentRows,
          hasMore: false,
          nextCursor: null,
          limit: 50,
        }),
    });

    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Select Ada" }),
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Select River" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
    await screen.findByRole("alertdialog", {
      name: "Mark 2 records as people?",
    });

    currentRows = [unclassified[0], sage];
    await act(async () => {
      await getQueryClient().refetchQueries();
    });

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    const firstBox = await screen.findByRole("region", {
      name: "Record kind results",
    });

    expect(
      within(firstBox).getByText(
        "The list changed before you confirmed. Nothing was marked.",
      ),
    ).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(firstBox));
    await waitFor(
      () =>
        expect(
          spoken.filter(
            (text) =>
              text ===
              "The list changed before you confirmed. Nothing was marked.",
          ),
        ).toHaveLength(1),
      { timeout: 3000 },
    );
    expect(screen.getByText("1 record selected")).toBeTruthy();
    expect(
      screen
        .getByRole("checkbox", { name: "Select Ada" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(post).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "CRM actions for Sage" }),
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Mark as a church" }),
    );
    await screen.findByRole("alertdialog", { name: "Mark Sage as a church?" });

    currentRows = [unclassified[0]];
    await act(async () => {
      await getQueryClient().refetchQueries();
    });

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    const secondBox = await screen.findByRole("region", {
      name: "Record kind results",
    });

    expect(
      within(secondBox).getByText(
        "The list changed before you confirmed. Nothing was marked.",
      ),
    ).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(secondBox));
    expect(screen.getByText("1 record selected")).toBeTruthy();
    expect(post).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark as a person" }),
    );

    const savingDialog = await screen.findByRole("alertdialog");
    await waitFor(() =>
      expect(within(savingDialog).getByText("Saving…")).toBeTruthy(),
    );

    currentRows = [];
    await act(async () => {
      await getQueryClient().refetchQueries();
    });

    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(within(savingDialog).getByText("Saving…")).toBeTruthy();
    expect(
      screen.queryByRole("region", { name: "Record kind results" }),
    ).toBeNull();

    await act(async () => {
      held.resolve(
        Response.json({
          outcome: "done",
          records: [{ partyId: unclassified[0].id, outcome: "changed" }],
        }),
      );
      await held.promise;
    });

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await screen.findByText("1 record is a person now.");
  } finally {
    observer.disconnect();
  }
});

test("requires confirmation, removes only completed rows and keeps the conflicting record selected", async () => {
  const [first, last] = unclassified;

  const post = vi.fn(() =>
    Response.json({
      outcome: "done",
      records: [
        { partyId: first.id, outcome: "changed" },
        { partyId: last.id, outcome: "refused", code: "kind_is_set" },
      ],
    }),
  );

  show(unclassified, kindAddress, "all", { post });
  await screen.findByRole("checkbox", { name: "Select Ada" });
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  const mark = screen.getByRole("button", { name: "Mark as churches" });
  fireEvent.click(mark);

  const question = await screen.findByRole("alertdialog", {
    name: "Mark 2 records as churches?",
  });

  expect(question.textContent).toContain("This can't be changed later.");
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(within(question).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(mark);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark 2 as churches" }),
  );
  await screen.findByText(
    /This record was already marked as something else\. Refresh the list to see it\./,
  );
  expect(post).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify({
      partyIds: [first.id, last.id],
      kind: "org",
      orgType: "church",
    }),
  );
  const list = screen.getByRole("region", { name: "CRM records" });
  expect(within(list).getByText(/1 record is a church now/)).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: "Select Ada" })).toBeNull();
  expect(
    screen
      .getByRole("checkbox", { name: "Select River" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(open).not.toHaveBeenCalled();
});

test.each([
  ["nested", { and: [{ and: [unknownKind] }] }],
  ["mixed", { and: [{ ...unknownKind, value: [null, "person"] }] }],
  ["union", { or: [unknownKind] }],
  ["excluded", { and: [{ ...unknownKind, op: "notIn" }] }],
  ["no permission", { and: [unknownKind] }],
  ["another route", { and: [unknownKind] }],
] as const)("hides selection with %s", async (reason, filters) => {
  show(
    unclassified,
    `?filter=${JSON.stringify(filters)}`,
    reason === "another route" ? "people" : "all",
    { manage: reason !== "no permission" },
  );
  await screen.findByRole("button", { name: /CRM actions for Ada/ });
  expect(screen.queryByRole("checkbox")).toBeNull();
});

test("allows other filters but clears selection on search, order and leaving the unknown kind filter", async () => {
  const filter = {
    and: [unknownKind, { field: "tags", op: "any", value: ["Across pages"] }],
  };

  show(unclassified, `?filter=${JSON.stringify(filter)}`);

  const select = async () =>
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Select Ada" }),
    );

  await select();
  expect(screen.getByText("1 record selected")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Ada" } });
  await waitFor(() =>
    expect(changed.mock.lastCall?.[0].searchParams.get("q")).toBe("Ada"),
  );
  await waitFor(() =>
    expect(screen.queryByText("1 record selected")).toBeNull(),
  );
  await select();
  expect(screen.getByText("1 record selected")).toBeTruthy();
  fireEvent.click(
    within(screen.getByRole("columnheader", { name: /Name/ })).getByRole(
      "button",
    ),
  );
  await waitFor(() =>
    expect(screen.queryByText("1 record selected")).toBeNull(),
  );
  await select();
  fireEvent.click(screen.getByRole("button", { name: /Remove Kind/ }));
  await waitFor(() =>
    expect(screen.queryByRole("checkbox", { name: "Select Ada" })).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Filters" }));
  fireEvent.click(
    within(screen.getByRole("group", { name: "Kind" })).getByText(
      "Kind not known",
    ),
  );
  expect(
    (await screen.findByRole("checkbox", { name: "Select Ada" })).getAttribute(
      "aria-checked",
    ),
  ).toBe("false");
});

test("keeps a failed batch for a deliberate retry and never counts unchanged records as changes", async () => {
  const post = vi
    .fn(() =>
      Response.json({
        outcome: "done",
        records: unclassified.map(({ id }) => ({
          partyId: id,
          outcome: "unchanged",
        })),
      }),
    )
    .mockReturnValueOnce(new Response(null, { status: 503 }));

  show(unclassified, kindAddress, "all", { post });
  await screen.findByRole("checkbox", { name: "Select Ada" });
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));

  async function choose() {
    fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark 2 as people" }),
    );
  }

  await choose();
  await screen.findByText(/couldn’t confirm/i);
  expect(post).toHaveBeenCalledOnce();
  expect(screen.getByText("2 records selected")).toBeTruthy();
  await choose();
  await screen.findByText(/2 records were already people/);
  expect(screen.queryByText(/people now/i)).toBeNull();
  expect(screen.queryByRole("checkbox", { name: "Select Ada" })).toBeNull();
});

test("caps all loaded records at 100 and clears the choice on a different page", async () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);

  const rows = Array.from({ length: 101 }, (_, index) => ({
    ...partyRow,
    kind: null,
    id: crypto.randomUUID(),
    displayName: `Record ${index}`,
  }));

  const after = Buffer.from(
    JSON.stringify({
      direction: "asc",
      field: "name",
      scope: "all",
      id: crypto.randomUUID(),
      value: "A",
    }),
  ).toString("base64url");

  show(rows, `${kindAddress}&after=${after}`);
  await screen.findByText("Record 0");
  fireEvent.click(screen.getByRole("checkbox", { name: "Select first 100" }));
  expect(screen.getByText("100 records selected")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
  await screen.findByRole("alertdialog", {
    name: "Mark 100 records as people?",
  });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Show earlier records" }));
  await waitFor(() =>
    expect(screen.queryByText("100 records selected")).toBeNull(),
  );
  await screen.findByText("Record 0");
  expect(
    screen
      .getByRole("checkbox", { name: "Select Record 0" })
      .getAttribute("aria-checked"),
  ).toBe("false");
});

test("omits an unknown organization type and explains each refusal by its safe name", async () => {
  const rows = [
    { ...unclassified[0], isWorker: true, displayName: "Name withheld" },
    unclassified[1],
    { ...unclassified[1], id: crypto.randomUUID(), displayName: "Closed" },
  ];

  const codes = ["kind_is_set", "not_found", "record_closed"];

  const post = vi.fn(() =>
    Response.json({
      outcome: "done",
      records: rows.map(({ id }, index) => ({
        partyId: id,
        outcome: "refused",
        code: codes[index],
      })),
    }),
  );

  show(rows, kindAddress, "all", { post });
  await screen.findByText("Name withheld");
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Mark as organizations" }),
  );
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Type not known" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark 3 as organizations" }),
  );
  expect(
    (await screen.findByText(/can only be a person/)).textContent,
  ).toContain("Name withheld");
  expect(screen.getByText(/no longer available/).textContent).toContain(
    "River",
  );
  expect(screen.getByText(/record is closed/).textContent).toContain("Closed");
  expect(screen.getByText("3 records selected")).toBeTruthy();
  expect(post).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify({ partyIds: rows.map(({ id }) => id), kind: "org" }),
  );
});

test.each([
  [
    "short",
    (ids: [string, string]) => [{ partyId: ids[0], outcome: "changed" }],
  ],
  [
    "long",
    (ids: [string, string]) => [
      { partyId: ids[0], outcome: "changed" },
      { partyId: ids[1], outcome: "changed" },
      { partyId: crypto.randomUUID(), outcome: "changed" },
    ],
  ],
  [
    "reordered",
    (ids: [string, string]) => [
      { partyId: ids[1], outcome: "changed" },
      { partyId: ids[0], outcome: "changed" },
    ],
  ],
  [
    "wrong",
    (ids: [string, string]) => [
      { partyId: ids[0], outcome: "changed" },
      { partyId: crypto.randomUUID(), outcome: "changed" },
    ],
  ],
])(
  "refuses a %s kind answer and leaves every row in the list",
  async (_kind, build) => {
    const ids: [string, string] = [unclassified[0].id, unclassified[1].id];

    const post = vi.fn(() =>
      Response.json({
        outcome: "done",
        records: build(ids),
      }),
    );

    show(unclassified, kindAddress, "all", { post });
    await screen.findByRole("checkbox", { name: "Select Ada" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark 2 as people" }),
    );
    await screen.findByText(/couldn’t confirm/i);
    expect(screen.getByRole("checkbox", { name: "Select Ada" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Select River" })).toBeTruthy();
    expect(screen.getByText("2 records selected")).toBeTruthy();
  },
);

test("keeps selection and result when scrolling across a page boundary or emptying the first loaded page", async () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);

  const page1 = Array.from({ length: 50 }, (_, index) => ({
    ...partyRow,
    kind: null,
    id: crypto.randomUUID(),
    displayName: `Page1 ${String(index + 1).padStart(2, "0")}`,
  }));

  const page2 = Array.from({ length: 20 }, (_, index) => ({
    ...partyRow,
    kind: null,
    id: crypto.randomUUID(),
    displayName: `Page2 ${String(index + 1).padStart(2, "0")}`,
  }));

  const page2Cursor = cursor(1);

  const query = {
    ...partyQuery,
    filters: { and: [unknownKind] },
  };

  getQueryClient().setQueryData(["admin", "crm", "records", "listing", query], {
    pages: [
      { rows: page1, limit: 50, hasMore: true, nextCursor: page2Cursor },
      { rows: page2, limit: 50, hasMore: false, nextCursor: null },
    ],
    pageParams: [
      { after: null, earlier: [] },
      { after: page2Cursor, earlier: [] },
    ],
  });

  const post = vi.fn(() =>
    Response.json({
      outcome: "done",
      records: [
        ...page1.map(({ id }) => ({ partyId: id, outcome: "changed" })),
        ...page2.map(({ id }, index) =>
          index === 0
            ? { partyId: id, outcome: "refused", code: "kind_is_set" }
            : { partyId: id, outcome: "refused", code: "record_closed" },
        ),
      ],
    }),
  );

  show([], kindAddress, "all", { post });
  await screen.findByText("Page1 01");
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Page1 01" }));
  expect(screen.getByText("1 record selected")).toBeTruthy();

  const viewport = document.querySelector<HTMLElement>(
    '[data-slot="data-grid-table-viewport"]',
  );

  if (!viewport) {
    throw new Error("Missing virtual viewport");
  }

  viewport.scrollTop = 52 * 61;
  fireEvent.scroll(viewport);

  await waitFor(() =>
    expect(changed.mock.lastCall?.[0].searchParams.get("after")).toBe(
      page2Cursor,
    ),
  );
  expect(screen.getByText("1 record selected")).toBeTruthy();

  viewport.scrollTop = 0;
  fireEvent.scroll(viewport);
  await waitFor(() =>
    expect(changed.mock.lastCall?.[0].searchParams.get("after")).toBeNull(),
  );
  await screen.findByText("Page1 01");
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  expect(screen.getByText("70 records selected")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark 70 as people" }),
  );
  await screen.findByText(/Page2 01/);
  viewport.scrollTop = 2 * 61;
  fireEvent.scroll(viewport);

  await waitFor(() =>
    expect(changed.mock.lastCall?.[0].searchParams.get("after")).toBe(
      page2Cursor,
    ),
  );
  expect(screen.getByText("20 records selected")).toBeTruthy();
  const list = screen.getByRole("region", { name: "CRM records" });
  expect(within(list).getByText(/50 records are people now/)).toBeTruthy();
});

test("keeps selection when Show earlier records prepends inside the same window", async () => {
  const after = cursor(2);

  const query = {
    ...partyQuery,
    filters: { and: [unknownKind] },
    after,
  };

  getQueryClient().setQueryData(["admin", "crm", "records", "listing", query], {
    pages: [
      {
        rows: [unclassified[1]],
        limit: 50,
        hasMore: false,
        nextCursor: null,
      },
    ],
    pageParams: [{ after, earlier: [cursor(1)] }],
  });

  show([], `${kindAddress}&after=${after}`, "all", {
    read: async () =>
      Response.json({
        rows: [unclassified[0]],
        limit: 50,
        hasMore: true,
        nextCursor: after,
      }),
  });

  await screen.findByRole("checkbox", { name: "Select River" });
  fireEvent.click(screen.getByRole("checkbox", { name: "Select River" }));
  expect(screen.getByText("1 record selected")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show earlier records" }));
  await screen.findByRole("checkbox", { name: "Select Ada" });
  await waitFor(() =>
    expect(changed.mock.lastCall?.[0].searchParams.get("after")).toBe(
      cursor(1),
    ),
  );
  expect(screen.getByText("1 record selected")).toBeTruthy();
  expect(
    screen
      .getByRole("checkbox", { name: "Select River" })
      .getAttribute("aria-checked"),
  ).toBe("true");
});

test("clears selection when moving to the next window or switching scope", async () => {
  const pages = Array.from({ length: 20 }, (_, index) => ({
    rows: [
      {
        ...partyRow,
        kind: null,
        id: index === 0 ? unclassified[0].id : `win-row-${index}`,
        displayName: index === 0 ? "Ada" : `Row ${index}`,
      },
    ],
    limit: 50,
    hasMore: true,
    nextCursor: cursor(index + 1),
  }));

  const query = {
    ...partyQuery,
    filters: { and: [unknownKind] },
  };

  getQueryClient().setQueryData(["admin", "crm", "records", "listing", query], {
    pages,
    pageParams: pages.map((_, index) => ({
      after: index === 0 ? null : cursor(index),
      earlier: [],
    })),
  });

  const request = vi.fn(async (path: string) => {
    if (path.includes("/facets?")) {
      return Response.json({
        tags: [],
        lifecycleStatuses: ["active"],
        kinds: [null],
        orgTypes: [],
      });
    }

    return Response.json({
      rows: [unclassified[1]],
      limit: 50,
      hasMore: false,
      nextCursor: null,
    });
  });

  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path === "/api/auth/session" && init?.method === "GET"
      ? Response.json({ user: { id: "crm-staff", email: null } })
      : request(path),
  );

  const view = render(
    <AppRouterContext.Provider value={router}>
      <QueryProvider>
        <NuqsTestingAdapter
          hasMemory
          searchParams={kindAddress}
          onUrlUpdate={changed}
        >
          <MCProvider
            initialState={{
              user: null,
              tenant: null,
              role: "staff",
              capabilities: ["admin.crm.manage"],
            }}
          >
            <List scope="all" />
          </MCProvider>
        </NuqsTestingAdapter>
      </QueryProvider>
    </AppRouterContext.Provider>,
  );

  await screen.findByRole("checkbox", { name: "Select Ada" });
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Ada" }));
  expect(screen.getByText("1 record selected")).toBeTruthy();
  fireEvent.click(
    await screen.findByRole("button", { name: "Show the next records" }),
  );
  await screen.findByRole("checkbox", { name: "Select River" });
  expect(screen.queryByText("1 record selected")).toBeNull();

  fireEvent.click(screen.getByRole("checkbox", { name: "Select River" }));
  expect(screen.getByText("1 record selected")).toBeTruthy();

  view.rerender(
    <AppRouterContext.Provider value={router}>
      <QueryProvider>
        <NuqsTestingAdapter
          hasMemory
          searchParams={kindAddress}
          onUrlUpdate={changed}
        >
          <MCProvider
            initialState={{
              user: null,
              tenant: null,
              role: "staff",
              capabilities: ["admin.crm.manage"],
            }}
          >
            <List scope="people" />
          </MCProvider>
        </NuqsTestingAdapter>
      </QueryProvider>
    </AppRouterContext.Provider>,
  );

  await waitFor(() =>
    expect(screen.queryByRole("checkbox", { name: "Select River" })).toBeNull(),
  );

  view.rerender(
    <AppRouterContext.Provider value={router}>
      <QueryProvider>
        <NuqsTestingAdapter
          hasMemory
          searchParams={kindAddress}
          onUrlUpdate={changed}
        >
          <MCProvider
            initialState={{
              user: null,
              tenant: null,
              role: "staff",
              capabilities: ["admin.crm.manage"],
            }}
          >
            <List scope="all" />
          </MCProvider>
        </NuqsTestingAdapter>
      </QueryProvider>
    </AppRouterContext.Provider>,
  );

  expect(
    (
      await screen.findByRole("checkbox", { name: "Select River" })
    ).getAttribute("aria-checked"),
  ).toBe("false");
});

test("forgets a tick when its row is no longer loaded and does not re-tick it if it returns", async () => {
  let step = 0;

  show([], kindAddress, "all", {
    read: async () => {
      step += 1;

      return Response.json({
        rows: step === 2 ? [unclassified[1]] : unclassified,
        limit: 50,
        hasMore: false,
        nextCursor: null,
      });
    },
  });

  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Ada" }));
  expect(screen.getByText("1 record selected")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() =>
    expect(screen.queryByRole("checkbox", { name: "Select Ada" })).toBeNull(),
  );
  expect(screen.queryByText("1 record selected")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  const ada = await screen.findByRole("checkbox", { name: "Select Ada" });
  expect(ada.getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByText("1 record selected")).toBeNull();
});

test("sends only one request when confirm is triggered twice before the page redraws", async () => {
  const held = Promise.withResolvers<Response>();
  const post = vi.fn(() => held.promise);

  show(unclassified, kindAddress, "all", { post });
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Ada" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));

  const confirmButton = await screen.findByRole("button", {
    name: "Mark as a person",
  });

  fireEvent.click(confirmButton);
  fireEvent.click(confirmButton);
  await waitFor(() => expect(post).toHaveBeenCalledOnce());

  await act(async () => {
    held.resolve(
      Response.json({
        outcome: "done",
        records: [{ partyId: unclassified[0].id, outcome: "changed" }],
      }),
    );
    await held.promise;
  });

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(post).toHaveBeenCalledOnce();
});

test("shows a toast when an answer arrives after leaving the question and never touches a newer question", async () => {
  const held = Promise.withResolvers<Response>();
  const post = vi.fn(() => held.promise);

  const request = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/kind") && init?.method === "POST") {
      return await post();
    }

    if (path.includes("/facets?")) {
      return Response.json({
        tags: [],
        lifecycleStatuses: ["active"],
        kinds: ["person", null],
        orgTypes: ["school", null],
      });
    }

    return Response.json({
      rows: unclassified,
      hasMore: false,
      nextCursor: null,
      limit: 50,
    });
  });

  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path === "/api/auth/session" && init?.method === "GET"
      ? Response.json({ user: { id: "crm-staff", email: null } })
      : request(path, init),
  );

  const tree = (scope: PartyScope) => (
    <AppRouterContext.Provider value={router}>
      <QueryProvider>
        <NuqsTestingAdapter
          hasMemory
          searchParams={kindAddress}
          onUrlUpdate={changed}
        >
          <MCProvider
            initialState={{
              user: null,
              tenant: null,
              role: "staff",
              capabilities: ["admin.crm.manage"],
            }}
          >
            <Toaster />
            <List scope={scope} />
          </MCProvider>
        </NuqsTestingAdapter>
      </QueryProvider>
    </AppRouterContext.Provider>
  );

  const view = render(tree("all"));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Ada" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark as a person" }),
  );
  await waitFor(() => expect(post).toHaveBeenCalledOnce());

  view.rerender(tree("people"));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  view.rerender(tree("all"));
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Select River" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Mark as churches" }));
  await screen.findByRole("alertdialog");

  await act(async () => {
    held.resolve(
      Response.json({
        outcome: "done",
        records: [{ partyId: unclassified[0].id, outcome: "changed" }],
      }),
    );
    await held.promise;
  });

  await screen.findByText("1 record is a person now.");
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Mark as a church" })).toBeTruthy();
});

test("shows a toast and reloads another open list when an answer arrives after leaving the list page", async () => {
  const held = Promise.withResolvers<Response>();
  const post = vi.fn(() => held.promise);
  let peopleReads = 0;

  const request = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/kind") && init?.method === "POST") {
      return await post();
    }

    if (path.includes("/facets?")) {
      return Response.json({
        tags: [],
        lifecycleStatuses: ["active"],
        kinds: ["person", null],
        orgTypes: ["school", null],
      });
    }

    if (path.includes("scope=people")) {
      peopleReads += 1;

      return Response.json({
        rows:
          peopleReads === 1
            ? [{ ...unclassified[1], kind: "person" }]
            : [
                { ...unclassified[1], kind: "person" },
                { ...unclassified[0], kind: "person" },
              ],
        hasMore: false,
        nextCursor: null,
        limit: 50,
      });
    }

    return Response.json({
      rows: unclassified,
      hasMore: false,
      nextCursor: null,
      limit: 50,
    });
  });

  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path === "/api/auth/session" && init?.method === "GET"
      ? Response.json({ user: { id: "crm-staff", email: null } })
      : request(path, init),
  );

  const tree = (viewScope: "all" | "people") => (
    <AppRouterContext.Provider value={router}>
      <QueryProvider>
        <NuqsTestingAdapter
          key={viewScope}
          hasMemory
          searchParams={viewScope === "all" ? kindAddress : ""}
          onUrlUpdate={changed}
        >
          <MCProvider
            initialState={{
              user: null,
              tenant: null,
              role: "staff",
              capabilities: ["admin.crm.manage"],
            }}
          >
            <Toaster />
            <List key={viewScope} scope={viewScope} />
          </MCProvider>
        </NuqsTestingAdapter>
      </QueryProvider>
    </AppRouterContext.Provider>
  );

  const view = render(tree("all"));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Ada" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark as a person" }),
  );
  await waitFor(() => expect(post).toHaveBeenCalledOnce());

  view.rerender(tree("people"));
  await screen.findByRole("button", { name: "River" });
  expect(screen.queryByRole("button", { name: "Ada" })).toBeNull();
  expect(peopleReads).toBe(1);

  await act(async () => {
    held.resolve(
      Response.json({
        outcome: "done",
        records: [{ partyId: unclassified[0].id, outcome: "changed" }],
      }),
    );
    await held.promise;
  });

  await screen.findByText("1 record is a person now.");
  await screen.findByRole("button", { name: "Ada" });
  expect(peopleReads).toBe(2);
});

test("closes the question and keeps the result when an answer arrives while the page is hidden", async () => {
  const third = {
    ...unclassified[0],
    id: crypto.randomUUID(),
    displayName: "Sage",
  };

  const rows = [unclassified[0], unclassified[1], third];
  let held = Promise.withResolvers<Response>();
  const post = vi.fn(() => held.promise);

  const request = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/kind") && init?.method === "POST") {
      return await post();
    }

    if (path.includes("/facets?")) {
      return Response.json({
        tags: [],
        lifecycleStatuses: ["active"],
        kinds: ["person", null],
        orgTypes: ["school", null],
      });
    }

    return Response.json({ rows, hasMore: false, nextCursor: null, limit: 50 });
  });

  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path === "/api/auth/session" && init?.method === "GET"
      ? Response.json({ user: { id: "crm-staff", email: null } })
      : request(path, init),
  );

  const tree = (visible: boolean) => (
    <AppRouterContext.Provider value={router}>
      <QueryProvider>
        <NuqsTestingAdapter
          hasMemory
          searchParams={kindAddress}
          onUrlUpdate={changed}
        >
          <MCProvider
            initialState={{
              user: null,
              tenant: null,
              role: "staff",
              capabilities: ["admin.crm.manage"],
            }}
          >
            <Toaster />
            <Activity mode={visible ? "visible" : "hidden"}>
              <List scope="all" />
            </Activity>
          </MCProvider>
        </NuqsTestingAdapter>
      </QueryProvider>
    </AppRouterContext.Provider>
  );

  const view = render(tree(true));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Ada" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select River" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark 2 as people" }),
  );
  await waitFor(() => expect(post).toHaveBeenCalledOnce());

  view.rerender(tree(false));

  await act(async () => {
    held.resolve(
      Response.json({
        outcome: "done",
        records: [
          { partyId: unclassified[0].id, outcome: "changed" },
          { partyId: unclassified[1].id, outcome: "changed" },
        ],
      }),
    );
    await held.promise;
  });

  await waitFor(() => {
    const toastNode = document.querySelector("[data-sonner-toast]");
    expect(toastNode?.getAttribute("data-type")).toBe("success");
    expect(toastNode?.textContent).toContain("2 records are people now.");
  });

  view.rerender(tree(true));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  const box = await screen.findByRole("region", {
    name: "Record kind results",
  });

  expect(within(box).getByText("2 records are people now.")).toBeTruthy();

  toast.dismiss();
  held = Promise.withResolvers<Response>();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Sage" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as churches" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark as a church" }),
  );
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));

  view.rerender(tree(false));

  await act(async () => {
    held.resolve(new Response(null, { status: 503 }));
    await held.promise;
  });

  await waitFor(() => {
    const errorToasts = [
      ...document.querySelectorAll('[data-sonner-toast][data-type="error"]'),
    ];

    expect(
      errorToasts.some((node) =>
        node.textContent?.includes("We couldn’t confirm what was saved."),
      ),
    ).toBe(true);
  });

  view.rerender(tree(true));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  const errorBox = await screen.findByRole("region", {
    name: "Record kind results",
  });

  expect(
    within(errorBox).getByText(
      "We couldn’t confirm what was saved. Check the records or try again.",
    ),
  ).toBeTruthy();
});

test("reports late failures as error toasts and late refusals as warning toasts with names and overflow count", async () => {
  const rows = Array.from({ length: 5 }, (_, index) => ({
    ...partyRow,
    kind: null,
    id: crypto.randomUUID(),
    displayName: `Late Row ${index + 1}`,
  }));

  let held = Promise.withResolvers<Response>();
  const post = vi.fn(() => held.promise);

  const request = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/kind") && init?.method === "POST") {
      return await post();
    }

    if (path.includes("/facets?")) {
      return Response.json({
        tags: [],
        lifecycleStatuses: ["active"],
        kinds: ["person", null],
        orgTypes: ["school", null],
      });
    }

    return Response.json({ rows, hasMore: false, nextCursor: null, limit: 50 });
  });

  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path === "/api/auth/session" && init?.method === "GET"
      ? Response.json({ user: { id: "crm-staff", email: null } })
      : request(path, init),
  );

  const tree = (viewScope: "all" | "people") => (
    <AppRouterContext.Provider value={router}>
      <QueryProvider>
        <NuqsTestingAdapter
          key={viewScope}
          hasMemory
          searchParams={viewScope === "all" ? kindAddress : ""}
          onUrlUpdate={changed}
        >
          <MCProvider
            initialState={{
              user: null,
              tenant: null,
              role: "staff",
              capabilities: ["admin.crm.manage"],
            }}
          >
            <Toaster />
            <List key={viewScope} scope={viewScope} />
          </MCProvider>
        </NuqsTestingAdapter>
      </QueryProvider>
    </AppRouterContext.Provider>
  );

  const view = render(tree("all"));
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Select Late Row 1" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark as a person" }),
  );
  await waitFor(() => expect(post).toHaveBeenCalledOnce());

  view.rerender(tree("people"));

  await act(async () => {
    held.resolve(new Response(null, { status: 503 }));
    await held.promise;
  });

  await waitFor(() => {
    const errorToast = document.querySelector(
      '[data-sonner-toast][data-type="error"]',
    );

    expect(errorToast?.textContent).toContain(
      "We couldn’t confirm what was saved.",
    );
  });

  toast.dismiss();
  held = Promise.withResolvers<Response>();
  view.rerender(tree("all"));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select all" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark 5 as people" }),
  );
  await waitFor(() => expect(post).toHaveBeenCalledTimes(2));

  view.rerender(tree("people"));

  await act(async () => {
    held.resolve(
      Response.json({
        outcome: "done",
        records: rows.map(({ id }) => ({
          partyId: id,
          outcome: "refused",
          code: "record_closed",
        })),
      }),
    );
    await held.promise;
  });

  await waitFor(() => {
    const warningToast = document.querySelector(
      '[data-sonner-toast][data-type="warning"]',
    );

    expect(warningToast?.textContent).toContain("5 records need attention.");
    expect(warningToast?.textContent).toContain("Late Row 1");
    expect(warningToast?.textContent).toContain("Late Row 2");
    expect(warningToast?.textContent).toContain("Late Row 3");
    expect(warningToast?.textContent).toContain("(+2 more)");
  });
});

test("keeps a question open on Escape and Cancel while saving", async () => {
  const held = Promise.withResolvers<Response>();
  const post = vi.fn(() => held.promise);

  show(unclassified, kindAddress, "all", { post });
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Ada" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark as a person" }),
  );

  const dialog = await screen.findByRole("alertdialog");
  await waitFor(() => expect(within(dialog).getByText("Saving…")).toBeTruthy());

  const cancelButton = within(dialog).getByRole("button", { name: "Cancel" });
  expect(cancelButton).toHaveProperty("disabled", true);
  fireEvent.click(cancelButton);
  fireEvent.keyDown(dialog, { key: "Escape" });
  fireEvent.keyDown(document.body, { key: "Escape" });

  expect(screen.getByRole("alertdialog")).toBeTruthy();
  expect(within(dialog).getByText("Saving…")).toBeTruthy();

  await act(async () => {
    held.resolve(
      Response.json({
        outcome: "done",
        records: [{ partyId: unclassified[0].id, outcome: "changed" }],
      }),
    );
    await held.promise;
  });

  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

test("reads the list again after an unconfirmed save so saved rows leave while the error message stays", async () => {
  let reads = 0;

  show([], kindAddress, "all", {
    post: () => new Response(null, { status: 503 }),
    read: async () => {
      reads += 1;

      return Response.json({
        rows: reads === 1 ? unclassified : [unclassified[1]],
        hasMore: false,
        nextCursor: null,
        limit: 50,
      });
    },
  });

  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Ada" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select River" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark 2 as people" }),
  );

  const list = screen.getByRole("region", { name: "CRM records" });
  await within(list).findByText(/couldn’t confirm/i);
  await waitFor(() =>
    expect(screen.queryByRole("checkbox", { name: "Select Ada" })).toBeNull(),
  );
  expect(
    screen
      .getByRole("checkbox", { name: "Select River" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  expect(screen.getByText("1 record selected")).toBeTruthy();
  expect(within(list).getByText(/couldn’t confirm/i)).toBeTruthy();
});

test("makes the result box a keyboard-reachable named region with a visible focus ring", async () => {
  show(unclassified, kindAddress, "all", {
    post: () =>
      Response.json({
        outcome: "done",
        records: [
          {
            partyId: unclassified[0].id,
            outcome: "refused",
            code: "not_found",
          },
        ],
      }),
  });

  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Ada" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark as a person" }),
  );

  const box = await screen.findByRole("region", {
    name: "Record kind results",
  });

  expect(box.tabIndex).toBe(0);
  expect(box.className).toMatch(/focus-visible:ring/);
});

test("keeps an earlier result while a new question is open and returns focus to the opener on Cancel or Escape", async () => {
  const held = Promise.withResolvers<Response>();
  let calls = 0;

  show(unclassified, kindAddress, "all", {
    post: () => {
      calls += 1;

      if (calls === 1) {
        return Response.json({
          outcome: "done",
          records: [{ partyId: unclassified[0].id, outcome: "changed" }],
        });
      }

      return held.promise;
    },
  });

  fireEvent.click(
    await screen.findByRole("button", { name: "CRM actions for Ada" }),
  );
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Mark as a person" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark as a person" }),
  );

  const firstBox = await screen.findByRole("region", {
    name: "Record kind results",
  });

  expect(within(firstBox).getByText("1 record is a person now.")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(firstBox));

  fireEvent.click(screen.getByRole("checkbox", { name: "Select River" }));
  const opener = screen.getByRole("button", { name: "Mark as churches" });
  opener.focus();
  fireEvent.click(opener);
  await screen.findByRole("alertdialog");
  expect(firstBox.isConnected).toBe(true);
  expect(within(firstBox).getByText("1 record is a person now.")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(
    within(
      screen.getByRole("region", { name: "Record kind results" }),
    ).getByText("1 record is a person now."),
  ).toBeTruthy();
  expect(document.activeElement).not.toBe(firstBox);

  opener.focus();
  fireEvent.click(opener);
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(
    within(
      screen.getByRole("region", { name: "Record kind results" }),
    ).getByText("1 record is a person now."),
  ).toBeTruthy();
  expect(document.activeElement).not.toBe(firstBox);

  opener.focus();
  fireEvent.click(opener);
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark as a church" }),
  );
  expect(
    screen.queryByRole("region", { name: "Record kind results" }),
  ).toBeNull();

  await act(async () => {
    held.resolve(
      Response.json({
        outcome: "done",
        records: [{ partyId: unclassified[1].id, outcome: "changed" }],
      }),
    );
    await held.promise;
  });

  const secondBox = await screen.findByRole("region", {
    name: "Record kind results",
  });

  expect(within(secondBox).getByText("1 record is a church now.")).toBeTruthy();
  await waitFor(() => expect(document.activeElement).toBe(secondBox));
});

test("marks only the row menu's own record while others or 100 rows are ticked without re-ticking an unticked refusal", async () => {
  const rows = Array.from({ length: 101 }, (_, index) => ({
    ...partyRow,
    kind: null,
    id: crypto.randomUUID(),
    displayName: `Record ${index}`,
  }));

  const post = vi.fn((body: string) => {
    const { partyIds } = z
      .object({ partyIds: z.array(z.string()) })
      .parse(JSON.parse(body));

    return Response.json({
      outcome: "done",
      records: partyIds.map((partyId) => ({
        partyId,
        outcome: "refused",
        code: "record_closed",
      })),
    });
  });

  show(rows, kindAddress, "all", { post });
  await screen.findByText("Record 0");
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Record 0" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Record 1" }));
  expect(screen.getByText("2 records selected")).toBeTruthy();

  fireEvent.click(
    screen.getByRole("button", { name: "CRM actions for Record 2" }),
  );
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Mark as a person" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark as a person" }),
  );

  const firstBox = await screen.findByRole("region", {
    name: "Record kind results",
  });

  expect(within(firstBox).getByText(/Record 2/)).toBeTruthy();
  expect(post).toHaveBeenLastCalledWith(
    JSON.stringify({ partyIds: [rows[2]?.id], kind: "person" }),
  );
  expect(screen.getByText("2 records selected")).toBeTruthy();
  expect(
    screen
      .getByRole("checkbox", { name: "Select Record 2" })
      .getAttribute("aria-checked"),
  ).toBe("false");

  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
  fireEvent.click(
    screen.getByRole("checkbox", { name: /^Select (all|first 100)$/ }),
  );
  expect(screen.getByText("100 records selected")).toBeTruthy();

  fireEvent.click(
    screen.getByRole("button", { name: "CRM actions for Record 100" }),
  );
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Mark as a person" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark as a person" }),
  );

  const secondBox = await screen.findByRole("region", {
    name: "Record kind results",
  });

  await waitFor(() =>
    expect(within(secondBox).getByText(/Record 100/)).toBeTruthy(),
  );
  expect(post).toHaveBeenLastCalledWith(
    JSON.stringify({ partyIds: [rows[100]?.id], kind: "person" }),
  );
  expect(screen.getByText("100 records selected")).toBeTruthy();
  expect(
    screen
      .getByRole("checkbox", { name: "Select Record 100" })
      .getAttribute("aria-checked"),
  ).toBe("false");
});

test("keeps the Mark as label visible without responsive hiding classes", async () => {
  show(unclassified, kindAddress, "all");
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Ada" }));
  const label = screen.getByText("Mark as");
  expect(label.className).not.toMatch(/\b(?:[a-z]+:)?hidden\b/);
});

test("explains refusals with next steps and shows Refresh the list only when refreshing helps", async () => {
  const workerRow = {
    ...unclassified[0],
    isWorker: true,
    displayName: "Worker Row",
  };

  const closedRow = { ...unclassified[1], displayName: "Closed Row" };

  const goneRow = {
    ...unclassified[1],
    id: crypto.randomUUID(),
    displayName: "Gone Row",
  };

  const markedRow = {
    ...unclassified[1],
    id: crypto.randomUUID(),
    displayName: "Marked Row",
  };

  const rows = [workerRow, closedRow, goneRow, markedRow];

  let reads = 0;

  const post = vi.fn((body: string) => {
    const { partyIds } = z
      .object({ partyIds: z.array(z.string()) })
      .parse(JSON.parse(body));

    const codes = new Map([
      [workerRow.id, "kind_is_set"],
      [closedRow.id, "record_closed"],
      [goneRow.id, "not_found"],
      [markedRow.id, "kind_is_set"],
    ]);

    return Response.json({
      outcome: "done",
      records: partyIds.map((partyId) => ({
        partyId,
        outcome: "refused",
        code: codes.get(partyId) ?? "not_found",
      })),
    });
  });

  show([], kindAddress, "all", {
    post,
    read: async () => {
      reads += 1;

      return Response.json({
        rows,
        hasMore: false,
        nextCursor: null,
        limit: 50,
      });
    },
  });

  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Select Worker Row" }),
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Closed Row" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as churches" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark 2 as churches" }),
  );

  const firstBox = await screen.findByRole("region", {
    name: "Record kind results",
  });

  expect(firstBox.textContent).toContain(
    "This is a worker, so it can only be a person.",
  );
  expect(firstBox.textContent).toContain(
    "This record is closed, so it can't be marked here.",
  );
  expect(
    within(firstBox).queryByRole("button", { name: "Refresh the list" }),
  ).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Gone Row" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Marked Row" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark 2 as people" }),
  );

  const secondBox = await screen.findByRole("region", {
    name: "Record kind results",
  });

  expect(secondBox.textContent).toContain(
    "This record is no longer available. Refresh the list.",
  );
  expect(secondBox.textContent).toContain(
    "This record was already marked as something else. Refresh the list to see it.",
  );

  const refresh = within(secondBox).getByRole("button", {
    name: "Refresh the list",
  });

  const readsBefore = reads;
  fireEvent.click(refresh);
  await waitFor(() => expect(reads).toBe(readsBefore + 1));
});

test("keeps focus on Refresh the list while refreshing", async () => {
  const heldRead = Promise.withResolvers<Response>();
  let reads = 0;

  show([], kindAddress, "all", {
    post: () =>
      Response.json({
        outcome: "done",
        records: [
          {
            partyId: unclassified[0].id,
            outcome: "refused",
            code: "not_found",
          },
        ],
      }),
    read: async () => {
      reads += 1;

      if (reads === 2) {
        return await heldRead.promise;
      }

      return Response.json({
        rows: unclassified,
        hasMore: false,
        nextCursor: null,
        limit: 50,
      });
    },
  });

  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Ada" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark as a person" }),
  );

  const box = await screen.findByRole("region", {
    name: "Record kind results",
  });

  await waitFor(() => expect(document.activeElement).toBe(box));

  const refresh = within(box).getByRole("button", { name: "Refresh the list" });
  refresh.focus();
  expect(document.activeElement).toBe(refresh);

  fireEvent.click(refresh);
  await waitFor(() => expect(reads).toBe(2));
  await waitFor(() =>
    expect(refresh.getAttribute("aria-disabled")).toBe("true"),
  );
  expect(refresh.hasAttribute("disabled")).toBe(false);
  expect(document.activeElement).toBe(refresh);

  await act(async () => {
    heldRead.resolve(
      Response.json({
        rows: unclassified,
        hasMore: false,
        nextCursor: null,
        limit: 50,
      }),
    );
    await heldRead.promise;
  });

  await waitFor(() =>
    expect(refresh.getAttribute("aria-disabled")).toBe("false"),
  );
  expect(document.activeElement).toBe(refresh);
});

test("reports unchanged organizations without claiming their type matched", async () => {
  const rows = [
    unclassified[0],
    unclassified[1],
    { ...unclassified[0], id: crypto.randomUUID(), displayName: "Third" },
  ];

  const post = vi.fn((body: string) => {
    const { partyIds } = z
      .object({ partyIds: z.array(z.string()) })
      .parse(JSON.parse(body));

    return Response.json({
      outcome: "done",
      records: partyIds.map((partyId) => ({ partyId, outcome: "unchanged" })),
    });
  });

  show(rows, kindAddress, "all", { post });
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Ada" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as churches" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark as a church" }),
  );
  await expect(
    screen.findByText(
      "1 record was already an organization. Its type was not changed.",
    ),
  ).resolves.toBeTruthy();

  fireEvent.click(screen.getByRole("checkbox", { name: "Select River" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Third" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Mark as organizations" }),
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "School" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark 2 as schools" }),
  );
  await expect(
    screen.findByText(
      "2 records were already organizations. Their types were not changed.",
    ),
  ).resolves.toBeTruthy();
});

test("reports unchanged people in singular and plural", async () => {
  const rows = [
    unclassified[0],
    unclassified[1],
    { ...unclassified[0], id: crypto.randomUUID(), displayName: "Third" },
  ];

  show(rows, kindAddress, "all", {
    post: (body) => {
      const { partyIds } = z
        .object({ partyIds: z.array(z.string()) })
        .parse(JSON.parse(body));

      return Response.json({
        outcome: "done",
        records: partyIds.map((partyId) => ({ partyId, outcome: "unchanged" })),
      });
    },
  });

  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Ada" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark as a person" }),
  );
  await expect(
    screen.findByText("1 record was already a person."),
  ).resolves.toBeTruthy();

  fireEvent.click(screen.getByRole("checkbox", { name: "Select River" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Third" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark 2 as people" }),
  );
  await expect(
    screen.findByText("2 records were already people."),
  ).resolves.toBeTruthy();
});

test("names a single chosen record in the question, capped at 200 characters and truncated visually", async () => {
  const longName = "X".repeat(230);

  show(
    [
      { ...unclassified[0], displayName: "Cameron Price" },
      { ...unclassified[1], displayName: longName },
    ],
    kindAddress,
    "all",
  );

  fireEvent.click(
    await screen.findByRole("checkbox", { name: "Select Cameron Price" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));

  const personDialog = await screen.findByRole("alertdialog", {
    name: "Mark Cameron Price as a person?",
  });

  expect(
    within(personDialog).getByRole("button", { name: "Mark as a person" })
      .textContent,
  ).toBe("Mark as a person");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
  fireEvent.click(screen.getByRole("checkbox", { name: `Select ${longName}` }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as churches" }));

  const dialog = await screen.findByRole("alertdialog", {
    name: `Mark ${"X".repeat(200)} as a church?`,
  });

  expect(
    within(dialog).getByRole("button", { name: "Mark as a church" })
      .textContent,
  ).toBe("Mark as a church");
  const nameSpan = within(dialog).getByText("X".repeat(200));
  expect(nameSpan.className).toContain("truncate");
  expect(nameSpan.className).toContain("max-w-full");

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Select Cameron Price" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Mark as churches" }));

  const bulkDialog = await screen.findByRole("alertdialog", {
    name: "Mark 2 records as churches?",
  });

  expect(
    within(bulkDialog).getByRole("button", { name: "Mark 2 as churches" })
      .textContent,
  ).toBe("Mark 2 as churches");
});

test.each([
  [401, "Your session has ended. Sign in again, then try once more.", false],
  [403, "You no longer have access to these records.", false],
  [404, "This record couldn't be found. Refresh the list.", true],
  [410, "This record is no longer available. Refresh the list.", true],
] as const)(
  "shows specific error guidance for HTTP %s",
  async (status, message, refreshable) => {
    show(unclassified, kindAddress, "all", {
      post: () => new Response(null, { status }),
    });

    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Select Ada" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark as a person" }),
    );

    const box = await screen.findByRole("region", {
      name: "Record kind results",
    });

    expect(within(box).getByText(message)).toBeTruthy();
    expect(
      Boolean(within(box).queryByRole("button", { name: "Refresh the list" })),
    ).toBe(refreshable);
  },
);

test("never opens a question when no matching unknown-kind rows remain", () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryProvider>
      <MCProvider
        initialState={{
          user: null,
          tenant: null,
          role: "staff",
          capabilities: ["admin.crm.manage"],
        }}
      >
        {children}
      </MCProvider>
    </QueryProvider>
  );

  const { result } = renderHook(
    () =>
      useKindSelection(
        {
          scope: "all",
          search: "",
          filters: { and: [{ field: "kind", op: "in", value: [null] }] },
          sort: { field: "name", dir: "asc" },
          after: null,
        },
        null,
        [unclassified[0]],
      ),
    { wrapper },
  );

  act(() => {
    result.current.ask("person");
  });
  expect(result.current.question).toBeUndefined();

  act(() => {
    result.current.ask("person", unclassified[1]);
  });
  expect(result.current.question).toBeUndefined();
});

test("names the desktop header box Select first 100 and explains the cap on desktop and phone", async () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);

  const rows = Array.from({ length: 101 }, (_, index) => ({
    ...partyRow,
    kind: null,
    id: crypto.randomUUID(),
    displayName: `Record ${index}`,
  }));

  vi.stubGlobal("innerWidth", 1440);
  show(rows, kindAddress, "all");
  await screen.findByText("Record 0");
  expect(
    screen.getByRole("checkbox", { name: "Select first 100" }),
  ).toBeTruthy();
  expect(screen.queryByRole("checkbox", { name: "Select all" })).toBeNull();
  expect(
    screen.getByText(
      "Select up to 100 records at a time. The box at the top selects the first 100 in the list.",
    ),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select first 100" }));
  expect(screen.getByText("100 records selected")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select first 100" }));
  expect(screen.queryByText("100 records selected")).toBeNull();

  cleanup();
  vi.stubGlobal("innerWidth", 390);
  show(rows, kindAddress, "all");
  await screen.findByText("Record 0");
  expect(
    screen.getByRole("checkbox", { name: "Select first 100" }),
  ).toBeTruthy();
  expect(screen.getByText("Select up to 100 records at a time.")).toBeTruthy();
  expect(
    screen.queryByText(/The box at the top selects the first 100/),
  ).toBeNull();
});

test("selects exactly the first 100 rows and drops ticks further down on desktop and phone", async () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
    12_000,
  );

  const rows = Array.from({ length: 105 }, (_, index) => ({
    ...partyRow,
    kind: null,
    id: crypto.randomUUID(),
    displayName: `Cap Row ${String(index + 1).padStart(3, "0")}`,
  }));

  for (const width of [1440, 390]) {
    cleanup();
    getQueryClient().clear();
    vi.stubGlobal("innerWidth", width);

    const post = vi.fn(() =>
      Response.json({
        outcome: "done",
        records: rows.slice(0, 100).map(({ id }) => ({
          partyId: id,
          outcome: "refused",
          code: "record_closed",
        })),
      }),
    );

    show(rows, kindAddress, "all", { post });

    const row105 = await screen.findByRole("checkbox", {
      name: "Select Cap Row 105",
    });

    const selectFirst = screen.getByRole("checkbox", {
      name: "Select first 100",
    });

    fireEvent.click(row105);
    expect(selectFirst.getAttribute("aria-checked")).toBe("mixed");

    fireEvent.click(selectFirst);
    expect(screen.getByText("100 records selected")).toBeTruthy();
    expect(selectFirst.getAttribute("aria-checked")).toBe("true");
    expect(
      screen
        .getByRole("checkbox", { name: "Select Cap Row 100" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(row105.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Select Cap Row 100" }),
    );
    fireEvent.click(row105);
    expect(screen.getByText("100 records selected")).toBeTruthy();
    expect(selectFirst.getAttribute("aria-checked")).toBe("mixed");

    fireEvent.click(selectFirst);
    expect(selectFirst.getAttribute("aria-checked")).toBe("true");
    expect(
      screen
        .getByRole("checkbox", { name: "Select Cap Row 100" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(row105.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Mark 100 as people" }),
    );
    await waitFor(() => expect(post).toHaveBeenCalledOnce());
    expect(post).toHaveBeenCalledWith(
      JSON.stringify({
        partyIds: rows.slice(0, 100).map(({ id }) => id),
        kind: "person",
      }),
    );

    fireEvent.click(selectFirst);
    expect(selectFirst.getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText("100 records selected")).toBeNull();
  }

  cleanup();
  getQueryClient().clear();
  vi.stubGlobal("innerWidth", 1440);
  show(unclassified, kindAddress, "all");

  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Ada" }));
  const selectAll = screen.getByRole("checkbox", { name: "Select all" });
  expect(selectAll.getAttribute("aria-checked")).toBe("mixed");
  fireEvent.click(selectAll);
  expect(selectAll.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByText("2 records selected")).toBeTruthy();
  fireEvent.click(selectAll);
  expect(selectAll.getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByText("2 records selected")).toBeNull();
});

test("keeps the question words while the dialog is closing after Cancel and after success", async () => {
  const originalGetAnimations = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "getAnimations",
  );

  let closing = Promise.withResolvers<undefined>();

  Object.defineProperty(Element.prototype, "getAnimations", {
    configurable: true,
    value: () => [
      {
        finished: closing.promise,
        effect: { getTiming: () => ({ iterations: 1 }) },
      },
    ],
  });

  try {
    show(unclassified, kindAddress, "all", {
      post: () =>
        Response.json({
          outcome: "done",
          records: [{ partyId: unclassified[0].id, outcome: "changed" }],
        }),
    });

    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Select Ada" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Mark Ada as a person?");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(dialog.textContent).toContain("Mark Ada as a person?");
    expect(dialog.textContent).toContain("Mark as a person");
    expect(dialog.textContent).not.toContain("Mark 0");

    await act(async () => {
      closing.resolve(undefined);
      await closing.promise;
    });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    closing = Promise.withResolvers<undefined>();
    fireEvent.click(screen.getByRole("button", { name: "Mark as people" }));
    const confirmDialog = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(confirmDialog).getByRole("button", { name: "Mark as a person" }),
    );
    await screen.findByText("1 record is a person now.");
    expect(confirmDialog.textContent).toContain("Mark Ada as a person?");
    expect(confirmDialog.textContent).not.toContain("Mark 0");

    await act(async () => {
      closing.resolve(undefined);
      await closing.promise;
    });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  } finally {
    if (originalGetAnimations) {
      Object.defineProperty(
        Element.prototype,
        "getAnimations",
        originalGetAnimations,
      );
    } else {
      Reflect.deleteProperty(Element.prototype, "getAnimations");
    }
  }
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

  show([], "?q=missing", "all", {
    read: async (params) =>
      params.has("q") ? page([]) : await pending.promise,
  });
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
    await screen.findByRole("link", { name: /Public alias/ });

    for (const [name, action, path] of [
      ["Public alias", "Open worker", "/workers/job"],
      [
        "Name withheld",
        "Show relationships",
        "/crm/relationships?party=merged",
      ],
    ] as const) {
      const link = screen.getByRole("link", { name: new RegExp(name) });
      expect(link.getAttribute("href")).toBe(path);
      expect(link.title).toBe(name);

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
        width === 1440 ? path : undefined,
      );
      router.push.mockClear();
      fireEvent.click(
        screen.getByRole("button", { name: `CRM actions for ${name}` }),
      );
      const item = await screen.findByRole("menuitem", { name: action });
      expect(item.getAttribute("href")).toBe(path);
      expect(
        screen.queryByRole("menuitem", { name: "Open details" }),
      ).toBeNull();
      fireEvent.keyDown(item, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      expect(open).not.toHaveBeenCalled();
    }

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

  const request = show([], `?after=${after}`, "all", {
    read: async (params) => {
      const page = params.get("after") === cursor(19) ? 19 : 18;

      return Response.json({
        rows: [{ ...partyRow, displayName: `Row ${page}`, id: `p-${page}` }],
        limit: 50,
        hasMore: page === 18,
        nextCursor: page === 18 ? cursor(19) : null,
      });
    },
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

    const request = show([partyRow], "", "all", {
      read: async (params) => {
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
      },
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
    show([], "", scope, { lifecycleStatuses: [] });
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
  const request = show([], "", "churches", { lifecycleStatuses: ["archived"] });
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
  show([], "?q=Park", "churches", { lifecycleStatuses: [] });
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

      show([], `?after=${cursor(1)}`, "all", {
        read: async (params) => {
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
        },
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

    show([], `?after=${cursor(1)}`, "all", {
      read: async (params) => {
        if (params.get("after") === cursor(1)) {
          return Response.json({
            rows: [{ ...partyRow, id: "second", displayName: "Second" }],
            limit: 50,
            hasMore: false,
            nextCursor: null,
          });
        }

        return await late.promise;
      },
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

    show([], `?after=${cursor(1)}`, "all", {
      read: async (params) => {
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
      },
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

    show([], `?after=${cursor(1)}`, "all", {
      read: async (params) => {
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
      },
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

  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path === "/api/auth/session" && init?.method === "GET"
      ? Response.json({ user: { id: "crm-staff", email: null } })
      : request(path),
  );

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
            <MCProvider
              initialState={{
                user: null,
                tenant: null,
                role: "staff",
                capabilities: ["admin.crm.manage"],
              }}
            >
              <List scope={scope} />
            </MCProvider>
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
      {
        read: async (params) => pageByCursor(params, 20),
        preferences: async () =>
          Response.json({
            ...choices,
            tableId: "crm.records",
            views: [builtIn, unavailable],
          }),
      },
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

  const request = show([], "", "all", {
    read: async (params) => {
      if (params.get("after") === null) {
        return await pendingRefresh.promise;
      }

      return pageByCursor(params);
    },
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

test("enables kind selection for the built-in Kind not known view, clears it on another view and keeps the view chosen after saving", async () => {
  const activeRecordsView = {
    ...builtIn,
    id: "90d39da8-cd85-43cd-97af-751f84d77ab5",
    name: "Active records",
    systemKey: "active",
    position: 1,
    definition: {
      version: 1,
      viewType: "table",
      filters: {
        and: [{ field: "lifecycleStatus", op: "in", value: ["active"] }],
      },
      sort: [{ field: "name", dir: "asc" }],
      columns: [
        "name",
        "kind",
        "lifecycleStatus",
        "email",
        "phone",
        "lastTouchAt",
      ],
    },
  };

  const unknownKindView = {
    ...activeRecordsView,
    id: "57039da8-cd85-43cd-97af-751f84d77ab5",
    name: "Kind not known",
    systemKey: "unknown",
    position: 3,
    definition: {
      ...activeRecordsView.definition,
      filters: { and: [unknownKind] },
    },
  };

  const post = vi.fn(() =>
    Response.json({
      outcome: "done",
      records: unclassified.map(({ id }) => ({
        partyId: id,
        outcome: "changed",
      })),
    }),
  );

  show(unclassified, "", "all", {
    post,
    preferences: async () =>
      Response.json({
        tableId: "crm.records",
        views: [activeRecordsView, unknownKindView],
        defaultViewId: activeRecordsView.id,
        userDefaultViewId: null,
        tenantDefaultViewId: null,
        canManageTenantDefaults: false,
      }),
  });

  await screen.findByRole("button", { name: /List views.*Active records/ });
  expect(screen.queryByRole("checkbox", { name: "Select Ada" })).toBeNull();

  fireEvent.click(switcher());
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: /Kind not known/ }),
  );
  await waitFor(() =>
    expect(switcher().textContent).toContain("Kind not known"),
  );
  expect(changed.mock.lastCall?.[0].searchParams.get("view")).toBe(
    unknownKindView.id,
  );
  expect(changed.mock.lastCall?.[0].searchParams.has("filter")).toBe(false);

  const selectAda = await screen.findByRole("checkbox", { name: "Select Ada" });
  fireEvent.click(selectAda);
  expect(selectAda.getAttribute("aria-checked")).toBe("true");
  expect(screen.getByText("1 record selected")).toBeTruthy();

  fireEvent.click(switcher());
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: /Active records/ }),
  );
  await waitFor(() =>
    expect(switcher().textContent).toContain("Active records"),
  );
  expect(screen.queryByRole("checkbox", { name: "Select Ada" })).toBeNull();
  expect(screen.queryByText("1 record selected")).toBeNull();

  fireEvent.click(switcher());
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: /Kind not known/ }),
  );

  const reloadedAda = await screen.findByRole("checkbox", {
    name: "Select Ada",
  });

  expect(reloadedAda.getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByText("1 record selected")).toBeNull();

  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  fireEvent.click(screen.getByRole("button", { name: "Mark as churches" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Mark 2 as churches" }),
  );

  await screen.findByText("2 records are churches now.");
  expect(post).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify({
      partyIds: unclassified.map(({ id }) => id),
      kind: "org",
      orgType: "church",
    }),
  );
  expect(screen.queryByRole("checkbox", { name: "Select Ada" })).toBeNull();
  expect(screen.queryByRole("checkbox", { name: "Select River" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Ada" })).toBeNull();
  expect(screen.queryByRole("button", { name: "River" })).toBeNull();
  expect(switcher().textContent).toContain("Kind not known");
  expect(screen.queryByText("Changed")).toBeNull();
  expect(changed.mock.lastCall?.[0].searchParams.get("view")).toBe(
    unknownKindView.id,
  );
});
