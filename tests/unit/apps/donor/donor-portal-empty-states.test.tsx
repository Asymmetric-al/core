// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  organizationWebsiteHost: null as string | null,
  walletStatus: "not_linked" as "not_linked" | "linked",
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: React.PropsWithChildren<{ href: string }>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@asym/database/hooks", () => ({
  useDonorPortalSnapshot: () => ({
    isLoading: false,
    isPending: false,
    isFetched: true,
    error: null,
    refetch: vi.fn(),
    data: {
      profile: { displayName: "Avery Lopez" },
      summary: { statementYears: [] },
      donations: [],
      recurringGifts: [],
      organizationWebsiteHost: state.organizationWebsiteHost,
    },
  }),
  useDonorWallet: () => ({
    isLoading: false,
    isPending: false,
    isFetched: true,
    isPaused: false,
    error: null,
    refetch: vi.fn(),
    data: { status: state.walletStatus, methods: [] },
  }),
  useCreateDonorBillingPortalSession: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
    error: null,
  }),
  useDonorFeedPosts: () => ({
    data: [],
    isLoading: false,
    isPending: false,
    isPaused: false,
    error: null,
    refetch: vi.fn(),
  }),
  mapToRecentUpdate: (post: unknown) => post,
  formatPostRelativeTime: () => "Today",
  postAuthorName: () => "Team",
  postImages: () => [],
  postTitle: () => "",
}));

vi.mock("@asym/lib/view-transitions", () => ({
  useWithinViewTransitionRouteLayer: () => true,
}));

import RecurringGiftsPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/pledges/page-client";
import WalletPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/wallet/page-client";
import { DonorDashboardMainBody } from "../../../../apps/donor/features/donor/components/donor-dashboard-main-body";
import * as publicSiteModule from "../../../../packages/api/src/cms/public/site";

import type { AuthenticatedContext } from "@asym/auth/context";

afterEach(() => {
  cleanup();
  state.organizationWebsiteHost = null;
  state.walletStatus = "not_linked";
});

describe("donor portal empty states use the live organization website host", () => {
  const LIVE_HOST = "harbor.example.org";
  const LIVE_GIVING_URL = "https://harbor.example.org/#support-our-ministry";

  it("pledges empty state links to the live organization giving anchor when admitted and omits the link when absent", () => {
    state.organizationWebsiteHost = LIVE_HOST;
    render(<RecurringGiftsPage />);
    const link = screen.getByRole("link", { name: "Support our ministry" });
    expect(link.getAttribute("href")).toBe(LIVE_GIVING_URL);

    cleanup();
    state.organizationWebsiteHost = null;
    render(<RecurringGiftsPage />);
    expect(
      screen.queryByRole("link", { name: "Support our ministry" }),
    ).toBeNull();
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });

  it("unlinked wallet empty state links to the live organization giving anchor when admitted and omits the link when absent", () => {
    state.walletStatus = "not_linked";
    state.organizationWebsiteHost = LIVE_HOST;
    render(<WalletPage />);
    const link = screen.getByRole("link", { name: "Support our ministry" });
    expect(link.getAttribute("href")).toBe(LIVE_GIVING_URL);

    cleanup();
    state.organizationWebsiteHost = null;
    render(<WalletPage />);
    expect(
      screen.queryByRole("link", { name: "Support our ministry" }),
    ).toBeNull();
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });

  it("dashboard overview empty state offers the live organization giving anchor when admitted and omits any broken link when absent", () => {
    state.organizationWebsiteHost = LIVE_HOST;
    render(<DonorDashboardMainBody />);
    const link = screen.getByRole("link", { name: "Support our ministry" });
    expect(link.getAttribute("href")).toBe(LIVE_GIVING_URL);

    cleanup();
    state.organizationWebsiteHost = null;
    render(<DonorDashboardMainBody />);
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
  const auth = {
    tenantId: "00000000-0000-4000-8000-000000000001",
    userId: "00000000-0000-4000-8000-000000000002",
    profileId: "00000000-0000-4000-8000-000000000003",
    role: "donor",
    email: "donor@example.org",
    isAuthenticated: true,
    memberships: [],
  } as unknown as AuthenticatedContext;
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

  const readGivingHost = () =>
    (
      publicSiteModule as unknown as {
        readOrganizationGivingHost?: (
          req: Request,
          ctx: AuthenticatedContext,
          deps: {
            readHost: () => Promise<string | null>;
            isPublicReleasesOn: () => boolean;
            admitHome: (host: string) => Promise<unknown>;
            readFunds: (host: string) => Promise<readonly unknown[]>;
          },
        ) => Promise<string | null>;
      }
    ).readOrganizationGivingHost;

  it("returns the host only when public releases are enabled, home / admits a live release, and at least one eligible fund exists", async () => {
    const fn = readGivingHost();
    expect(fn).toBeTypeOf("function");
    await expect(
      fn!(request, auth, {
        readHost: async () => LIVE_HOST,
        isPublicReleasesOn: () => true,
        admitHome: admittedHome,
        readFunds: async () => eligibleFund,
      }),
    ).resolves.toBe(LIVE_HOST);
  });

  it("returns null when public release admission is disabled", async () => {
    const fn = readGivingHost();
    expect(fn).toBeTypeOf("function");
    await expect(
      fn!(request, auth, {
        readHost: async () => LIVE_HOST,
        isPublicReleasesOn: () => false,
        admitHome: admittedHome,
        readFunds: async () => eligibleFund,
      }),
    ).resolves.toBeNull();
  });

  it("returns null when home / has no live admitted release", async () => {
    const fn = readGivingHost();
    expect(fn).toBeTypeOf("function");
    await expect(
      fn!(request, auth, {
        readHost: async () => LIVE_HOST,
        isPublicReleasesOn: () => true,
        admitHome: async () => ({ kind: "refused" as const }),
        readFunds: async () => eligibleFund,
      }),
    ).resolves.toBeNull();
  });

  it("returns null when no eligible organization giving fund exists", async () => {
    const fn = readGivingHost();
    expect(fn).toBeTypeOf("function");
    await expect(
      fn!(request, auth, {
        readHost: async () => LIVE_HOST,
        isPublicReleasesOn: () => true,
        admitHome: admittedHome,
        readFunds: async () => [],
      }),
    ).resolves.toBeNull();
  });
});
