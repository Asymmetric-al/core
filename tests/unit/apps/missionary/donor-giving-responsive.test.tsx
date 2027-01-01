// @vitest-environment jsdom

import { servePartners } from "./layout-shell";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";

import { QueryClientProvider } from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import { DonorsPageDetail } from "../../../../apps/missionary/app/donors/donors-page-detail";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";
import { buildMissionaryDonorRows } from "../../../../packages/api/src/missionary-portal/donors";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

type GiftsAnswer = () => Response | Promise<Response>;

const fixture = vi.hoisted<{
  rows: Donor[];
  gifts: GiftsAnswer;
  asked: string[];
}>(() => ({ rows: [], gifts: () => Response.json({ gifts: [] }), asked: [] }));

const GIFTS_PATH = "/api/missionary/donors/giving-fixture-partner/gifts";

const GIFTS = [
  ["2026-04-09", "EUR", 8125, false],
  ["2026-03-11", "usd", 12_550, true],
  ["2026-02-05", "usd", 7500, false],
].map(([gift_date, currency, amount_cents, is_recurring], index) => ({
  gift_id: `81000000-0000-0000-0001-00000000000${index}`,
  gift_date,
  currency,
  amount_cents,
  is_recurring,
}));

// jsdom has no scrollIntoView; the stacked layout scrolls the opened partner
// into view in real browsers.
if (!Reflect.has(Element.prototype, "scrollIntoView")) {
  Element.prototype.scrollIntoView = () => {};
}

function SelectPartner() {
  const view = useDonorsPageViewFields();

  return (
    <button
      type="button"
      onClick={() => view.donors.selectById("giving-fixture-partner")}
    >
      Select giving fixture partner
    </button>
  );
}

function mediaMatches(query: string) {
  if (query.includes("max-width")) {
    return window.innerWidth <= Number(/max-width:\s*(\d+)/.exec(query)?.[1]);
  }

  if (query.includes("min-width")) {
    return window.innerWidth >= Number(/min-width:\s*(\d+)/.exec(query)?.[1]);
  }

  return query.includes("prefers-reduced-motion");
}

