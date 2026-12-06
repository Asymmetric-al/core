import { afterEach, expect, it, vi } from "vitest";
import { localLogin } from "../../e2e/helpers/cms-local-login";

afterEach(() => vi.unstubAllEnvs());

it.each(["admin", "reviewer"] as const)(
  "rejects missing CMS credentials for %s",
  (role) => {
    vi.stubEnv("DEMO_ADMIN_EMAIL", "staff@example.test");
    vi.stubEnv("DEMO_PASSWORD", undefined);
    expect(() => localLogin(role)).toThrow(
      "Missing local CMS seed credentials",
    );
    vi.stubEnv("DEMO_PASSWORD", "fixture-only");
    vi.stubEnv("DEMO_ADMIN_EMAIL", undefined);
    expect(() => localLogin(role)).toThrow(
      "Missing local CMS seed credentials",
    );
  },
);

it("uses the configured password for both accounts and keeps the reviewer independent", () => {
  vi.stubEnv("DEMO_ADMIN_EMAIL", "staff@example.test");
  vi.stubEnv("DEMO_PASSWORD", "fixture-only");
  expect(localLogin().email).toBe("staff@example.test");
  expect(localLogin("reviewer").email).toBe("member-care@givehope.test");
  expect(localLogin().password === process.env.DEMO_PASSWORD).toBe(true);
  expect(localLogin("reviewer").password === process.env.DEMO_PASSWORD).toBe(
    true,
  );
});
