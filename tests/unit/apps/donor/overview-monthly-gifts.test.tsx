// @vitest-environment jsdom

import type {
  DonorCommitmentRow,
  UnverifiedDonorCommitmentRow,
  VerifiedDonorCommitmentRow,
} from "@asym/api/donate/recurring-contract";
import type {
  DonorPortalRecurringGift,
  DonorPortalSnapshot,
  DonorWallet,
} from "@asym/database/hooks";
import { ViewTransitionRouteLayerContext } from "@asym/lib/view-transitions";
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

import { DonorDashboardMainBody } from "../../../../apps/donor/features/donor/components/donor-dashboard-main-body";
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../packages/database/providers/query-provider";

const GROUP = "6f1d7c53-0a4b-4d38-9f0e-3c1f8f6d2a10";
const INVITATION = "Set up a monthly gift on any missionary’s page.";
const FIRST_PAGE = "/api/donor/recurring";

const machineZone =
  process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

const donor = {
  id: "donor-1",
  status: "active",
  joinedDate: null,
  preferredContact: "email",
  receiptEmailFrequency: "each",
  defaultUpdateFrequency: null,
  preferredLanguage: "en",
  doNotContact: false,
  doNotEmail: false,
  newsOptOut: false,
  givingPreferences: {},
  address: null,
  stripeCustomerConfigured: false,
};

function monthly(
  overrides: Partial<VerifiedDonorCommitmentRow> = {},
): VerifiedDonorCommitmentRow {
  return {
    group_id: GROUP,
    status: "active",
    revision: 1,
    ctrl_state: "managed",
    amount_cents: 2600,
    currency: "usd",
    lines: [
      {
        line_id: "0b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5e",
        label: "Ana Diaz",
        amount_cents: 2500,
        is_fee_cover: false,
      },
      {
        line_id: "0b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d5f",
        label: "Processing fees",
        amount_cents: 100,
        is_fee_cover: true,
      },
    ],
    giving_tz: "America/Chicago",
    anchor_date: "2026-11-05",
    next_date: "2027-01-05",
    invoice_status: "paid",
    cover_fees: true,
    pm_brand: "visa",
    pm_last4: "4242",
    pm_exp_month: 5,
    pm_exp_year: 2031,
    ...overrides,
  };
}

function earlier(
  overrides: Partial<DonorPortalRecurringGift> = {},
): DonorPortalRecurringGift {
  return {
    id: "pledge-1",
    amountCents: 4000,
    amount: 40,
    currency: "usd",
    frequency: "monthly",
    status: "active",
    startedAt: null,
    endsAt: null,
    nextChargeAt: "2027-01-10",
    stripeSubscriptionId: null,
    paymentMethodLabel: "Card",
    totalPaidCents: 0,
    totalExpectedCents: 0,
    paymentsCompleted: 0,
    paymentsRemaining: null,
    designation: {
      id: "m-jordan",
      name: "Jordan Hale",
      type: "missionary",
      avatarUrl: null,
    },
    missionary: { id: "m-jordan", name: "Jordan Hale", avatarUrl: null },
    fund: null,
    ...overrides,
  };
}

function snapshot(overrides: Partial<DonorPortalSnapshot> = {}) {
  return Response.json({
    portal: {
      profile: { displayName: "Avery Lopez" },
      donor,
      summary: { statementYears: [] },
      donations: [],
      donationsComplete: true,
      recurringGifts: [],
      organizationWebsiteHost: null,
      ...overrides,
    },
  });
}

const page = (
  commitments: DonorCommitmentRow[],
  nextCursor: string | null = null,
) => Response.json({ commitments, nextCursor });

const refused = (status = 503) =>
  Response.json({ error: "Monthly gifts are unavailable." }, { status });

const reads: string[] = [];
let portal: () => Response;
let wallet: DonorWallet;
let recurring: (path: string) => Response | Promise<Response>;