beforeEach(() => {
  fixture.asked = [];
  fixture.gifts = () => Response.json({ gifts: GIFTS });
  fixture.rows = [
    {
      id: "giving-fixture-partner",
      name: "Giving Fixture Partner",
      initials: "GF",
      type: "Person",
      status: "Active",
      // Partner money arrives from the API as integer cents.
      total_given: null,
      last_gift_date: null,
      last_gift_amount: null,
      frequency: "One-time",
      email: "giving-fixture@example.test",
      phone: "555-0100",
      preferred_contact: "email",
      location: "Fixture City",
      address: {},
      joined_date: "2026-01-01T12:00:00Z",
      tags: [],
      score: 0,
      activities: [
        {
          id: "giving-fixture-timeline",
          type: "gift",
          title: "Timeline entry must stay outside giving",
          currency: "USD",
          amount: 99_900,
          date: "2026-01-02T12:00:00Z",
        },
      ],
      recurring_donations: [],
      has_active_pledge: false,
      is_anonymous: false,
      own_partner: true,
      can_edit: true,
    },
  ];
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: mediaMatches(query),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function selectPartner(rows: Donor[], triesAgain = false) {
  const client = servePartners("giving-fixture-missionary", rows, (path) => {
    fixture.asked.push(path);

    return path === GIFTS_PATH ? fixture.gifts() : undefined;
  });

  const key = ["missionary", "partner-gifts"];
  const defaults = client.getQueryDefaults(key);

  if (!triesAgain) {
    client.setQueryDefaults(key, { ...defaults, retry: false });
  }

  onTestFinished(() => client.setQueryDefaults(key, defaults));

  await act(async () => {
    render(
      <QueryClientProvider client={client}>
        <DonorsPageViewProvider>
          <SelectPartner />
          <DonorsPageDetail />
        </DonorsPageViewProvider>
      </QueryClientProvider>,
    );
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Select giving fixture partner" }),
  );
}

test.each(["ach", "card", "Bank Transfer", "Visa ending in 4242"])(
  "shows no payment method for a recurring pledge stored with %j",
  async (paymentMethod) => {
    const donorId = "giving-fixture-partner";
    const workerId = "giving-fixture-missionary";
    const stored = { payment_method: paymentMethod };

    const rows = buildMissionaryDonorRows({
      workerId,
      monthlyDonorIds: [],
      donors: [
        {
          id: donorId,
          ministry_assignment_id: workerId,
          named_to_worker: true,
          donor_is_restricted_party: false,
          name: "Giving Fixture Partner",
        },
      ],
      activities: [],
      pledges: [
        {
          id: "monthly-pledge",
          donor_id: donorId,
          missionary_id: workerId,
          amount: 5075,
          currency: "usd",
          frequency: "monthly",
          status: "active",
          created_at: "2026-01-01T12:00:00Z",
          total_paid: 5075,
          total_expected: 10_150,
          payments_completed: 1,
          payments_remaining: 1,
          ...stored,
        },
      ],
    });

    await selectPartner(rows);
    fireEvent.click(screen.getByRole("tab", { name: "Recurring" }));

    const panel = screen.getByRole("tabpanel", { name: "Recurring" });
    const recurring = within(panel);

    await expect(
      recurring.findByRole("heading", { name: "$50.75" }),
    ).resolves.toBeTruthy();
    expect(recurring.queryByText("Payment Method")).toBeNull();
    expect(panel.textContent).not.toContain(paymentMethod);
    expect(
      panel.querySelector("svg.lucide-credit-card, svg.lucide-landmark"),
    ).toBeNull();
  },
);

test.each([1440, 390])(
  "keeps actual selected-partner gift records and actions visible at %ipx",
  async (width) => {
    vi.stubGlobal("innerWidth", width);
    await selectPartner(fixture.rows);
    fireEvent.click(screen.getByRole("tab", { name: "Giving" }));

    const giving = within(screen.getByRole("tabpanel", { name: "Giving" }));
    await expect(giving.findByText("Mar 11, 2026")).resolves.toBeTruthy();

    // Exact amounts keep their cents, as the donor app shows them.
    expect(
      giving
        .getAllByRole(width === 390 ? "article" : "row")
        .map((gift) =>
          within(gift)
            .queryAllByRole(width === 390 ? "definition" : "gridcell")
            .map((cell) => cell.textContent),
        )
        .filter((cells) => cells.length > 0),
    ).toEqual([
      ["Apr 9, 2026", "One-time gift", "€81.25"],
      ["Mar 11, 2026", "Recurring gift", "$125.50"],
      ["Feb 5, 2026", "One-time gift", "$75.00"],
    ]);
    expect(
      giving.queryByText("Timeline entry must stay outside giving"),
    ).toBeNull();

    await waitFor(() =>
      expect(screen.queryByRole("tabpanel", { name: "Overview" })).toBeNull(),
    );
    expect(screen.getByRole("button", { name: "Note" })).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Call" }).getAttribute("href"),
    ).toBe("tel:555-0100");
    expect(
      screen.getByRole("link", { name: "Email" }).getAttribute("href"),
    ).toBe("mailto:giving-fixture@example.test");
    fireEvent.click(screen.getByRole("button", { name: "Partner actions" }));
    await expect(
      screen.findByRole("menuitem", { name: "Edit partner" }),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Manage tags" })).toBeNull();
  },
);

test("names the partner's gift table instead of leaving a generic label", async () => {
  vi.stubGlobal("innerWidth", 1440);
  await selectPartner(fixture.rows);
  fireEvent.click(screen.getByRole("tab", { name: "Giving" }));

  const giving = within(screen.getByRole("tabpanel", { name: "Giving" }));
  const table = await giving.findByRole("grid", { name: "Giving history" });
  expect(within(table).getByText("$125.50")).toBeTruthy();
  expect(
    giving.getByText(
      /^Amounts are after refunds and corrections\. Checks and bank transfers [^.]*after the latest import aren’t shown yet\.$/u,
    ),
  ).toBeTruthy();
  expect(giving.queryByRole("region", { name: "Data table" })).toBeNull();
});

async function openGiving(rows: Donor[], triesAgain = false) {
  vi.stubGlobal("innerWidth", 1440);
  await selectPartner(rows, triesAgain);
  fireEvent.click(screen.getByRole("tab", { name: "Giving" }));

  return within(screen.getByRole("tabpanel", { name: "Giving" }));
}

test("asks for a partner's gifts only when the Giving tab opens", async () => {
  const [partner] = fixture.rows;
  assert.isDefined(partner);
  await selectPartner(fixture.rows);
  expect(fixture.asked).not.toContain(GIFTS_PATH);

  fireEvent.click(screen.getByRole("tab", { name: "Giving" }));
  await screen.findByText("$125.50");
  expect(fixture.asked.filter((path) => path === GIFTS_PATH)).toHaveLength(1);
});

test("a failed read is not shown as no gifts, and can be tried again", async () => {
  fixture.gifts = () => Response.json({ error: "no" }, { status: 500 });
  const giving = await openGiving(fixture.rows);
  const alert = await giving.findByRole("alert");
  expect(alert.textContent).toContain("Could not load gifts.");
  expect(giving.queryByText(/No gifts/u)).toBeNull();

  fixture.gifts = () => Response.json({ gifts: GIFTS });
  fireEvent.click(giving.getByRole("button", { name: "Retry" }));
  await expect(giving.findByText("$125.50")).resolves.toBeTruthy();
});

test("a refusal is not asked again and reads as a refusal", async () => {
  fixture.gifts = () =>
    Response.json(
      { error: "Forbidden: requires a missionary membership" },
      { status: 403 },
    );
  const giving = await openGiving(fixture.rows, true);
  const alert = await giving.findByRole("alert");

  expect(alert.textContent).toContain(
    "You don’t have access to this partner’s gifts.",
  );
  expect(alert.textContent).not.toMatch(/Forbidden|Could not load/u);
  expect(giving.queryByText(/No gifts/u)).toBeNull();
  expect(giving.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(fixture.asked.filter((path) => path === GIFTS_PATH)).toHaveLength(1);
});

test("names the wait while a partner's gifts load", async () => {
  fixture.gifts = () => new Promise<Response>(() => {});
  const giving = await openGiving(fixture.rows);

  expect(giving.getByRole("status", { name: "Loading gifts" })).toBeTruthy();
});

test("says when only the newest gifts are listed", async () => {
  const [gift] = GIFTS;

  fixture.gifts = () =>
    Response.json({
      gifts: Array.from({ length: 250 }, (_, index) => ({
        ...gift,
        gift_id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      })),
    });
  const giving = await openGiving(fixture.rows);

  await expect(
    giving.findByText(/This list shows the newest 250 gifts\./u),
  ).resolves.toBeTruthy();
});

test("asks nothing about a partner who may not be named", async () => {
  const giving = await openGiving(
    fixture.rows.map((row) => ({
      ...row,
      is_anonymous: true,
      has_gift_history: null,
    })),
  );

  await expect(
    giving.findByText("Gifts aren’t shown for anonymous partners"),
  ).resolves.toBeTruthy();
  expect(fixture.asked).not.toContain(GIFTS_PATH);
});

test("reveals keyboard-focused detail tabs within their horizontal rail without moving the page", async () => {
  vi.stubGlobal("innerWidth", 390);
  vi.stubGlobal("scrollY", 240);
  const pageScroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  await selectPartner(fixture.rows);
  const giving = screen.getByRole("tab", { name: "Giving" });
  const recurring = screen.getByRole("tab", { name: "Recurring" });
  const overview = screen.getByRole("tab", { name: "Overview" });
  fireEvent.click(giving);

  // The rail is the shared ScrollArea viewport; its edge fade shows that
  // clipped tabs (Giving at 390px) can be scrolled into view.
  const rail = screen
    .getByRole("tablist")
    .closest<HTMLElement>('[data-slot="scroll-area-viewport"]');

  assert.isNotNull(rail);

  expect(rail).toBeTruthy();
  expect(rail.className).toContain("scroll-fade-x");
  // The browser-reproduced narrow rail clips 14px of Giving before focus.
  vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(
    new DOMRect(17, 220, 356, 68),
  );

  const rectAt = (left: number, width: number) => () =>
    new DOMRect(left - rail.scrollLeft, 238, width, 36);

  vi.spyOn(giving, "getBoundingClientRect").mockImplementation(
    rectAt(327.56, 59.8),
  );
  vi.spyOn(recurring, "getBoundingClientRect").mockImplementation(
    rectAt(250, 77.56),
  );
  vi.spyOn(overview, "getBoundingClientRect").mockImplementation(
    rectAt(45, 79),
  );
  rail.scrollTop = 63;
  const verticalReveal = vi.fn<() => void>();
  giving.scrollIntoView = verticalReveal;

  act(() => giving.focus());
  fireEvent.keyDown(giving, { key: "ArrowLeft" });
  await waitFor(() => expect(document.activeElement).toBe(recurring));
  fireEvent.keyDown(recurring, { key: "ArrowRight" });
  await waitFor(() => expect(document.activeElement).toBe(giving));

  expect(giving.getAttribute("aria-selected")).toBe("true");
  expect(giving.getBoundingClientRect().right).toBeLessThanOrEqual(373);
  expect(rail.scrollLeft).toBeGreaterThan(0);
  const gifts = within(screen.getByRole("tabpanel", { name: "Giving" }));
  await expect(gifts.findByText("$125.50")).resolves.toBeTruthy();

  rail.scrollLeft = 41;
  fireEvent.keyDown(giving, { key: "ArrowRight" });
  await waitFor(() => expect(document.activeElement).toBe(overview));
  expect(overview.getAttribute("aria-selected")).toBe("false");
  expect(giving.getAttribute("aria-selected")).toBe("true");
  expect(overview.getBoundingClientRect().left).toBeGreaterThanOrEqual(17);
  fireEvent.click(overview);
  expect(overview.getAttribute("aria-selected")).toBe("true");
  expect(rail.scrollTop).toBe(63);
  expect(window.scrollY).toBe(240);
  expect(pageScroll).not.toHaveBeenCalled();
  expect(verticalReveal).not.toHaveBeenCalled();
});
