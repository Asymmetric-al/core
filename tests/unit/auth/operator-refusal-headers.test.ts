import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "https://example.supabase.co",
    key: "anon-key",
    keyType: "anon",
  }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    rpc: async () => ({ data: null, error: null }),
  }),
}));

import { admitOperatorArea } from "../../../packages/auth/operator-area";
import { isLoopbackHost } from "../../../packages/database/session-cookie";

beforeEach(() => {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("AL-2671 N6 PR 1 fix round 1, R7", () => {
  it("(c) the operator API's signed-out 401 carries the area's CDN and referrer headers, as its other refusals do", async () => {
    const response = await admitOperatorArea(
      new NextRequest("https://ops.example.test/api/operator/mfa", {
        headers: { host: "ops.example.test" },
      }),
      { OPERATIONS_NAMES: "ops.example.test" },
    );

    expect(response?.status).toBe(401);
    expect(response?.headers.get("cdn-cache-control")).toBe("no-store");
    expect(response?.headers.get("vercel-cdn-cache-control")).toBe("no-store");
    expect(response?.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it.each([
    ".localhost",
    "a..localhost",
    "..localhost",
    "\u00a0localhost",
    "localhost\u00a0",
  ])("(e) %j is not a loopback host", (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });

  it.each([
    "localhost",
    "LOCALHOST:3000",
    "app.localhost",
    " localhost ",
    "127.0.0.1:443",
    "[::1]:3000",
  ])("(e) %j stays a loopback host", (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });
});