beforeEach(() => {
  vi.useFakeTimers({
    now: new Date(2026, 11, 23, 9),
    toFake: ["Date"],
  });
  reads.length = 0;
  wallet = { status: "not_linked", methods: [] };
  portal = () => snapshot();
  recurring = () => page([monthly()]);

  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const path = input instanceof Request ? input.url : String(input);

    if (path === "/api/donor/portal") {
      return portal();
    }

    if (path === "/api/donor/payment-methods") {
      return Response.json(wallet);
    }

    if (path.startsWith("/api/posts?")) {
      return Response.json({ posts: [] });
    }

    if (path.startsWith(FIRST_PAGE)) {
      reads.push(path);

      return await recurring(path);
    }

    throw new Error(`Unexpected request: ${path}`);
  });
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();
  vi.stubEnv("TZ", machineZone);
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function home(Home = DonorDashboardMainBody, Provider = QueryProvider) {
  render(
    <Provider>
      <ViewTransitionRouteLayerContext.Provider value>
        <Home />
      </ViewTransitionRouteLayerContext.Provider>
    </Provider>,
  );
}

const nextGift = () => screen.getByRole("region", { name: "Next gift" });

async function settledNextGift() {
  await waitFor(
    () => expect(nextGift().querySelector('[data-slot="skeleton"]')).toBeNull(),
    { timeout: 5000 },
  );

  return within(nextGift());
}

const readKey = ["donor", "recurring", donor.id];

const readAgain = () => getQueryClient().refetchQueries({ queryKey: readKey });

const readState = () =>
  getQueryClient().getQueryCache().find({ queryKey: readKey })?.state;

const attention = () =>
  screen.findByRole("region", { name: "Needs attention" });

test("shows the next date of a donor whose only monthly gift was started in checkout", async () => {
  home();

  expect((await settledNextGift()).getByText("$26.00")).toBeTruthy();
  expect(within(nextGift()).getByText("To Ana Diaz on January 5")).toBeTruthy();
  expect(screen.queryByText("None scheduled")).toBeNull();
  expect(screen.queryByText(INVITATION)).toBeNull();
  expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
});

test.each(["Pacific/Honolulu", "Pacific/Auckland"])(
  "keeps the gift's own calendar date for a reader in %s",
  async (zone) => {
    vi.stubEnv("TZ", zone);
    vi.resetModules();

    const [{ DonorDashboardMainBody: Home }, { QueryProvider: Provider }] =
      await Promise.all([
        import("../../../../apps/donor/features/donor/components/donor-dashboard-main-body"),
        import("../../../../packages/database/providers/query-provider"),
      ]);

    home(Home, Provider);

    expect(
      (await settledNextGift()).getByText("To Ana Diaz on January 5"),
    ).toBeTruthy();
  },
);

test.each([
  { earlierDate: "2027-01-03", amount: "$40.00", to: "Jordan Hale", day: 3 },
  { earlierDate: "2027-01-10", amount: "$26.00", to: "Ana Diaz", day: 5 },
])(
  "takes the earliest date across both kinds when the earlier gift is due $earlierDate",
  async ({ earlierDate, amount, to, day }) => {
    portal = () =>
      snapshot({ recurringGifts: [earlier({ nextChargeAt: earlierDate })] });

    home();

    expect((await settledNextGift()).getByText(amount)).toBeTruthy();
    expect(
      within(nextGift()).getByText(`To ${to} on January ${day}`),
    ).toBeTruthy();
  },
);

test("names every destination of a monthly gift once", async () => {
  const water = {
    line_id: "0b7c5d1e-2f3a-4b6c-8d9e-0f1a2b3c4d60",
    label: "Water",
    amount_cents: 500,
    is_fee_cover: false,
  };

  recurring = () =>
    page([
      monthly({
        lines: [...monthly().lines, water, water],
      }),
    ]);

  home();

  expect(
    (await settledNextGift()).getByText("To Ana Diaz and Water on January 5"),
  ).toBeTruthy();
});

test("a past due monthly gift keeps its next date and gives one alert that opens it", async () => {
  recurring = () =>
    page([
      monthly({
        status: "past_due",
        invoice_status: "payment_failed",
        pm_exp_month: 11,
        pm_exp_year: 2026,
      }),
    ]);

  home();

  const notice = await attention();
  expect(within(notice).getAllByRole("alert")).toHaveLength(1);
  expect(within(notice).getByText("A monthly payment failed")).toBeTruthy();
  expect(
    within(notice).getByText(
      "A payment for your $26.00 monthly gift to Ana Diaz failed. Your Visa ending in 4242 has expired.",
    ),
  ).toBeTruthy();
  expect(
    within(notice)
      .getByRole("link", { name: "View this gift" })
      .getAttribute("href"),
  ).toBe(`/donor-dashboard/pledges#monthly-gift-${GROUP}`);
  expect(within(nextGift()).getByText("To Ana Diaz on January 5")).toBeTruthy();
});

