import { getAuthContext, requestScopeOf } from "@asym/auth/context";
import { confirmOperatorSession } from "@asym/auth/operator-mfa";
import { redirectInTenant, tenantHref } from "@asym/auth/tenant-server";
import { createClient } from "@asym/database/supabase/server";

import PageClient from "./page-client";
import { canAccessEveOperationsWorkspace } from "./workspace-access";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Eve operations",
  description:
    "Observe and control Eve governance state before autonomous operation.",
};

export default async function Page() {
  const auth = await getAuthContext();
  if (!auth.isAuthenticated) {
    await redirectInTenant(
      `/login?next=${encodeURIComponent(await tenantHref("/settings/eve"))}`,
    );
  }
  const session = auth.isAuthenticated
    ? await createClient(requestScopeOf(auth))
    : null;
  if (
    !session ||
    !canAccessEveOperationsWorkspace(
      auth,
      await confirmOperatorSession(
        session as unknown as Parameters<typeof confirmOperatorSession>[0],
      ),
    )
  ) {
    await redirectInTenant("/no-access");
  }

  return <PageClient />;
}
