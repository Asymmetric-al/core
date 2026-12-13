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
  RESEND_ENCRYPTION_KEY: "c".repeat(32),
  RESEND_ENCRYPTION_KEY_PREVIOUS: "",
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

describe("issue 2760: the optional previous tenant email encryption key", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("a protected deployment loads without it", async () => {
    const { serverEnv } = await loadWith({});
    expect(serverEnv.RESEND_ENCRYPTION_KEY_PREVIOUS).toBeUndefined();
  });

  it("a protected deployment loads with a previous key of at least 32 characters", async () => {
    const { serverEnv } = await loadWith({
      RESEND_ENCRYPTION_KEY_PREVIOUS: "p".repeat(32),
    });

    expect(serverEnv.RESEND_ENCRYPTION_KEY_PREVIOUS).toHaveLength(32);
  });

  it("a short previous key stops the module at start-up, naming the variable", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      loadWith({ RESEND_ENCRYPTION_KEY_PREVIOUS: "p".repeat(31) }),
    ).rejects.toThrow(/Invalid environment variables/);
    expect(JSON.stringify(logged.mock.calls)).toContain(
      "RESEND_ENCRYPTION_KEY_PREVIOUS must be at least 32 characters",
    );
    logged.mockRestore();
  });
});
