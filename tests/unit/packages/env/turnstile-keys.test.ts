import { describe, expect, it } from "vitest";

import {
  isTurnstileTestingKey,
  turnstileTestingKeyProblem,
} from "../../../../packages/env/src/turnstile-keys";

const TESTING_SECRET = "1x0000000000000000000000000000000AA";
const TESTING_SITE = "1x00000000000000000000AA";

describe("AL-2681 WP8c fix round R1: Cloudflare's published Turnstile testing keys never serve a protected deployment", () => {
  it.each([
    "1x0000000000000000000000000000000AA",
    "2x0000000000000000000000000000000AA",
    "3x0000000000000000000000000000000AA",
    "1x00000000000000000000AA",
    "2x00000000000000000000AB",
    "1x00000000000000000000BB",
    "2x00000000000000000000BB",
    "3x00000000000000000000FF",
    " 1x00000000000000000000AA ",
  ])("%s is a published testing key", (key) => {
    expect(isTurnstileTestingKey(key)).toBe(true);
  });

  it.each([
    undefined,
    null,
    "",
    "0x4AAAAAAABkMYinukE8nzY",
    "0x4AAAAAAABkMYinukE8nzYAAAAAAAAAAAAAAAAAAA",
    "1x0000",
    "   ",
    "1x00000000000000000000AA\nlater",
    "1x00000000000000000000aa",
  ])("%s is not", (key) => {
    expect(isTurnstileTestingKey(key)).toBe(false);
  });

  it("production, the hosted development target and staging refuse a testing secret or site key, naming only the variable", () => {
    for (const target of [
      { VERCEL_ENV: "production" },
      { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "core-development" },
      { VERCEL_TARGET_ENV: "staging" },
    ]) {
      const secret = turnstileTestingKeyProblem({
        ...target,
        TURNSTILE_SECRET_KEY: TESTING_SECRET,
      });

      expect(secret).toMatch(/TURNSTILE_SECRET_KEY/);
      expect(secret).not.toContain(TESTING_SECRET);
      expect(
        turnstileTestingKeyProblem({
          ...target,
          NEXT_PUBLIC_TURNSTILE_SITE_KEY: TESTING_SITE,
        }),
      ).toMatch(/NEXT_PUBLIC_TURNSTILE_SITE_KEY/);
      expect(
        turnstileTestingKeyProblem({
          ...target,
          TURNSTILE_SECRET_KEY: "0x4AAAAAAArealsecret",
          NEXT_PUBLIC_TURNSTILE_SITE_KEY: "0x4AAAAAAArealsite",
        }),
      ).toBeNull();
    }
  });

  it("local, CI, an ordinary preview and Vercel's local development target may use the testing keys", () => {
    for (const target of [
      {},
      { CI: "true" },
      { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview" },
      { VERCEL_TARGET_ENV: "development" },
    ]) {
      expect(
        turnstileTestingKeyProblem({
          ...target,
          TURNSTILE_SECRET_KEY: TESTING_SECRET,
          NEXT_PUBLIC_TURNSTILE_SITE_KEY: TESTING_SITE,
        }),
      ).toBeNull();
    }
  });
});
