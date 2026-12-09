import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { createStripeClient } from "../../src/stripe/client";
import {
  STRIPE_CONNECT_ACCOUNT_CONFIGURATION,
  assertStripeTestModeKey,
  ensureConnectedAccountForIntent,
  issueConnectedAccountLink,
  verifyConnectedAccountForIntent,
  type StripeConnectClient,
} from "../../src/stripe/connect";

const secret = process.env.STRIPE_SECRET_KEY ?? "";
const optedIn = process.env.STRIPE_LIVE_TESTS === "1";

type StripeClient = ReturnType<typeof createStripeClient>;

async function closeTestAccount(stripe: StripeClient, accountId: string) {
  try {
    const account = await stripe.v2.core.accounts.retrieve(accountId);
    await stripe.v2.core.accounts.close(accountId, {
      applied_configurations: account.applied_configurations,
    });
  } catch (error) {
    const { type, code } = (error ?? {}) as { type?: unknown; code?: unknown };
    throw new Error(
      `Closing test-mode account ${accountId} failed: type=${String(type)} code=${String(code)}`,
    );
  }
}

describe.skipIf(!secret || !optedIn)(
  "[stripe-integration] Stripe Connect onboarding on Accounts v2 — real Stripe TEST",
  () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("creates one test-mode account per intent with the ruled configuration and an onboarding link, then closes it", async () => {
      const origin = "https://development-admin.asymmetric.al";
      vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
      const stripe = createStripeClient(assertStripeTestModeKey(secret));
      const connect = stripe as unknown as StripeConnectClient;
      const intentId = randomUUID();
      const intent = {
        intentId,
        livemode: false,
        countryCode: "US",
        currency: "usd",
        legalName: "GiveHope Test Entity",
      };
      const first = await ensureConnectedAccountForIntent(connect, intent);
      onTestFinished(() => closeTestAccount(stripe, first.id));
      expect(first.livemode).toBe(false);
      const replay = await ensureConnectedAccountForIntent(connect, intent);
      expect(replay.id).toBe(first.id);
      const verified = await verifyConnectedAccountForIntent(
        connect,
        first.id,
        { intentId, livemode: false },
      );
      expect(verified.dashboard).toBe(
        STRIPE_CONNECT_ACCOUNT_CONFIGURATION.dashboard,
      );
      const raw = await stripe.v2.core.accounts.retrieve(first.id, {
        include: ["defaults"],
      });
      expect(raw.defaults?.responsibilities).toEqual(
        STRIPE_CONNECT_ACCOUNT_CONFIGURATION.defaults.responsibilities,
      );
      const link = await issueConnectedAccountLink(connect, {
        accountId: first.id,
        origin,
        useCase: "account_onboarding",
      });
      expect(link.url).toMatch(/^https:\/\//);
    });
  },
);
