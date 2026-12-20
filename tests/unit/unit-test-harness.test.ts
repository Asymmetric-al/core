import path from "node:path";
import { describe, expect, it } from "vitest";

import adminConfig from "../../apps/admin/tsconfig.json" with { type: "json" };
import vitestConfig from "../../vitest.config.mts";

describe("unit test harness", () => {
  it("applies SKIP_ENV_VALIDATION from vitest env defaults", () => {
    expect(process.env.SKIP_ENV_VALIDATION).toBe("1");
  });

  it("uses placeholder Supabase URLs from vitest env (not .env.local)", () => {
    expect(process.env.NEXT_PUBLIC_SUPABASE_URL).toBe("http://127.0.0.1:54321");
    expect(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY).toBe("test-anon-key");
  });

  it("clears SUPABASE_SERVICE_ROLE_KEY in unit-env setup", () => {
    expect(process.env.SUPABASE_SERVICE_ROLE_KEY).toBeUndefined();
  });

  it("clears STRIPE_SECRET_KEY in unit-env setup", () => {
    expect(process.env.STRIPE_SECRET_KEY).toBeUndefined();
  });

  it("sets PAYLOAD_SECRET via unit-env setup", () => {
    expect(process.env.PAYLOAD_SECRET).toBe("unit-test-payload-secret");
  });

  it("resolves @payload-config to the Admin TypeScript target", () => {
    const targets = adminConfig.compilerOptions.paths["@payload-config"];
    expect(targets).toHaveLength(1);
    expect(vitestConfig.resolve?.alias).toMatchObject({
      "@payload-config": path.resolve(
        import.meta.dirname,
        "../../apps/admin",
        ...targets,
      ),
    });
  });

  it("enables clearMocks in vitest config", () => {
    const testConfig = vitestConfig.test;

    const clearMocks = testConfig?.clearMocks;

    expect(clearMocks).toBe(true);
  });

  it("runs the operator Console's app-local unit tests, not its Playwright specs", () => {
    const testConfig = vitestConfig.test;

    const include = testConfig?.include;

    expect(include).toContain("apps/factory-console/tests/**/*.test.ts");
    expect(
      include?.some((pattern) => /factory-console.*\.spec\./.test(pattern)),
    ).toBe(false);
  });
});