test("a past due gift whose failed payment was since paid is not called failed", async () => {
  recurring = () =>
    page([monthly({ status: "past_due", invoice_status: "paid" })]);

  home();

  const notice = await attention();
  expect(within(notice).getAllByRole("alert")).toHaveLength(1);
  expect(
    within(notice).getByText("A monthly gift needs attention"),
  ).toBeTruthy();
  expect(
    within(notice).getByText(
      "We haven’t confirmed the latest payment for your $26.00 monthly gift to Ana Diaz.",
    ),
  ).toBeTruthy();
  expect(within(notice).queryByText(/failed/)).toBeNull();
});

test.each([
  {
    expires: [11, 2026],
    title: "Your card has expired",
    detail:
      "Your Visa ending in 4242 has expired. It pays your $26.00 monthly gift to Ana Diaz.",
  },
  {
    expires: [12, 2026],
    title: "Your card expires soon",
    detail:
      "Your Visa ending in 4242 expires at the end of December. It pays your $26.00 monthly gift to Ana Diaz.",
  },
  {
    expires: [1, 2027],
    title: "Your card expires soon",
    detail:
      "Your Visa ending in 4242 expires at the end of January. It pays your $26.00 monthly gift to Ana Diaz.",
  },
])(
  "warns that the card of a monthly gift expires $expires",
  async ({ expires: [month, year], title, detail }) => {
    recurring = () =>
      page([monthly({ pm_exp_month: month, pm_exp_year: year })]);

    home();

    const notice = await attention();
    expect(within(notice).getAllByRole("alert")).toHaveLength(1);
    expect(within(notice).getByText(title)).toBeTruthy();
    expect(within(notice).getByText(detail)).toBeTruthy();
    expect(
      within(notice)
        .getByRole("link", { name: "View this gift" })
        .getAttribute("href"),
    ).toBe(`/donor-dashboard/pledges#monthly-gift-${GROUP}`);
  },
);

test.each<{ reason: string; change: Partial<VerifiedDonorCommitmentRow> }>([
  { reason: "a later month", change: { pm_exp_month: 2, pm_exp_year: 2027 } },
  {
    reason: "a card change on its way",
    change: { pm_exp_month: 12, pm_exp_year: 2026, card_change: "pending" },
  },
  {
    reason: "a card change nobody could confirm",
    change: { pm_exp_month: 12, pm_exp_year: 2026, card_change: "uncertain" },
  },
  {
    reason: "a missed month of a gift that is active again",
    change: { status: "active", invoice_status: "payment_failed" },
  },
  {
    reason: "a gift that has stopped",
    change: {
      status: "cancelled",
      next_date: null,
      invoice_status: "payment_failed",
      pm_exp_month: 12,
      pm_exp_year: 2026,
    },
  },
])("raises nothing for $reason", async ({ change }) => {
  recurring = () => page([monthly(change)]);

  home();

  await settledNextGift();
  expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
});

test.each([
  { linked: [], alerts: ["Your card expires soon"] },
  {
    linked: ["pledge-1"],
    alerts: ["Your card expires soon", "Your card expires soon"],
  },
])(
  "gives the wallet's copy of the same card its own alert only for the earlier gifts it pays ($linked)",
  async ({ linked, alerts }) => {
    recurring = () => page([monthly({ pm_exp_month: 1, pm_exp_year: 2027 })]);
    wallet = {
      status: "linked",
      methods: [
        {
          id: "pm",
          kind: "card",
          brand: "Visa",
          last4: "4242",
          expMonth: 1,
          expYear: 2027,
          isDefault: true,
          recurringGiftIds: linked,
        },
      ],
    };

    home();

    const notice = await attention();
    expect(
      within(notice)
        .getAllByText(/^Your card/)
        .map((title) => title.textContent),
    ).toEqual(alerts);
  },
);

