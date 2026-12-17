import { afterEach, describe, expect, it, vi } from "vitest";

const PROTECTED_NON_PROD = {
  NODE_ENV: "development",
  VERCEL_ENV: "preview",
  VERCEL_TARGET_ENV: "core-development",
  NEXT_PUBLIC_VERCEL_ENV: "preview",
  NEXT_PUBLIC_VERCEL_TARGET_ENV: "core-development",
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
  TURNSTILE_SECRET_KEY: "",
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: "",
  FRONT_ADMIN_ORIGIN: "",
  FRONT_MISSIONARY_ORIGIN: "",
  OPERATIONS_NAMES: "",
};

async function loadSchemaWith(overrides: Record<string, string | undefined>) {
  vi.resetModules();
  const merged = { ...PROTECTED_NON_PROD, ...overrides };

  for (const [key, value] of Object.entries(merged)) {
    if (value === undefined) {
      vi.stubEnv(key, "");
      Reflect.deleteProperty(process.env, key);
    } else {
      vi.stubEnv(key, value);
    }
  }

  return await import("../../../../packages/env/src/schema");
}

describe("protected-deployment E2E_AUTH_BYPASS and SKIP_ENV_VALIDATION schema guards", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["false", "false"],
    ["0", "0"],
    ["true", "true"],
    ["1", "1"],
  ])(
    "unconditionally rejects E2E_AUTH_BYPASS=true in a protected non-production deployment when SKIP_ENV_VALIDATION is %s",
    async (_label, skipValue) => {
      await expect(
        loadSchemaWith({
          E2E_AUTH_BYPASS: "true",
          SKIP_ENV_VALIDATION: skipValue,
        }),
      ).rejects.toThrow(
        /E2E_AUTH_BYPASS must not be enabled in protected deployments/,
      );
    },
  );

  it("enforces missing Supabase public key validation when SKIP_ENV_VALIDATION is explicitly false", async () => {
    await expect(
      loadSchemaWith({
        VERCEL_ENV: "",
        VERCEL_TARGET_ENV: "",
        NEXT_PUBLIC_VERCEL_ENV: "",
        NEXT_PUBLIC_VERCEL_TARGET_ENV: "",
        E2E_AUTH_BYPASS: "",
        SKIP_ENV_VALIDATION: "false",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "",
      }),
    ).rejects.toThrow(/Missing Supabase public key/);
  });

  it("still allows E2E_AUTH_BYPASS=true in local non-protected environments", async () => {
    await expect(
      loadSchemaWith({
        NODE_ENV: "development",
        VERCEL_ENV: "",
        VERCEL_TARGET_ENV: "",
        NEXT_PUBLIC_VERCEL_ENV: "",
        NEXT_PUBLIC_VERCEL_TARGET_ENV: "",
        E2E_AUTH_BYPASS: "true",
        SKIP_ENV_VALIDATION: "true",
      }),
    ).resolves.toBeDefined();
  });
});
