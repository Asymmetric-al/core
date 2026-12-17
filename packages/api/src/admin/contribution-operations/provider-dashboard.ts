import { z } from "zod";

const liveModeSchema = z.boolean();

export interface StripeDashboardUrlsInput {
  paymentIntentId: string | null;
  chargeId: string | null;
  account: string | null | undefined;
  livemode: boolean | null | undefined;
}

export interface StripeDashboardUrls {
  paymentIntent: string | null;
  charge: string | null;
}

export function stripeDashboardUrls({
  account,
  livemode,
  paymentIntentId,
  chargeId,
}: StripeDashboardUrlsInput): StripeDashboardUrls {
  const mode = liveModeSchema.safeParse(livemode);

  if (!account || !/^acct_[A-Za-z0-9]+$/.test(account) || !mode.success) {
    return { paymentIntent: null, charge: null };
  }

  const base = `https://dashboard.stripe.com/${account}${mode.data ? "" : "/test"}`;

  return {
    paymentIntent:
      paymentIntentId && /^pi_[A-Za-z0-9_]+$/.test(paymentIntentId)
        ? `${base}/payments/${paymentIntentId}`
        : null,
    charge:
      chargeId && /^ch_[A-Za-z0-9_]+$/.test(chargeId)
        ? `${base}/charges/${chargeId}`
        : null,
  };
}
