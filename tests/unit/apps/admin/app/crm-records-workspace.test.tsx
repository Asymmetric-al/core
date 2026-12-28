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
import type { PartyListRow } from "@asym/database/types";
import {
  PartyGrid,
  usePartyList,
} from "../../../../../apps/admin/app/(app)/crm/party-grid";

const open = vi.fn<(id: string) => void>();
const changed = vi.fn();

function List() {
  const list = usePartyList("all");

  return <PartyGrid list={list} onOpen={open} />;
}

function show(rows: PartyListRow[], searchParams = "") {
  const request = vi.fn(async (path: string) => {
    if (path.includes("/facets?")) {
      return Response.json({
        tags: ["Across pages"],
        lifecycleStatuses: ["active", "archived"],
        kinds: ["person", null],
        orgTypes: ["school"],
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
        <List />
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
      workerAssignmentId: "assignment",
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
