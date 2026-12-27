import { contextCapabilities, getAuthContext } from "@asym/auth/context";
import { Suspense } from "react";

import ContributionsPageFallback from "./loading";
import { canChooseOrganizationFunds } from "./page-access";
import PageClient from "./page-client";
import { CONTRIBUTIONS_PAGE_META } from "../../../components/table-page-meta";

import type { Metadata } from "next";

// Same source as the PageShell heading, so the tab title cannot drift.
export const metadata: Metadata = { title: CONTRIBUTIONS_PAGE_META.title };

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
