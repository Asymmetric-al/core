import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAuthMiddleware } from "../../../packages/auth/middleware";

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    rpc: async () => ({ data: { state: "active" }, error: null }),
    auth: {
      getUser: async () => ({ data: { user: { id: "user" } } }),
      signOut: async () => ({ error: null }),
    },
  }),
}));
vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "http://local-db.example",
    key: "fixture",
  }),
}));
const bearer = vi.hoisted(() => vi.fn());
vi.mock("../../../packages/auth/staff-bearer-session", () => ({
  readBearerStaffSession: bearer,
}));

const tenant = "00000000-0000-0000-0000-000000000001";
const gate = createAuthMiddleware({
  roleClass: "staff",
  tenantAddress: true,
  protectedRoutePrefixes: ["/"],
  webStudio: { readCookie: async () => ({ kind: "absent" }) },
});
const token =
  "fixture." +
  Buffer.from(JSON.stringify({ role: "authenticated" })).toString("base64url") +
  ".signature";

beforeEach(() => bearer.mockReset());
afterEach(() => vi.unstubAllEnvs());

describe.each([false, true])(
  "staff session limits on the admin and assistant APIs (AL-2671 N5 part 2 PR 1b, test 10), paths=%s",
  (on) => {
    function request(path: string, headers: Record<string, string> = {}) {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", on ? "1" : undefined);
      const host = on ? "give-hope-demo.localhost" : "admin.localhost";
      return gate(
        new NextRequest("http://" + host + path, {
          headers: { host, ...headers },
        }),
        on ? { nameTenantId: tenant, nameGeneration: 1 } : {},
      );
    }

    it.each(["/api/admin/domains", "/api/admin/eve/notifications"])(
      "an expired staff session of a person who is also a donor gets 401 no-store on %s, even with two spaces before the bearer token",
      async (path) => {
        bearer.mockResolvedValue({ state: "expired" });
        const res = await request(path, {
          authorization: "Bearer  " + token,
        });
        expect(res.status).toBe(401);
        expect(res.headers.get("cache-control")).toContain("no-store");
        expect(bearer).toHaveBeenCalledWith(token, null, true);
      },
    );

    it.each([
      ["a poll", { "x-asym-background": "1" }],
      ["a router prefetch", { "next-router-prefetch": "1" }],
      ["a segment prefetch", { "next-router-segment-prefetch": "/x" }],
      ["a browser prefetch", { "sec-purpose": "prefetch" }],
    ] as const)(
      "%s reads the staff session without renewing its idle time, while an ordinary request renews it",
      async (_label, headers) => {
        bearer.mockResolvedValue({ state: "expired" });
        const polled = await request("/api/admin/domains", {
          authorization: "Bearer " + token,
          ...headers,
        });
        expect(polled.status).toBe(401);
        expect(bearer).toHaveBeenLastCalledWith(token, null, false);
        await request("/api/admin/domains", {
          authorization: "Bearer " + token,
        });
        expect(bearer).toHaveBeenLastCalledWith(token, null, true);
      },
    );
  },
);
