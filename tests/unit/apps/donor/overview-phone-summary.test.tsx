// @vitest-environment jsdom

import { getDemoDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/demo-snapshot";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import type {
  DonorPortalDonation,
  DonorPortalSnapshot,
} from "@asym/database/hooks";
import { ViewTransitionRouteLayerContext } from "@asym/lib/view-transitions";
import { cleanup, render, screen, within } from "@testing-library/react";
import { assert, beforeEach, afterEach, expect, test, vi } from "vitest";
import { DonorDashboardMainBody } from "../../../../apps/donor/features/donor/components/donor-dashboard-main-body";

const jordan = { id: "m-jordan", name: "Jordan Hale", avatarUrl: null };

const gift = (id: string, amount: number): DonorPortalDonation => ({
  id,
  date: new Date().toISOString(),
  amount,
  amountCents: Math.round(amount * 100),
  currency: "usd",
  status: "Paid",
  type: "One-Time",
  method: "Card",
  statementYear: new Date().getFullYear(),
  designation: {
    id: jordan.id,
    name: jordan.name,
    type: "missionary",
    avatarUrl: null,
  },
  missionary: jordan,
  fund: null,
});

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new Error("Unexpected uncached portal read")),
  );
});

function RouteLayer({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });

  const demo = getDemoDonorPortalSnapshot(
    "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a",
  );

  const portal: DonorPortalSnapshot = {
    ...demo,
    profile: { ...demo.profile, displayName: "Avery Lopez" },
    summary: { ...demo.summary, statementYears: [] },
    donations: [gift("d1", 500), gift("d2", 206.67)],
    recurringGifts: [],
  };

  client.setQueryData(["donor", "portal"], portal);
  client.setQueryData(["donor", "recurring", portal.donor?.id], {
    pages: [{ gifts: [], nextCursor: null }],
    pageParams: [null],
  });
  client.setQueryData(["donor", "wallet"], { status: "linked", methods: [] });
  client.setQueryData(["donor-feed-posts", "published", 5], []);

  return (
    <QueryClientProvider client={client}>
      <ViewTransitionRouteLayerContext value>
        {children}
      </ViewTransitionRouteLayerContext>
    </QueryClientProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const year = new Date().getFullYear();

test("sets the two money summaries side by side on phones so the latest update starts sooner", () => {
  render(<DonorDashboardMainBody />, { wrapper: RouteLayer });

  const given = screen.getByRole("region", { name: `Given in ${year}` });
  const next = screen.getByRole("region", { name: "Next gift" });
  const supported = screen.getByRole("region", { name: "Who you support" });
  const grid = given.parentElement;
  assert.isNotNull(grid);
  expect(next.parentElement).toBe(grid);
  expect(supported.parentElement).toBe(grid);

  // Two columns from the smallest width; three from md.
  expect(grid.classList.contains("grid-cols-2")).toBe(true);
  expect(grid.classList.contains("md:grid-cols-3")).toBe(true);
  // Who you support keeps a full row on phones for its names.
  expect(supported.classList.contains("col-span-2")).toBe(true);
  expect(supported.classList.contains("md:col-span-1")).toBe(true);

  // No figure is lost.
  expect(within(given).getByText("$706.67")).toBeTruthy();
  expect(within(given).getByText(/2 gifts/)).toBeTruthy();
  expect(within(next).getByText("None scheduled")).toBeTruthy();
  expect(within(supported).getByText("Jordan Hale")).toBeTruthy();
});

test("tightens the page's vertical gaps on phones only", () => {
  render(<DonorDashboardMainBody />, { wrapper: RouteLayer });

  const page = screen
    .getByRole("heading", { level: 1 })
    .closest(".flex-col.gap-4");

  expect(page).not.toBeNull();
  assert.isNotNull(page);
  expect(page.classList.contains("sm:gap-6")).toBe(true);
});

test("keeps every summary link reachable, in the card on wider screens and in the tab bar on phones", () => {
  render(<DonorDashboardMainBody />, { wrapper: RouteLayer });

  const given = screen.getByRole("region", { name: `Given in ${year}` });
  const link = within(given).getByRole("link", { name: "Giving history" });
  expect(link.getAttribute("href")).toBe("/donor-dashboard/history");
  // The phone tab bar already offers Giving and Recurring one tap away.
  const action = link.closest('[data-slot="card-action"]');
  assert.isNotNull(action);
  expect(action.classList.contains("hidden")).toBe(true);
  expect(action.classList.contains("sm:flex")).toBe(true);
});
