// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import type { ComponentType } from "react";
import {
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import DonorHistoryPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/history/page-content";
import RecurringGiftsPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/page-client";
import { givenThisYear } from "../../../../apps/donor/features/donor/components/overview/overview-model";
import { buildDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/model";
import {
  donorHistoryTransactionsCollection as history,
  toDonorHistoryTransactions,
} from "../../../../packages/database/collections/donor-history";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { getQueryClient } from "../../../../packages/database/providers/query-client";

type SnapshotInput = Parameters<typeof buildDonorPortalSnapshot>[0];

const NOW = new Date("2026-06-15T12:00:00.000Z");
const STARTED_AT = "2026-03-10T03:00:00.000Z";

const zones = [
  { timeZone: "America/Los_Angeles", startedOn: "Mar 9, 2026" },
  { timeZone: "Asia/Bangkok", startedOn: "Mar 10, 2026" },
  { timeZone: "UTC", startedOn: "Mar 10, 2026" },
];

const profile = {
  id: "profile-1",
  email: null,
  first_name: "Ada",
  last_name: null,
  full_name: null,
  display_name: null,
  phone: null,
  avatar_url: null,
};

const donor = {
  id: "donor-1",
  tenant_id: "tenant-1",
  profile_id: "profile-1",
  name: null,
  email: null,
  phone: null,
  mobile: null,
  preferred_contact: null,
  avatar_url: null,
  location: null,
  status: "active",
  giving_preferences: {},
  total_given: null,
  first_gift_date: null,
  last_gift_date: null,
  last_gift_amount: null,
  gift_count: null,
  frequency: null,
  joined_date: null,
  receipt_email_frequency: null,
  default_update_frequency: null,
  preferred_language: null,
  do_not_contact: null,
  do_not_email: null,
  has_active_pledge: null,
};

const postedGift = {
  posted_gift_id: "posted-new-year",
  donation_id: null,
  donor_id: "donor-1",
  fund_id: "fund-2",
  missionary_id: null,
  currency: "usd",
  gift_date: "2026-01-01",
  posted_at: "2026-01-01T04:05:00.000Z",
  recorded_outside_asym: false,
  is_anonymous: false,
  effective_amount_cents: 5000,
  tenant_id: "tenant-1",
  legal_entity_id: "issuer-1",
  fund_name: "Winter Relief",
  worker_public_name: null,
} satisfies NonNullable<SnapshotInput["postedGiftLines"]>[number];

const startedGift = {
  id: "started",
  amount: 2000,
  currency: "usd",
  status: "failed",
  donation_type: "one_time",
  payment_method: "card",
  is_recurring: false,
  recurring_interval: null,
  gift_date: null,
  created_at: STARTED_AT,
  completed_at: null,
  processed_at: null,
  stripe_payment_intent_id: null,
  stripe_charge_id: null,
  fund: { id: "fund-1", name: "Water Wells" },
  missionary: null,
} satisfies SnapshotInput["donations"][number];

const undatedGift = {
  ...startedGift,
  id: "undated",
  status: "completed",
  intake_format: "line_based",
  gift_date: "2026-01-01",
  created_at: "2026-01-01T07:30:00.000Z",
  staged_gift: { status: "needs_review", gift_date: null },
} satisfies SnapshotInput["donations"][number];

const monthlyGift = {
  id: "monthly",
  amount: 5000,
  currency: "usd",
  frequency: "monthly",
  status: "active",
  start_date: "2026-01-01",
  end_date: null,
  next_payment_date: "2026-07-01",
  next_charge_at: "2026-07-01T00:00:00+00:00",
  stripe_subscription_id: null,
  payment_method: "card",
  total_paid: null,
  total_expected: null,
  payments_completed: null,
  payments_remaining: null,
  fund: { id: "fund-1", name: "Water Wells" },
  missionary: null,
} satisfies SnapshotInput["pledges"][number];

function snapshot(over: Partial<SnapshotInput> = {}) {
  return buildDonorPortalSnapshot({
    now: NOW,
    profile,
    donor,
    donations: [],
    pledges: [],
    feedPreferences: null,
    ...over,
  });
}

async function openPage(
  Page: ComponentType,
  portal: ReturnType<typeof snapshot>,
) {
  const client = getQueryClient();
  client.setQueryData(["donor", "portal"], portal);
  client.setQueryData(["donor", "wallet"], { status: "linked", methods: [] });
  client.setQueryData(
    ["donor", "history", "transactions"],
    toDonorHistoryTransactions(portal),
  );
  await history.preload();
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  );
}

beforeAll(async () => {
  await import("../../../../apps/donor/app/(dashboard)/donor-dashboard/history/monthly-giving-chart");
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.stubGlobal("fetch", (path: string) =>
    Promise.reject(new Error(`Unexpected request: ${path}`)),
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query === "(max-width: 1279px)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(async () => {
  cleanup();
  await history.cleanup();
  getQueryClient().clear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe.each(zones)(
  "a donor's gift days read in $timeZone (FR-176)",
  ({ timeZone, startedOn }) => {
    beforeEach(() => {
      vi.stubEnv("TZ", timeZone);
    });

    it("lists a posted New Year's Day gift on its own day, in its own year", async () => {
      await openPage(
        DonorHistoryPage,
        snapshot({ postedGiftLines: [postedGift] }),
      );

      const card = await screen.findByRole("article", {
        name: "Gift to Winter Relief",
      });

      expect(within(card).getByText("Jan 1, 2026")).toBeTruthy();
    });

    it("counts a posted New Year's Day gift in that year's total", () => {
      const total = givenThisYear(
        snapshot({ postedGiftLines: [postedGift] }),
        NOW,
      );

      assert.isNotNull(total);
      expect(total.totals).toEqual([
        { currency: "USD", paidUnits: 5000, processingUnits: 0 },
      ]);
    });

    it("keeps the reader's own day for the moment a gift was started", async () => {
      await openPage(DonorHistoryPage, snapshot({ donations: [startedGift] }));

      const card = await screen.findByRole("article", {
        name: "Gift to Water Wells",
      });

      expect(card.textContent).toContain(`Started ${startedOn}`);
    });

    it("keeps a paid gift that nobody has dated yet on its stored day, so its year is not called complete (red in Los Angeles: December 31, and a complete year)", async () => {
      const portal = {
        ...snapshot({ donations: [undatedGift] }),
        donationsComplete: false,
      };

      expect(givenThisYear(portal, NOW)).toMatchObject({
        totals: [{ currency: "USD" }],
        complete: false,
      });

      await openPage(DonorHistoryPage, portal);

      const card = await screen.findByRole("article", {
        name: "Gift to Water Wells",
      });

      expect(card.textContent).toContain("Started Jan 1, 2026");
      expect(screen.getByText(/older gifts may be missing/i)).toBeTruthy();
    });

    it("gives the next monthly gift its own day", async () => {
      await openPage(RecurringGiftsPage, snapshot({ pledges: [monthlyGift] }));

      await expect(
        screen.findByText(/Next gift Jul 1, 2026/),
      ).resolves.toBeTruthy();
    });
  },
);
