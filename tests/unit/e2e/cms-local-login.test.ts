import { afterEach, expect, test, vi } from "vitest";
import { localLogin } from "../../e2e/helpers/cms-local-login";

afterEach(() => vi.unstubAllEnvs());

test.each(["admin", "reviewer"] as const)(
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

test("gives the administrator the configured password and the seeded reviewer the password supabase/seed.sql sets, whatever the administrator's is", () => {
  vi.stubEnv("DEMO_ADMIN_EMAIL", "staff@example.test");
  vi.stubEnv("DEMO_PASSWORD", "fixture-only");
  expect(localLogin().email).toBe("staff@example.test");
  expect(localLogin().password).toBe(process.env.DEMO_PASSWORD);
  expect(localLogin("reviewer")).toEqual({
    email: "member-care@givehope.test",
    password: "demo-password",
  });
});
