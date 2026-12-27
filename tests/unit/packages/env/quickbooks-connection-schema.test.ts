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

const NAMES = [
  "QUICKBOOKS_CONNECT_ENABLED",
  "QUICKBOOKS_ENVIRONMENT",
  "QUICKBOOKS_CLIENT_ID",
  "QUICKBOOKS_CLIENT_SECRET",
  "XERO_CONNECT_ENABLED",
  "XERO_ENVIRONMENT",
  "XERO_CLIENT_ID",
  "XERO_CLIENT_SECRET",
  "ACCOUNTING_CREDENTIAL_KEY",
  "ACCOUNTING_CREDENTIAL_KEY_PREVIOUS",
] as const;

describe("AL-1047, AL-1048: the settings for connecting QuickBooks Online and Xero", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("a protected deployment starts without any of them", async () => {
    const { serverEnv } = await loadWith(
      Object.fromEntries(NAMES.map((name) => [name, ""])),
    );

    expect(NAMES.filter((name) => Boolean(serverEnv[name]))).toEqual([]);
  });

  it.each(["ACCOUNTING_CREDENTIAL_KEY", "ACCOUNTING_CREDENTIAL_KEY_PREVIOUS"])(
    "a short %s stops the module at start-up, naming the variable and not its value",
    async (name) => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(loadWith({ [name]: "s".repeat(31) })).rejects.toThrow(
        /Invalid environment variables/u,
      );

      const said = JSON.stringify(logged.mock.calls);
      expect(said).toContain(`${name} must be at least 32 characters`);
      expect(said).not.toContain("s".repeat(31));
      logged.mockRestore();
    },
  );
});
