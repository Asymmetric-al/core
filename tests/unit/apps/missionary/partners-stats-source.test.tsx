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
  monthlyPartnerCount: number | null;
  unnamedMonthlyPartnerCount?: number;
  pausedSupport?: {
    partnerCount: number;
    monthly: { currency: string; cents: number }[] | null;
  };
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
  delete currencyState.support.unnamedMonthlyPartnerCount;
  delete currencyState.support.pausedSupport;
});

function Stats() {
  const view = useDonorsPageViewFields();

  return <PartnerStats view={view} />;
}

async function renderStats(
  portal: () => Promise<Response> | null = () => null,
) {
  const rows = Array.from({ length: 15 }, (_, index): Donor => ({
    ...partner,
    id: String(index),
    has_active_pledge: index < 6,
    status: index < 13 ? "Active" : "Lapsed",
    total_given: index === 0 ? 2_487_700 : 0,
  }));

  let portalResponse = portal();

  const client = servePartners("stats", rows, (request) =>
    portalResponse && request === "/api/missionary/portal"
      ? portalResponse
      : undefined,
  );

  client.setQueryDefaults(["missionary", "portal"], {
    staleTime: Infinity,
    retry: false,
  });

  if (!portalResponse) {
    client.setQueryData(["missionary", "portal"], {
      support: currencyState.support,
    });
  }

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

  return {
    client,
    setPortalResponse: (next: Promise<Response> | null) => {
      portalResponse = next;
    },
  };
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

  it("neither blames the currency nor claims there are no monthly gifts when the count is zero, because the count leaves out a gift whose giver is still unconfirmed (FR-99, FR-04)", async () => {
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

  it("says how many monthly partners the list cannot name, because the list below holds fewer", async () => {
    currencyState.support.unnamedMonthlyPartnerCount = 2;
    await renderStats();
    expect(
      screen.getByRole("button", { name: /Monthly partners/ }).textContent,
    ).toBe("Monthly partners7$706.67 a month committed · Includes 2 anonymous");
  });

  it("shows paused support beside the total, and says nothing when none is paused", async () => {
    currencyState.support.pausedSupport = {
      partnerCount: 1,
      monthly: [{ currency: "usd", cents: 2500 }],
    };
    await renderStats();
    expect(
      screen.getByRole("button", { name: /Monthly partners/ }).textContent,
    ).toBe(
      "Monthly partners7$706.67 a month committedNot included: 1 paused ($25.00 a month).",
    );
    cleanup();

    currencyState.support.pausedSupport = { partnerCount: 0, monthly: [] };
    await renderStats();
    expect(document.body.textContent).not.toMatch(/not included|paused/iu);
  });

  it("does not mention anonymous partners when every monthly partner is in the list", async () => {
    currencyState.support.unnamedMonthlyPartnerCount = 0;
    await renderStats();
    expect(document.body.textContent).not.toMatch(/anonymous/iu);
  });

  it("blames the load, not the currencies, when only the monthly support could not be read", async () => {
    currencyState.support.recurringMonthlyCents = null;
    currencyState.support.recurringCurrency = null;
    currencyState.support.monthlyPartnerCount = null;
    await renderStats();

    expect(
      screen.getByRole("button", { name: /Monthly partners/ }).textContent,
    ).toBe(
      "Monthly partnersUnavailableWe couldn’t load your monthly partners. Refresh the page to try again.",
    );
  });

  it("shows that the monthly figures did not load, never zero or the list's own count", async () => {
    await renderStats(() =>
      Promise.resolve(Response.json({ error: "Fixture" }, { status: 500 })),
    );

    const monthly = await screen.findByRole("button", {
      name: /Monthly partners Unavailable/,
    });

    expect(monthly.textContent).toContain(
      "We couldn’t load your monthly partners.",
    );
    expect(monthly.textContent).not.toMatch(/\d|currenc/u);
  });

  it("marks only the filter toggle tile with a decorative filter icon, including while loading", async () => {
    await renderStats();
    const monthly = screen.getByRole("button", { name: /Monthly partners/ });
    const icon = monthly.querySelector("svg");
    expect(icon).toBeTruthy();
    expect(icon?.getAttribute("aria-hidden")).toBe("true");

    const partnersHeading = screen.getByText("Partners");
    const partnersCard = partnersHeading.closest('[data-slot="card"]');
    expect(partnersCard?.querySelector("svg")).toBeNull();
    cleanup();

    await renderStats(() => new Promise<Response>(() => {}));

    const loadingMonthly = screen.getByRole("button", {
      name: /Monthly partners/,
    });

    const loadingIcon = loadingMonthly.querySelector("svg");
    expect(loadingIcon).toBeTruthy();
    expect(loadingIcon?.getAttribute("aria-hidden")).toBe("true");
  });

  it("withholds stale monthly support when the portal snapshot fails to refresh (REQ28-Q08)", async () => {
    const { client, setPortalResponse } = await renderStats();

    expect(
      screen.getByRole("button", { name: /Monthly partners/ }).textContent,
    ).toContain("$706.67 a month committed");

    setPortalResponse(
      Promise.resolve(Response.json({ error: "Fixture" }, { status: 500 })),
    );

    await act(async () => {
      await client.refetchQueries({ queryKey: ["missionary", "portal"] });
    });

    const monthly = await screen.findByRole("button", {
      name: /Monthly partners Unavailable/,
    });

    expect(monthly.textContent).toContain(
      "We couldn’t load your monthly partners.",
    );
    expect(monthly.textContent).not.toContain("$706.67");
  });
});
