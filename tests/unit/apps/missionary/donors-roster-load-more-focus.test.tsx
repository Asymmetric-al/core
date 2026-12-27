// @vitest-environment jsdom

import { serveWorkspace } from "./layout-shell";
import { getQueryClient } from "@asym/database/providers";
import {
  act,
  waitFor,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { Mock } from "vitest";
import { assert, afterEach, beforeEach, expect, test, vi } from "vitest";

// Partner rows as the donor rows hook returns them.
import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const fixture = vi.hoisted<{
  rows: Donor[];
  failure: { message: string; status: number } | null;
  loadMore: Mock;
  wide: boolean;
}>(() => ({
  rows: [],

  failure: null,
  loadMore: vi.fn(),
  // Phone width unless a test widens the screen.
  wide: false,
}));

const { DonorsPageRoster } =
  await import("../../../../apps/missionary/app/donors/donors-page-roster");

const { DonorsPageViewProvider } =
  await import("../../../../apps/missionary/app/donors/use-donors-page-view");

// The app's own copy, so the page's hooks read this client.
const { QueryClientProvider } =
  await import("../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js");

function partner(id: string, name: string, lastGift: string | null): Donor {
  return {
    id,
    name,
    initials: name
      .split(" ")
      .map((part) => part[0])
      .join(""),
    type: "Individual",
    status: "Active",
    total_given: 100,
    last_gift_date: lastGift,
    last_gift_amount: null,
    frequency: "One-time",
    email: `${id}@example.test`,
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
  };
}

const avery = partner("load-a", "Avery Stone", null);
const blake = partner("load-b", "Blake Rowe", null);

// The roster lists the most recent gift first, so Casey sorts above Avery.
const casey = partner("load-c", "Casey Reed", "2026-10-01");

beforeEach(() => {
  fixture.rows = [avery];
  nextPage = Promise.withResolvers<Response>();
  client.setQueryDefaults(key, { retry: false });
  serveWorkspace("load-more-missionary", (path, init) => {
    if (
      path === "/api/missionary/donors?limit=50&offset=50" &&
      (init.method ?? "GET") === "GET"
    ) {
      fixture.loadMore();

      return nextPage.promise;
    }

    if (path === "/api/missionary/portal" && init.method === "GET") {
      return new Promise<Response>(() => {});
    }

    throw new Error(`Unexpected partner request ${path}`);
  });

  fixture.failure = null;
  fixture.wide = false;
  fixture.loadMore.mockClear();
  // Phone width: the roster lists partner cards without a measured scroll box.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width") !== fixture.wide,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  }));
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const client = getQueryClient();
const key = ["donors", "missionary", "load-more-missionary", "redacted"];
let nextPage = Promise.withResolvers<Response>();

const page = () => (
  <QueryClientProvider client={client}>
    <DonorsPageViewProvider>
      <DonorsPageRoster />
    </DonorsPageViewProvider>
  </QueryClientProvider>
);

async function renderRoster() {
  client.setQueryData(key, {
    pages: [{ donors: fixture.rows, hasMore: true, nextOffset: 50 }],
    pageParams: [0],
  });

  return await act(async () => render(page()));
}

/** Presses Load more and holds it busy, as the next page is fetched. */
async function startLoadingMore() {
  const view = await renderRoster();
  const button = screen.getByRole("button", { name: "Load more partners" });
  button.focus();
  fireEvent.click(button);
  expect(fixture.loadMore).toHaveBeenCalledOnce();
  await waitFor(() =>
    expect(client.getQueryState(key)?.fetchStatus).toBe("fetching"),
  );
  view.rerender(page());
  expect(button.isConnected).toBe(true);
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute("aria-disabled")).toBe("true");

  return { view, button };
}

async function arrive(
  view: ReturnType<typeof render>,
  rows: Donor[],
  hasMore: boolean,
) {
  const known = new Set(fixture.rows.map((row) => row.id));
  const donors = rows.filter((row) => !known.has(row.id));
  await act(async () => {
    nextPage.resolve(
      fixture.failure
        ? Response.json(
            { error: fixture.failure.message },
            { status: fixture.failure.status },
          )
        : Response.json({ donors, hasMore, nextOffset: hasMore ? 100 : null }),
    );
  });
  await waitFor(() =>
    expect(client.getQueryState(key)?.fetchStatus).toBe("idle"),
  );
  view.rerender(page());
}

test("keeps Load more focused through a refresh and hands focus to an immediately returned last page", async () => {
  const view = await renderRoster();
  const button = screen.getByRole("button", { name: "Load more partners" });
  button.focus();
  const first = Promise.withResolvers<Response>();
  serveWorkspace("load-more-missionary", (path) => {
    if (path === "/api/missionary/donors?limit=50&offset=0") {
      return first.promise;
    }

    if (path === "/api/missionary/donors?limit=50&offset=50") {
      fixture.loadMore();

      return nextPage.promise;
    }

    throw new Error(`Unexpected partner read ${path}`);
  });
  const refresh = client.refetchQueries({ queryKey: key });
  view.rerender(page());
  expect(button.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(button);
  expect(fixture.loadMore).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button);
  await act(async () => {
    first.resolve(
      Response.json({ donors: [avery], hasMore: true, nextOffset: 50 }),
    );
    await refresh;
  });
  await waitFor(() =>
    expect(button.getAttribute("aria-disabled")).not.toBe("true"),
  );
  fireEvent.click(button);
  fireEvent.click(button);
  expect(fixture.loadMore).toHaveBeenCalledOnce();
  await arrive(view, [avery, blake], false);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /Blake Rowe/ }),
  );
});

