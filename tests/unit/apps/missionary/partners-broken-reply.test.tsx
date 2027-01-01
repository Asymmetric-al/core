// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { useMissionaryDonorRows } from "@asym/database/hooks";

import { DonorsPageRoster } from "../../../../apps/missionary/app/donors/donors-page-roster";
import {
  getActivityUnavailableReason,
  getEditUnavailableReason,
  toPartnerSafeDonor,
} from "../../../../apps/missionary/app/donors/donors-page-model";
import { DonorsPageViewProvider } from "../../../../apps/missionary/app/donors/use-donors-page-view";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import { serveWorkspace } from "./layout-shell";

const named = {
  id: "named-a",
  name: "Avery Stone",
  initials: "AS",
  type: "Person",
  status: "Active",
  total_given: null,
  last_gift_date: null,
  last_gift_amount: null,
  has_gift_history: false,
  updates_removed: null,
  frequency: "One-time",
  email: "avery@example.test",
  phone: "555-0100",
  preferred_contact: "email",
  location: "Fixture City",
  address: {},
  joined_date: "2026-01-01T12:00:00Z",
  tags: [],
  score: 0,
  activities: [],
  recurring_donations: [],
  has_active_pledge: false,
  is_anonymous: false,
  own_partner: true,
  can_edit: true,
  contact_wish: null,
};

const wholeList = { donors: [named], hasMore: false, nextOffset: null };
const emptyList = { donors: [], hasMore: false, nextOffset: null };
const firstPage = { donors: [named], hasMore: true, nextOffset: 50 };

function without(...keys: string[]) {
  return Object.fromEntries(
    Object.entries(named).filter(([key]) => !keys.includes(key)),
  );
}

function pageOf<Row>(row: Row) {
  return { donors: [row], hasMore: false, nextOffset: null };
}

const replies = new Map<number, unknown[]>();

function serve(offset: number, ...bodies: unknown[]) {
  replies.set(offset, bodies);
}

function newClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  onTestFinished(() => client.clear());

  return client;
}

function readRows() {
  const client = newClient();

  return renderHook(() => useMissionaryDonorRows("missionary-1"), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  }).result;
}

async function openRoster() {
  await act(async () =>
    render(
      <QueryClientProvider client={newClient()}>
        <DonorsPageViewProvider>
          <DonorsPageRoster />
        </DonorsPageViewProvider>
      </QueryClientProvider>,
    ),
  );
}

beforeEach(() => {
  replies.clear();
  serveWorkspace("missionary-1", (path) => {
    const offset = /^\/api\/missionary\/donors\?limit=50&offset=(\d+)$/.exec(
      path,
    )?.[1];

    const bodies = replies.get(Number(offset));

    return bodies && bodies.length > 0
      ? Response.json(bodies.shift())
      : undefined;
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width"),
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }));
});

afterEach(cleanup);

