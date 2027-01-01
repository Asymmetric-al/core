// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { DonorsPageDetail } from "../../../../apps/missionary/app/donors/donors-page-detail";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

import type {
  Activity,
  Donor,
} from "../../../../apps/missionary/app/donors/donor-types";

const LAST_GIFT = "2026-11-01T00:00:00+00:00";
const SAME_GIFT_WITH_OFFSET = "2026-10-31T17:00:00-07:00";
const CALLED_AT = "2026-11-10T03:00:00.000Z";

const zones = [
  { timeZone: "America/Los_Angeles", calledOn: "Nov 9, 2026" },
  { timeZone: "Asia/Bangkok", calledOn: "Nov 10, 2026" },
  { timeZone: "UTC", calledOn: "Nov 10, 2026" },
];

const activity = (over: Partial<Activity>): Activity => ({
  id: "activity",
  type: "gift",
  date: LAST_GIFT,
  title: "Gift received",
  currency: null,
  ...over,
});

const partner = (over: Partial<Donor>): Donor => ({
  id: "partner",
  name: "Partner One",
  initials: "PO",
  type: "Person",
  status: "Active",
  total_given: null,
  last_gift_date: LAST_GIFT,
  last_gift_amount: null,
  frequency: "One-time",
  email: "partner@example.test",
  phone: "",
  preferred_contact: "email",
  location: "",
  address: {},
  joined_date: "2026-01-01",
  tags: [],
  score: 0,
  activities: [],
  recurring_donations: [],
  has_active_pledge: false,
  is_anonymous: false,
  own_partner: true,
  can_edit: true,
  ...over,
});

const unexpected: string[] = [];

function Open() {
  const view = useDonorsPageViewFields();

  return (
    <>
      <button type="button" onClick={() => view.donors.selectById("partner")}>
        Open partner
      </button>
      <output aria-label="Ready">
        {String(view.profile?.id === "missionary-1")}
      </output>
    </>
  );
}

async function openPartner(over: Partial<Donor>) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  client.setQueryData(["donors", "missionary", "missionary-1", "redacted"], {
    pages: [{ donors: [partner(over)], hasMore: false, nextOffset: null }],
    pageParams: [0],
  });
  render(
    <QueryClientProvider client={client}>
      <DonorsPageViewProvider>
        <Open />
        <DonorsPageDetail />
      </DonorsPageViewProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => {
    expect(screen.getByRole("status", { name: "Ready" }).textContent).toBe(
      "true",
    );
  });
  fireEvent.click(screen.getByRole("button", { name: "Open partner" }));
  await screen.findByRole("heading", { name: "Partner One" });
}

function lastGiftCard() {
  const label = screen.getByText("Last gift");
  assert.isNotNull(label.parentElement);

  return label.parentElement;
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["Date"],
    now: new Date("2026-11-11T12:00:00.000Z"),
  });
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
    if (path === "/api/auth/session?profile=1") {
      return Promise.resolve(
        Response.json({
          user: { id: "user-fixture", email: null },
          profile: {
            id: "missionary-1",
            user_id: "user-fixture",
            email: null,
            first_name: null,
            last_name: null,
            display_name: null,
            avatar_url: null,
          },
        }),
      );
    }

    if (path === "/api/missionary/donors/partner/gifts") {
      return Promise.resolve(
        Response.json({
          gifts: [
            {
              gift_id: "00000000-0000-4000-8000-000000000001",
              gift_date: "2026-11-01",
              currency: "usd",
              amount_cents: 100,
              is_recurring: false,
            },
          ],
        }),
      );
    }

    const request = `${init?.method ?? "GET"} ${path}`;
    unexpected.push(request);

    return Promise.reject(new Error(request));
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(640);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1280);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

describe.each(zones)(
  "a partner's gift days read in $timeZone (FR-176)",
  ({ timeZone, calledOn }) => {
    beforeEach(() => {
      vi.stubEnv("TZ", timeZone);
    });

    it.each([
      ["a stored midnight", LAST_GIFT],
      ["the same moment written with an offset", SAME_GIFT_WITH_OFFSET],
      ["a plain day", "2026-11-01"],
    ])("gives the last gift its own day from %s", async (_from, date) => {
      await openPartner({ last_gift_date: date });

      expect(lastGiftCard().textContent).toContain("Nov 1, 2026");
    });

    it.each([
      ["2026-11-10T22:00:00.000Z", "2026-11-11T00:00:00+00:00", "today"],
      ["2026-11-10T22:00:00.000Z", "2026-11-11", "today"],
      ["2026-11-11T12:00:00.000Z", "2026-11-11T00:00:00+00:00", "today"],
      ["2026-11-11T12:00:00.000Z", "2026-11-10T00:00:00+00:00", "1 day ago"],
      ["2026-11-11T12:00:00.000Z", "2026-11-10", "1 day ago"],
      ["2026-11-11T12:00:00.000Z", "2026-08-11", "3 months ago"],
    ])(
      "says at %s how many days ago a gift of the day %s was, and never puts it ahead",
      async (now, date, distance) => {
        vi.setSystemTime(new Date(now));
        await openPartner({ last_gift_date: date });

        expect(lastGiftCard().lastElementChild?.textContent).toBe(distance);
      },
    );

    it("gives a gift in the timeline its own day, and a call the reader's own day", async () => {
      await openPartner({
        activities: [
          activity({ id: "gift" }),
          activity({
            id: "call",
            type: "call",
            title: "Thank-you call",
            date: CALLED_AT,
          }),
        ],
        last_gift_date: null,
      });

      await screen.findByText("Gift received");
      expect(screen.getByText("Nov 1, 2026")).toBeTruthy();
      expect(screen.getByText(calledOn)).toBeTruthy();
    });

    it("gives a gift in the giving history its own day", async () => {
      await openPartner({ last_gift_date: null });
      fireEvent.click(screen.getByRole("tab", { name: /giving/i }));

      await expect(
        screen.findByRole("gridcell", { name: "Nov 1, 2026" }),
      ).resolves.toBeTruthy();
    });
  },
);