test.each<{ reason: string; change: Partial<VerifiedDonorCommitmentRow> }>([
  {
    reason: "the monthly gift is moving to another card",
    change: { card_change: "pending" },
  },
  {
    reason: "nobody knows which card the monthly gift uses",
    change: { card_change: "uncertain" },
  },
  {
    reason: "the monthly gift has stopped",
    change: { status: "cancelled", next_date: null },
  },
  {
    reason: "the monthly gift uses another card of the same brand",
    change: { pm_last4: "1881", pm_exp_month: 5, pm_exp_year: 2031 },
  },
])("keeps the wallet's own card alert when $reason", async ({ change }) => {
  recurring = () =>
    page([monthly({ pm_exp_month: 1, pm_exp_year: 2027, ...change })]);
  wallet = {
    status: "linked",
    methods: [
      {
        id: "pm",
        kind: "card",
        brand: "Visa",
        last4: "4242",
        expMonth: 1,
        expYear: 2027,
        isDefault: true,
        recurringGiftIds: [],
      },
    ],
  };

  home();

  const notice = await attention();
  expect(within(notice).getAllByRole("alert")).toHaveLength(1);
  expect(
    within(notice).getByText(
      "Your Visa ending in 4242 expires at the end of January. It’s your default payment method.",
    ),
  ).toBeTruthy();
});

test.each<{
  state: string;
  change: Partial<VerifiedDonorCommitmentRow>;
  value: string;
  detail: string;
}>([
  {
    state: "a stop on its way",
    change: { status: "stop_pending" },
    value: "Stop pending",
    detail: "Payments may continue.",
  },
  {
    state: "a stop that failed",
    change: { status: "stop_pending", stop_failed: true },
    value: "Stop failed",
    detail: "We couldn’t confirm the stop. Payments may continue.",
  },
  {
    state: "a first payment on its way",
    change: { status: "pending", invoice_status: null },
    value: "None scheduled",
    detail: "The first payment of your monthly gift is pending.",
  },
  {
    state: "a first payment that failed",
    change: { status: "pending", invoice_status: "payment_failed" },
    value: "None scheduled",
    detail: "The first payment of your monthly gift failed.",
  },
  {
    state: "an active gift without a date",
    change: {},
    value: "None scheduled",
    detail: "Your next gift date isn’t set yet.",
  },
])(
  "says $state instead of inviting the donor to set one up",
  async ({ change, value, detail }) => {
    recurring = () => page([monthly({ next_date: null, ...change })]);

    home();

    expect((await settledNextGift()).getByText(value)).toBeTruthy();
    expect(within(nextGift()).getByText(detail)).toBeTruthy();
    expect(screen.queryByText(INVITATION)).toBeNull();
  },
);

test.each([
  { gifts: "no monthly gift", rows: [] },
  {
    gifts: "only a stopped one",
    rows: [monthly({ status: "cancelled", next_date: null })],
  },
])("invites a donor with $gifts", async ({ rows }) => {
  recurring = () => page(rows);

  home();

  await expect(screen.findByText(INVITATION)).resolves.toBeTruthy();
  expect(within(nextGift()).getByText("None scheduled")).toBeTruthy();
});

test("says nothing about the next gift while the monthly gifts are loading", async () => {
  const pending = Promise.withResolvers<Response>();
  recurring = () => pending.promise;

  home();

  await waitFor(() => expect(reads).toEqual([FIRST_PAGE]));
  expect(
    nextGift().querySelectorAll('[data-slot="skeleton"]').length,
  ).toBeGreaterThan(0);
  expect(screen.queryByText("None scheduled")).toBeNull();
  expect(screen.queryByText(INVITATION)).toBeNull();

  pending.resolve(page([monthly()]));
  expect((await settledNextGift()).getByText("$26.00")).toBeTruthy();
});

test("offers Try again when the monthly gifts don't load, keeps the rest, and recovers", async () => {
  recurring = () => refused();
  portal = () => snapshot({ recurringGifts: [earlier()] });

  home();

  const alert = (await settledNextGift()).getByRole("alert");
  expect(alert.textContent).toBe("We couldn’t load monthly gifts.");
  expect(screen.queryByText("None scheduled")).toBeNull();
  expect(screen.queryByText(INVITATION)).toBeNull();
  expect(screen.queryByText("$40.00")).toBeNull();
  expect(
    within(screen.getByRole("region", { name: "Given in 2026" })).getByText(
      "$0.00",
    ),
  ).toBeTruthy();

  const pending = Promise.withResolvers<Response>();
  recurring = () => pending.promise;
  const retry = within(nextGift()).getByRole("button", { name: "Try again" });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(retry.textContent).toBe("Trying again…"));
  expect(document.activeElement).toBe(retry);
  expect(retry.getAttribute("aria-disabled")).toBe("true");
  expect(retry.hasAttribute("disabled")).toBe(false);

  pending.resolve(page([monthly()]));
  await expect(screen.findByText("$26.00")).resolves.toBeTruthy();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 1 }),
    ),
  );
});

