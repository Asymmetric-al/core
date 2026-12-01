import { ApiHttpError } from "../../shared/http-errors";
import { resolveTenantStripe } from "../../stripe/tenant-client";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export async function loadTenantStripeSecretKey(input: {
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
}): Promise<string | null> {
  const tenantStripe = await resolveTenantStripe(input);

  if (!tenantStripe.ok) {
    if (tenantStripe.reason === "lookup_failed") {
      throw new ApiHttpError(
        500,
        "Failed to load organization payment settings",
      );
    }

    return null;
  }

  return tenantStripe.secretKey;
}
