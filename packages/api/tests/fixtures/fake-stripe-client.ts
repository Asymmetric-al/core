import { Stripe } from "stripe";

import { STRIPE_API_VERSION } from "../../src/stripe/api-version";

export const FAKE_STRIPE_KEY = "sk_test_provider_fake";

export const createFakeStripeClient = (handler: typeof fetch) =>
  new Stripe(FAKE_STRIPE_KEY, {
    apiVersion: STRIPE_API_VERSION,
    maxNetworkRetries: 0,
    httpClient: Stripe.createFetchHttpClient(handler),
  });
