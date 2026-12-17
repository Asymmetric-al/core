// @vitest-environment jsdom
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DonorsPageStats } from "../../../../apps/missionary/app/donors/donors-page-stats";

type SupportSnapshot = {
  recurringMonthlyCents: number | null;
  recurringCurrency: string | null;
  monthlyPartnerCount: number;
};

const currencyState = vi.hoisted(() => {
  const support: SupportSnapshot = {
    recurringMonthlyCents: 70_667,
    recurringCurrency: "USD",
    monthlyPartnerCount: 7,
  };

  return { support };
});

vi.mock("../../../../apps/missionary/app/donors/use-donors-page-view", () => ({
  useDonorsPageViewFields: () => ({
    status: { isLoading: false, error: null },
    donors: { all: Array.from({ length: 15 }, () => ({})), hasMore: false },
    filters: { statusFilter: "All", pledgeFilter: "All" },
    actions: { applyStatFilter: vi.fn() },
    summary: {
      activeCount: 13,
      // The roster can't see anonymous partners' gifts.
      activePledgeCount: 6,
      monthlyPledgeTotal: 68_167,
      atRiskCount: 1,
      lapsedCount: 1,
      totalGiven: 2_487_700,
    },
  }),
}));

beforeEach(() => {
  vi.stubGlobal("fetch", async (path: string) => {
    unexpected.push(path);
    throw new Error(path);
  });
  currencyState.support.recurringMonthlyCents = 70_667;
  currencyState.support.recurringCurrency = "USD";
});

function renderStats() {
  const client = getQueryClient();
  client.setQueryDefaults(["missionary", "portal"], {
    staleTime: Infinity,
    retry: false,
  });
  client.setQueryData(["missionary", "portal"], {
    support: currencyState.support,
  });
  render(
    <QueryClientProvider client={client}>
      <DonorsPageStats />
    </QueryClientProvider>,
  );
}

const unexpected: string[] = [];

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

describe("Partners summary", () => {
  it("does not replace unavailable snapshot money with roster sums", () => {
    currencyState.support.recurringMonthlyCents = null;
    currencyState.support.recurringCurrency = null;
    renderStats();
    expect(
      screen.getByRole("button", { name: /Monthly partners/ }).textContent,
    ).toContain("unavailable");
    expect(screen.queryByText(/\$/)).toBeNull();
    expect(screen.getByText(/Lifetime giving is unavailable/)).toBeTruthy();
  });

  it("uses the snapshot currency for monthly commitments", () => {
    currencyState.support.recurringMonthlyCents = 1000;
    currencyState.support.recurringCurrency = "JPY";
    renderStats();
    expect(
      screen.getByRole("button", { name: /Monthly partners/ }).textContent,
    ).toContain("¥1,000 a month committed");
  });

  it("shows the same committed support as Home, anonymous partners included", () => {
    renderStats();
    const monthly = screen.getByRole("button", { name: /Monthly partners/ });
    expect(monthly.textContent).toContain("7");
    expect(monthly.textContent).toContain("$706.67 a month committed");
  });
});
