import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
const originalNodeEnv = process.env.NODE_ENV;
const originalSecret = process.env.E2E_AUTH_SECRET;

describe("e2e auth helpers", () => {
  beforeEach(() => {
    process.env.E2E_AUTH_SECRET = "unit-test-e2e-secret";
  });

  afterEach(() => {
    process.env.E2E_AUTH_BYPASS = originalBypass;
    process.env.NODE_ENV = originalNodeEnv;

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

    const invalidRolePayload = btoa(
      JSON.stringify({ userId: "user", role: "not-a-role" }),
    )
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");

    // Unsigned single-segment token: rejected before role validation.
    await expect(
      parseE2EAuthCookieValue(invalidRolePayload),
    ).resolves.toBeNull();
  });

  it("enables bypass only outside production", () => {
    process.env.E2E_AUTH_BYPASS = "true";
    process.env.NODE_ENV = "development";
    expect(isE2EAuthBypassEnabled()).toBe(true);

    process.env.NODE_ENV = "production";
    expect(isE2EAuthBypassEnabled()).toBe(false);
  });
});