const other = (index: number) =>
  `6f1d7c53-0a4b-4d38-9f0e-${String(index).padStart(12, "0")}`;

test("reads every page before it names the earliest date", async () => {
  const second = Promise.withResolvers<Response>();

  recurring = (path) => {
    if (path === FIRST_PAGE) {
      return page([monthly()], `current:${GROUP}`);
    }

    if (path.endsWith(encodeURIComponent(GROUP))) {
      return second.promise;
    }

    return page([
      monthly({
        group_id: other(2),
        amount_cents: 700,
        next_date: "2026-12-28",
      }),
    ]);
  };

  home();

  await waitFor(() => expect(reads).toHaveLength(2));
  expect(screen.queryByText("$26.00")).toBeNull();

  second.resolve(
    page([monthly({ group_id: other(1) })], `current:${other(1)}`),
  );
  expect((await settledNextGift()).getByText("$7.00")).toBeTruthy();
  expect(
    within(nextGift()).getByText("To Ana Diaz on December 28"),
  ).toBeTruthy();
  expect(reads).toHaveLength(3);
});

test("a later page that fails gives no date, and Try again asks for that page", async () => {
  let fail = true;

  recurring = (path) => {
    if (path === FIRST_PAGE) {
      return page([monthly()], `current:${GROUP}`);
    }

    return fail
      ? refused()
      : page([monthly({ group_id: other(1), next_date: "2026-12-28" })]);
  };

  home();

  (await settledNextGift()).getByRole("alert");
  expect(screen.queryByText("$26.00")).toBeNull();
  expect(reads).toHaveLength(2);

  fail = false;
  fireEvent.click(
    within(nextGift()).getByRole("button", { name: "Try again" }),
  );
  await expect(
    screen.findByText("To Ana Diaz on December 28"),
  ).resolves.toBeTruthy();
  expect(reads).toHaveLength(3);
});

test("asks for no monthly gifts for a person the portal refuses", async () => {
  portal = () => refused(403);

  home();

  await expect(
    screen.findByText("We couldn’t load your giving summary."),
  ).resolves.toBeTruthy();
  expect(reads).toEqual([]);
});

test("announces a second failure again", async () => {
  recurring = () => refused();

  home();

  const first = (await settledNextGift()).getByRole("alert");
  fireEvent.click(
    within(nextGift()).getByRole("button", { name: "Try again" }),
  );
  await waitFor(() => {
    expect(reads).toHaveLength(2);
    expect(
      within(nextGift()).getByRole("button", { name: "Try again" }),
    ).toBeTruthy();
  });
  expect(within(nextGift()).getByRole("alert")).not.toBe(first);
});

test("keeps the last good answer when a background read fails", async () => {
  home();
  (await settledNextGift()).getByText("To Ana Diaz on January 5");

  recurring = () => refused();
  await act(async () => await readAgain());

  await waitFor(() => expect(readState()?.status).toBe("error"));
  expect(within(nextGift()).getByText("To Ana Diaz on January 5")).toBeTruthy();
  expect(within(nextGift()).queryByRole("alert")).toBeNull();
});

test.each([401, 403, 404])(
  "drops the monthly gifts when a later read answers %i",
  async (status) => {
    recurring = () =>
      page([monthly({ status: "past_due", invoice_status: "payment_failed" })]);

    home();
    await attention();

    recurring = () => refused(status);
    await act(async () => await readAgain());

    await expect(
      screen.findByText("We couldn’t load monthly gifts."),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(/Ana Diaz/)).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Needs attention" }),
    ).toBeNull();
  },
);

test("skips a monthly date that has passed, as it does for the earlier gifts", async () => {
  portal = () => snapshot({ recurringGifts: [earlier()] });
  recurring = () => page([monthly({ next_date: "2026-12-22" })]);

  home();

  expect(
    (await settledNextGift()).getByText("To Jordan Hale on January 10"),
  ).toBeTruthy();
});

function comeBackOn(day: Date) {
  vi.setSystemTime(day);
  fireEvent.focus(window);
}

