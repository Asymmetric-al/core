import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import {
  FRONT_ORIGIN_HEADER,
  FRONT_STAMP_HEADER,
  resetFrontConfigLogForTests,
  signFrontStamp,
} from "../../../packages/auth/front";
import { parseTenantAddress } from "../../../packages/auth/tenant-address";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

/**
 * Council round 1, A2 (AL-2675, WP2b slice A): the proxy itself refuses a
 * rewrite or redirect whose target is not on the request's own origin.
 *
 * `parseTenantAddress` no longer reads a second authority after the prefix
 * (A1), so a real address cannot produce such a target. This suite stands in
 * a parse that does, as a later change to the grammar might, and checks the
 * proxy's own refusal: no rewrite and no redirect to another origin, so
 * Next.js never sends the request, with the headers and cookies the proxy
 * forwards, to another host. Each app's own proxy, as `proxy.ts` sets it up.
 */

const USER = "00000000-0000-4000-8000-0000000000e1";
const TA = "00000000-0000-0000-0000-000000000001";
const ORIGIN = "http://localhost:3330";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000e2";

function withInnerPath(innerPathname: string) {
  return vi.fn((pathname: string) => {
    const address = parseTenantAddress(pathname);

    return address?.tenantId === TA ? { ...address, innerPathname } : address;
  });
}

const session = Buffer.from(
  JSON.stringify({
    access_token: "unit-session",
    refresh_token: "unit-refresh",
    expires_at: 4_102_444_800,
  }),
).toString("base64url");

function memberRequest() {
  return new NextRequest(new URL(`/${TA}/x`, ORIGIN), {
    headers: {
      cookie: `sb-session=member-token; sb-example-auth-token=base64-${session}`,
    },
  });
}

const unexpected: string[] = [];

async function provider(
  rows: unknown[],
  input: RequestInfo | URL,
  init?: RequestInit,
) {
  const request = new Request(input, init);

  if (
    request.headers.get("apikey") === "anon-key" &&
    request.headers.get("authorization") === "Bearer unit-session"
  ) {
    if (
      request.method === "GET" &&
      request.url === "https://example.supabase.co/auth/v1/user"
    ) {
      return Response.json({ id: USER });
    }

    if (
      request.method === "POST" &&
      request.url ===
        "https://example.supabase.co/rest/v1/rpc/check_staff_session"
    ) {
      return Response.json({ state: "unrestricted" });
    }

    if (
      request.method === "POST" &&
      request.url ===
        "https://example.supabase.co/rest/v1/rpc/current_user_assignments" &&
      (await request.text()) === "{}"
    ) {
      return Response.json(rows);
    }
  }

  unexpected.push(request.url);
  throw new Error("Unexpected membership request");
}

afterEach(() => {
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
});

function stubMembership(role: string, staffRole: string | null) {
  const rows = [
    {
      id: ASSIGNMENT,
      user_id: USER,
      tenant_id: TA,
      role,
      staff_role: staffRole,
      is_tenant_admin: false,
      updated_at: "2026-11-18T00:00:00.000000+00:00",
    },
  ];

  vi.stubGlobal("fetch", provider.bind(null, rows));

  return stubSupabasePublicEnv();
}

const { proxy: adminProxy } = await import("../../../apps/admin/proxy");

const { runProxy: adminPipeline } =
  await import("../../../apps/admin/lib/proxy-pipeline");

const { proxy: missionaryProxy } =
  await import("../../../apps/missionary/proxy");

const { runProxy: missionaryPipeline } =
  await import("../../../apps/missionary/lib/proxy-pipeline");

