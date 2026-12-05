import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuthMiddleware } from "../../../packages/auth/middleware";

const session = vi.hoisted(() => ({ rpc: vi.fn(), signOut: vi.fn() }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    rpc: session.rpc,
    auth: {
      getUser: async () => ({ data: { user: { id: "user" } } }),
      signOut: session.signOut,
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

beforeEach(() => {
  session.rpc
    .mockReset()
    .mockResolvedValue({ data: { state: "expired" }, error: null });
  session.signOut.mockReset().mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe.each([false, true])(
  "staff expiry behind the admitted proxy, paths=%s",
  (on) => {
    it.each([
      ["/account", 307],
      ["/api/admin/domains", 401],
      ["/web-studio/api/pages", 401],
      ["/web-studio", 401],
      ["/eve/v1/session", 401],
    ] as const)("ends the shared session on %s", async (path, status) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", on ? "1" : undefined);
      const host = on ? "give-hope-demo.localhost" : "admin.localhost";
      const req = new NextRequest("http://" + host + path, {
        headers: {
          host,
          cookie: "sb-local-db-auth-token.0=fixture; asym-session=fixture",
        },
      });
      const response = await gate(
        req,
        on ? { nameTenantId: tenant, nameGeneration: 1 } : {},
      );
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.cookies.get("sb-local-db-auth-token.0")?.maxAge).toBe(0);
      expect(response.cookies.get("asym-session")?.maxAge).toBe(0);
      expect(session.signOut).toHaveBeenCalledWith({ scope: "local" });
      if (status === 307)
        expect(new URL(response.headers.get("location")!).pathname).toMatch(
          /\/login$/,
        );
    });
  },
);

it.each([" ", "  "])(
  "checks the same staff bearer as the API handler for scheme separator %j",
  async (space) => {
    bearer.mockResolvedValue({ state: "expired" });
    const body = Buffer.from(
      JSON.stringify({ role: "authenticated" }),
    ).toString("base64url");
    const res = await gate(
      new NextRequest("http://admin.localhost/api/admin/reports", {
        headers: {
          host: "admin.localhost",
          authorization: "Bearer" + space + "fixture." + body + ".signature",
        },
      }),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toContain("no-store");
  },
);

describe.each([false, true])(
  "a valid bearer is the credential the request selected, paths=%s",
  (on) => {
    it.each(["/api/admin/reports", "/web-studio/api/pages"])(
      "a stale staff cookie beside it on %s neither refuses the request nor is ended",
      async (path) => {
        vi.stubEnv("CORE_SERVE_UNDER_PATHS", on ? "1" : undefined);
        bearer.mockResolvedValue({
          state: "active",
          userId: "user",
          sessionId: "bearer-session",
          proof: null,
        });
        const host = on ? "give-hope-demo.localhost" : "admin.localhost";
        const claims = Buffer.from(
          JSON.stringify({ role: "authenticated" }),
        ).toString("base64url");
        const response = await gate(
          new NextRequest("http://" + host + path, {
            headers: {
              host,
              authorization: "Bearer fixture." + claims + ".signature",
              cookie: "sb-local-db-auth-token.0=fixture; asym-session=fixture",
            },
          }),
          on ? { nameTenantId: tenant, nameGeneration: 1 } : {},
        );
        expect(response.status).toBe(200);
        expect(session.signOut).not.toHaveBeenCalled();
        expect(session.rpc).not.toHaveBeenCalledWith(
          "check_staff_session",
          expect.anything(),
        );
        expect(
          response.cookies.get("sb-local-db-auth-token.0"),
        ).toBeUndefined();
        expect(response.cookies.get("asym-session")).toBeUndefined();
      },
    );

    it("a stale staff cookie beside it on an Eve path, whose handler also reads the bearer first, neither refuses the request nor is ended", async () => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", on ? "1" : undefined);
      bearer.mockResolvedValue({
        state: "active",
        userId: "user",
        sessionId: "bearer-session",
        proof: null,
      });
      const host = on ? "give-hope-demo.localhost" : "admin.localhost";
      const claims = Buffer.from(
        JSON.stringify({ role: "authenticated" }),
      ).toString("base64url");
      const response = await gate(
        new NextRequest("http://" + host + "/eve/v1/session", {
          method: "POST",
          headers: {
            host,
            origin: "http://" + host,
            "content-type": "application/json",
            authorization: "Bearer fixture." + claims + ".signature",
            cookie: "sb-local-db-auth-token.0=fixture; asym-session=fixture",
          },
        }),
        on ? { nameTenantId: tenant, nameGeneration: 1 } : {},
      );
      expect(bearer).toHaveBeenCalled();
      expect(response.status).not.toBe(401);
      expect(session.signOut).not.toHaveBeenCalled();
      expect(session.rpc).not.toHaveBeenCalledWith(
        "check_staff_session",
        expect.anything(),
      );
      expect(response.cookies.get("sb-local-db-auth-token.0")).toBeUndefined();
      expect(response.cookies.get("asym-session")).toBeUndefined();
    });
  },
);

it("the admitted front keeps an expiry redirect on Core when the upstream is the Core login origin", async () => {
  const { rebaseLocation } = await import("../../../packages/auth/front");
  const upstream = "https://admin.asymmetric.al";
  const origin = "https://ministry.example.org";
  const req = new NextRequest(upstream + "/account", {
    headers: {
      host: new URL(origin).host,
      cookie:
        "__Host-sb-local-db-auth-token.0=fixture; __Host-asym-session=fixture",
    },
  });
  const result = await gate(req, { nameTenantId: tenant, nameGeneration: 1 });
  expect(rebaseLocation(result, upstream, origin).headers.get("location")).toBe(
    upstream + "/login",
  );
});

it.each([
  ["x-asym-background", "1"],
  ["next-router-prefetch", "1"],
  ["next-router-segment-prefetch", "/_tree"],
  ["purpose", "prefetch"],
])("checks %s without extending the idle deadline", async (header, value) => {
  const response = await gate(
    new NextRequest("http://localhost/api/admin/action", {
      headers: {
        host: "localhost",
        cookie: "sb-local-db-auth-token=fixture",
        [header]: value,
      },
    }),
  );
  expect(session.rpc).toHaveBeenCalledWith("check_staff_session", {
    p_tenant_id: null,
    p_touch: false,
  });
  expect(response.status).toBe(401);
  expect(response.headers.get("cache-control")).toContain("no-store");
});