test.each([
  { loaded: [0], next: 50 },
  { loaded: [0, 50], next: 100 },
])(
  "keeps Load more focused and disabled until Retry refreshes every page before offset $next",
  async ({ loaded, next }) => {
    client.setQueryDefaults(key, { retryDelay: 0 });
    const view = await renderRoster();
    const button = screen.getByRole("button", { name: "Load more partners" });

    if (next === 100) {
      fireEvent.click(button);
      await arrive(view, [avery, blake], true);
    }

    button.focus();
    const offsets: number[] = [];
    let failing = true;
    serveWorkspace("load-more-missionary", (path) => {
      if (path === "/api/missionary/donors?limit=50&offset=0") {
        offsets.push(0);

        return failing
          ? Response.json({ error: "Unavailable" }, { status: 500 })
          : Response.json({ donors: [casey], hasMore: true, nextOffset: 50 });
      }

      if (path === `/api/missionary/donors?limit=50&offset=${next}`) {
        offsets.push(next);

        return Response.json({
          donors: [partner("load-d", "Dana Fox", null)],
          hasMore: false,
          nextOffset: null,
        });
      }

      if (path === "/api/missionary/donors?limit=50&offset=50") {
        offsets.push(50);

        return Response.json({
          donors: [blake],
          hasMore: true,
          nextOffset: 100,
        });
      }

      throw new Error(`Unexpected partner read ${path}`);
    });

    await act(() => client.refetchQueries({ queryKey: key }));
    const notice = await screen.findByRole("alert");
    expect(notice.textContent).toContain("Couldn’t refresh your partners");
    expect(offsets).toEqual([0, 0, 0, 0]);
    failing = false;
    fireEvent.click(button);
    await waitFor(() =>
      expect(client.getQueryState(key)?.fetchStatus).toBe("idle"),
    );
    view.rerender(page());
    expect.soft(offsets).toEqual([0, 0, 0, 0]);
    expect.soft(notice.isConnected).toBe(true);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button);
    expect(screen.getByRole("button", { name: /Avery Stone/ })).toBeTruthy();

    const retry = within(notice).getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    await screen.findByRole("button", { name: /Casey Reed/ });
    expect(offsets).toEqual([0, 0, 0, 0, ...loaded]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: /Avery Stone/ })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: /All partners/ }),
    );
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(button);
    await screen.findByRole("button", { name: /Dana Fox/ });
    expect(offsets).toEqual([0, 0, 0, 0, ...loaded, next]);
  },
);

