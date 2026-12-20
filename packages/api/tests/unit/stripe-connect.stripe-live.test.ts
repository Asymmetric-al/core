import { randomUUID } from "node:crypto";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { createStripeClient } from "../../src/stripe/client";
import {
  STRIPE_CONNECT_ACCOUNT_CONFIGURATION,
  assertStripeTestModeKey,
  ensureConnectedAccountForIntent,
  issueConnectedAccountLink,
  verifyConnectedAccountForIntent,
} from "../../src/stripe/connect";
import type { StripeConnectClient } from "../../src/stripe/connect";
import { closeStripeTestAccount } from "../fixtures/stripe-test-account-close";

const secret = process.env.STRIPE_LIVE_TEST_SECRET_KEY ?? "";
const optedIn = process.env.STRIPE_LIVE_TESTS === "1";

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

      const connect: StripeConnectClient = {
        v2: {
          core: {
            accounts: {
              create: async (params, options) => {
                const created = await stripe.v2.core.accounts.create(
                  params,
                  options,
                );

                return {
                  id: created.id,
                  livemode: created.livemode,
                  closed: created.closed,
                  dashboard: created.dashboard,
                  metadata: created.metadata,
                  configuration: created.configuration,
                };
              },
              retrieve: async (id, params, options) => {
                const retrieved = await stripe.v2.core.accounts.retrieve(
                  id,
                  params,
                  options,
                );

                return {
                  id: retrieved.id,
                  livemode: retrieved.livemode,
                  closed: retrieved.closed,
                  dashboard: retrieved.dashboard,
                  metadata: retrieved.metadata,
                  configuration: retrieved.configuration,
                };
              },
            },
            accountLinks: {
              create: async (params, options) =>
                await stripe.v2.core.accountLinks.create(params, options),
            },
          },
        },
      };

      const intentId = randomUUID();

      const intent = {
        intentId,
        livemode: false,
        countryCode: "US",
        currency: "usd",
        legalName: "GiveHope Test Entity",
      };

      const first = await ensureConnectedAccountForIntent(connect, intent);
      onTestFinished(() =>
        closeStripeTestAccount(stripe, first.id, (line) => {
          console.warn(line);
        }),
      );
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
