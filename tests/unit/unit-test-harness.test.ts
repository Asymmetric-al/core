import { execFileSync } from "node:child_process";
import { getCompileCacheDir } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

import adminConfig from "../../apps/admin/tsconfig.json" with { type: "json" };
import vitestConfig from "../../vitest.config.mts";

describe("unit test harness", () => {
  it("keeps the Node compile cache local to the test worker", () => {
    const directory = getCompileCacheDir();

    const expected =
      process.env.NODE_DISABLE_COMPILE_CACHE === "1"
        ? undefined
        : path.resolve(
            import.meta.dirname,
            "../../node_modules/.cache/vitest-compile",
          );

    expect(directory && path.dirname(directory)).toBe(expected);
    expect(process.env.NODE_COMPILE_CACHE).toBeUndefined();

    const child = execFileSync(
      process.execPath,
      ["-p", 'require("node:module").getCompileCacheDir()'],
      { encoding: "utf-8" },
    );

    expect(child.trim()).toBe("undefined");
  });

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
});
