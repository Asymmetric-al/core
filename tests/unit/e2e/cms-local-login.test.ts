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

it("gives the administrator the configured password and the seeded reviewer the password supabase/seed.sql sets, whatever the administrator's is", () => {
  vi.stubEnv("DEMO_ADMIN_EMAIL", "staff@example.test");
  vi.stubEnv("DEMO_PASSWORD", "fixture-only");
  expect(localLogin().email).toBe("staff@example.test");
  expect(localLogin().password === process.env.DEMO_PASSWORD).toBe(true);
  expect(localLogin("reviewer")).toEqual({
    email: "member-care@givehope.test",
    password: "demo-password",
  });
});
