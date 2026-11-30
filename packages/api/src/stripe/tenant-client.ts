import { createStripeClient } from "./client";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type Stripe from "stripe";

export type TenantStripeResolution =
  | {
      ok: true;
      stripe: Stripe;
      secretKey: string;
      publishableKey: string | null;
    }
  | { ok: false; reason: "lookup_failed"; message: string }
  | { ok: false; reason: "tenant_not_found" }
  | { ok: false; reason: "stripe_unconfigured" };

function normalizeStripeKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmedValue = value.trim();
  return trimmedValue.length > 0 ? trimmedValue : null;
}

export async function resolveTenantStripe(params: {
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
}): Promise<TenantStripeResolution> {
  const { data, error } = await params.supabaseAdmin
    .from("tenants")
    .select("id, stripe_secret_key, stripe_publishable_key")
    .eq("id", params.tenantId)
    .maybeSingle();

  if (error) {
    return { ok: false, reason: "lookup_failed", message: error.message };
  }
  if (!data) {
    return { ok: false, reason: "tenant_not_found" };
  }

  const tenantRow = data as {
    stripe_secret_key?: unknown;
    stripe_publishable_key?: unknown;
  };
  const secretKey = normalizeStripeKey(tenantRow.stripe_secret_key);
  if (!secretKey) {
    return { ok: false, reason: "stripe_unconfigured" };
  }

  const publishableKey = normalizeStripeKey(tenantRow.stripe_publishable_key);

  return {
    ok: true,
    stripe: createStripeClient(secretKey),
    secretKey,
    publishableKey,
  };
}
