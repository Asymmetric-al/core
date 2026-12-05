import { readFileSync } from "node:fs";

import { clientEnv, env, serverEnv } from "@asym/env";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveTenantStripe } from "../../src/stripe/tenant-client";
import { strictTableClient } from "../fixtures/strict-table-client";

type TenantKeys = {
  stripe_secret_key?: string | null;
  stripe_publishable_key?: string | null;
};

const OTHER_TENANT = {
  id: "tenant-2",
  stripe_secret_key: "sk_test_tenant_2",
  stripe_publishable_key: "pk_test_tenant_2",
};

function tenantsTable(ownKeys: TenantKeys | null) {
  return strictTableClient({
    tenants: ownKeys
      ? [OTHER_TENANT, { id: "tenant-1", ...ownKeys }]
      : [OTHER_TENANT],
  });
}

async function resolveForTenant1(client: ReturnType<typeof strictTableClient>) {
  const result = await resolveTenantStripe({
    supabaseAdmin: client as never,
    tenantId: "tenant-1",
  });
  if (!result.ok) return result;
  const { stripe, ...keys } = result;
  return { ...keys, stripeClient: stripe !== undefined };
}

const PLATFORM_KEYS = {
  STRIPE_SECRET_KEY: "sk_test_platform",
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_platform",
};
const envRecords = [serverEnv, env, clientEnv] as unknown as Array<
  Record<string, unknown>
>;
let restore: Array<() => void> = [];

beforeEach(() => {
  restore = [];
  for (const record of envRecords) {
    for (const [name, value] of Object.entries(PLATFORM_KEYS)) {
      const previous = record[name];
      record[name] = value;
      restore.push(() => {
        record[name] = previous;
      });
    }
  }
  for (const [name, value] of Object.entries(PLATFORM_KEYS))
    vi.stubEnv(name, value);
  const bun = (globalThis as { Bun?: { env?: Record<string, string> } }).Bun;
  vi.stubGlobal("Bun", {
    ...bun,
    env: { ...bun?.env, ...PLATFORM_KEYS },
  });
});

afterEach(() => {
  for (const undo of restore.reverse()) undo();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("AL-2681 part C-3 fix round R2: every place the process can read a Stripe key holds one during these tests", () => {
  expect(process.env.STRIPE_SECRET_KEY).toBe("sk_test_platform");
  expect(
    (globalThis as { Bun?: { env?: Record<string, string> } }).Bun?.env
      ?.STRIPE_SECRET_KEY,
  ).toBe("sk_test_platform");
  for (const record of envRecords) {
    expect(record.STRIPE_SECRET_KEY).toBe("sk_test_platform");
    expect(record.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY).toBe("pk_test_platform");
  }
});

describe("resolveTenantStripe", () => {
  it("uses the tenant's own keys and returns a ready Stripe client", async () => {
    const tenants = tenantsTable({
      stripe_secret_key: "sk_test_tenant",
      stripe_publishable_key: "pk_test_tenant",
    });

    const result = await resolveForTenant1(tenants);

    expect(
      result,
      "tenant-1 must get its own Stripe keys, never tenant-2's",
    ).toEqual({
      ok: true,
      secretKey: "sk_test_tenant",
      publishableKey: "pk_test_tenant",
      stripeClient: true,
    });
    const tenant2 = { supabaseAdmin: tenants as never, tenantId: "tenant-2" };
    expect(
      await resolveTenantStripe(tenant2),
      "tenant-2 must get its own Stripe keys, never tenant-1's",
    ).toMatchObject({ ok: true, secretKey: "sk_test_tenant_2" });
  });

  it("AL-2681 part C-3: a tenant with no stored key is stripe_unconfigured, though the platform's STRIPE_SECRET_KEY is set", async () => {
    const result = await resolveForTenant1(tenantsTable({}));

    expect(
      result,
      "tenant-1 stores no key, so it is unconfigured; tenant-2's key must not stand in",
    ).toEqual({ ok: false, reason: "stripe_unconfigured" });
  });

  it("AL-2681 part C-3: empty or whitespace tenant keys are unset, and the platform key does not stand in for them", async () => {
    const tenants = tenantsTable({
      stripe_secret_key: "   ",
      stripe_publishable_key: "",
    });

    const result = await resolveForTenant1(tenants);

    expect(
      result,
      "tenant-1's blank keys are unset; tenant-2's key must not stand in",
    ).toEqual({ ok: false, reason: "stripe_unconfigured" });
  });

  it("AL-2681 part C-3: a tenant secret key with no publishable key gets none, never the platform's", async () => {
    const tenants = tenantsTable({ stripe_secret_key: "sk_test_tenant" });

    const result = await resolveForTenant1(tenants);

    expect(
      result,
      "tenant-1 gets its own secret key and no publishable key, never tenant-2's",
    ).toEqual({
      ok: true,
      secretKey: "sk_test_tenant",
      publishableKey: null,
      stripeClient: true,
    });
  });

  it("AL-2681 part C-3: the module reads no environment key at all", () => {
    const source = readFileSync(
      new URL("../../src/stripe/tenant-client.ts", import.meta.url),
      "utf8",
    );

    expect(source).not.toMatch(/serverEnv|process\.env|STRIPE_SECRET_KEY/);
    expect(source).not.toMatch(/envKeys/);
  });

  it("reports tenant_not_found for a missing tenant row", async () => {
    const result = await resolveForTenant1(tenantsTable(null));

    expect(
      result,
      "tenant-1 has no row, so it is not found; tenant-2's row must not answer for it",
    ).toEqual({ ok: false, reason: "tenant_not_found" });
  });

  it("reports lookup_failed with the database message on query errors", async () => {
    const tenants = strictTableClient(
      {},
      { failures: { tenants: { message: "connection reset" } } },
    );

    const result = await resolveForTenant1(tenants);

    expect(result).toEqual({
      ok: false,
      reason: "lookup_failed",
      message: "connection reset",
    });
  });

  it("trims tenant keys before use", async () => {
    const tenants = tenantsTable({ stripe_secret_key: "  sk_test_padded  " });

    const result = await resolveForTenant1(tenants);

    expect(
      result,
      "tenant-1's own padded key is trimmed, never replaced by tenant-2's",
    ).toMatchObject({ ok: true, secretKey: "sk_test_padded" });
  });
});
