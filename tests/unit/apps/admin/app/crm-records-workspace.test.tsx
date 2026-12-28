// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/crm"}
import { RecordDrawerHost } from "../../../../../apps/admin/app/(app)/crm/record-drawer-host";
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { NuqsTestingAdapter } from "../../../../../apps/admin/node_modules/nuqs/dist/adapters/testing.js";
import { partyRow } from "../../../packages/database/party-list-fixtures";
import type { PartyListRow, PartyScope } from "@asym/database/types";
import {
  PartyGrid,
  usePartyList,
} from "../../../../../apps/admin/app/(app)/crm/party-grid";

const open = vi.fn<(id: string) => void>();
const changed = vi.fn();

function List({ scope }: { scope: PartyScope }) {
  const list = usePartyList(scope);

  return <PartyGrid list={list} onOpen={open} />;
}

function show(
  rows: PartyListRow[],
  searchParams = "",
  scope: PartyScope = "all",
) {
  const request = vi.fn(async (path: string) => {
    if (path.includes("/facets?")) {
      return Response.json({
        tags: ["Across pages"],
        lifecycleStatuses: ["active", "archived"],
        kinds: ["person", null],
        orgTypes: ["school", null],
      });
    }

    return Response.json({ rows, hasMore: false, nextCursor: null, limit: 50 });
  });

  vi.stubGlobal("fetch", request);
  render(
    <QueryProvider>
      <NuqsTestingAdapter
        hasMemory
        searchParams={searchParams}
        onUrlUpdate={changed}
      >
        <List scope={scope} />
      </NuqsTestingAdapter>
    </QueryProvider>,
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
        displayName: "Name withheld",
        tags: null,
        isWorker: true,
      },
    ],
    "view=board",
  );

  const record = await screen.findByRole("button", { name: "Name withheld" });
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
    request.mock.calls.map(([path]) => path.split("?")[0]).toSorted(),
  ).toEqual(["/api/admin/crm/parties", "/api/admin/crm/parties/facets"]);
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

test("shows a merged protected name and the same empty household as any unlinked person", async () => {
  show(
    [
      {
        ...partyRow,
        displayName: "Name withheld",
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

  const protectedName = await screen.findByRole("button", {
    name: /^Name withheld/,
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
    and: [{ field: "orgType", op: "in", value: [null] }],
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
  expect(queries).toHaveLength(2);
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
  expect(changed).toHaveBeenLastCalledWith(
    expect.objectContaining({
      options: expect.objectContaining({ history: "replace" }),
    }),
  );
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
  expect(changed).toHaveBeenLastCalledWith(
    expect.objectContaining({
      options: expect.objectContaining({ history: "push" }),
    }),
  );
});
