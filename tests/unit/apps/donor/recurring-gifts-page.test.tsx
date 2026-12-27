// @vitest-environment jsdom
import { getQueryClient } from "@asym/database/providers";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ComponentType } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const LINKED_WALLET = {
  status: "linked",
  methods: [
    {
      id: "pm_visa",
      kind: "card",
      brand: "visa",
      last4: "4242",
      expMonth: 12,
      expYear: 2030,
      isDefault: true,
      recurringGiftIds: ["gift-jordan"],
    },
  ],
};

interface RecurringState {
  gifts: ReturnType<typeof gift>[];
  giftsComplete: boolean | undefined;
  wallet: { status: "unavailable" | "not_linked"; methods: [] } | null;
}

const state = vi.hoisted((): RecurringState => ({
  gifts: [],
  giftsComplete: undefined,
  wallet: null,
}));

const unexpected: string[] = [];

function renderGifts() {
  const client = getQueryClient();
  client.setQueryData(["donor", "portal"], {
    recurringGifts: state.gifts,
    recurringGiftsComplete: state.giftsComplete,
  });
  client.setQueryData(["donor", "wallet"], state.wallet ?? LINKED_WALLET);

  return render(
    <QueryClientProvider client={client}>
      <RecurringGiftsPage />
    </QueryClientProvider>,
  );
}

let RecurringGiftsPage: ComponentType;

beforeAll(async () => {
  const module =
    await import("../../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/page-client");

  RecurringGiftsPage = module.default;
}, 20_000);

beforeEach(() => {
  vi.stubGlobal("fetch", (path: string, init: RequestInit = {}) => {
    unexpected.push(`${init.method} ${path}`);
    throw new Error(`Unexpected request ${path}`);
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 20, 12));
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }

  vi.useRealTimers();
  state.gifts = [];
  state.wallet = null;
});

interface GiftOverrides {
  id?: string;
  amountCents?: number;
  amount?: number;
  currency?: string | null;
  frequency?: string;
  status?: string;
  nextChargeAt?: string | null;
  paymentMethodLabel?: string;
  designation?: { id: string; name: string; type: string; avatarUrl: null };
  missionary?: { id: string; name: string; avatarUrl: null };
  fund?: { id: string; name: string };
}

const gift = (overrides: GiftOverrides) => ({
  id: "gift",
  amountCents: 5000,
  amount: 50,
  currency: "usd",
  frequency: "monthly",
  status: "active",
  startedAt: "2025-01-05",
  endsAt: null,
  nextChargeAt: "2026-12-05",
  stripeSubscriptionId: null,
  paymentMethodLabel: "Saved payment method",
  totalPaidCents: 0,
  totalExpectedCents: 0,
  paymentsCompleted: 0,
  paymentsRemaining: null,
  designation: {
    id: "m",
    name: "Jordan Hale",
    type: "missionary",
    avatarUrl: null,
  },
  missionary: { id: "m", name: "Jordan Hale", avatarUrl: null },
  fund: null,
  ...overrides,
});

