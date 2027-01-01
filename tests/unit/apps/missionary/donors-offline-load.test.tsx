// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { assert, afterEach, beforeEach, expect, test, vi } from "vitest";

import { DonorsPageRoster } from "../../../../apps/missionary/app/donors/donors-page-roster";
import { DonorsPageStats } from "../../../../apps/missionary/app/donors/donors-page-stats";
import { DonorsPageViewProvider } from "../../../../apps/missionary/app/donors/use-donors-page-view";

import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

const unexpected: string[] = [];

function offlineRequest(path: string, init?: RequestInit) {
  const request = `${init?.method ?? "GET"} ${path}`;

  if (request === "GET /api/auth/session?profile=1") {
    return Response.json({
      user: { id: "user-fixture", email: null },
      profile: {
        id: "offline-missionary",
        user_id: "user-fixture",
        email: null,
        first_name: null,
        last_name: null,
        display_name: null,
        avatar_url: null,
      },
    });
  }

  if (
    request === "GET /api/missionary/portal" ||
    request === "GET /api/missionary/donors?limit=50&offset=0"
  ) {
    return dataRequest(path);
  }

  unexpected.push(request);
  throw new Error(request);
}

let dataRequest: (url: string) => Promise<Response>;

const partner = {
  id: "offline-a",
  name: "Avery Stone",
  initials: "AS",
  type: "Person",
  status: "Active",
  total_given: null,
  last_gift_date: null,
  last_gift_amount: null,
  frequency: "One-time",
  email: "offline-a@example.test",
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
};

const portal = {
  support: {
    recurringMonthlyCents: 5000,
    recurringCurrency: "USD",
    monthlyPartnerCount: 1,
  },
};

/** Answers the partner list and the portal; the list fails while `failing`. */
function serve(state: { failing: boolean }) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.startsWith("/api/missionary/portal")) {
      return Response.json({ portal }, { status: 200 });
    }

    return state.failing
      ? Response.json(
          { error: "Fixture failure" },
          {
            status: 500,
          },
        )
      : Response.json(
          {
            donors: [partner],
            hasMore: false,
            nextOffset: null,
          },
          { status: 200 },
        );
  });

  dataRequest = fetchMock;
  vi.stubGlobal(
    "fetch",
    async (path: string, init?: RequestInit) =>
      await offlineRequest(path, init),
  );

  return fetchMock;
}

function setOnline(online: boolean) {
  act(() => {
    const client = getQueryClient();
    client.mount();

    try {
      window.dispatchEvent(new Event(online ? "online" : "offline"));
    } finally {
      client.unmount();
    }
  });
}

beforeEach(() => {
  // Phone width: the roster lists partner cards without a measured scroll box.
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

afterEach(() => {
  cleanup();
  setOnline(true);
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }

  getQueryClient().clear();
});

const page = () => (
  <QueryProvider>
    <DonorsPageViewProvider>
      <DonorsPageRoster />
    </DonorsPageViewProvider>
  </QueryProvider>
);

/** Long enough for a load that could run to answer. */
const settle = () =>
  act(
    () =>
      new Promise((resolve) => {
        setTimeout(resolve, 50);
      }),
  );

const TILES = ["Partners", "Monthly partners"] as const;

/** A summary tile above the roster, found by its label. */
function tile(label: (typeof TILES)[number]) {
  const card = screen
    .getByText(label, { selector: '[data-slot="card-description"]' })
    .closest<HTMLElement>('[data-slot="card"]');

  assert.isNotNull(card);

  return card;
}

test("shows the loading list, not an empty one, while the first load waits offline", async () => {
  setOnline(false);
  const fetchMock = serve({ failing: false });
  render(page());
  await settle();

  // Waiting for the connection, not running and not failed.
  expect(fetchMock).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Loading partners")).toBeTruthy();
  expect(screen.queryByText(/^No partners/)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();

  setOnline(true);
  await expect(screen.findByText("Avery Stone")).resolves.toBeTruthy();
  expect(screen.queryByLabelText("Loading partners")).toBeNull();
});

test("keeps Try again busy while the retry waits offline, then lands on the list heading", async () => {
  getQueryClient().setQueryDefaults(["donors"], { retry: false });
  const state = { failing: true };
  serve(state);
  render(page());
  const button = await screen.findByRole("button", { name: "Try again" });

  setOnline(false);
  state.failing = false;
  button.focus();
  fireEvent.click(button);
  await settle();

  // The retry has not answered, so the error view and its button stay.
  expect(button.isConnected).toBe(true);
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.textContent).toContain("Trying again…");
  expect(screen.queryByText(/^No partners/)).toBeNull();

  setOnline(true);
  // The retry moves focus to the heading as it ends; the error view and its
  // Try again leave in the render after that. Wait for both.
  await waitFor(() => {
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: /All partners/ }),
    );
    expect(button.isConnected).toBe(false);
  });
  // The list switches to phone cards an effect after it first renders.
  await expect(screen.findByText("Avery Stone")).resolves.toBeTruthy();
});