describe("A Partners reply that is broken", () => {
  it.each([
    ["is an empty object", {}],
    ["has no list", { hasMore: false, nextOffset: null }],
    ["has a null list", { ...emptyList, donors: null }],
    ["does not say whether more follows", { donors: [], nextOffset: null }],
    ["leaves out the next offset", { donors: [named], hasMore: false }],
    ["has a next offset in text", { ...firstPage, nextOffset: "50" }],
    ["has a fractional next offset", { ...firstPage, nextOffset: 50.5 }],
    ["has a negative next offset", { ...firstPage, nextOffset: -50 }],
    ["promises more with no next offset", { ...firstPage, nextOffset: null }],
    ["ends the list with a next offset", { ...firstPage, hasMore: false }],
    ["would read the same page again", { ...firstPage, nextOffset: 0 }],
    [
      "does not say whether a partner is anonymous",
      pageOf(without("is_anonymous")),
    ],
  ])("fails when it %s", async (_case, body) => {
    serve(0, body);
    const result = readRows();

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.error?.message).toBe("Could not read your partners.");
    expect(result.current.data).toEqual([]);
  });

  it("offers a retry that brings the partners", async () => {
    serve(0, {}, wholeList);
    await openRoster();

    await screen.findByText("Could not read your partners.");
    expect(screen.queryByText("No partners yet")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await expect(screen.findByText("Avery Stone")).resolves.toBeTruthy();
    expect(screen.queryByText("Could not read your partners.")).toBeNull();
  });

  it.each([
    ["is an empty object", {}],
    ["points back to itself", { ...firstPage, donors: [], nextOffset: 50 }],
    ["has a next offset in text", { ...firstPage, nextOffset: "100" }],
  ])(
    "keeps the partners already read when the next page %s, and reads on when asked again",
    async (_case, broken) => {
      serve(0, firstPage);
      serve(50, broken, pageOf({ ...named, id: "named-b", name: "Blair Oak" }));
      const result = readRows();
      await waitFor(() => expect(result.current.hasMore).toBe(true));

      await act(async () => await result.current.loadMore());

      await waitFor(() => expect(result.current.loadMoreFailed).toBe(true));
      expect(result.current.data.map(({ id }) => id)).toEqual(["named-a"]);
      expect(result.current.error).toBeNull();
      expect(result.current.hasMore).toBe(true);

      await act(async () => await result.current.loadMore());

      await waitFor(() => expect(result.current.data).toHaveLength(2));
      expect(result.current.loadMoreFailed).toBe(false);
      expect(result.current.hasMore).toBe(false);
    },
  );
});

describe("A Partners reply that is whole", () => {
  it("is an empty list when it says so", async () => {
    serve(0, emptyList);
    const result = readRows();

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.error).toBeNull();
    expect(result.current.data).toEqual([]);
    expect(result.current.hasMore).toBe(false);
  });

  it("holds no identity for an anonymous partner who came with one", async () => {
    serve(
      0,
      pageOf({
        ...named,
        is_anonymous: true,
        legal_name: "Stone Trust",
        secret_note: "Avery’s cabin",
        address: { street: "1 Hidden Way" },
        tags: ["vip"],
        contact_wish: "no_email",
        last_gift_date: "2026-05-01",
      }),
    );
    const result = readRows();

    await waitFor(() => expect(result.current.data).toHaveLength(1));

    const [row] = result.current.data;
    expect(row).toMatchObject({
      id: "named-a",
      name: "Anonymous partner",
      initials: "AP",
      email: "",
      phone: "",
      can_edit: false,
      contact_wish: null,
      is_anonymous: true,
      last_gift_date: "2026-05-01",
    });
    expect(JSON.stringify(row)).not.toMatch(
      /avery|stone|hidden|vip|555|fixture city/i,
    );
  });

  it.each([
    ["both flags", ["own_partner", "can_edit"]],
    ["the edit flag", ["can_edit"]],
    ["the own-partner flag", ["own_partner"]],
  ])("shows a partner without %s but lets nobody edit", async (_case, keys) => {
    serve(0, pageOf(without(...keys)));
    const result = readRows();

    await waitFor(() => expect(result.current.data).toHaveLength(1));

    const [row] = result.current.data;
    expect(row).toMatchObject({ name: "Avery Stone", can_edit: false });
    const shown = result.current.data.map(toPartnerSafeDonor);
    expect(shown.map(getEditUnavailableReason)).toEqual([
      "This partner’s details can’t be edited",
    ]);
    expect(shown.map(getActivityUnavailableReason)).toEqual([
      "Activity can’t be logged for this partner",
    ]);
  });

  it("keeps editing for a partner whose flags allow it", async () => {
    serve(0, wholeList);
    const result = readRows();

    await waitFor(() => expect(result.current.data).toHaveLength(1));

    const shown = result.current.data.map(toPartnerSafeDonor);
    expect(shown.map(getEditUnavailableReason)).toEqual([null]);
  });

  it("drops an amount that came without its currency", async () => {
    serve(0, pageOf({ ...named, total_given: 75_500, last_gift_amount: 900 }));
    const result = readRows();

    await waitFor(() => expect(result.current.data).toHaveLength(1));

    expect(result.current.data[0]).toMatchObject({
      total_given: null,
      last_gift_amount: null,
    });
  });
});