describe("Recurring gifts", () => {
  it("lists each gift with its amount, schedule, next gift, card and status, and the monthly total", () => {
    state.gifts = [
      gift({ id: "gift-jordan" }),
      gift({
        id: "gift-team",
        amount: 150,
        amountCents: 15_000,
        frequency: "quarterly",
        nextChargeAt: "2027-01-15",
        designation: {
          id: "t",
          name: "Field Team 1",
          type: "missionary",
          avatarUrl: null,
        },
        missionary: { id: "t", name: "Field Team 1", avatarUrl: null },
        fund: { id: "f", name: "Nairobi Water Wells" },
      }),
    ];
    renderGifts();

    expect(
      screen.getByRole("heading", { level: 1, name: "Recurring gifts" }),
    ).toBeTruthy();
    expect(screen.getByText("$100.00 a month")).toBeTruthy();

    const jordan = screen.getByRole("listitem", { name: "Jordan Hale" });
    expect(within(jordan).getByText("$50.00 a month")).toBeTruthy();
    expect(within(jordan).getByText("Next gift Dec 5, 2026")).toBeTruthy();
    expect(within(jordan).getByText("Visa ending in 4242")).toBeTruthy();
    expect(within(jordan).getByText("Active")).toBeTruthy();
    expect(within(jordan).queryByText("General support")).toBeNull();
    expect(within(jordan).getByText("—").getAttribute("aria-hidden")).toBe(
      "true",
    );
    expect(within(jordan).getByText("No fund").className).toBe("sr-only");

    const team = screen.getByRole("listitem", { name: "Field Team 1" });
    expect(within(team).getByText("$150.00 every 3 months")).toBeTruthy();
    expect(within(team).getByText("Nairobi Water Wells")).toBeTruthy();
    expect(within(team).getByText("Saved payment method")).toBeTruthy();

    expect(
      screen.queryByRole("button", { name: "Change or stop a gift" }),
    ).toBeNull();
    expect(screen.queryByText(/change the amount, card or date/)).toBeNull();
  });

  it("AL-2681 part C-3, ruling 4: with billing unavailable no button leads to it, the page says so, and each gift keeps its recorded payment label", () => {
    state.wallet = { status: "unavailable", methods: [] };
    state.gifts = [
      gift({ id: "gift-jordan", paymentMethodLabel: "Visa ending in 1111" }),
    ];
    renderGifts();

    expect(
      screen.getByRole("status", { name: "Billing availability" }).textContent,
    ).toBe(
      "Saved payment methods and billing settings aren't available here yet.",
    );
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryByText(/change the amount, card or date/)).toBeNull();
    const jordan = screen.getByRole("listitem", { name: "Jordan Hale" });
    expect(within(jordan).getByText("Visa ending in 1111")).toBeTruthy();
  });

  it("AL-2681 part C-3 fix round B6: the unavailable sentence arrives in a polite status region that was on the page before it, and is said once", () => {
    state.gifts = [gift({ id: "gift-jordan" })];
    const view = renderGifts();
    const regionsBefore = screen.getAllByRole("status");
    state.wallet = { status: "unavailable", methods: [] };
    getQueryClient().setQueryData(["donor", "wallet"], state.wallet);
    view.rerender(
      <QueryClientProvider client={getQueryClient()}>
        <RecurringGiftsPage />
      </QueryClientProvider>,
    );

    const sentence =
      "Saved payment methods and billing settings aren't available here yet.";

    const regionsWithNotice = screen
      .getAllByRole("status")
      .filter((region) => region.textContent === sentence);

    expect(regionsWithNotice).toHaveLength(1);
    expect(regionsBefore).toContain(regionsWithNotice[0]);
  });

  it("shows a late billing notice below the gifts in the status region that was already mounted", () => {
    state.wallet = { status: "not_linked", methods: [] };
    state.gifts = [gift({ id: "gift-jordan" })];
    const view = renderGifts();

    const region = screen.getByRole("status", {
      name: "Billing availability",
    });

    getQueryClient().setQueryData(["donor", "wallet"], {
      status: "unavailable",
      methods: [],
    });
    view.rerender(
      <QueryClientProvider client={getQueryClient()}>
        <RecurringGiftsPage />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("status", { name: "Billing availability" })).toBe(
      region,
    );
    expect(region.textContent).toBe(
      "Saved payment methods and billing settings aren't available here yet.",
    );
    expect(region.classList.contains("sr-only")).toBe(false);
    const gifts = screen.getByRole("listitem", { name: "Jordan Hale" });
    expect(
      gifts.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([
    ["no card linked", { status: "not_linked" as const, methods: [] as [] }],
    ["linked cards", null],
  ])(
    "omits the billing sentence and keeps its empty status region sr-only with %s",
    (_, wallet) => {
      state.wallet = wallet;
      state.gifts = [gift({ id: "gift-jordan" })];
      renderGifts();

      const region = screen.getByRole("status", {
        name: "Billing availability",
      });

      expect(region.textContent).toBe("");
      expect(region.classList.contains("sr-only")).toBe(true);
      expect(
        document.body.textContent?.includes(
          "Saved payment methods and billing settings",
        ),
      ).toBe(false);
    },
  );

  it.each([
    ["eur", 5000, "€50.00 a month"],
    ["JPY", 5000, "¥5,000 a month"],
    ["BHD", 1234, "BHD 1.234 a month"],
  ])(
    "uses canonical %s minor units for each gift and its monthly total",
    (currency, amountCents, expected) => {
      state.gifts = [gift({ currency, amountCents, amount: 999 })];
      renderGifts();

      const row = screen.getByRole("listitem", { name: "Jordan Hale" });
      expect(within(row).getByText(expected)).toBeTruthy();
      expect(screen.getAllByText(expected)).toHaveLength(2);
      expect(screen.queryByText(/\$999/)).toBeNull();
    },
  );

  it("keeps mixed-currency gift rows but makes the monthly total unavailable", () => {
    state.gifts = [
      gift({ id: "usd", currency: "USD" }),
      gift({ id: "eur", currency: "EUR" }),
    ];
    renderGifts();

    expect(screen.getByText("$50.00 a month")).toBeTruthy();
    expect(screen.getByText("€50.00 a month")).toBeTruthy();
    expect(screen.getByText("Monthly total unavailable")).toBeTruthy();
    expect(
      screen.getByText(/cannot be combined into one monthly total/),
    ).toBeTruthy();
    expect(screen.queryByText("$100.00 a month")).toBeNull();
  });

  it.each(["", "ZZZ", "not-a-currency", null, undefined])(
    "does not infer a currency for an unknown %s gift",
    (currency) => {
      state.gifts = [gift({ currency })];
      renderGifts();

      expect(screen.getByText("Amount unavailable a month")).toBeTruthy();
      expect(screen.getByText("Monthly total unavailable")).toBeTruthy();
      expect(screen.queryByText(/\$/)).toBeNull();
    },
  );

  it("combines normalized active currencies without including inactive gifts", () => {
    state.gifts = [
      gift({ id: "monthly", currency: " eur " }),
      gift({
        id: "quarterly",
        currency: "EUR",
        frequency: "quarterly",
        amountCents: 15_000,
      }),
      gift({ id: "paused", currency: "USD", status: "paused" }),
      gift({ id: "stopped", currency: "", status: "cancelled" }),
    ];
    renderGifts();

    expect(screen.getByText("€100.00 a month")).toBeTruthy();
    expect(screen.getByText(/From 2 active gifts/)).toBeTruthy();
    expect(screen.queryByText("Monthly total unavailable")).toBeNull();
  });

  it.each(["biweekly", "BiWeEkLy"])(
    "includes %s gifts using 26 annual periods and explains their schedule",
    (frequency) => {
      state.gifts = [
        gift({ currency: "EUR", frequency, amountCents: 1200, amount: 12 }),
      ];
      renderGifts();

      expect(screen.getByText("€12.00 every 2 weeks")).toBeTruthy();
      expect(screen.getByText("€26.00 a month")).toBeTruthy();
      expect(screen.getByText("From 1 active gift.")).toBeTruthy();
      expect(screen.queryByText(/spread across the months/)).toBeNull();
    },
  );

  it("rounds the combined biweekly equivalent once in canonical minor units", () => {
    state.gifts = [
      gift({
        id: "first",
        frequency: "biweekly",
        amountCents: 3,
        amount: 0.03,
      }),
      gift({
        id: "second",
        frequency: "biweekly",
        amountCents: 3,
        amount: 0.03,
      }),
    ];
    renderGifts();

    expect(screen.getByText("$0.13 a month")).toBeTruthy();
    expect(screen.getAllByText("$0.03 every 2 weeks")).toHaveLength(2);
  });

  it("rounds a monthly total up from two thirds of a cent", () => {
    state.gifts = [
      gift({ frequency: "biweekly", amountCents: 1000, amount: 10 }),
    ];
    renderGifts();

    expect(screen.getByText("$10.00 every 2 weeks")).toBeTruthy();
    expect(screen.getByText("$21.67 a month")).toBeTruthy();
  });

  it("explains spreading only for quarterly and annual gifts", () => {
    const spread = /spread across the months/;
    state.gifts = [gift({ id: "monthly-only" })];
    const view = renderGifts();
    expect(screen.queryByText(spread)).toBeNull();
    view.unmount();

    state.gifts = [gift({ id: "weekly", frequency: "weekly", amount: 10 })];
    const weekly = renderGifts();
    expect(screen.queryByText(spread)).toBeNull();
    weekly.unmount();

    state.gifts = [gift({ id: "yearly", frequency: "annually", amount: 600 })];
    renderGifts();
    expect(screen.getByText(spread)).toBeTruthy();
  });

  it("explains a paused gift and leaves stopped gifts out of the total", () => {
    state.gifts = [
      gift({ id: "a", status: "paused", nextChargeAt: null }),
      gift({
        id: "b",
        status: "cancelled",
        designation: {
          id: "x",
          name: "Field Team 2",
          type: "missionary",
          avatarUrl: null,
        },
        missionary: { id: "x", name: "Field Team 2", avatarUrl: null },
      }),
    ];
    renderGifts();
    expect(screen.getByText("Paused")).toBeTruthy();
    expect(screen.getByText("No gift scheduled while paused")).toBeTruthy();
    expect(screen.getByText("Stopped")).toBeTruthy();
    expect(screen.getByText("$0.00 a month")).toBeTruthy();
  });

  it("counts a gift every two weeks at its monthly rate", () => {
    state.gifts = [
      gift({
        id: "gift-jordan",
        amountCents: 2600,
        amount: 26,
        frequency: "biweekly",
      }),
    ];
    renderGifts();
    const jordan = screen.getByRole("listitem", { name: "Jordan Hale" });
    expect(within(jordan).getByText("$26.00 every 2 weeks")).toBeTruthy();
    // 26 gifts a year over 12 months.
    expect(screen.getByText("$56.33 a month")).toBeTruthy();
    expect(screen.queryByText(/spread across the months/)).toBeNull();
  });

  it("shows gifts and their total in the gift's own currency", () => {
    state.gifts = [gift({ id: "gift-jordan", currency: "cad" })];
    renderGifts();
    const jordan = screen.getByRole("listitem", { name: "Jordan Hale" });
    expect(within(jordan).getByText("CA$50.00 a month")).toBeTruthy();
    expect(screen.getAllByText("CA$50.00 a month")).toHaveLength(2);
  });

  it("does not add gifts in different currencies into one total", () => {
    state.gifts = [
      gift({ id: "gift-jordan" }),
      gift({
        id: "gift-team",
        currency: "eur",
        designation: {
          id: "t",
          name: "Field Team 1",
          type: "missionary",
          avatarUrl: null,
        },
        missionary: { id: "t", name: "Field Team 1", avatarUrl: null },
      }),
    ];
    renderGifts();
    expect(screen.getByText("Monthly total unavailable")).toBeTruthy();
    expect(
      screen.getByText(
        /Gift amounts, currencies or schedules cannot be combined/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText("$100.00 a month")).toBeNull();
    const team = screen.getByRole("listitem", { name: "Field Team 1" });
    expect(within(team).getByText("€50.00 a month")).toBeTruthy();
  });

  it("withholds the monthly total when only the newest recurring gifts loaded", () => {
    state.gifts = [gift({ id: "gift-jordan" })];
    state.giftsComplete = false;

    try {
      renderGifts();
      expect(screen.getByText("Monthly total unavailable")).toBeTruthy();
      expect(
        screen.queryByText("$50.00 a month", { exact: true }),
      ).toBeTruthy();
      expect(screen.getByText(/From at least 1 active gifts/)).toBeTruthy();
      expect(
        screen.getByText(/Only your newest recurring gifts are listed here/),
      ).toBeTruthy();
    } finally {
      state.giftsComplete = undefined;
    }
  });

  it("tells a donor with no recurring gifts what one is, with no link to a deleted page", () => {
    renderGifts();
    expect(screen.getByText("No recurring gifts yet")).toBeTruthy();
    expect(screen.queryAllByRole("link")).toEqual([]);
    expect(
      screen.queryByRole("button", { name: "Change or stop a gift" }),
    ).toBeNull();
  });
});
