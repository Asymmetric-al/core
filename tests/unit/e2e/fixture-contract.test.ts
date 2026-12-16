import { assert, describe, expect, it, vi } from "vitest";

import {
  CMS_FIXTURE_CONTRACT,
  DEMO_AUTH_CONTRACT,
  requireSetupUnder,
} from "../../e2e/helpers/fixture-contract";

class SkippedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkippedError";
  }
}

function fakeTest() {
  return {
    skip: vi.fn((condition: boolean, description: string) => {
      if (condition) {
        throw new SkippedError(description);
      }
    }),
  };
}

const SESSION_FAILED = "Demo donor session install failed (503)";

const PAYLOAD_DOWN =
  "Payload cannot reach Postgres. Use a Supavisor session pooler URL in PAYLOAD_DATABASE_URI.";

describe("requireSetupUnder: a setup failure fails only where the job promises the fixture", () => {
  it.each(["1", "true"])(
    "with CI=%s the demo auth contract fails the test, naming the reason, the flag and the promised fixture",
    (ci) => {
      const test = fakeTest();

      const requireDemoSetup = requireSetupUnder(DEMO_AUTH_CONTRACT, test, {
        CI: ci,
      });

      expect(() => requireDemoSetup(SESSION_FAILED)).toThrow(
        /^Required E2E setup unavailable: Demo donor session install failed \(503\) This run sets CI, which promises demo auth that answers POST \/api\/auth\/demo-account/,
      );
      expect(test.skip).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["CI unset", {}],
    ["CI empty", { CI: "" }],
  ])(
    "with %s the same failure skips with its reason unchanged",
    (_label, env) => {
      const test = fakeTest();
      const requireDemoSetup = requireSetupUnder(DEMO_AUTH_CONTRACT, test, env);

      expect(() => requireDemoSetup(SESSION_FAILED)).toThrow(SkippedError);
      expect(test.skip).toHaveBeenCalledExactlyOnceWith(true, SESSION_FAILED);
    },
  );

  it("CI alone does not promise the CMS fixtures: a generic CI runner keeps the CMS skip", () => {
    const test = fakeTest();

    const requireCmsSetup = requireSetupUnder(CMS_FIXTURE_CONTRACT, test, {
      CI: "1",
    });

    expect(() => requireCmsSetup(PAYLOAD_DOWN)).toThrow(SkippedError);
    expect(test.skip).toHaveBeenCalledExactlyOnceWith(true, PAYLOAD_DOWN);
  });

  it("the CMS fixture flag fails the test, naming the flag and the Payload fixtures it promises", () => {
    const test = fakeTest();

    const requireCmsSetup = requireSetupUnder(CMS_FIXTURE_CONTRACT, test, {
      ASYM_E2E_REQUIRE_CMS_FIXTURES: "1",
    });

    let failure: unknown;

    try {
      requireCmsSetup(PAYLOAD_DOWN);
    } catch (error) {
      failure = error;
    }

    assert.instanceOf(failure, Error);
    expect(failure).not.toBeInstanceOf(SkippedError);
    const { message } = failure;
    expect(message).toMatch(/^Required E2E setup unavailable: Payload cannot/);
    expect(message).toContain("ASYM_E2E_REQUIRE_CMS_FIXTURES");
    expect(message).toContain("migrated Payload database");
    expect(test.skip).not.toHaveBeenCalled();
  });

  it("reads the flag when the setup fails, not when the gate is made", () => {
    const test = fakeTest();
    const env: Record<string, string | undefined> = {};
    const requireDemoSetup = requireSetupUnder(DEMO_AUTH_CONTRACT, test, env);

    env.CI = "1";

    expect(() => requireDemoSetup(SESSION_FAILED)).toThrow(
      /^Required E2E setup unavailable: /,
    );
    expect(test.skip).not.toHaveBeenCalled();
  });
});