test("a cancelled page does not move focus when a later refresh adds a partner", async () => {
  const { view, button } = await startLoadingMore();
  let rows = [avery];

  serveWorkspace("load-more-missionary", (path) => {
    if (path === "/api/missionary/donors?limit=50&offset=0") {
      return Response.json({ donors: rows, hasMore: true, nextOffset: 50 });
    }

    throw new Error(`Unexpected partner request ${path}`);
  });

  await act(() => client.refetchQueries({ queryKey: key }));
  view.rerender(page());
  expect(document.activeElement).toBe(button);

  rows = [avery, blake];
  await act(() => client.refetchQueries({ queryKey: key }));
  view.rerender(page());
  expect(screen.getByRole("button", { name: /Blake Rowe/ })).toBeTruthy();
  expect(document.activeElement).toBe(button);
});

test("moves focus to the first newly loaded partner in roster order", async () => {
  const { view } = await startLoadingMore();
  await arrive(view, [avery, blake, casey], true);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /Casey Reed/ }),
  );
});

test("moves focus to the first new partner when the last page removes the button", async () => {
  const { view, button } = await startLoadingMore();
  await arrive(view, [avery, blake, casey], false);
  expect(button.isConnected).toBe(false);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /Casey Reed/ }),
  );
});

test("lands on the list heading when the last page brings no partner the filters show", async () => {
  const { view, button } = await startLoadingMore();
  fireEvent.change(screen.getByLabelText("Search partners"), {
    target: { value: "Avery" },
  });
  button.focus();
  await arrive(view, [avery, blake, casey], false);
  expect(button.isConnected).toBe(false);
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: /All partners/ }),
  );
});

test("leaves focus on Load more when the new page shows nothing under the filters", async () => {
  const { view, button } = await startLoadingMore();
  fireEvent.change(screen.getByLabelText("Search partners"), {
    target: { value: "Avery" },
  });
  button.focus();
  await arrive(view, [avery, blake, casey], true);
  expect(button.isConnected).toBe(true);
  expect(document.activeElement).toBe(button);
});

test("does not count a partner the filters hid before Load more as newly loaded", async () => {
  fixture.rows = [avery, blake];
  const view = await renderRoster();
  const search = screen.getByLabelText("Search partners");
  fireEvent.change(search, { target: { value: "Avery" } });
  const button = screen.getByRole("button", { name: "Load more partners" });
  button.focus();
  fireEvent.click(button);
  await waitFor(() =>
    expect(client.getQueryState(key)?.fetchStatus).toBe("fetching"),
  );
  view.rerender(page());
  // Blake was loaded already; clearing the search shows him again.
  fireEvent.change(search, { target: { value: "" } });
  button.focus();
  await arrive(view, [avery, blake, partner("load-d", "Dana Fox", null)], true);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /Dana Fox/ }),
  );
});

test("keeps focus on Load more and the partners in place when the next page fails to load", async () => {
  const { view, button } = await startLoadingMore();
  fixture.failure = { message: "Partners could not be loaded", status: 500 };
  await arrive(view, [avery], true);
  expect(screen.getByRole("alert").textContent).toContain(
    "Couldn’t load more partners",
  );
  expect(screen.getByRole("button", { name: /Avery Stone/ })).toBeTruthy();
  expect(button.isConnected).toBe(true);
  expect(document.activeElement).toBe(button);
});

test.each([
  ["more pages are left", true],
  ["the last page removes the button", false],
])(
  "moves focus to the first new partner when Retry loads the failed page and %s",
  async (_case, hasMore) => {
    const { view } = await startLoadingMore();
    fixture.failure = { message: "Partners could not be loaded", status: 500 };
    await arrive(view, [avery], true);

    fixture.failure = null;
    nextPage = Promise.withResolvers<Response>();
    const retry = screen.getByRole("button", { name: "Retry" });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(fixture.loadMore).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Trying again…" }));
    expect(fixture.loadMore).toHaveBeenCalledTimes(2);
    await arrive(view, [avery, blake, casey], hasMore);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /Casey Reed/ }),
    );
  },
);

