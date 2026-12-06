import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spy = vi.hoisted(() => ({
  getUser: vi.fn(async () => ({ data: { user: null } })),
  resolveHost: vi.fn(),
}));

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "https://example.supabase.co",
    key: "anon-key",
    keyType: "anon",
  }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: spy.getUser },
    rpc: async () => ({ data: [], error: null }),
  }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: spy.resolveHost,
  }),
}));

const proxies = {
  admin: (await import("../../../apps/admin/proxy")).proxy,
  donor: (await import("../../../apps/donor/proxy")).proxy,
  missionary: (await import("../../../apps/missionary/proxy")).proxy,
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Service-Worker header refusal in all three app proxies (AL-2671 N6 part 3d)", () => {
  it.each(["admin", "donor", "missionary"] as const)(
    "%s proxy refuses Service-Worker: script with 403, empty body, no-store, and nosniff before auth or routing",
    async (app) => {
      for (const routing of ["0", "1"] as const) {
        vi.stubEnv("CORE_SERVE_UNDER_PATHS", routing);
        const request = new NextRequest("https://app.asymmetric.al/login", {
          headers: { "Service-Worker": "script" },
        });
        const response = await proxies[app](request);
        expect(response.status).toBe(403);
        expect(await response.text()).toBe("");
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(spy.getUser).not.toHaveBeenCalled();
        expect(spy.resolveHost).not.toHaveBeenCalled();
      }
    },
  );
});