test("reads the monthly gifts again on a new day before it names the next date", async () => {
  home();
  (await settledNextGift()).getByText("To Ana Diaz on January 5");

  const fresh = Promise.withResolvers<Response>();
  recurring = () => fresh.promise;
  comeBackOn(new Date(2027, 0, 6, 9));

  await waitFor(() => expect(reads).toHaveLength(2));
  expect(nextGift().querySelector('[data-slot="skeleton"]')).toBeTruthy();
  expect(within(nextGift()).queryByText(/January 5|isn’t set/)).toBeNull();
  expect(
    within(screen.getByRole("region", { name: "Given in 2027" })).getByText(
      "$0.00",
    ),
  ).toBeTruthy();

  fresh.resolve(page([monthly({ next_date: "2027-02-05" })]));
  await expect(
    screen.findByText("To Ana Diaz on February 5"),
  ).resolves.toBeTruthy();
  expect(reads).toHaveLength(2);
});

test("says the monthly gifts didn't load when the shown date has passed and the new read fails", async () => {
  home();
  (await settledNextGift()).getByText("To Ana Diaz on January 5");

  recurring = () => refused();
  comeBackOn(new Date(2027, 0, 6, 9));

  await expect(
    screen.findByText("We couldn’t load monthly gifts."),
  ).resolves.toBeTruthy();
  expect(within(nextGift()).queryByText(/January 5|isn’t set/)).toBeNull();
  expect(reads).toHaveLength(2);

  recurring = () => page([monthly({ next_date: "2027-02-05" })]);
  fireEvent.click(
    within(nextGift()).getByRole("button", { name: "Try again" }),
  );
  await expect(
    screen.findByText("To Ana Diaz on February 5"),
  ).resolves.toBeTruthy();
});

test("a new day keeps a date that is still ahead, whether or not the new read works", async () => {
  home();
  (await settledNextGift()).getByText("To Ana Diaz on January 5");

  recurring = () => refused();
  comeBackOn(new Date(2026, 11, 24, 9));

  await waitFor(() => expect(readState()?.status).toBe("error"));
  expect(reads).toHaveLength(2);
  expect(within(nextGift()).getByText("To Ana Diaz on January 5")).toBeTruthy();
  expect(within(nextGift()).queryByRole("alert")).toBeNull();

  recurring = () => page([monthly()]);
  comeBackOn(new Date(2026, 11, 25, 9));
  await waitFor(() => expect(reads).toHaveLength(3));
});

const unverified = (
  overrides: Partial<UnverifiedDonorCommitmentRow> = {},
): UnverifiedDonorCommitmentRow => ({
  group_id: "7c2b9e14-5d3a-4f6b-8a1c-2e9d0f4b6a35",
  status: "active",
  revision: 1,
  ctrl_state: "managed",
  unverified: true,
  can_request_stop: true,
  stop_failed: false,
  ...overrides,
});

test.each(["active", "past_due"] as const)(
  "says a monthly gift awaiting proof is hidden, not absent, when it is %s",
  async (status) => {
    wallet = {
      status: "linked",
      methods: [],
    };
    recurring = () => page([unverified({ status })]);
    home();

    expect((await settledNextGift()).getByText("Date hidden")).toBeTruthy();
    expect(
      within(nextGift()).getByText(
        "Your monthly gift’s details stay hidden until it is verified.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(INVITATION)).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Needs attention" }),
    ).toBeNull();
  },
);

test("still names the next date of a verified gift beside one awaiting proof", async () => {
  recurring = () => page([unverified(), monthly()]);
  home();

  expect((await settledNextGift()).getByText("$26.00")).toBeTruthy();
  expect(within(nextGift()).getByText("To Ana Diaz on January 5")).toBeTruthy();
});

test.each([
  { stop_failed: false, value: "Stop pending" },
  { stop_failed: true, value: "Stop failed" },
])(
  "reports $value for a gift awaiting proof",
  async ({ stop_failed, value }) => {
    recurring = () =>
      page([unverified({ status: "stop_pending", stop_failed })]);
    home();

    expect((await settledNextGift()).getByText(value)).toBeTruthy();
  },
);

const NOBODY = "Missionaries you give to will appear here.";
const LISTED = "Your monthly gifts are listed on Recurring gifts.";
const UNCHECKED = "We couldn’t check your monthly gifts.";

