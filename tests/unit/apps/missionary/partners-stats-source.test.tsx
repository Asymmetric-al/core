// @vitest-environment jsdom

import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PartnerStats } from "../../../../apps/missionary/app/donors/donors-page-stats";

import { servePartners } from "./layout-shell";
import { partner } from "./partner-rows";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";
import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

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

beforeEach(() => {
  currencyState.support.recurringMonthlyCents = 70_667;
  currencyState.support.recurringCurrency = "USD";
});

function Stats() {
  const view = useDonorsPageViewFields();

  return (
    <PartnerStats
      view={{
        ...view,
        summary: {
          ...view.summary,
          monthlyPledgeTotal: 68_167,
        },
      }}
    />
  );
}

function inactiveStatus(index: number) {
  return index === 13 ? "At Risk" : "Lapsed";
}

async function renderStats() {
  const rows = Array.from({ length: 15 }, (_, index): Donor => ({
    ...partner,
    id: String(index),
    has_active_pledge: index < 6,
    status: index < 13 ? "Active" : inactiveStatus(index),
    total_given: index === 0 ? 2_487_700 : 0,
  }));

  const client = servePartners("stats", rows);
  client.setQueryDefaults(["missionary", "portal"], {
    staleTime: Infinity,
    retry: false,
  });
  client.setQueryData(["missionary", "portal"], {
    support: currencyState.support,
  });
  await act(async () =>
    render(
      <QueryClientProvider client={client}>
        <DonorsPageViewProvider>
          <Stats />
        </DonorsPageViewProvider>
      </QueryClientProvider>,
    ),
  );
  await screen.findByText("13 active");
}

afterEach(cleanup);

describe("Partners summary", () => {
  it("does not replace unavailable snapshot money with roster sums", async () => {
    currencyState.support.recurringMonthlyCents = null;
    currencyState.support.recurringCurrency = null;
    await renderStats();
    expect(
      screen.getByRole("button", { name: /Monthly partners/ }).textContent,
    ).toContain("unavailable");
    expect(screen.queryByText(/\$/)).toBeNull();
  });

  it("has no lifetime giving tile, even when a roster row carries a scalar total", async () => {
    await renderStats();
    expect(screen.queryByText("Given, all time")).toBeNull();
    expect(screen.queryByText(/Lifetime giving/i)).toBeNull();
    expect(screen.queryByText("Unavailable")).toBeNull();
    expect(screen.queryByText(/\$24,877/)).toBeNull();
  });

  it("uses the snapshot currency for monthly commitments", async () => {
    currencyState.support.recurringMonthlyCents = 1000;
    currencyState.support.recurringCurrency = "JPY";
    await renderStats();
    expect(
      screen.getByRole("button", { name: /Monthly partners/ }).textContent,
    ).toContain("¥1,000 a month committed");
  });

  it("shows the same committed support as Home, anonymous partners included", async () => {
    await renderStats();
    const monthly = screen.getByRole("button", { name: /Monthly partners/ });
    expect(monthly.textContent).toContain("7");
    expect(monthly.textContent).toContain("$706.67 a month committed");
  });
});
