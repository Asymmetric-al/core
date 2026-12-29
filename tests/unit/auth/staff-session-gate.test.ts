import { z } from "zod";
import { NextRequest } from "next/server";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { createAuthMiddleware } from "../../../packages/auth/middleware";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

const session = vi.hoisted(() => ({ rpc: vi.fn(), signOut: vi.fn() }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: A staff expiry decision must end the cookie session only in the specified cases. The test needs to distinguish limit checks from signOut calls.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    rpc: session.rpc,
    auth: {
      getUser: async () => ({ data: { user: { id: "user" } } }),
      signOut: session.signOut,
    },
  }),
}));

const bearer = vi.hoisted(() => vi.fn());

const tenant = "00000000-0000-0000-0000-000000000001";

const gate = createAuthMiddleware({
  roleClass: "staff",
  tenantAddress: true,
  protectedRoutePrefixes: ["/"],
  webStudio: { readCookie: async () => ({ kind: "absent" }) },
});

const unexpected: string[] = [];

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);

      if (
        request.method !== "POST" ||
        request.url !==
          "http://local-db.example/rest/v1/rpc/check_staff_session"
      ) {
        unexpected.push(request.url);
        throw new Error("Unexpected staff session request");
      }

      const accessToken = request.headers
        .get("authorization")
        ?.replace(/^Bearer /, "");

      const args = z
        .object({ p_tenant_id: z.string().nullable(), p_touch: z.boolean() })
        .parse(await request.json());

      return Response.json(
        await bearer(accessToken, args.p_tenant_id, args.p_touch),
      );
    },
  );

  const restorePublicEnv = stubSupabasePublicEnv(
    "http://local-db.example",
    "fixture",
  );

  session.rpc
    .mockReset()
    .mockResolvedValue({ data: { state: "expired" }, error: null });
  session.signOut.mockReset().mockResolvedValue({ error: null });

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  assert.deepEqual(unexpected.splice(0), []);
});

describe.each([false, true])(
  "staff expiry behind the admitted proxy, paths=%s",
  (on) => {
    it.each([
      ["/account", 307],
      ["/api/admin/domains", 401],
      ["/api/assignment", 401],
      ["/api/admin/crm/reports/export?slice=donors", 401],
      ["/web-studio/api/pages", 401],
      ["/web-studio", 401],
      ["/eve/v1/session", 401],
    ] as const)("ends the shared session on %s", async (path, status) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", on ? "1" : undefined);
      const host = on ? "give-hope-demo.localhost" : "admin.localhost";

      const req = new NextRequest(`http://${host}${path}`, {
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

      const redirect = response.headers.get("location");
      const target = redirect === null ? null : new URL(redirect).pathname;

      const loginPath: unknown = expect.stringMatching(/\/login$/);

      expect(target).toEqual(status === 307 ? loginPath : null);

      const body: unknown = status === 401 ? await response.json() : null;

      const expired: unknown = expect.objectContaining({
        code: "SESSION_EXPIRED",
      });

      expect(body).toEqual(status === 401 ? expired : null);
    });
  },
);

test.each([" ", "  "])(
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
          authorization: `Bearer${space}fixture.${body}.signature`,
        },
      }),
    );

    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toContain("no-store");
  },
);

describe.each([false, true])(
  "a staff cookie past its limits beside a valid bearer, paths=%s",
  (on) => {
    it.each(["/api/admin/reports", "/web-studio/api/pages", "/eve/v1/session"])(
      "on %s is refused and its session ended",
      async (path) => {
        vi.stubEnv("CORE_SERVE_UNDER_PATHS", on ? "1" : undefined);
        bearer.mockResolvedValue({
          state: "active",
          user_id: "user",
          session_id: "bearer-session",
          proof: null,
        });
        const host = on ? "give-hope-demo.localhost" : "admin.localhost";

        const claims = Buffer.from(
          JSON.stringify({ role: "authenticated" }),
        ).toString("base64url");

        const response = await gate(
          new NextRequest(`http://${host}${path}`, {
            headers: {
              host,
              authorization: `Bearer fixture.${claims}.signature`,
              cookie: "sb-local-db-auth-token.0=fixture; asym-session=fixture",
            },
          }),
          on ? { nameTenantId: tenant, nameGeneration: 1 } : {},
        );

        expect(response.status).toBe(401);
        expect(session.rpc).toHaveBeenCalledWith("check_staff_session", {
          p_tenant_id: null,
          p_touch: false,
        });
        expect(session.signOut).toHaveBeenCalledWith({ scope: "local" });
        expect(response.cookies.get("sb-local-db-auth-token.0")?.maxAge).toBe(
          0,
        );
        expect(response.cookies.get("asym-session")?.maxAge).toBe(0);
      },
    );
  },
);

