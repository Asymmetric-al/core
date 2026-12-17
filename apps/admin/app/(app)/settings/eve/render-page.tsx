import { getAuthContext, requestScopeOf } from "@asym/auth/context";
import { confirmOperatorSession } from "@asym/auth/operator-mfa";
import { redirectInTenant, tenantHref } from "@asym/auth/tenant-server";
import { createClient } from "@asym/database/supabase/server";

import PageClient from "./page-client";
import { canAccessEveOperationsWorkspace } from "./workspace-access";

export async function renderEvePage(
  readAuth: typeof getAuthContext = getAuthContext,
  openSession: (
    scope: ReturnType<typeof requestScopeOf>,
  ) => Promise<Parameters<typeof confirmOperatorSession>[0]> = createClient,
) {
  const auth = await readAuth();

  if (!auth.isAuthenticated) {
    await redirectInTenant(
      `/login?next=${encodeURIComponent(await tenantHref("/settings/eve"))}`,
    );
  }

  const session = auth.isAuthenticated
    ? await openSession(requestScopeOf(auth))
    : null;

  if (
    !session ||
    !canAccessEveOperationsWorkspace(
      auth,
      await confirmOperatorSession(session),
    )
  ) {
    await redirectInTenant("/no-access");
  }

  return <PageClient />;
}
