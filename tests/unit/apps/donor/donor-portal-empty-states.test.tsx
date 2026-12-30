// @vitest-environment jsdom
import { getDemoDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/demo-snapshot";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import type { DonorPortalSnapshot } from "@asym/database/hooks";
import { ViewTransitionRouteLayerContext } from "@asym/lib/view-transitions";
import { cleanup, render, screen } from "@testing-library/react";
import {
  beforeEach,
  afterEach,
  assert,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import RecurringGiftsPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/page-client";
import WalletPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/wallet/page-client";
import { DonorDashboardMainBody } from "../../../../apps/donor/features/donor/components/donor-dashboard-main-body";
import { readOrganizationGivingHost } from "../../../../packages/api/src/cms/organization-host";
import type { AuthenticatedContext } from "@asym/auth/context";

const state = vi.hoisted<{
  organizationWebsiteHost: string | null;
  walletStatus: "not_linked" | "linked";
}>(() => ({
  organizationWebsiteHost: null,
  walletStatus: "not_linked",
}));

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
    donations: [],
    recurringGifts: [],
    organizationWebsiteHost: state.organizationWebsiteHost,
  };

  assert.exists(portal.donor);
  client.setQueryData(["donor", "portal"], portal);
  client.setQueryData(["donor", "recurring", portal.donor.id], {
    pages: [{ gifts: [], nextCursor: null }],
    pageParams: [null],
  });
  client.setQueryData(["donor", "wallet"], {
    status: state.walletStatus,
    methods: [],
  });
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
  state.organizationWebsiteHost = null;
  state.walletStatus = "not_linked";
});

describe("donor portal empty states use the live organization website host", () => {
  const LIVE_HOST = "harbor.example.org";
  const LIVE_GIVING_URL = "https://harbor.example.org/#support-our-ministry";

  it("pledges empty state links to the live organization giving anchor when admitted and omits the link when absent", () => {
    state.organizationWebsiteHost = LIVE_HOST;
    render(<RecurringGiftsPage />, { wrapper: RouteLayer });
    expect(screen.getByText("No recurring gifts yet")).toBeTruthy();
    const link = screen.getByRole("link", { name: "Support our ministry" });
    expect(link.getAttribute("href")).toBe(LIVE_GIVING_URL);

    cleanup();
    state.organizationWebsiteHost = null;
    render(<RecurringGiftsPage />, { wrapper: RouteLayer });
    expect(screen.getByText("No recurring gifts yet")).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: "Support our ministry" }),
    ).toBeNull();
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("unlinked wallet empty state links to the live organization giving anchor when admitted and omits the link when absent", () => {
    state.walletStatus = "not_linked";
    state.organizationWebsiteHost = LIVE_HOST;
    render(<WalletPage />, { wrapper: RouteLayer });
    const link = screen.getByRole("link", { name: "Support our ministry" });
    expect(link.getAttribute("href")).toBe(LIVE_GIVING_URL);

    cleanup();
    state.organizationWebsiteHost = null;
    render(<WalletPage />, { wrapper: RouteLayer });
    expect(
      screen.queryByRole("link", { name: "Support our ministry" }),
    ).toBeNull();
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });

  it("dashboard overview empty state offers the live organization giving anchor when admitted and omits any broken link when absent", () => {
    state.organizationWebsiteHost = LIVE_HOST;
    render(<DonorDashboardMainBody />, { wrapper: RouteLayer });
    const link = screen.getByRole("link", { name: "Support our ministry" });
    expect(link.getAttribute("href")).toBe(LIVE_GIVING_URL);

    cleanup();
    state.organizationWebsiteHost = null;
    render(<DonorDashboardMainBody />, { wrapper: RouteLayer });
    expect(
      screen.queryByRole("link", { name: "Support our ministry" }),
    ).toBeNull();

    for (const anchor of screen.queryAllByRole("link")) {
      expect(anchor.getAttribute("href") ?? "").not.toMatch(
        /\/workers|givehope\.org/,
      );
    }
  });
});

describe("readOrganizationGivingHost qualifies the donor portal giving destination", () => {
  const LIVE_HOST = "harbor.example.org";
  const request = new Request("https://core.example.org/api/donor/portal");

  const auth: AuthenticatedContext = {
    tenantId: "00000000-0000-4000-8000-000000000001",
    userId: "00000000-0000-4000-8000-000000000002",
    profileId: "00000000-0000-4000-8000-000000000003",
    role: "donor",
    email: "donor@example.org",
    isAuthenticated: true,
    memberships: [],
  };

  const admittedHome = async () => ({
    kind: "admitted" as const,
    tenantId: auth.tenantId,
    releaseId: "00000000-0000-4000-8000-000000000099",
    listed: true,
  });

  const eligibleFund = [
    {
      id: "00000000-0000-4000-8000-000000000055",
      name: "General Fund",
      publicNote: null,
    },
  ];

  it("returns the host only when public releases are enabled, home / admits a live release, and at least one eligible fund exists", async () => {
    await expect(
      readOrganizationGivingHost(request, auth, {
        readHost: async () => LIVE_HOST,
        isPublicReleasesOn: () => true,
        admitHome: admittedHome,
        readFunds: async () => eligibleFund,
      }),
    ).resolves.toBe(LIVE_HOST);
  });

  it("returns null when public release admission is disabled", async () => {
    await expect(
      readOrganizationGivingHost(request, auth, {
        readHost: async () => LIVE_HOST,
        isPublicReleasesOn: () => false,
        admitHome: admittedHome,
        readFunds: async () => eligibleFund,
      }),
    ).resolves.toBeNull();
  });

  it("returns null when home / has no live admitted release", async () => {
    await expect(
      readOrganizationGivingHost(request, auth, {
        readHost: async () => LIVE_HOST,
        isPublicReleasesOn: () => true,
        admitHome: async () => ({ kind: "refused" as const }),
        readFunds: async () => eligibleFund,
      }),
    ).resolves.toBeNull();
  });

  it("returns null when no eligible organization giving fund exists", async () => {
    await expect(
      readOrganizationGivingHost(request, auth, {
        readHost: async () => LIVE_HOST,
        isPublicReleasesOn: () => true,
        admitHome: admittedHome,
        readFunds: async () => [],
      }),
    ).resolves.toBeNull();
  });
});
