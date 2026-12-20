import { isE2EAuthBypassEnabled } from "@asym/auth/e2e-auth";
import { isNonOperator, isUnassignedGiver } from "@asym/auth/resolve-user-role";
import { createClient } from "@asym/database/supabase/server";

import { findOwnDonor } from "../shared/queries";

import type { DocumentScope } from "@asym/database/document-scope";

export async function unassignedDonorRedirect() {
  try {
    return (await isUnassignedGiver(await createClient(null)))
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
    const donor = await findOwnDonor(client, { userId, tenantId });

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