describe.each([
  ["Mission Control", adminProxy, adminPipeline, "staff", "development"],
  [
    "the missionary workspace",
    missionaryProxy,
    missionaryPipeline,
    "missionary",
    null,
  ],
])(
  "%s: a target on another origin",
  (_app, proxy, pipeline, role, staffRole) => {
    beforeEach(() => stubMembership(role, staffRole));

    it("takes only the request from Next.js, so no caller can pass it a parser", () => {
      expect(proxy).toHaveLength(1);
    });

    it("rewrites the actual member address using the default parser and app scope", async () => {
      const response = await proxy(memberRequest());

      expect(response.status).toBe(200);
      expect(response.headers.get("x-middleware-rewrite")).toBe(`${ORIGIN}/x`);
      expect(response.headers.get("x-middleware-request-x-asym-tenant")).toBe(
        TA,
      );
      expect(
        response.headers.get("x-middleware-request-x-asym-assignment"),
      ).toBe(ASSIGNMENT);
      expect(
        response.headers.get("x-middleware-request-x-asym-role-class"),
      ).toBe(role);
    });

    it("rewrites the inner path returned by the parser when it stays on this origin", async () => {
      const parseAddress = withInnerPath("/inside");
      const response = await pipeline(memberRequest(), parseAddress);

      expect(response.status).toBe(200);
      expect(response.headers.get("x-middleware-rewrite")).toBe(
        `${ORIGIN}/inside`,
      );
      expect(parseAddress).toHaveBeenCalledExactlyOnceWith(`/${TA}/x`);
    });

    it.each([
      "//evil.example/x",
      "/\\evil.example/x",
      "/\t/evil.example/x",
      "//127.0.0.1:9/latest/meta-data/",
      // Council round 2, AR5: a dot segment that resolves to a path starting
      // with `//` keeps the origin, so an origin check alone lets it through;
      // Next.js would then relativize the same-origin Location to
      // `//evil.example`, which the browser reads as another host.
      "/login/..//evil.example",
      "/.//evil.example/x",
    ])(
      "is refused as no page, with nothing sent elsewhere, for the inner path %j",
      async (inner) => {
        const parseAddress = withInnerPath(inner);
        const response = await pipeline(memberRequest(), parseAddress);

        expect(response.status).toBe(404);
        expect(response.headers.get("x-middleware-rewrite")).toBeNull();
        expect(response.headers.get("location")).toBeNull();
        expect(response.headers.get("x-middleware-request-cookie")).toBeNull();
        expect(parseAddress).toHaveBeenCalledExactlyOnceWith(`/${TA}/x`);
      },
    );

    it.each(["//evil.example/x", "/\\evil.example/x"])(
      "is refused for an account path under a prefix too, instead of redirecting to %j",
      async (inner) => {
        // The proxy takes an account path out of the tenant segment with a
        // redirect to the inner path; that redirect stays on the origin too.
        const parseAddress = withInnerPath(inner.replace("/x", "/login"));

        const response = await pipeline(
          new NextRequest(new URL(`/${TA}/x`, ORIGIN)),
          parseAddress,
        );

        const rewrite = response.headers.get("x-middleware-rewrite");
        const location = response.headers.get("location");

        for (const target of [rewrite, location]) {
          if (target === null) {
            continue;
          }

          expect(new URL(target, ORIGIN).origin, target).toBe(ORIGIN);
        }

        expect(parseAddress).toHaveBeenCalledExactlyOnceWith(`/${TA}/x`);
      },
    );
  },
);

const FRONT_ORIGIN = "https://one.asymmetric.al";

describe.each([
  [
    "Mission Control",
    adminPipeline,
    "/admin",
    "https://admin-internal.asymmetric.al",
    "staff",
    "development",
  ],
  [
    "the missionary workspace",
    missionaryPipeline,
    "/missionary",
    "https://missionary-internal.asymmetric.al",
    "missionary",
    null,
  ],
])(
  "%s behind Core's front: a target on another origin",
  (_app, pipeline, base, host, role, staffRole) => {
    let key = "";

    beforeEach(() => {
      key = randomBytes(32).toString("hex").slice(0, 32);
      resetFrontConfigLogForTests();
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      vi.stubEnv("CORE_APP_BASE_PATH", base);
      vi.stubEnv("FRONT_STAMP_KEY", key);
      vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", "");

      return stubMembership(role, staffRole);
    });

    it("gives the session check the parser it was handed, and is refused as no page", async () => {
      const parseAddress = withInnerPath("//evil.example/x");

      const response = await pipeline(
        new NextRequest(`${host}${base}/${TA}/x`, {
          headers: {
            [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
            [FRONT_STAMP_HEADER]: await signFrontStamp(FRONT_ORIGIN, base, key),
            cookie: `__Host-sb-example-auth-token=base64-${session}`,
          },
          nextConfig: { basePath: base },
        }),
        parseAddress,
      );

      expect(response.status).toBe(404);
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
      expect(response.headers.get("location")).toBeNull();
      expect(parseAddress).toHaveBeenCalledExactlyOnceWith(`/${TA}/x`);
    });
  },
);

test.each(["apps/admin/proxy.ts", "apps/missionary/proxy.ts"])(
  "%s declares the request as its only parameter, with no default a caller could replace",
  (entry) => {
    expect(readFileSync(entry, "utf-8")).toMatch(
      /export async function proxy\(request: NextRequest\) \{/,
    );
  },
);
