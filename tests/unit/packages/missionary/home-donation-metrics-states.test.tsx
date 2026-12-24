// @vitest-environment jsdom
import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";

import { MotionProvider } from "@asym/lib/motion-provider";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { DashboardHome } from "../../../../packages/missionary/components/dashboard-home";
import {
  isTaskCountsRead,
  taskCountsAnswer,
} from "../../apps/missionary/task-server";
import { MONEY_UNAVAILABLE } from "../../../../packages/missionary/components/money-units";
import { metricsPath } from "../../../fixtures/missionary-metrics";

const METRICS = `GET ${metricsPath("explicit-fixture")}`;
const NO_GIFTS_CHART = "No gifts in the last 13 months yet.";

const OFFLINE_NOTICE =
  /^Checks and bank transfers [^.]*after the latest import aren’t shown yet\.$/u;

const unexpected: string[] = [];

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }),
  });

  class NoopResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  Object.defineProperty(window, "ResizeObserver", {
    configurable: true,
    value: NoopResizeObserver,
  });
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

function thisMonth() {
  const now = new Date();

  return new Date(now.getFullYear(), now.getMonth(), 1, 12).toISOString();
}

function gift(
  id: string,
  amount: number,
  currency: string | null,
  status = "completed",
) {
  return {
    id,
    amount,
    currency,
    status,
    donation_type: "one_time",
    created_at: thisMonth(),
  };
}

const snapshot = {
  profile: { id: "m1", displayName: "Jordan Hale", avatarUrl: null },
  support: {
    recurringMonthlyCents: null,
    recurringCurrency: null,
    monthlyPartnerCount: 0,
  },
  donorRelationships: [],
  recentGifts: [],
  ministryUpdates: [],
};

async function home(metrics: () => Response) {
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const request = `${init?.method ?? "GET"} ${path}`;

    if (request === METRICS) {
      return metrics();
    }

    if (request === "GET /api/follower-requests?status=pending") {
      return Response.json({ requests: [] });
    }

    if (isTaskCountsRead(path, init?.method)) {
      return taskCountsAnswer(path, []);
    }

    if (request === "GET /api/missionary/portal") {
      return Response.json({ portal: snapshot });
    }

    unexpected.push(request);
    throw new Error(request);
  });

  render(
    <QueryClientProvider client={getQueryClient()}>
      <MotionProvider>
        <DashboardHome missionaryId="explicit-fixture" />
      </MotionProvider>
    </QueryClientProvider>,
  );

  const support = await screen.findByRole("region", {
    name: "Monthly support",
  });

  const trend = screen.getByRole("region", { name: "Giving by month" });

  return { support, trend };
}

function stat(region: HTMLElement, label: string) {
  return within(region).getByText(label).nextElementSibling?.textContent;
}

describe("Home giving totals and chart states", () => {
  it("shows a missionary with no gifts that they have none, not a currency failure", async () => {
    const { support, trend } = await home(() =>
      Response.json({ donations: [], currency: null }),
    );

    await expect(
      within(trend).findByText(NO_GIFTS_CHART),
    ).resolves.toBeTruthy();
    expect(stat(support, "This month so far")).toBe("No gifts");
    expect(stat(support, "Last month")).toBe("No gifts");
    expect(stat(support, "This year")).toBe("No gifts");
    expect(screen.queryByText(MONEY_UNAVAILABLE)).toBeNull();
    expect(support.textContent).not.toMatch(/\$0|Unavailable/u);
  });

  it.each([
    ["no gifts", { donations: [], currency: null }, "No gifts"],
    [
      "gifts",
      { donations: [gift("usd", 1050, "USD")], currency: "USD" },
      "$10.50",
    ],
  ])(
    "says under the figures that check and bank-transfer gifts are not shown yet, with %s (8B-R13, FR-98)",
    async (_label, metrics, thisMonthTotal) => {
      const { support } = await home(() => Response.json(metrics));

      await waitFor(() =>
        expect(stat(support, "This month so far")).toBe(thisMonthTotal),
      );
      const notice = within(support).getByText(OFFLINE_NOTICE);
      const lastFigure = within(support).getByText("Monthly partners");

      expect(
        lastFigure.compareDocumentPosition(notice) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(screen.getAllByText(OFFLINE_NOTICE)).toHaveLength(1);
      expect(support.textContent).not.toMatch(/\brecords?\b/iu);
    },
  );

  it("treats gifts not yet received as no received gifts, without a currency failure", async () => {
    const { support, trend } = await home(() =>
      Response.json({
        donations: [gift("pending", 2500, "USD", "pending")],
        currency: null,
      }),
    );

    await expect(
      within(trend).findByText(NO_GIFTS_CHART),
    ).resolves.toBeTruthy();
    expect(stat(support, "This month so far")).toBe("No gifts");
    expect(screen.queryByText(MONEY_UNAVAILABLE)).toBeNull();
  });

  it("keeps a zero in the currency the API names", async () => {
    const { support, trend } = await home(() =>
      Response.json({ donations: [], currency: "USD" }),
    );

    await expect(
      within(trend).findByText(NO_GIFTS_CHART),
    ).resolves.toBeTruthy();
    expect(stat(support, "This month so far")).toBe("$0.00");
    expect(screen.queryByText(MONEY_UNAVAILABLE)).toBeNull();
  });

  it.each([
    ["mixed", [gift("usd", 1000, "USD"), gift("jpy", 1000, "JPY")]],
    ["unknown", [gift("unknown", 1000, null)]],
  ])(
    "still withholds totals when shown gifts have %s currencies",
    async (_label, donations) => {
      const { support, trend } = await home(() =>
        Response.json({ donations, currency: null }),
      );

      await expect(
        within(trend).findByText(MONEY_UNAVAILABLE),
      ).resolves.toBeTruthy();
      expect(within(support).getByText(MONEY_UNAVAILABLE)).toBeTruthy();
      expect(stat(support, "This month so far")).toBe("Unavailable");
      expect(within(trend).queryByText(NO_GIFTS_CHART)).toBeNull();
    },
  );

  it("does not read an answer without a gift list as no gifts", async () => {
    const { support, trend } = await home(() =>
      Response.json({ currency: null }),
    );

    await expect(
      within(trend).findByText(MONEY_UNAVAILABLE),
    ).resolves.toBeTruthy();
    expect(stat(support, "This month so far")).toBe("Unavailable");
    expect(screen.queryByText(NO_GIFTS_CHART)).toBeNull();
  });

  it("reports a failed load as a failure, not as no gifts", async () => {
    const { support, trend } = await home(
      () => new Response(null, { status: 500 }),
    );

    await expect(
      within(support).findByText("We couldn’t load your giving totals."),
    ).resolves.toBeTruthy();
    expect(
      within(trend).getByText("We couldn’t load your giving chart."),
    ).toBeTruthy();
    expect(screen.queryByText(NO_GIFTS_CHART)).toBeNull();
    expect(screen.queryByText("No gifts")).toBeNull();
    expect(screen.queryByText(MONEY_UNAVAILABLE)).toBeNull();
    expect(within(support).queryByText(OFFLINE_NOTICE)).toBeNull();
  });
});
