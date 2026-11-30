import { loadTenantStripeSecretKey } from "./tenant-stripe-key";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export type ProviderDashboardMode = "test" | "live";

const STRIPE_KEY_MODES: ReadonlyArray<[string, ProviderDashboardMode]> = [
  ["sk_test_", "test"],
  ["rk_test_", "test"],
  ["sk_live_", "live"],
  ["rk_live_", "live"],
];

const STRIPE_DASHBOARD_BASE_URL: Record<ProviderDashboardMode, string> = {
  live: "https://dashboard.stripe.com",
  test: "https://dashboard.stripe.com/test",
};

export function stripeModeOfKey(
  secretKey: string | null | undefined,
): ProviderDashboardMode | null {
  if (!secretKey) return null;
  return (
    STRIPE_KEY_MODES.find(([prefix]) => secretKey.startsWith(prefix))?.[1] ??
    null
  );
}

export function providerDashboardModeOfGift(
  livemode: boolean | null | undefined,
  storedKeyMode: ProviderDashboardMode | null | undefined,
): ProviderDashboardMode | null {
  if (livemode === true) return "live";
  if (livemode === false) return "test";
  return storedKeyMode ?? null;
}

export interface StripeDashboardUrlsInput {
  paymentIntentId: string | null;
  chargeId: string | null;
  mode: ProviderDashboardMode | null;
}

export interface StripeDashboardUrls {
  paymentIntent: string | null;
  charge: string | null;
}

export function stripeDashboardUrls(
  input: StripeDashboardUrlsInput,
): StripeDashboardUrls {
  if (!input.mode) return { paymentIntent: null, charge: null };
  const baseUrl = STRIPE_DASHBOARD_BASE_URL[input.mode];

  return {
    paymentIntent: input.paymentIntentId
      ? `${baseUrl}/payments/${input.paymentIntentId}`
      : null,
    charge: input.chargeId ? `${baseUrl}/charges/${input.chargeId}` : null,
  };
}

export async function resolveProviderDashboardMode(input: {
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
}): Promise<ProviderDashboardMode | null> {
  return stripeModeOfKey(await loadTenantStripeSecretKey(input));
}

export async function resolveViewerProviderDashboardMode(input: {
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
  viewerCapabilities: string[];
}): Promise<ProviderDashboardMode | null> {
  if (!input.viewerCapabilities.includes("contributions.use_provider_actions"))
    return null;

  return resolveProviderDashboardMode({
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
  });
}
