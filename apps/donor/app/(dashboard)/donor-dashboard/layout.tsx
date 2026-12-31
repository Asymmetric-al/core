import { PortalDocument } from "@asym/auth/portal-document";
import { readServerAccountTenantState } from "@asym/auth/tenant-server";
import { siteConfig } from "@asym/config/site-client";
import { SignedInNotice } from "@asym/ui/components/auth/SignedInNotice";
import { SkipLink } from "@asym/ui/components/primitives/skip-link";
import { StaffIdleLimitFromRequest } from "@asym/ui/components/staff-idle-limit-from-request";
import { RouteMainViewTransitionBoundary } from "@asym/ui/components/view-transitions";
import { SessionRetainedDraftProvider } from "@asym/ui/hooks";
import { Suspense } from "react";

import { DonorPortalFrameSkeleton } from "./donor-portal-frame-skeleton";
import { readPortalAdmission } from "./portal-page";
import { DonorPortalFooter } from "../../../features/donor/components/donor-portal-footer";
import { DonorPortalHeader } from "../../../features/donor/components/donor-portal-header";
import { RequestPortalBrand } from "../../../features/donor/components/request-portal-brand";

import type { Metadata } from "next";

import { readAddressOrganization } from "@/lib/auth/address-organization";

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
    googleBot: {
      index: false,
      follow: false,
    },
  },
};

async function DonorPortalDocument({
  children,
}: {
  children: React.ReactNode;
}) {
  const admission = await readPortalAdmission();

  if (admission.kind === "claim") {
    return await children;
  }

  const account = await readServerAccountTenantState();

  return (
    <PortalDocument scope={admission.scope}>
      <SessionRetainedDraftProvider>
        <SignedInNotice />
        <StaffIdleLimitFromRequest
          appName={
            account.kind === "absent"
              ? siteConfig.name
              : await readAddressOrganization(account)
          }
          holdTypedWork
        />
        <SkipLink targetId="main-content" />
        <DonorPortalHeader brand={<RequestPortalBrand />} />
        <div className="flex flex-1 flex-col">
          <main id="main-content" tabIndex={-1} className="flex-1 pt-8 pb-20">
            <RouteMainViewTransitionBoundary className="container-responsive">
              {children}
            </RouteMainViewTransitionBoundary>
          </main>
        </div>
      </SessionRetainedDraftProvider>
    </PortalDocument>
  );
}

export default function DonorDashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div data-slot="donor-portal" className="flex flex-col bg-background">
      {/*
       * The header and the pages render inside the portal's document scope
       * (WP2b, AL-2675), as the workspace's chrome renders inside its
       * `TenantDocument`: the header reads the donor's own data through the
       * own-API wrapper, and a call made outside the scope would leave with
       * no tenant or assignment. Both wait for the request's donor
       * membership behind a skeleton frame, never `null`, and each route's
       * own `loading.tsx` still streams inside the scoped document.
       */}
      <div className="flex min-h-dvh flex-col">
        <Suspense fallback={<DonorPortalFrameSkeleton />}>
          <DonorPortalDocument>{children}</DonorPortalDocument>
        </Suspense>
      </div>
      <DonorPortalFooter />
    </div>
  );
}
