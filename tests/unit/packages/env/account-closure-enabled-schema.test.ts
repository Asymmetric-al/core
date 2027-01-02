import { afterEach, describe, expect, it, vi } from "vitest";

async function closureEnabled(setting: string | undefined) {
  vi.stubEnv("SKIP_ENV_VALIDATION", "");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("ACCOUNT_CLOSURE_ENABLED", setting);

  const { serverEnv } = await import("../../../../packages/env/src/schema");

  return serverEnv.ACCOUNT_CLOSURE_ENABLED;
}

describe("account closure must be explicitly enabled", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it.each([undefined, "", "false"])(
    "keeps closure off for %s",
    async (value) => {
      await expect(closureEnabled(value)).resolves.toBe(false);
    },
  );

  it("allows the explicitly enabled server route", async () => {
    await expect(closureEnabled("true")).resolves.toBe(true);
  });

  it("rejects an unrecognized setting", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(closureEnabled("yes")).rejects.toThrow(
      /Invalid environment variables/,
    );
    expect(JSON.stringify(log.mock.calls)).toContain("ACCOUNT_CLOSURE_ENABLED");
  });
});