test("moves focus to Try again when the next page is refused", async () => {
  const { view, button } = await startLoadingMore();
  fixture.failure = { message: "Not your partners", status: 403 };
  await arrive(view, [avery], true);
  expect(button.isConnected).toBe(false);
  expect(screen.getByRole("alert").textContent).toContain("Not your partners");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Try again" }),
  );
});

test("hands focus to the new partner's row in the wide table", async () => {
  fixture.wide = true;
  // The virtualized table renders rows only into a measured scroll box.
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(640);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(560);
  const { view } = await startLoadingMore();
  expect(screen.getByRole("table")).toBeTruthy();
  await arrive(view, [avery, blake, casey], true);
  const focused = document.activeElement;
  assert.instanceOf(focused, HTMLElement);
  // The row's own partner button, found by the id the hand-off looks up.
  expect(focused.getAttribute("data-partner-id")).toBe("load-c");
  expect(focused.closest("tr")).not.toBeNull();
  expect(within(focused).getByText("Casey Reed")).toBeTruthy();
});

/** The partner ids the table has in the DOM, top to bottom. */
function renderedPartnerIds() {
  return Array.from(
    document.querySelectorAll<HTMLElement>("tr [data-partner-id]"),
    (element) => element.dataset.partnerId,
  );
}

test.each([
  ["more pages are left", true],
  ["the last page removes the button", false],
])(
  "hands focus to a rendered new partner when the long table was scrolled to Load more and %s",
  async (_case, hasMore) => {
    fixture.wide = true;
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(640);
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(560);
    // 100 partners, one gift a day apart, newest first. The first page holds
    // the odd places and the next page the even ones, so new partners land
    // all through the list, including at the very top.
    const day = 24 * 60 * 60 * 1000;
    const start = Date.UTC(2026, 9, 1);

    const rows = Array.from({ length: 100 }, (_, place) =>
      partner(
        `${place % 2 === 0 ? "new" : "old"}-${place}`,
        `Partner ${place}`,
        new Date(start - place * day).toISOString().slice(0, 10),
      ),
    );

    const firstPage = rows.filter((_, place) => place % 2 === 1);
    fixture.rows = firstPage;
    const view = await renderRoster();
    // The table's own scroll box, capped at the roster's 640px.
    let scrollBox = screen.getByRole("table").parentElement;

    while (scrollBox && !scrollBox.style.maxHeight) {
      scrollBox = scrollBox.parentElement;
    }

    if (!scrollBox) {
      throw new Error("The table has no scroll box");
    }

    // Tabbing down to Load more scrolls the box to the bottom: 50 rows of
    // 88px under a 640px window.
    Object.defineProperty(scrollBox, "scrollTop", {
      configurable: true,
      value: 50 * 88 - 640,
    });
    fireEvent.scroll(scrollBox);
    expect(renderedPartnerIds()).toContain("old-99");
    expect(renderedPartnerIds()).not.toContain("old-1");

    const button = screen.getByRole("button", { name: "Load more partners" });
    button.focus();
    fireEvent.click(button);
    await waitFor(() =>
      expect(client.getQueryState(key)?.fetchStatus).toBe("fetching"),
    );
    view.rerender(page());
    expect(document.activeElement).toBe(button);
    await arrive(view, rows, hasMore);

    // The newest new partner sorts to the top, outside the rendered window.
    const rendered = renderedPartnerIds();
    expect(rendered).not.toContain("new-0");
    const firstRenderedNew = rendered.find((id) => id?.startsWith("new-"));
    expect(firstRenderedNew).toBeDefined();
    const focused = document.activeElement;
    assert.instanceOf(focused, HTMLElement);
    expect(focused.getAttribute("data-partner-id")).toBe(firstRenderedNew);
  },
);
