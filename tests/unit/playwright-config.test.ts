import { afterEach, describe, expect, it, test, vi } from "vitest";

import { getDefaultProjectTestIgnore } from "../../playwright.config";

// shouldReuseExistingServer behavior is covered at its module interface in
// tests/unit/playwright-shared.test.ts.

describe("getDefaultProjectTestIgnore (D-18, N2 part 2c: the on-mode proof's specs run only through their own configuration; D-18, AL-2680 WP7 4e: so do the public-release job's specs, which need its production build and its database)", () => {
  const defaultProjectIgnores = [
    "**/missionary-account-frame.spec.ts",
    "**/upload-crop.spec.ts",
    "**/donor-giving-history.spec.ts",
    "**/n2-on-*.spec.ts",
    "**/public-release.spec.ts",
    "**/public-site-frames.spec.ts",
    "**/cms-scope.local.spec.ts",
    "**/public-visitors.spec.ts",
  ];

  const donorOnlyProjectIgnores = [
    ...defaultProjectIgnores,
    "**/admin-*.spec.ts",
    "**/auth-demo-admin.spec.ts",
    "**/auth-demo-missionary.spec.ts",
    "**/boneyard-smoke.spec.ts",
    "**/cms-*.spec.ts",
    "**/cms-local-happy-path.spec.ts",
    "**/support-hub.smoke.spec.ts",
  ];

  it("keeps admin-required specs when the admin server is included", () => {
    expect(getDefaultProjectTestIgnore(true)).toEqual(defaultProjectIgnores);
  });

  it("excludes admin-required specs when the admin server is omitted", () => {
    expect(getDefaultProjectTestIgnore(false)).toEqual(donorOnlyProjectIgnores);
  });

  it("excludes admin and non-donor specs when the admin server is disabled", () => {
    expect(
      getDefaultProjectTestIgnore({
        PLAYWRIGHT_INCLUDE_ADMIN: "0",
      }),
    ).toEqual(donorOnlyProjectIgnores);
  });

  it("keeps admin specs eligible when the admin server is enabled", () => {
    expect(
      getDefaultProjectTestIgnore({ PLAYWRIGHT_INCLUDE_ADMIN: "1" }),
    ).toEqual(defaultProjectIgnores);
  });
});

describe("the dev servers Playwright starts", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function surfaces(env: Record<string, string>) {
    vi.stubEnv("PLAYWRIGHT_BASE_URL", "http://127.0.0.1:3005");
    vi.stubEnv("PLAYWRIGHT_ADMIN_BASE_URL", "http://127.0.0.1:3030");
    vi.stubEnv("CMS_LOCAL_STRICT", "");
    vi.stubEnv("PLAYWRIGHT_INCLUDE_DONOR", "");

    for (const [key, value] of Object.entries(env)) {
      vi.stubEnv(key, value);
    }

    vi.resetModules();
    const config = (await import("../../playwright.config")).default;
    const servers = [config.webServer ?? []].flat();

    return servers.map((server) => server.env?.ASYM_E2E_AUTH_SURFACE);
  }

  it("starts the donor and Mission Control by default", async () => {
    await expect(surfaces({ PLAYWRIGHT_INCLUDE_ADMIN: "1" })).resolves.toEqual([
      "donor",
      "admin",
    ]);
  });

  it("leaves the donor out when PLAYWRIGHT_INCLUDE_DONOR is 0", async () => {
    await expect(
      surfaces({
        PLAYWRIGHT_INCLUDE_ADMIN: "1",
        PLAYWRIGHT_INCLUDE_DONOR: "0",
      }),
    ).resolves.toEqual(["admin"]);
  });

  it("starts the donor alone when Mission Control is left out", async () => {
    await expect(surfaces({ PLAYWRIGHT_INCLUDE_ADMIN: "0" })).resolves.toEqual([
      "donor",
    ]);
  });
});

test("isolates the visitor outage and uses only an admin development server alongside the donor", async () => {
  const release = (await import("../../playwright.public-release.config"))
    .default;

  const visitors = (await import("../../playwright.public-visitors.config"))
    .default;

  expect(Array.isArray(release.webServer)).toBe(false);
  expect(visitors.testMatch).toEqual(["**/public-visitors.spec.ts"]);
  const servers = [visitors.webServer ?? []].flat();
  expect(servers).toHaveLength(2);
  expect(servers[0]?.command).toContain("public-auth-outage.mjs");
  expect(servers[0]?.env?.PUBLIC_RELEASE_OUTAGE_FILE).toBeTruthy();
  expect(servers[1]?.command).toContain("apps/admin dev:playwright");
});
