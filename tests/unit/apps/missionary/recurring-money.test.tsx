// @vitest-environment jsdom

import { servePartners } from "./layout-shell";
import { QueryClientProvider } from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";
import { useEffect } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DonorsPageDetailRecurring } from "../../../../apps/missionary/app/donors/donors-page-detail-recurring";

const fixture = vi.hoisted(() => ({
  currency: "USD" as string | null,
  amount: 70_667,
  expected: 141_334,
}));

function SelectedPartner() {
  const {
    donors: { selectById },
  } = useDonorsPageViewFields();

  useEffect(() => selectById("partner"), [selectById]);

  return <DonorsPageDetailRecurring />;
}

async function renderRecurring() {
  const client = servePartners("missionary-1", [
    {
      id: "partner",
      name: "Partner",
      initials: "P",
      type: "Individual",
      status: "Active",
      total_given: null,
      last_gift_date: null,
      last_gift_amount: null,
      frequency: "Monthly",
      email: "",
      phone: "",
      preferred_contact: null,
      location: "",
      address: {},
      joined_date: "2026-01-01",
      tags: [],
      score: 0,
      activities: [],
      has_active_pledge: false,
      recurring_donations: [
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
  ]);

  return await act(async () =>
    render(
      <QueryClientProvider client={client}>
        <DonorsPageViewProvider>
          <SelectedPartner />
        </DonorsPageViewProvider>
      </QueryClientProvider>,
    ),
  );
}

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
  fixture.amount = 70_667;
  fixture.expected = 141_334;
});

describe("recurring gift currency", () => {
  it.each([
    ["USD", 70_667, "$706.67"],
    ["JPY", 1000, "¥1,000"],
    ["BHD", 1234, "1.234"],
    ["USD", Number.MAX_SAFE_INTEGER, "$90,071,992,547,409.91"],
  ])("keeps %s original minor units", async (currency, amount, expected) => {
    fixture.currency = currency;
    fixture.amount = amount;
    fixture.expected = amount;
    await renderRecurring();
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
    async (currency) => {
      fixture.currency = currency;
      const { container } = await renderRecurring();
      expect(screen.queryByRole("progressbar")).toBeNull();
      expect(screen.getByText(/currencies are mixed or unknown/)).toBeTruthy();
      expect(container.textContent).not.toMatch(/\$|50%|100%/);
    },
  );

  it("does not claim completion of an ongoing commitment", async () => {
    fixture.expected = 0;
    await renderRecurring();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(
      screen.getByText("Ongoing recurring gift; no fixed total to compare."),
    ).toBeTruthy();
  });
});
