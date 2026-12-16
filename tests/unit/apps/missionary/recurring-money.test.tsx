/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  currency: "USD" as string | null,
  amount: 70_667,
  onlyMonthly: false,
  failedRead: false,
  expected: 141_334,
}));

vi.mock("@asym/database/own-api", () => ({
  ownApiFetch: async () =>
    fixture.failedRead
      ? Response.json({}, { status: 503 })
      : Response.json({
          support: [
            {
              donor_id: null,
              amount_cents: 5000,
              currency: "usd",
              status: "stop_pending",
              next_date: null,
              invoice_status: "paid",
            },
          ],
        }),
}));

vi.mock("../../../../apps/missionary/app/donors/use-donors-page-view", () => ({
  useDonorsPageViewFields: () => ({
    donors: {
      selected: {
        id: "monthly-partner",
        recurring_donations: fixture.onlyMonthly
          ? []
          : [
              {
                id: "commitment",
                amount: fixture.amount,
                currency: fixture.currency,
                frequency: "Monthly",
                status: "active",
                start_date: "2026-01-01",
                total_paid: fixture.amount,
                total_expected: fixture.expected,
                payments_completed: 1,
                payments_remaining: 1,
              },
            ],
      },
    },
  }),
}));

import { DonorsPageDetailRecurring } from "../../../../apps/missionary/app/donors/donors-page-detail-recurring";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: true,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }),
  });
});

afterEach(() => {
  cleanup();
  fixture.currency = "USD";
  fixture.onlyMonthly = false;
  fixture.failedRead = false;
  fixture.amount = 70_667;
  fixture.expected = 141_334;
});

describe("recurring gift currency", () => {
  it("can retry a failed monthly read without contradicting support from a monthly gift", async () => {
    fixture.onlyMonthly = true;
    fixture.failedRead = true;

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <DonorsPageDetailRecurring />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
    expect(
      await screen.findByText("Could not load monthly gifts."),
    ).toBeTruthy();
    fixture.failedRead = false;
    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(await screen.findByText(/last confirmed.*[$]50[.]00/i)).toBeTruthy();
    expect(screen.queryByText(/No recurring donations/i)).toBeNull();
  });

  it("shows last confirmed support without promising payments have stopped", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DonorsPageDetailRecurring />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Monthly gifts" }));
    expect(await screen.findByText(/last confirmed.*\$50\.00/i)).toBeTruthy();
    expect(screen.getByText(/payments may continue/i)).toBeTruthy();
    expect(screen.queryByText("No upcoming gift")).toBeNull();
  });

  it.each([
    ["USD", 70_667, "$706.67"],
    ["JPY", 1000, "¥1,000"],
    ["BHD", 1234, "1.234"],
    ["USD", Number.MAX_SAFE_INTEGER, "$90,071,992,547,409.91"],
  ])("keeps %s original minor units", (currency, amount, expected) => {
    fixture.currency = currency;
    fixture.amount = amount;
    fixture.expected = amount;
    render(<DonorsPageDetailRecurring />);
    expect(
      screen.getAllByText(expected, { exact: false }).length,
    ).toBeGreaterThan(0);
    expect(
      screen
        .getByRole("progressbar", { name: /^Recurring gift progress/ })
        .getAttribute("aria-valuenow"),
    ).toBe("100");
  });

  it.each([null, "XXX"])(
    "does not turn unknown %s commitments into USD or progress",
    (currency) => {
      fixture.currency = currency;
      const { container } = render(<DonorsPageDetailRecurring />);
      expect(screen.queryByRole("progressbar")).toBeNull();
      expect(screen.getByText(/currencies are mixed or unknown/)).toBeTruthy();
      expect(container.textContent).not.toMatch(/\$|50%|100%/);
    },
  );

  it("does not claim completion of an ongoing commitment", () => {
    fixture.expected = 0;
    render(<DonorsPageDetailRecurring />);
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(
      screen.getByText("Ongoing recurring gift; no fixed total to compare."),
    ).toBeTruthy();
  });
});
