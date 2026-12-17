import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createE2EAuthCookieValue,
  isE2EAuthBypassEnabled,
  parseE2EAuthCookieValue,
} from "../../../packages/auth/e2e-auth";
import {
  DEMO_PROFILE_ID,
  DEMO_TENANT_ID,
} from "../../../packages/auth/constants";

const originalBypass = process.env.E2E_AUTH_BYPASS;
const originalSecret = process.env.E2E_AUTH_SECRET;

describe("e2e auth helpers", () => {
  beforeEach(() => {
    process.env.E2E_AUTH_SECRET = "unit-test-e2e-secret";
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    process.env.E2E_AUTH_BYPASS = originalBypass;

    if (originalSecret === undefined) {
      delete process.env.E2E_AUTH_SECRET;
    } else {
      process.env.E2E_AUTH_SECRET = originalSecret;
    }
  });

  it("serializes and parses a valid auth session", async () => {
    const encoded = await createE2EAuthCookieValue({
      userId: "e2e-donor-user",
      role: "donor",
      tenantId: DEMO_TENANT_ID,
      profileId: DEMO_PROFILE_ID,
    });

    await expect(parseE2EAuthCookieValue(encoded)).resolves.toEqual({
      userId: "e2e-donor-user",
      role: "donor",
      tenantId: DEMO_TENANT_ID,
      profileId: DEMO_PROFILE_ID,
    });
  });

  it("returns null for malformed and unsigned payloads", async () => {
    await expect(parseE2EAuthCookieValue("bad-value")).resolves.toBeNull();

    const invalidRolePayload = Buffer.from(
      JSON.stringify({ userId: "e2e-donor-user", role: "not-a-role" }),
    ).toString("base64url");

    // Unsigned single-segment token: rejected before role validation.
    await expect(
      parseE2EAuthCookieValue(invalidRolePayload),
    ).resolves.toBeNull();
  });

  it("enables bypass only outside production", () => {
    process.env.E2E_AUTH_BYPASS = "true";
    vi.stubEnv("NODE_ENV", "development");
    expect(isE2EAuthBypassEnabled()).toBe(true);

    vi.stubEnv("NODE_ENV", "production");
    expect(isE2EAuthBypassEnabled()).toBe(false);
  });
});