test("shows the partner totals as loading, not as zeros, while the first load waits offline", async () => {
  setOnline(false);
  const fetchMock = serve({ failing: false });
  render(
    <QueryProvider>
      <DonorsPageViewProvider>
        <DonorsPageStats />
        <DonorsPageRoster />
      </DonorsPageViewProvider>
    </QueryProvider>,
  );
  await settle();

  expect(fetchMock).not.toHaveBeenCalled();
  // No totals have loaded, so no tile claims zero or "unavailable".
  expect(screen.queryByText("0")).toBeNull();
  expect(screen.queryByText(/unavailable/i)).toBeNull();

  for (const label of TILES) {
    expect(tile(label).getAttribute("aria-busy")).toBe("true");
  }

  setOnline(true);
  await waitFor(() => expect(tile("Partners").textContent).toBe("Partners1"));
  expect(tile("Partners").hasAttribute("aria-busy")).toBe(false);
  expect(tile("Monthly partners").textContent).toContain(
    "$50.00 a month committed",
  );
});

test("keeps only the monthly tile loading while the portal waits offline", async () => {
  // The partners are cached and fresh; the portal snapshot is not.
  getQueryClient().setQueryData(
    ["donors", "missionary", "offline-missionary", "redacted"],
    {
      pages: [{ donors: [partner], hasMore: false, nextOffset: null }],
      pageParams: [0],
    },
  );
  setOnline(false);
  serve({ failing: false });
  render(
    <QueryProvider>
      <DonorsPageViewProvider>
        <DonorsPageStats />
      </DonorsPageViewProvider>
    </QueryProvider>,
  );
  await settle();

  expect(tile("Partners").textContent).toBe("Partners1");
  expect(screen.queryByText(/Committed amount unavailable/)).toBeNull();
  expect(tile("Monthly partners").getAttribute("aria-busy")).toBe("true");

  setOnline(true);
  await waitFor(() =>
    expect(tile("Monthly partners").textContent).toContain(
      "$50.00 a month committed",
    ),
  );
  expect(tile("Monthly partners").hasAttribute("aria-busy")).toBe(false);
});

test("says the partner count covers only the partners loaded so far", async () => {
  getQueryClient().setQueryData(
    ["donors", "missionary", "offline-missionary", "redacted"],
    {
      pages: [{ donors: [partner], hasMore: true, nextOffset: 50 }],
      pageParams: [0],
    },
  );
  serve({ failing: false });
  render(
    <QueryProvider>
      <DonorsPageViewProvider>
        <DonorsPageStats />
      </DonorsPageViewProvider>
    </QueryProvider>,
  );

  await waitFor(() =>
    expect(tile("Partners").textContent).toBe("Partners1+Loaded so far"),
  );
});
