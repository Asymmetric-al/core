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
import { beforeEach, afterEach, expect, test, vi } from "vitest";
import { DonorDashboardMainBody } from "../../../../apps/donor/features/donor/components/donor-dashboard-main-body";

const jordan = { id: "m-jordan", name: "Jordan Hale", avatarUrl: null };
const wells = { id: "m-wells", name: "Nairobi Water Wells", avatarUrl: null };

const gift = (id: string, missionary: typeof jordan): DonorPortalDonation => ({
  id,
  date: new Date().toISOString(),
  amount: 50,
  amountCents: 5000,
  currency: "usd",
  status: "Paid",
  type: "Recurring",
  method: "Card",
  statementYear: new Date().getFullYear(),
  designation: {
    id: missionary.id,
    name: missionary.name,
    type: "missionary",
    avatarUrl: null,
  },
  missionary,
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
    donations: [gift("d1", jordan), gift("d2", wells)],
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

// Public missionary pages are still sample content, so a real missionary
// has no page to visit; giving goes straight to checkout for their account.
test("sends every give action to checkout for the real missionary account", () => {
  render(<DonorDashboardMainBody />, { wrapper: RouteLayer });

  const again = screen.getByRole("link", { name: /^Give to .+ again$/ });
  expect(again.getAttribute("href")).toMatch(
    /^\/checkout\?missionary_id=m-(jordan|wells)$/,
  );

  const supported = screen.getByRole("region", { name: "Who you support" });
  expect(
    within(supported)
      .getByRole("link", { name: "Give to Jordan Hale" })
      .getAttribute("href"),
  ).toBe("/checkout?missionary_id=m-jordan");
  expect(
    within(supported).queryByRole("link", { name: "Find more" }),
  ).toBeNull();

  for (const link of screen.getAllByRole("link")) {
    expect(link.getAttribute("href") ?? "").not.toMatch(/^\/workers\/./);
  }
});
