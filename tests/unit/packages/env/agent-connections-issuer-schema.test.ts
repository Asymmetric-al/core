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

describe("AL-2898: a wrong sign-in address for programs and the build", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ["false", "https://admin.asymmetric.al/"],
    ["true", "https://admin.asymmetric.al/"],
    ["false", "not an address"],
    ["true", "not an address"],
  ])(
    "a protected deployment starts with connections %s and the address %s",
    async (enabled, issuer) => {
      vi.resetModules();

      for (const [key, value] of Object.entries({
        ...PROTECTED,
        AGENT_CONNECTIONS_ENABLED: enabled,
        AGENT_CONNECTIONS_ISSUER: issuer,
      })) {
        vi.stubEnv(key, value);
      }

      const { serverEnv } = await import("../../../../packages/env/src/schema");

      expect(serverEnv.AGENT_CONNECTIONS_ENABLED).toBe(enabled === "true");
    },
  );
});
