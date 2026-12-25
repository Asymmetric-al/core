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
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { DonorsPageRoster } from "../../../../apps/missionary/app/donors/donors-page-roster";
import { DonorsPageViewProvider } from "../../../../apps/missionary/app/donors/use-donors-page-view";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const fixture = { rows: new Array<Donor>() };
const unexpected: string[] = [];

function offlineRequest(path: string, init?: RequestInit) {
  const request = `${init?.method ?? "GET"} ${path}`;

  if (request === "GET /api/auth/session?profile=1") {
    return Response.json({
      user: { id: "user-fixture", email: null },
      profile: {
        id: "roster-menu-missionary",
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
    partner("menu-a", "Avery Stone", { has_active_pledge: true }),
    partner("menu-b", "Blake Moore", { status: "Lapsed" }),
  ];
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

const PARTNERS = ["donors", "missionary", "roster-menu-missionary", "redacted"];

async function renderRoster() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });

  client.setQueryData(PARTNERS, {
    pages: [{ donors: fixture.rows, hasMore: false, nextOffset: null }],
    pageParams: [0],
  });

  render(
    <QueryClientProvider client={client}>
      <DonorsPageViewProvider>
        <DonorsPageRoster />
      </DonorsPageViewProvider>
    </QueryClientProvider>,
  );
  const list = client.getQueryCache().find({ queryKey: PARTNERS });

  while (!list?.isActive()) {
    await act(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    });
  }

  await screen.findByText("Avery Stone");
}

function shownPartners() {
  return screen
    .getAllByText(/^(Avery Stone|Blake Moore)$/)
    .map((name) => name.textContent);
}

/** A labelled group in the menu behind `trigger`; menus stay open after a choice. */
async function menuGroup(trigger: string, name: string) {
  if (!screen.queryByRole("menu")) {
    fireEvent.click(screen.getByRole("button", { name: trigger }));
  }

  return await screen.findByRole("group", { name });
}

function choiceNames(group: HTMLElement) {
  return within(group)
    .getAllByRole("menuitemradio")
    .map((choice) => choice.textContent);
}

function checkedChoiceNames(group: HTMLElement) {
  return within(group)
    .getAllByRole("menuitemradio", { checked: true })
    .map((choice) => choice.textContent);
}

function choose(group: HTMLElement, name: string) {
  fireEvent.click(within(group).getByRole("menuitemradio", { name }));
}

test("sorts by one field at a time, with direction as its own on/off choice", async () => {
  await renderRoster();
  expect(shownPartners()).toEqual(["Avery Stone", "Blake Moore"]);

  const sort = await menuGroup("Sort partners", "Sort by");
  expect(choiceNames(sort)).toEqual(["Last gift", "Name", "Partner since"]);
  expect(checkedChoiceNames(sort)).toEqual(["Last gift"]);

  choose(sort, "Name");
  expect(checkedChoiceNames(sort)).toEqual(["Name"]);
  await waitFor(() =>
    expect(shownPartners()).toEqual(["Blake Moore", "Avery Stone"]),
  );

  // Direction is independent of the field, so it stays a checkbox.
  const ascending = screen.getByRole("menuitemcheckbox", { name: "Ascending" });
  expect(ascending.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(ascending);
  expect(ascending.getAttribute("aria-checked")).toBe("true");
  expect(checkedChoiceNames(sort)).toEqual(["Name"]);
  await waitFor(() =>
    expect(shownPartners()).toEqual(["Avery Stone", "Blake Moore"]),
  );
});

test.each(["Active", "Lapsed", "New", "At Risk"] as const)(
  "offers no status or tag filter and shows no status for a partner stored as %s",
  async (status) => {
    fixture.rows = [partner("menu-a", "Avery Stone", { status })];
    await renderRoster();
    expect(screen.queryByText(status)).toBeNull();

    await menuGroup("Filter partners", "Monthly giving");
    expect(choiceNames(screen.getByRole("menu"))).toEqual([
      "All",
      "Gives monthly",
      "Doesn’t give monthly",
    ]);
    expect(screen.queryAllByRole("menuitemcheckbox")).toEqual([]);
  },
);

test("opens the plain list from an address that still names a removed filter", async () => {
  window.history.replaceState(
    null,
    "",
    "/donors?status=Lapsed&filter=needsAttention&tag=major-donor",
  );

  try {
    await renderRoster();
    expect(shownPartners()).toEqual(["Avery Stone", "Blake Moore"]);
    expect(screen.queryByRole("button", { name: "Clear all" })).toBeNull();
  } finally {
    window.history.replaceState(null, "", "/");
  }
});

test("filters by monthly giving as one choice and clears from its All choice", async () => {
  await renderRoster();
  const monthly = await menuGroup("Filter partners", "Monthly giving");
  expect(choiceNames(monthly)).toEqual([
    "All",
    "Gives monthly",
    "Doesn’t give monthly",
  ]);
  expect(checkedChoiceNames(monthly)).toEqual(["All"]);

  choose(monthly, "Gives monthly");
  expect(checkedChoiceNames(monthly)).toEqual(["Gives monthly"]);
  await waitFor(() => expect(shownPartners()).toEqual(["Avery Stone"]));

  choose(monthly, "Doesn’t give monthly");
  expect(checkedChoiceNames(monthly)).toEqual(["Doesn’t give monthly"]);
  await waitFor(() => expect(shownPartners()).toEqual(["Blake Moore"]));

  choose(monthly, "All");
  expect(checkedChoiceNames(monthly)).toEqual(["All"]);
  await waitFor(() =>
    expect(shownPartners()).toEqual(["Avery Stone", "Blake Moore"]),
  );
});
