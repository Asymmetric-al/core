import { contextCapabilities, getAuthContext } from "@asym/auth/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Suspense } from "react";

import { ContributionsBoneyardFallback } from "./boneyard-fallback";
import { canChooseOrganizationFunds } from "./page-access";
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

export default async function Page() {
  const auth = await getAuthContext();
  const capabilities = contextCapabilities(auth);

  return (
    <Suspense fallback={<ContributionsPageFallback />}>
      <PageClient
        canUseProviderActions={capabilities.includes(
          "contributions.use_provider_actions",
        )}
        canChooseOrganizationFunds={canChooseOrganizationFunds(
          auth.isAuthenticated,
          capabilities,
        )}
      />
    </Suspense>
  );
}
