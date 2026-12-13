import { getAuthContext, hasContextCapability } from "@asym/auth/context";
import type { AuthContext, AuthenticatedContext } from "@asym/auth/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Suspense } from "react";

import { ContributionsBoneyardFallback } from "./boneyard-fallback";
import PageClient from "./page-client";
import { CONTRIBUTIONS_PAGE_META } from "../../../components/table-page-meta";

import type { Metadata } from "next";

// Same source as the PageShell heading, so the tab title cannot drift.
export const metadata: Metadata = { title: CONTRIBUTIONS_PAGE_META.title };

function ContributionsPageFallback() {
  return (
    <PageShell
      title={CONTRIBUTIONS_PAGE_META.title}
      description={CONTRIBUTIONS_PAGE_META.description}
      density={CONTRIBUTIONS_PAGE_META.density}
    >
      <ContributionsBoneyardFallback />
    </PageShell>
  );
}

function isAuthenticatedContext(
  auth: AuthContext,
): auth is AuthenticatedContext {
  return auth.isAuthenticated;
}

function canChooseOrganizationFunds(auth: AuthContext): boolean {
  if (!isAuthenticatedContext(auth)) {
    return false;
  }

  return (
    hasContextCapability(auth, "admin.reports.view") &&
    hasContextCapability(auth, "admin.gifts.manage")
  );
}

export default async function Page() {
  const auth = await getAuthContext();

  return (
    <Suspense fallback={<ContributionsPageFallback />}>
      <PageClient
        canUseProviderActions={hasContextCapability(
          auth,
          "contributions.use_provider_actions",
        )}
        canChooseOrganizationFunds={canChooseOrganizationFunds(auth)}
      />
    </Suspense>
  );
}
