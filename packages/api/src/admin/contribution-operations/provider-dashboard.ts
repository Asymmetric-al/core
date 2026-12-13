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
  if (
    !account ||
    !/^acct_[A-Za-z0-9]+$/.test(account) ||
    typeof livemode !== "boolean"
  ) {
    return { paymentIntent: null, charge: null };
  }

  const base = `https://dashboard.stripe.com/${account}${livemode ? "" : "/test"}`;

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
