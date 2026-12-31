import { isE2EAuthBypassEnabled } from "@asym/auth/e2e-auth";
import { accountTenantIdOf } from "@asym/auth/request-headers";
import {
  isNonOperator,
  isSuspendedTenantDonor,
  isUnassignedGiver,
} from "@asym/auth/resolve-user-role";
import { readServerAccountTenantState } from "@asym/auth/tenant-server";
import { createClient } from "@asym/database/supabase/server";

import { findOwnDonorRecord } from "../shared/queries";

import type { DocumentScope } from "@asym/database/document-scope";

export async function unassignedDonorRedirect() {
  try {
    const account = await readServerAccountTenantState();

    if (account.kind === "invalid") {
      return "/no-access";
    }

    const tenantId = accountTenantIdOf(account);
    const client = await createClient(null);

    if (await isSuspendedTenantDonor(client, tenantId)) {
      return "/auth/monthly-gifts";
    }

    return (await isUnassignedGiver(client, tenantId))
      ? "/auth/claim"
      : "/no-access";
  } catch {
    return "/no-access";
  }
}

export async function donorPortalLinkRedirect({
  userId,
  tenantId,
  assignmentId,
}: Pick<DocumentScope, "tenantId" | "assignmentId" | "userId">) {
  if (isE2EAuthBypassEnabled() && userId.startsWith("e2e-")) {
    return null;
  }

  try {
    const client = await createClient({ tenantId, assignmentId });
    const donor = await findOwnDonorRecord(client, { userId, tenantId });

    if (donor.status === "found") {
      return null;
    }

    if (donor.status === "none" && (await isNonOperator(client))) {
      return "/auth/claim";
    }
  } catch {
    return "/no-access";
  }

  return "/no-access";
}
