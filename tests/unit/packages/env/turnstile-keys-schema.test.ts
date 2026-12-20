import { afterEach, describe, expect, it, vi } from "vitest";

const PROTECTED = {
  SKIP_ENV_VALIDATION: "",
  NODE_ENV: "production",
  VERCEL_ENV: "production",
  VERCEL_TARGET_ENV: "production",
  NEXT_PUBLIC_VERCEL_ENV: "production",
  NEXT_PUBLIC_VERCEL_TARGET_ENV: "production",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  STRIPE_SECRET_KEY: "sk_test_schema",
  STRIPE_WEBHOOK_SECRET: "whsec_schema",
  INNGEST_EVENT_KEY: "event-key",
  INNGEST_SIGNING_KEY: "signkey-test-schema",
  SENTRY_DSN: "https://key@example.ingest.sentry.io/1",
  NEXT_PUBLIC_SENTRY_DSN: "https://key@example.ingest.sentry.io/1",
  RESEND_API_KEY: "re_schema",
  RESEND_WEBHOOK_SECRET: "whsec_resend_schema",
  RESEND_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef",
  E2E_AUTH_BYPASS: "",
  FRONT_ADMIN_ORIGIN: "",
  FRONT_MISSIONARY_ORIGIN: "",
  OPERATIONS_NAMES: "",
};

async function loadWith(overrides: Record<string, string>) {
  vi.resetModules();

  for (const [key, value] of Object.entries({ ...PROTECTED, ...overrides })) {
    vi.stubEnv(key, value);
  }

  return await import("../../../../packages/env/src/schema");
}

describe("AL-2681 WP8c addendum A3: a protected deployment with a published Turnstile testing key does not start", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("real keys: the same protected environment loads", async () => {
    await expect(
      loadWith({
        TURNSTILE_SECRET_KEY: "0x4AAAAAAArealsecret",
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: "0x4AAAAAAArealsite",
      }),
    ).resolves.toBeDefined();
  });

  it.each([
    ["TURNSTILE_SECRET_KEY", "1x0000000000000000000000000000000AA"],
    ["NEXT_PUBLIC_TURNSTILE_SITE_KEY", "1x00000000000000000000AA"],
  ])(
    "a testing %s stops the module at start-up, naming the variable",
    async (name, value) => {
      await expect(loadWith({ [name]: value })).rejects.toThrow(
        new RegExp(`${name} must not be a published Turnstile testing key`),
      );
    },
  );
});