const supported = () => screen.getByRole("region", { name: "Who you support" });

test.each<{ gift: string; row: DonorCommitmentRow }>([
  { gift: "active", row: monthly() },
  {
    gift: "paused",
    row: monthly({
      next_date: null,
      pause: { state: "paused", starts_on: "2026-12-01", resumes_on: null },
    }),
  },
  { gift: "past due", row: monthly({ status: "past_due" }) },
  {
    gift: "waiting for its first payment",
    row: monthly({ status: "pending", next_date: null, invoice_status: null }),
  },
  {
    gift: "waiting for its stop to be confirmed",
    row: monthly({ status: "stop_pending", next_date: null }),
  },
  { gift: "awaiting proof", row: unverified() },
])(
  "points Who you support at Recurring gifts when the only gift is a monthly one that is $gift",
  async ({ row }) => {
    recurring = () => page([row]);

    home();

    await settledNextGift();
    expect(within(supported()).getByText(LISTED)).toBeTruthy();
    expect(within(supported()).queryByText(NOBODY)).toBeNull();
  },
);

test.each<{ gifts: string; rows: DonorCommitmentRow[] }>([
  { gifts: "no monthly gift", rows: [] },
  {
    gifts: "only a cancelled one",
    rows: [monthly({ status: "cancelled", next_date: null })],
  },
  {
    gifts: "only one that never started",
    rows: [monthly({ status: "not_started", next_date: null })],
  },
  {
    gifts: "only a cancelled one awaiting proof",
    rows: [unverified({ status: "cancelled", can_request_stop: false })],
  },
])(
  "keeps the empty state of Who you support for a donor with $gifts",
  async ({ rows }) => {
    recurring = () => page(rows);

    home();

    await settledNextGift();
    expect(within(supported()).getByText(NOBODY)).toBeTruthy();
    expect(within(supported()).queryByText(LISTED)).toBeNull();
  },
);

test("names nobody in Who you support while the monthly gifts are loading", async () => {
  const pending = Promise.withResolvers<Response>();
  recurring = () => pending.promise;

  home();

  await waitFor(() => expect(reads).toEqual([FIRST_PAGE]));
  expect(supported().querySelector('[data-slot="skeleton"]')).toBeTruthy();
  expect(within(supported()).queryByText(NOBODY)).toBeNull();

  pending.resolve(page([monthly()]));
  await settledNextGift();
  expect(within(supported()).getByText(LISTED)).toBeTruthy();
});

test("doesn't call Who you support empty when the monthly gifts don't load, nor during the retry", async () => {
  recurring = () => refused();

  home();

  await settledNextGift();
  expect(within(supported()).getByText(UNCHECKED)).toBeTruthy();
  expect(within(supported()).queryByText(NOBODY)).toBeNull();

  const pending = Promise.withResolvers<Response>();
  recurring = () => pending.promise;
  fireEvent.click(
    within(nextGift()).getByRole("button", { name: "Try again" }),
  );
  await expect(screen.findByText("Trying again…")).resolves.toBeTruthy();
  expect(within(supported()).getByText(UNCHECKED)).toBeTruthy();
  expect(within(supported()).queryByText(NOBODY)).toBeNull();

  pending.resolve(page([]));
  await expect(screen.findByText(NOBODY)).resolves.toBeTruthy();
  expect(within(supported()).queryByText(UNCHECKED)).toBeNull();
});

test("points at Recurring gifts for a monthly gift it did read when a later page fails", async () => {
  recurring = (path) =>
    path === FIRST_PAGE ? page([monthly()], `current:${GROUP}`) : refused();

  home();

  (await settledNextGift()).getByRole("alert");
  expect(within(supported()).getByText(LISTED)).toBeTruthy();
});

test.each([
  { read: "load", answer: () => page([monthly()]) },
  { read: "don't load", answer: () => refused() },
])(
  "still names the people in Who you support when the monthly gifts $read",
  async ({ answer }) => {
    portal = () => snapshot({ recurringGifts: [earlier()] });
    recurring = answer;

    home();

    await settledNextGift();
    expect(within(supported()).getByText("Jordan Hale")).toBeTruthy();
    expect(within(supported()).queryByText(LISTED)).toBeNull();
    expect(within(supported()).queryByText(UNCHECKED)).toBeNull();
  },
);
