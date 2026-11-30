import { readFileSync } from "node:fs";

import { clientEnv, env, serverEnv } from "@asym/env";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveTenantStripe } from "../../src/stripe/tenant-client";

type TenantRow = {
  stripe_secret_key?: string | null;
  stripe_publishable_key?: string | null;
} | null;

function fakeSupabaseAdmin(result: {
  data?: TenantRow;
  error?: { message: string } | null;
}) {
  const maybeSingle = vi.fn().mockResolvedValue({
    data: result.data ?? null,
    error: result.error ?? null,
  });
  const eq = vi.fn().mockReturnValue({ maybeSingle });
  const select = vi.fn().mockReturnValue({ eq });
  const from = vi.fn().mockReturnValue({ select });
  return { client: { from } as never, from, select, eq, maybeSingle };
}

const params = (fake: ReturnType<typeof fakeSupabaseAdmin>) => ({
  supabaseAdmin: fake.client,
  tenantId: "tenant-1",
});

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
    const fake = fakeSupabaseAdmin({
      data: {
        stripe_secret_key: "sk_test_tenant",
        stripe_publishable_key: "pk_test_tenant",
      },
    });

    const result = await resolveTenantStripe(params(fake));

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.secretKey).toBe("sk_test_tenant");
      expect(result.publishableKey).toBe("pk_test_tenant");
      expect(result.stripe).toBeDefined();
    }
    expect(fake.from).toHaveBeenCalledWith("tenants");
    expect(fake.eq).toHaveBeenCalledWith("id", "tenant-1");
  });

  it("AL-2681 part C-3: a tenant with no stored key is stripe_unconfigured, though the platform's STRIPE_SECRET_KEY is set", async () => {
    const fake = fakeSupabaseAdmin({ data: {} });

    const result = await resolveTenantStripe(params(fake));

    expect(result).toEqual({ ok: false, reason: "stripe_unconfigured" });
  });

  it("AL-2681 part C-3: empty or whitespace tenant keys are unset, and the platform key does not stand in for them", async () => {
    const fake = fakeSupabaseAdmin({
      data: { stripe_secret_key: "   ", stripe_publishable_key: "" },
    });

    const result = await resolveTenantStripe(params(fake));

    expect(result).toEqual({ ok: false, reason: "stripe_unconfigured" });
  });

  it("AL-2681 part C-3: a tenant secret key with no publishable key gets none, never the platform's", async () => {
    const fake = fakeSupabaseAdmin({
      data: { stripe_secret_key: "sk_test_tenant" },
    });

    const result = await resolveTenantStripe(params(fake));

    expect(result).toMatchObject({ ok: true, secretKey: "sk_test_tenant" });
    if (result.ok) expect(result.publishableKey).toBeNull();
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
    const fake = fakeSupabaseAdmin({ data: null });

    const result = await resolveTenantStripe(params(fake));

    expect(result).toEqual({ ok: false, reason: "tenant_not_found" });
  });

  it("reports lookup_failed with the database message on query errors", async () => {
    const fake = fakeSupabaseAdmin({ error: { message: "connection reset" } });

    const result = await resolveTenantStripe(params(fake));

    expect(result).toEqual({
      ok: false,
      reason: "lookup_failed",
      message: "connection reset",
    });
  });

  it("trims tenant keys before use", async () => {
    const fake = fakeSupabaseAdmin({
      data: { stripe_secret_key: "  sk_test_padded  " },
    });

    const result = await resolveTenantStripe(params(fake));

    expect(result).toMatchObject({ ok: true, secretKey: "sk_test_padded" });
  });
});
