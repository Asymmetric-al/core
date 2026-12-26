// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DonorsPageRoster } from "../../../../apps/missionary/app/donors/donors-page-roster";
import { DonorsPageStats } from "../../../../apps/missionary/app/donors/donors-page-stats";
import { DonorsPageViewProvider } from "../../../../apps/missionary/app/donors/use-donors-page-view";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const fixture = { rows: new Array<Donor>(), hasMore: false };
const unexpected: string[] = [];

function offlineRequest(path: string, init?: RequestInit) {
  const request = `${init?.method ?? "GET"} ${path}`;

  if (request === "GET /api/auth/session?profile=1") {
    return Response.json({
      user: { id: "user-fixture", email: null },
      profile: {
        id: "roster-filter-missionary",
        user_id: "user-fixture",
        email: null,
        first_name: null,
        last_name: null,
        display_name: null,
        avatar_url: null,
      },
    });
  }

  unexpected.push(request);
  throw new Error(request);
}

function partner(id: string, name: string, overrides: Partial<Donor>): Donor {
  return {
    id,
    name,
    initials: name.slice(0, 2).toUpperCase(),
    type: "Individual",
    status: "Active",
    total_given: 100,
    last_gift_date: null,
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
    ...overrides,
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) =>
    offlineRequest(path, init),
  );
  fixture.rows = [
    partner("filter-a", "Avery Stone", { has_active_pledge: true }),
    partner("filter-b", "Blake Moore", { status: "Lapsed" }),
  ];
  fixture.hasMore = false;
  // Phone width: the roster lists partner cards without a measured scroll box.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width"),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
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

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

async function renderPartners() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });

  client.setQueryData(
    ["donors", "missionary", "roster-filter-missionary", "redacted"],
    {
      pages: [
        {
          donors: fixture.rows,
          hasMore: fixture.hasMore,
          nextOffset: fixture.hasMore ? fixture.rows.length : null,
        },
      ],
      pageParams: [0],
    },
  );
  client.setQueryData(["missionary", "portal"], { support: null });
  render(
    <QueryClientProvider client={client}>
      <DonorsPageViewProvider>
        <DonorsPageStats />
        <DonorsPageRoster />
      </DonorsPageViewProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole("textbox", { name: "Search partners" });
  await waitFor(() =>
    expect(screen.queryByLabelText("Loading partners")).toBeNull(),
  );
}

function shownPartners() {
  return screen
    .getAllByText(/^(Avery Stone|Blake Moore)$/)
    .map((name) => name.textContent);
}

