// @vitest-environment jsdom

import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";

import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";
import { useEffect } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { DonorsPageDetailRecurring } from "../../../../apps/missionary/app/donors/donors-page-detail-recurring";

function gift(id: string, amount: number, frequency: string) {
  return {
    id,
    amount,
    currency: "USD",
    frequency,
    status: "active",
    start_date: "2026-01-01",
    total_paid: amount,
    total_expected: amount * 2,
    payments_completed: 1,
    payments_remaining: 1,
  };
}

const unexpected: string[] = [];

function offlineRequest(path: string, init?: RequestInit) {
  const request = `${init?.method ?? "GET"} ${path}`;

  if (request === "GET /api/auth/session?profile=1") {
    return Response.json({
      user: { id: "user-fixture", email: null },
      profile: {
        id: "progress-missionary",
        user_id: "user-fixture",
        email: null,
        first_name: null,
        last_name: null,
        display_name: null,
        avatar_url: null,
      },
    });
  }

  unexpected.push(request);
  throw new Error(request);
}

function SelectedPartner() {
  const { donors } = useDonorsPageViewFields();
  useEffect(() => {
    if (!donors.selected && donors.all.length > 0) {
      donors.selectById("partner");
    }
  }, [donors]);

  return donors.selected ? (
    <DonorsPageDetailRecurring donor={donors.selected} />
  ) : null;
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
  getQueryClient().clear();
  vi.unstubAllGlobals();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

test("names each recurring gift's progress by its amount and frequency", async () => {
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) =>
    offlineRequest(path, init),
  );
  const client = getQueryClient();

  const partner = {
    id: "partner",
    name: "Avery",
    status: "Active",
    tags: [],
    activities: [],
    recurring_donations: [
      gift("monthly", 5000, "Monthly"),
      gift("yearly", 120_000, "Annually"),
    ],
  };

  client.setQueryData(
    ["donors", "missionary", "progress-missionary", "redacted"],
    {
      pages: [{ donors: [partner], hasMore: false, nextOffset: null }],
      pageParams: [0],
    },
  );
  render(
    <QueryClientProvider client={client}>
      <DonorsPageViewProvider>
        <SelectedPartner />
      </DonorsPageViewProvider>
    </QueryClientProvider>,
  );
  await screen.findAllByRole("progressbar");

  const names = screen
    .getAllByRole("progressbar")
    .map((bar) => bar.getAttribute("aria-label"));

  expect(names).toEqual([
    "Recurring gift progress, $50.00 monthly",
    "Recurring gift progress, $1,200.00 annually",
  ]);
});
