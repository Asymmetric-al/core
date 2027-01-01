import { afterEach, describe, expect, it, vi } from "vitest";

import { isDonorAccountZoneSet } from "../../../../packages/auth/donor-account-zone";

const BASE = {
  SKIP_ENV_VALIDATION: "",
  NODE_ENV: "test",
  VERCEL_ENV: "",
  VERCEL_TARGET_ENV: "",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
  FRONT_ADMIN_ORIGIN: "",
  FRONT_MISSIONARY_ORIGIN: "",
  OPERATIONS_NAMES: "",
};

async function accepted(value: string) {
  vi.resetModules();

  for (const [key, text] of Object.entries({
    ...BASE,
    DONOR_ACCOUNT_ZONE: value,
  })) {
    vi.stubEnv(key, text);
  }

  try {
    const { env } = await import("../../../../packages/env/index");

    return env.DONOR_ACCOUNT_ZONE === value;
  } catch {
    return false;
  }
}

describe("DONOR_ACCOUNT_ZONE", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ["donor.asymmetric.al", true],
    ["donor.asymmetrical.org", true],
    ["account.localhost", true],
    ["account.localhost:3000", true],
    ["donor.asymmetric.al:443", false],
    ["asymmetric.al", false],
    ["asymmetrical.org", false],
    ["localhost:3000", false],
    ["notasymmetric.al", false],
    ["donor.example.org", false],
    ["donor..asymmetric.al", false],
  ])(
    "the settings and the donor pages agree on %s: %s",
    async (value, valid) => {
      await expect(accepted(value)).resolves.toBe(valid);
      expect(isDonorAccountZoneSet({ DONOR_ACCOUNT_ZONE: value })).toBe(valid);
    },
  );
});
