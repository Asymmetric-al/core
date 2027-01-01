import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const E2E_ROOT = path.join(process.cwd(), "tests", "e2e");

const CLOSES_ITS_OWN_WINDOWS = new Set([
  "auth-crm-duplicates.spec.ts",
  "auth-crm-lists.spec.ts",
  "auth-crm-relationships.spec.ts",
  "auth-donor-account-addresses.spec.ts",
  "auth-donor-email-sign-in.spec.ts",
  "auth-member-care.spec.ts",
  "auth-members-invitations.spec.ts",
  "auth-operator-area.spec.ts",
  "auth-password-recovery.spec.ts",
  "auth-separate-donor-logins.spec.ts",
  "auth-session-cookie.spec.ts",
  "auth-signup-confirmation.spec.ts",
]);

const TAKES_THE_BROWSER = /\{[^{}()]*\bbrowser\b[^{}()]*\}/;

const TAKES_THE_CLOSING_TEST = 'import { test } from "./helpers/window-test"';

describe("windows of the auth browser journeys", () => {
  it("are closed after each test: a spec that takes `browser` imports `test` from helpers/window-test", () => {
    const leaking = readdirSync(E2E_ROOT)
      .filter((name) => /^auth-.*\.spec\.ts$/.test(name))
      .filter((name) => !CLOSES_ITS_OWN_WINDOWS.has(name))
      .filter((name) => {
        const source = readFileSync(path.join(E2E_ROOT, name), "utf-8");

        return (
          TAKES_THE_BROWSER.test(source) &&
          !source.includes(TAKES_THE_CLOSING_TEST)
        );
      });

    expect(leaking).toEqual([]);
  });
});
