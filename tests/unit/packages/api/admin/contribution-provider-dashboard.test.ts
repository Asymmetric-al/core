import { serverEnv } from "@asym/env";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  resolveViewerProviderDashboardMode,
  stripeDashboardUrls,
  stripeModeOfKey,
} from "../../../../../packages/api/src/admin/contribution-operations/provider-dashboard";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const TENANT_ID = "tenant-1";
const PROVIDER_CAPABILITY = "contributions.use_provider_actions";

function createTenantReadStub(options: {
  stripeSecretKey?: string | null;
  tenantRow?: Record<string, unknown> | null;
  error?: { message: string } | null;
}): { client: AdminSupabaseClient; tenantReads: number } {
  const state = { tenantReads: 0 };
  const row =
    options.tenantRow !== undefined
      ? options.tenantRow
      : { id: TENANT_ID, stripe_secret_key: options.stripeSecretKey ?? null };

  const client = {
    from(table: string) {
      if (table !== "tenants") {
        throw new Error(`unexpected table ${table}`);
      }
      state.tenantReads += 1;
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: options.error ? null : row,
              error: options.error ?? null,
            }),
          }),
        }),
      };
    },
  } as unknown as AdminSupabaseClient;

  return {
    client,
    get tenantReads() {
      return state.tenantReads;
    },
  };
}

const envRecord = serverEnv as unknown as Record<string, unknown>;
let previousKey: unknown;

beforeEach(() => {
  previousKey = envRecord.STRIPE_SECRET_KEY;
  envRecord.STRIPE_SECRET_KEY = "sk_test_platform";
});

afterEach(() => {
  envRecord.STRIPE_SECRET_KEY = previousKey;
});

const resolve = (client: AdminSupabaseClient, viewerCapabilities: string[]) =>
  resolveViewerProviderDashboardMode({
    supabaseAdmin: client,
    tenantId: TENANT_ID,
    viewerCapabilities,
  });

describe("admin/contribution-operations/provider-dashboard", () => {
  it("AL-2681 part C-3: the contribution detail read selects the gift's recorded livemode", () => {
    const source = readFileSync(
      new URL(
        "../../../../../packages/api/src/admin/contribution-operations/operations.ts",
        import.meta.url,
      ),
      "utf8",
    );
    const detailRead = source.slice(
      source.indexOf("async function loadContributionOperationDetail"),
    );
    const select = /\.select\(\s*"([^"]+)"/.exec(detailRead)?.[1] ?? "";

    expect(select.split(/,\s*/)).toContain("livemode");
  });

  describe("stripeModeOfKey", () => {
    it("reads test mode from test secret and restricted keys", () => {
      expect(stripeModeOfKey("sk_test_abc")).toBe("test");
      expect(stripeModeOfKey("rk_test_abc")).toBe("test");
    });

    it("reads live mode from live secret and restricted keys", () => {
      expect(stripeModeOfKey("sk_live_abc")).toBe("live");
      expect(stripeModeOfKey("rk_live_abc")).toBe("live");
    });

    it("AL-2681 part C-3: a missing or unrecognised key has no mode, never live by default", () => {
      expect(stripeModeOfKey("")).toBeNull();
      expect(stripeModeOfKey(null)).toBeNull();
      expect(stripeModeOfKey(undefined)).toBeNull();
      expect(stripeModeOfKey("whsec_abc")).toBeNull();
    });
  });

  describe("stripeDashboardUrls", () => {
    it("builds live-mode dashboard urls", () => {
      expect(
        stripeDashboardUrls({
          paymentIntentId: "pi_1",
          chargeId: "ch_1",
          mode: "live",
        }),
      ).toEqual({
        paymentIntent: "https://dashboard.stripe.com/payments/pi_1",
        charge: "https://dashboard.stripe.com/charges/ch_1",
      });
    });

    it("inserts /test after the host for test mode", () => {
      expect(
        stripeDashboardUrls({
          paymentIntentId: "pi_1",
          chargeId: "ch_1",
          mode: "test",
        }),
      ).toEqual({
        paymentIntent: "https://dashboard.stripe.com/test/payments/pi_1",
        charge: "https://dashboard.stripe.com/test/charges/ch_1",
      });
    });

    it("AL-2681 part C-3: with no mode there is no link", () => {
      expect(
        stripeDashboardUrls({
          paymentIntentId: "pi_1",
          chargeId: "ch_1",
          mode: null,
        }),
      ).toEqual({ paymentIntent: null, charge: null });
    });

    it("returns null links for missing provider ids", () => {
      expect(
        stripeDashboardUrls({
          paymentIntentId: null,
          chargeId: null,
          mode: "test",
        }),
      ).toEqual({ paymentIntent: null, charge: null });
    });
  });

  describe("resolveViewerProviderDashboardMode", () => {
    it("never reads the tenant row for viewers without the provider capability", async () => {
      const stub = createTenantReadStub({ stripeSecretKey: "sk_test_tenant" });

      await expect(
        resolve(stub.client, [
          "contributions.view_detail",
          "contributions.request_corrections",
        ]),
      ).resolves.toBeNull();
      expect(stub.tenantReads).toBe(0);
    });

    it("reads test mode from a stored sk_test_ key for provider-capable viewers", async () => {
      const stub = createTenantReadStub({ stripeSecretKey: "sk_test_tenant" });

      await expect(resolve(stub.client, [PROVIDER_CAPABILITY])).resolves.toBe(
        "test",
      );
      expect(stub.tenantReads).toBe(1);
    });

    it("reads live mode from a stored live key", async () => {
      const stub = createTenantReadStub({ stripeSecretKey: "sk_live_tenant" });

      await expect(resolve(stub.client, [PROVIDER_CAPABILITY])).resolves.toBe(
        "live",
      );
    });

    it("AL-2681 part C-3: a tenant with no stored key has no mode, though the platform key is set", async () => {
      const stub = createTenantReadStub({ stripeSecretKey: null });

      await expect(
        resolve(stub.client, [PROVIDER_CAPABILITY]),
      ).resolves.toBeNull();
    });

    it("AL-2681 part C-3: a missing tenant row has no mode", async () => {
      const stub = createTenantReadStub({ tenantRow: null });

      await expect(
        resolve(stub.client, [PROVIDER_CAPABILITY]),
      ).resolves.toBeNull();
    });

    it("AL-2681 #2857 item 77: wraps tenant read failures in a 500 ApiHttpError without carrying the lookup message", async () => {
      const stub = createTenantReadStub({
        error: { message: "tenants unavailable" },
      });

      const caught = await resolve(stub.client, [PROVIDER_CAPABILITY]).catch(
        (error: unknown) => error,
      );
      expect(caught).toMatchObject({
        name: "ApiHttpError",
        status: 500,
      });
      expect(caught instanceof Error ? caught.message : "").not.toContain(
        "tenants unavailable",
      );
    });
  });
});
