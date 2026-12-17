import { readFileSync } from "node:fs";

import { z } from "zod";

import { afterEach, describe, expect, it, vi } from "vitest";

const BASE = {
  SKIP_ENV_VALIDATION: "",
  NODE_ENV: "test",
  VERCEL_ENV: "",
  VERCEL_TARGET_ENV: "",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
  FRONT_ADMIN_ORIGIN: "",
  FRONT_MISSIONARY_ORIGIN: "",
  OPERATIONS_NAMES: "",
};

async function loadWith(overrides: Record<string, string>) {
  vi.resetModules();

  for (const [key, value] of Object.entries({ ...BASE, ...overrides })) {
    vi.stubEnv(key, value);
  }

  return await import("../../../../packages/env/src/schema");
}

async function refusalLog(value: string): Promise<string> {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(loadWith({ PUBLIC_RELEASES_ENABLED: value })).rejects.toThrow(
    /Invalid environment variables/,
  );
  const text = JSON.stringify(logged.mock.calls);
  logged.mockRestore();

  return text;
}

describe("where validation runs, PUBLIC_RELEASES_ENABLED reads as every other boolean setting does: an empty value is unset, and a value other than true or false fails, naming the variable (PR 3028 review B1)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("unset keeps the verified-name lookup", async () => {
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", undefined);
    const { serverEnv } = await loadWith({});
    expect(process.env.PUBLIC_RELEASES_ENABLED).toBeUndefined();
    expect(serverEnv.PUBLIC_RELEASES_ENABLED).toBe(false);
  });

  it.each([
    ["true", true],
    ["false", false],
  ])("%s loads as %s", async (value, expected) => {
    const { serverEnv } = await loadWith({ PUBLIC_RELEASES_ENABLED: value });
    expect(serverEnv.PUBLIC_RELEASES_ENABLED).toBe(expected);
  });

  it("an empty value reads as unset, so as false, and does not fail", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { serverEnv } = await loadWith({ PUBLIC_RELEASES_ENABLED: "" });
    expect(serverEnv.PUBLIC_RELEASES_ENABLED).toBe(false);
    expect(logged).not.toHaveBeenCalled();
  });

  it.each(["yes", "True", "TRUE", "1", " true", "true "])(
    "%j fails and names the variable",
    async (value) => {
      await expect(refusalLog(value)).resolves.toContain(
        "PUBLIC_RELEASES_ENABLED",
      );
    },
  );

  it("each app's build hashes the variable, so a changed value is never served from the build cache (PR 3028 review, note 14)", () => {
    const buildEnv = (file: string): string[] | undefined =>
      z
        .object({
          tasks: z
            .object({
              build: z
                .object({ env: z.array(z.string()).optional() })
                .optional(),
            })
            .optional(),
        })
        .parse(JSON.parse(readFileSync(file, "utf-8"))).tasks?.build?.env;

    expect(buildEnv("turbo.json")).toContain("PUBLIC_RELEASES_ENABLED");

    for (const app of ["admin", "donor", "missionary"]) {
      const env = buildEnv(`apps/${app}/turbo.json`);

      expect(env === undefined || env[0] === "$TURBO_EXTENDS$", app).toBe(true);
    }
  });
});