test("the admitted front keeps an expiry redirect on Core when the upstream is the Core login origin", async () => {
  const { rebaseLocation } = await import("../../../packages/auth/front");
  const upstream = "https://admin.asymmetric.al";
  const origin = "https://ministry.example.org";

  const req = new NextRequest(`${upstream}/account`, {
    headers: {
      host: new URL(origin).host,
      cookie:
        "__Host-sb-local-db-auth-token.0=fixture; __Host-asym-session=fixture",
    },
  });

  const result = await gate(req, { nameTenantId: tenant, nameGeneration: 1 });
  expect(rebaseLocation(result, upstream, origin).headers.get("location")).toBe(
    `${upstream}/login?reason=expired`,
  );
});

test.each([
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

test.each(["GET", "POST"])(
  "a %s that asks whether the assignment is live never renews the idle session, even with the activity header (AL-2671, FR-108)",
  async (method) => {
    session.rpc.mockResolvedValue({
      data: { state: "active", user_id: "user", session_id: "session" },
      error: null,
    });

    const response = await gate(
      new NextRequest("http://localhost/api/assignment", {
        method,
        headers: {
          host: "localhost",
          origin: "http://localhost",
          "sec-fetch-site": "same-origin",
          "x-asym-activity": "1",
          cookie: "sb-local-db-auth-token=fixture",
        },
      }),
    );

    expect(response.status).toBe(200);
    expect(session.rpc).toHaveBeenCalledExactlyOnceWith("check_staff_session", {
      p_tenant_id: null,
      p_touch: false,
    });
  },
);

describe.each([
  [
    "answers an error",
    () =>
      session.rpc.mockResolvedValue({
        data: null,
        error: { code: "57014", message: "canceling statement" },
      }),
  ],
  [
    "throws",
    () => session.rpc.mockRejectedValue(new Error("connection reset")),
  ],
  [
    "answers a state it does not know",
    () =>
      session.rpc.mockResolvedValue({ data: { state: "weird" }, error: null }),
  ],
] as const)(
  "AL-2671 A-G6: the staff session gate fails closed when check_staff_session %s",
  (_label, failSessionCheck) => {
    it.each([
      "/account",
      "/api/admin/domains",
      "/web-studio/api/pages",
      "/eve/v1/session",
    ])(
      "answers 503 SESSION_UNAVAILABLE on %s and admits nothing",
      async (path) => {
        failSessionCheck();

        const response = await gate(
          new NextRequest(`http://admin.localhost${path}`, {
            headers: {
              host: "admin.localhost",
              cookie: "sb-local-db-auth-token.0=fixture; asym-session=fixture",
            },
          }),
        );

        expect(session.rpc).toHaveBeenCalledWith("check_staff_session", {
          p_tenant_id: null,
          p_touch: false,
        });
        expect(response.status).toBe(503);
        await expect(response.json()).resolves.toEqual({
          code: "SESSION_UNAVAILABLE",
        });
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(response.headers.has("x-middleware-next")).toBe(false);
        expect(response.headers.has("x-middleware-rewrite")).toBe(false);
      },
    );

    it.each([
      ["GET", "/account"],
      ["GET", "/web-studio"],
      ["HEAD", "/account"],
    ] as const)(
      "answers a %s that opens %s with a page, the same 503, and admits nothing",
      async (method, path) => {
        failSessionCheck();

        const response = await gate(
          new NextRequest(`http://admin.localhost${path}`, {
            method,
            headers: {
              host: "admin.localhost",
              "sec-fetch-dest": "document",
              cookie: "sb-local-db-auth-token.0=fixture; asym-session=fixture",
            },
          }),
        );

        expect(session.rpc).toHaveBeenCalledWith("check_staff_session", {
          p_tenant_id: null,
          p_touch: false,
        });
        expect(response.status).toBe(503);
        expect(response.headers.get("content-type")).toBe(
          "text/html; charset=utf-8",
        );
        expect((await response.text()).includes("Try again")).toBe(
          method === "GET",
        );
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(response.headers.has("set-cookie")).toBe(false);
        expect(response.headers.has("x-middleware-next")).toBe(false);
        expect(response.headers.has("x-middleware-rewrite")).toBe(false);
        expect(session.signOut).not.toHaveBeenCalled();
      },
    );
  },
);