async function filterByMonthlyGiving(name: string) {
  fireEvent.click(screen.getByRole("button", { name: "Filter partners" }));
  const menu = await screen.findByRole("menu");
  fireEvent.click(within(menu).getByRole("menuitemradio", { name }));
  fireEvent.keyDown(menu, { key: "Escape", code: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

function chip(name: string) {
  return screen.getByRole("button", { name });
}

function searchBox() {
  return screen.getByRole("textbox", { name: "Search partners" });
}

describe("roster filter chips", () => {
  it("moves focus to the search box when the chip is removed", async () => {
    await renderPartners();
    await filterByMonthlyGiving("Gives monthly");

    const monthly = chip("Clear recurring filter");
    act(() => monthly.focus());
    fireEvent.click(monthly);

    await waitFor(() => expect(document.activeElement).toBe(searchBox()));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Clear all" })).toBeNull(),
    );
    expect(shownPartners()).toEqual(["Avery Stone", "Blake Moore"]);
  });

  it("returns focus to the search box after Clear all", async () => {
    await renderPartners();
    await filterByMonthlyGiving("Gives monthly");

    const clearAll = chip("Clear all");
    act(() => clearAll.focus());
    fireEvent.click(clearAll);

    await waitFor(() => expect(document.activeElement).toBe(searchBox()));
    expect(shownPartners()).toEqual(["Avery Stone", "Blake Moore"]);
  });

  it("returns focus to the search box after Clear search in the empty results", async () => {
    await renderPartners();
    fireEvent.change(searchBox(), { target: { value: "Nobody" } });
    const clear = await screen.findByRole("button", { name: "Clear search" });
    act(() => clear.focus());
    fireEvent.click(clear);

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull(),
    );
    expect(document.activeElement).toBe(searchBox());
    expect(shownPartners()).toEqual(["Avery Stone", "Blake Moore"]);
  });

  it("moves focus to the search box when only a search is left", async () => {
    await renderPartners();
    fireEvent.change(searchBox(), { target: { value: "Blake" } });
    await filterByMonthlyGiving("Doesn’t give monthly");

    const monthly = chip("Clear recurring filter");
    act(() => monthly.focus());
    fireEvent.click(monthly);

    await waitFor(() => expect(document.activeElement).toBe(searchBox()));
    expect(chip("Clear all")).toBeTruthy();
  });
});

describe("empty roster results", () => {
  function emptyState() {
    const title = document.querySelector('[data-slot="empty-title"]');

    const description = document.querySelector(
      '[data-slot="empty-description"]',
    );

    return {
      title: title?.textContent ?? null,
      description: description?.textContent ?? null,
    };
  }

  it("says a missionary with no partners has none yet, not that a search found none", async () => {
    fixture.rows = [];
    await renderPartners();

    await waitFor(() =>
      expect(emptyState()).toEqual({
        title: "No partners yet",
        description: "Add your first partner to get started",
      }),
    );
    expect(screen.queryByRole("button", { name: /^Clear/ })).toBeNull();
  });

  it("keeps saying there are no partners yet when a filter is on an empty roster", async () => {
    fixture.rows = [];
    await renderPartners();
    await filterByMonthlyGiving("Gives monthly");

    expect(emptyState().title).toBe("No partners yet");
    const empty = document.querySelector<HTMLElement>('[data-slot="empty"]');
    expect(empty).toBeTruthy();
    expect(
      empty ? within(empty).queryByRole("button", { name: /^Clear/ }) : null,
    ).toBeNull();
  });

  it("names a search miss as a search, with Clear search", async () => {
    await renderPartners();
    fireEvent.change(searchBox(), { target: { value: "Nobody" } });

    await waitFor(() =>
      expect(emptyState()).toEqual({
        title: "No partners match your search",
        description:
          "Search looks at names, emails, locations and organizations.",
      }),
    );
    expect(screen.getByRole("button", { name: "Clear search" })).toBeTruthy();
  });

  it("names a filter miss as filters, with Clear filters", async () => {
    fixture.rows = [
      partner("filter-b", "Blake Moore", { has_active_pledge: false }),
    ];
    await renderPartners();
    await filterByMonthlyGiving("Gives monthly");

    expect(emptyState()).toEqual({
      title: "No partners match these filters",
      description: "Change or clear the filters to see more partners.",
    });

    const clear = screen.getByRole("button", { name: "Clear filters" });
    act(() => clear.focus());
    fireEvent.click(clear);

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Clear filters" }),
      ).toBeNull(),
    );
    expect(document.activeElement).toBe(searchBox());
    expect(screen.getByText("Blake Moore")).toBeTruthy();
  });

  it("names a miss from both, and clears both back to the search box", async () => {
    await renderPartners();
    fireEvent.change(searchBox(), { target: { value: "Blake" } });
    await filterByMonthlyGiving("Gives monthly");

    expect(emptyState()).toEqual({
      title: "No partners match your search and filters",
      description: "Change the search or filters to see more partners.",
    });

    const clear = screen.getByRole("button", {
      name: "Clear search and filters",
    });

    act(() => clear.focus());
    fireEvent.click(clear);

    await waitFor(() =>
      expect(shownPartners()).toEqual(["Avery Stone", "Blake Moore"]),
    );
    expect(document.activeElement).toBe(searchBox());
    expect(searchBox()).toHaveProperty("value", "");
  });

  it("says only the loaded partners were checked while more pages remain", async () => {
    fixture.hasMore = true;
    await renderPartners();
    fireEvent.change(searchBox(), { target: { value: "Nobody" } });

    await waitFor(() =>
      expect(emptyState()).toEqual({
        title: "No partners match your search",
        description:
          "Only the 2 partners loaded so far were checked. Load more partners to check the rest.",
      }),
    );
    expect(
      screen.getByRole("button", { name: "Load more partners" }),
    ).toBeTruthy();
  });

  it("uses singular grammar when only one partner is loaded and more pages remain", async () => {
    fixture.rows = [
      partner("filter-a", "Avery Stone", { has_active_pledge: true }),
    ];
    fixture.hasMore = true;
    await renderPartners();
    fireEvent.change(searchBox(), { target: { value: "Nobody" } });

    await waitFor(() =>
      expect(emptyState()).toEqual({
        title: "No partners match your search",
        description:
          "Only the 1 partner loaded so far was checked. Load more partners to check the rest.",
      }),
    );
  });

  it("does not say no partners yet when none are loaded but more pages exist", async () => {
    fixture.rows = [];
    fixture.hasMore = true;
    await renderPartners();

    await waitFor(() =>
      expect(emptyState()).toEqual({
        title: "No partners loaded yet",
        description: "Load more partners to check the rest.",
      }),
    );
    expect(screen.queryByRole("button", { name: /^Clear/ })).toBeNull();
  });
});

describe("stat tiles that filter the roster", () => {
  function tile(label: string) {
    return screen.getByRole("button", { name: new RegExp(`^${label}`) });
  }

  it("turns the Monthly partners filter off when pressed again", async () => {
    await renderPartners();
    const monthly = tile("Monthly partners");
    expect(monthly.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(monthly);
    expect(monthly.getAttribute("aria-pressed")).toBe("true");
    await waitFor(() => expect(shownPartners()).toEqual(["Avery Stone"]));

    fireEvent.click(monthly);
    expect(monthly.getAttribute("aria-pressed")).toBe("false");
    expect(
      screen.queryByRole("button", { name: "Clear recurring filter" }),
    ).toBeNull();
    await waitFor(() =>
      expect(shownPartners()).toEqual(["Avery Stone", "Blake Moore"]),
    );
  });

  it("replaces an earlier search when turned on", async () => {
    await renderPartners();
    fireEvent.change(searchBox(), { target: { value: "Blake" } });
    fireEvent.click(tile("Monthly partners"));

    expect(searchBox()).toHaveProperty("value", "");
    await waitFor(() => expect(shownPartners()).toEqual(["Avery Stone"]));
  });

  it("clears only its own filter when turned off, keeping a later search", async () => {
    await renderPartners();
    const monthly = tile("Monthly partners");
    fireEvent.click(monthly);
    fireEvent.change(searchBox(), { target: { value: "Avery" } });

    fireEvent.click(monthly);

    expect(monthly.getAttribute("aria-pressed")).toBe("false");
    expect(searchBox()).toHaveProperty("value", "Avery");
  });
});
