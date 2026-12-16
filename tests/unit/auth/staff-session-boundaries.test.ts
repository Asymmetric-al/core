import { z } from "zod";
import { NextRequest } from "next/server";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { createAuthMiddleware } from "../../../packages/auth/middleware";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    rpc: async () => ({ data: { state: "active" }, error: null }),
    auth: {
      getUser: async () => ({ data: { user: { id: "user" } } }),
      signOut: async () => ({ error: null }),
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

const token = `fixture.${Buffer.from(
  JSON.stringify({ role: "authenticated" }),
).toString("base64url")}.signature`;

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
  stubSupabasePublicEnv("http://local-db.example", "fixture");

  bearer.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  assert.deepEqual(unexpected.splice(0), []);
});

describe.each([false, true])(
  "staff session limits on the admin and assistant APIs (AL-2671 N5 part 2 PR 1b, test 10), paths=%s",
  (on) => {
    function request(path: string, headers: Record<string, string> = {}) {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", on ? "1" : undefined);
      const host = on ? "give-hope-demo.localhost" : "admin.localhost";

      return gate(
        new NextRequest(`http://${host}${path}`, {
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
          authorization: `Bearer  ${token}`,
        });

        expect(res.status).toBe(401);
        expect(res.headers.get("cache-control")).toContain("no-store");
        expect(bearer).toHaveBeenCalledWith(token, null, false);
      },
    );

    it.each([
      ["a router prefetch", { "next-router-prefetch": "1" }],
      ["a segment prefetch", { "next-router-segment-prefetch": "/x" }],
      ["a browser prefetch", { "sec-purpose": "prefetch" }],
    ] as const)(
      "%s reads the staff session without renewing its idle time, and so does an ordinary request",
      async (_label, headers) => {
        bearer.mockResolvedValue({ state: "expired" });

        const polled = await request("/api/admin/domains", {
          authorization: `Bearer ${token}`,
          ...headers,
        });

        expect(polled.status).toBe(401);
        expect(bearer).toHaveBeenLastCalledWith(token, null, false);
        await request("/api/admin/domains", {
          authorization: `Bearer ${token}`,
        });
        expect(bearer).toHaveBeenLastCalledWith(token, null, false);
      },
    );
  },
);
