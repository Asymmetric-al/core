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
  currencyState.support.monthlyPartnerCount = 7;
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

async function renderStats() {
  const rows = Array.from({ length: 15 }, (_, index): Donor => ({
    ...partner,
    id: String(index),
    has_active_pledge: index < 6,
    status: index < 13 ? "Active" : "Lapsed",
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
  await screen.findByText("15");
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

  it("neither blames the currency nor claims there are no monthly gifts when the count is zero, because the count leaves out newer recurring gifts (FR-99, FR-04)", async () => {
    currencyState.support.recurringMonthlyCents = null;
    currencyState.support.recurringCurrency = null;
    currencyState.support.monthlyPartnerCount = 0;
    await renderStats();
    const monthly = screen.getByRole("button", { name: /Monthly partners/ });
    expect(monthly.textContent).toContain("0No committed amount to show");
    expect(document.body.textContent).not.toMatch(
      /unavailable|currenc|no monthly gifts/iu,
    );
  });

  it("has no lifetime giving tile, even when a roster row carries a scalar total", async () => {
    await renderStats();
    expect(screen.queryByText("Given, all time")).toBeNull();
    expect(screen.queryByText(/Lifetime giving/i)).toBeNull();
    expect(screen.queryByText("Unavailable")).toBeNull();
    expect(screen.queryByText(/\$24,877/)).toBeNull();
  });

  it("shows only what Core knows: no partner status and no attention tile", async () => {
    await renderStats();
    expect(
      Array.from(
        document.querySelectorAll('[data-slot="card-description"]'),
        (label) => label.textContent,
      ),
    ).toEqual(["Partners", "Monthly partners"]);
    expect(document.body.textContent).not.toMatch(
      /\bactive\b|at risk|lapsed|attention/iu,
    );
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
