import {
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import { randomBytes } from "node:crypto";

import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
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

import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import {
  admitFromFront,
  FRONT_ORIGIN_HEADER,
  FRONT_STAMP_HEADER,
  resetFrontConfigLogForTests,
  signFrontStamp,
  STAFF_EXEMPT_PATHS,
  STAFF_READ_ONLY_EXEMPT_PREFIXES,
} from "../../../packages/auth/front";

const USER = "00000000-0000-4000-8000-0000000000a1";
const TA = "00000000-0000-0000-0000-000000000001";
const ROW_FINANCE = "00000000-0000-4000-8000-000000000201";
const ROW_CARE = "00000000-0000-4000-8000-000000000202";
const ROW_MISS = "00000000-0000-4000-8000-000000000203";

const state = vi.hoisted<{ userId: string | null; rows: unknown[] }>(() => ({
  userId: null,
  rows: [],
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Vary the signed-in member and assignment rows independently of the signed front stamp so dashboard admission tests can distinguish a bad stamp from an ineligible role.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({
        data: { user: state.userId ? { id: state.userId } : null },
      }),
    },
    rpc: async () => ({ data: state.rows, error: null }),
  }),
}));

const adminModule = await import("../../../apps/admin/proxy");
const missionaryModule = await import("../../../apps/missionary/proxy");

function freshKey(): string {
  return randomBytes(32).toString("hex").slice(0, 32);
}

const FRONT_ORIGIN = "https://one.asymmetric.al";
const OTHER_ORIGIN = "https://two.asymmetric.al";
const ADMIN_HOST = "https://admin-internal.asymmetric.al";
const MISSIONARY_HOST = "https://missionary-internal.asymmetric.al";

let adminKey: string;
let missionaryKey: string;

const dashboardLookup = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = postgrestRequestUrl(input);

    if (
      init?.method !== "POST" ||
      url.href !==
        "https://example.supabase.co/rest/v1/rpc/resolve_verified_host"
    ) {
      throw new Error(`Unexpected dashboard read: ${url.pathname}`);
    }

    await parsePostgrestJsonBody(
      init,
      z.strictObject({ p_host: z.string().min(1) }),
    );

    return Response.json([
      {
        tenant_id: TA,
        site_id: null,
        generation: 1,
        surfaces: ["website", "donor_account", "staff", "missionary"],
        state: "active",
        is_home: true,
      },
    ]);
  },
);

beforeEach(() => {
  stubSupabasePublicEnv();
  vi.stubGlobal("fetch", dashboardLookup);
  resetFrontConfigLogForTests();
  adminKey = freshKey();
  missionaryKey = freshKey();
  state.userId = null;
  state.rows = [];
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  vi.stubEnv("FRONT_STAMP_KEY", adminKey);
  vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  const failure = dashboardLookup.mock.settledResults.find(
    (result) => result.type !== "fulfilled",
  );

  if (failure) {
    throw new Error("Dashboard lookup failed", { cause: failure });
  }
});

function adminRequest(
  path: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
) {
  return new NextRequest(`${ADMIN_HOST}/admin${path}`, {
    ...init,
    nextConfig: { basePath: "/admin" },
  });
}

function missionaryRequest(
  path: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
) {
  return new NextRequest(`${MISSIONARY_HOST}/missionary${path}`, {
    ...init,
    nextConfig: { basePath: "/missionary" },
  });
}

describe("dashboard matchers include the bare base path", () => {
  it("matches bare /admin and /missionary with basePath and fails when / is removed", () => {
    expect(
      unstable_doesMiddlewareMatch({
        config: adminModule.config,
        nextConfig: { basePath: "/admin" },
        url: "/admin",
      }),
    ).toBe(true);
    expect(
      unstable_doesMiddlewareMatch({
        config: {
          matcher: adminModule.config.matcher.filter((entry) => entry !== "/"),
        },
        nextConfig: { basePath: "/admin" },
        url: "/admin",
      }),
    ).toBe(false);
    expect(
      unstable_doesMiddlewareMatch({
        config: missionaryModule.config,
        nextConfig: { basePath: "/missionary" },
        url: "/missionary",
      }),
    ).toBe(true);
    expect(
      unstable_doesMiddlewareMatch({
        config: {
          matcher: missionaryModule.config.matcher.filter(
            (entry) => entry !== "/",
          ),
        },
        nextConfig: { basePath: "/missionary" },
        url: "/missionary",
      }),
    ).toBe(false);
  });
});

describe("dashboard admission when switch is ON (N5 part 2: the stamp names Core's origin)", () => {
  it.each([
    ["bare base path", "", {}],
    ["a page", "/donors", {}],
    ["API GET", "/api/admin/funds", {}],
    [
      "API POST",
      "/api/admin/funds",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
    ],
    ["RSC request", "/donors", { headers: { rsc: "1" } }],
    [
      "prefetch",
      "/donors",
      { headers: { "next-router-prefetch": "1", purpose: "prefetch" } },
    ],
    [
      "server action",
      "/web-studio/organization",
      { method: "POST", headers: { "next-action": "abc123" } },
    ],
    ["Web Studio page", "/web-studio", {}],
    ["Web Studio API", "/web-studio/api/pages", {}],
  ])("refuses unstamped %s with 403 no-store", async (_label, path, init) => {
    const res = await adminModule.proxy(adminRequest(path, init));
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses forged, expired, other-prefix, other-origin stamps and third x-forwarded-host", async () => {
    const expired = await signFrontStamp(
      FRONT_ORIGIN,
      "/admin",
      adminKey,
      Date.now() - 61_000,
    );

    const wrongPrefix = await signFrontStamp(
      FRONT_ORIGIN,
      "/missionary",
      adminKey,
    );

    const valid = await signFrontStamp(FRONT_ORIGIN, "/admin", adminKey);

    const wrongKey = await signFrontStamp(
      FRONT_ORIGIN,
      "/admin",
      missionaryKey,
    );

    const cases: [string, Record<string, string>][] = [
      [
        "forged",
        {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: "v1.1.bad",
        },
      ],
      [
        "expired",
        { [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN, [FRONT_STAMP_HEADER]: expired },
      ],
      [
        "other-prefix",
        {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: wrongPrefix,
        },
      ],
      [
        "other-origin",
        { [FRONT_ORIGIN_HEADER]: OTHER_ORIGIN, [FRONT_STAMP_HEADER]: valid },
      ],
      [
        "wrong-key",
        { [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN, [FRONT_STAMP_HEADER]: wrongKey },
      ],
      [
        "third x-forwarded-host",
        {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: valid,
          "x-forwarded-host": "evil.example.test",
        },
      ],
    ];

    for (const [label, headers] of cases) {
      const res = await adminModule.proxy(adminRequest("/donors", { headers }));
      expect(res.status, label).toBe(403);
      expect(res.headers.get("cache-control"), label).toBe("no-store");
    }
  });

  it("admits a stamped request, sets host/x-forwarded-host, strips the front's origin, stamp and bypass headers, and rebases Location", async () => {
    const valid = await signFrontStamp(FRONT_ORIGIN, "/admin", adminKey);

    const res = await adminModule.proxy(
      adminRequest("/donors", {
        headers: {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: valid,
          "x-asym-front-extra": "forged",
          "x-vercel-protection-bypass": "client-bypass",
          "x-vercel-set-bypass-cookie": "samesitenone",
        },
      }),
    );

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      `${FRONT_ORIGIN}/admin/login?next=%2Fdonors`,
    );

    const apiRes = await adminModule.proxy(
      adminRequest("/api/admin/funds", {
        headers: {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: valid,
          "x-asym-front-extra": "forged",
          "x-vercel-protection-bypass": "client-bypass",
          "x-vercel-set-bypass-cookie": "samesitenone",
        },
      }),
    );

    expect(apiRes.headers.get("x-middleware-next")).toBe("1");
    expect(apiRes.headers.get("x-middleware-request-host")).toBe(
      "one.asymmetric.al",
    );
    expect(apiRes.headers.get("x-middleware-request-x-forwarded-host")).toBe(
      "one.asymmetric.al",
    );
    expect(
      apiRes.headers.get(`x-middleware-request-${FRONT_ORIGIN_HEADER}`),
    ).toBeNull();
    expect(
      apiRes.headers.get(`x-middleware-request-${FRONT_STAMP_HEADER}`),
    ).toBeNull();
    expect(
      apiRes.headers.get("x-middleware-request-x-asym-front-extra"),
    ).toBeNull();
    expect(
      apiRes.headers.get("x-middleware-request-x-vercel-protection-bypass"),
    ).toBeNull();
    expect(
      apiRes.headers.get("x-middleware-request-x-vercel-set-bypass-cookie"),
    ).toBeNull();
  });

  it("passes downstream only the visitor's address its stamp signed, and refuses a stamp whose visitor was changed (N4 1b, issue 2877 item 2)", async () => {
    const valid = await signFrontStamp(
      FRONT_ORIGIN,
      "/admin",
      adminKey,
      Date.now(),
      "198.51.100.7",
    );

    const admitted = await adminModule.proxy(
      adminRequest("/api/admin/funds", {
        headers: {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: valid,
          "x-asym-front-visitor": "198.51.100.7",
        },
      }),
    );

    expect(admitted.headers.get("x-middleware-next")).toBe("1");
    expect(
      admitted.headers.get("x-middleware-request-x-asym-front-visitor"),
    ).toBe("198.51.100.7");

    const changed = await adminModule.proxy(
      adminRequest("/api/admin/funds", {
        headers: {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: valid,
          "x-asym-front-visitor": "203.0.113.66",
        },
      }),
    );

    expect(changed.status).toBe(403);
  });

  it("the missionary proxy, as the staff proxy, passes downstream only the visitor's address its stamp signed, and refuses a stamp whose visitor was changed (fix round R8)", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    vi.stubEnv("FRONT_STAMP_KEY", missionaryKey);

    const valid = await signFrontStamp(
      FRONT_ORIGIN,
      "/missionary",
      missionaryKey,
      Date.now(),
      "198.51.100.7",
    );

    const admitted = await missionaryModule.proxy(
      missionaryRequest("/api/missionary/tasks", {
        headers: {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: valid,
          "x-asym-front-visitor": "198.51.100.7",
        },
      }),
    );

    expect(admitted.headers.get("x-middleware-next")).toBe("1");
    expect(
      admitted.headers.get("x-middleware-request-x-asym-front-visitor"),
    ).toBe("198.51.100.7");

    const changed = await missionaryModule.proxy(
      missionaryRequest("/api/missionary/tasks", {
        headers: {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: valid,
          "x-asym-front-visitor": "203.0.113.66",
        },
      }),
    );

    expect(changed.status).toBe(403);
  });

  it("admits <A>~<sub-role> under /admin with document scope /<A>~finance on Core's name", async () => {
    state.userId = USER;
    state.rows = [
      {
        id: ROW_FINANCE,
        user_id: USER,
        tenant_id: TA,
        role: "staff",
        staff_role: "finance",
        is_tenant_admin: false,
        updated_at: "2026-11-24T00:00:00.000000+00:00",
      },
      {
        id: ROW_CARE,
        user_id: USER,
        tenant_id: TA,
        role: "staff",
        staff_role: "member_care",
        is_tenant_admin: false,
        updated_at: "2026-11-24T00:00:00.000000+00:00",
      },
    ];
    const valid = await signFrontStamp(FRONT_ORIGIN, "/admin", adminKey);

    const res = await adminModule.proxy(
      adminRequest(`/${TA}~finance/care/directory`, {
        headers: {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: valid,
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-rewrite")).toBe(
      `${ADMIN_HOST}/admin/care/directory`,
    );
    expect(res.headers.get("x-middleware-request-x-asym-address-prefix")).toBe(
      `/${TA}~finance`,
    );
    expect(res.headers.get("x-middleware-request-x-asym-assignment")).toBe(
      ROW_FINANCE,
    );
  });

  function expectOnlyTheStampedHostDownstream(res: Response, label: string) {
    expect(res.headers.get("x-middleware-request-host"), label).toBe(
      "one.asymmetric.al",
    );
    expect(
      res.headers.get("x-middleware-request-x-forwarded-host"),
      label,
    ).toBe("one.asymmetric.al");
    const overridden = res.headers.get("x-middleware-override-headers");
    assert.isNotNull(overridden, label);
    expect(overridden.split(","), label).toContain("host");
    expect(overridden.split(","), label).not.toContain(FRONT_STAMP_HEADER);
    expect(overridden.split(","), label).not.toContain(FRONT_ORIGIN_HEADER);
    expect(
      res.headers.get(`x-middleware-request-${FRONT_STAMP_HEADER}`),
      label,
    ).toBeNull();
    expect(
      res.headers.get(`x-middleware-request-${FRONT_ORIGIN_HEADER}`),
      label,
    ).toBeNull();
  }

  it("passes no front origin or stamp downstream of a stamped staff page or API request, only the stamped host (N5 part 2: on Core's name the page's address is /<A>~finance)", async () => {
    state.userId = USER;
    state.rows = [
      {
        id: ROW_FINANCE,
        user_id: USER,
        tenant_id: TA,
        role: "staff",
        staff_role: "finance",
        is_tenant_admin: false,
        updated_at: "2026-11-24T00:00:00.000000+00:00",
      },
      {
        id: ROW_CARE,
        user_id: USER,
        tenant_id: TA,
        role: "staff",
        staff_role: "member_care",
        is_tenant_admin: false,
        updated_at: "2026-11-24T00:00:00.000000+00:00",
      },
    ];
    const valid = await signFrontStamp(FRONT_ORIGIN, "/admin", adminKey);

    const stamped = {
      [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
      [FRONT_STAMP_HEADER]: valid,
    };

    const page = await adminModule.proxy(
      adminRequest(`/${TA}~finance/care/directory`, { headers: stamped }),
    );

    expect(page.headers.get("x-middleware-rewrite")).toBe(
      `${ADMIN_HOST}/admin/care/directory`,
    );
    expectOnlyTheStampedHostDownstream(page, "staff page");

    const api = await adminModule.proxy(
      adminRequest("/api/admin/funds", { headers: stamped }),
    );

    expect(api.headers.get("x-middleware-next")).toBe("1");
    expectOnlyTheStampedHostDownstream(api, "staff API");
  });

  it("passes no front origin or stamp downstream of a stamped missionary page or API request, only the stamped host (N5 part 2: on Core's name the page's address is /<A>)", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    vi.stubEnv("FRONT_STAMP_KEY", missionaryKey);
    state.userId = USER;
    state.rows = [
      {
        id: ROW_MISS,
        user_id: USER,
        tenant_id: TA,
        role: "missionary",
        staff_role: null,
        is_tenant_admin: false,
        updated_at: "2026-11-24T00:00:00.000000+00:00",
      },
    ];

    const valid = await signFrontStamp(
      FRONT_ORIGIN,
      "/missionary",
      missionaryKey,
    );

    const stamped = {
      [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
      [FRONT_STAMP_HEADER]: valid,
    };

    const page = await missionaryModule.proxy(
      missionaryRequest(`/${TA}`, { headers: stamped }),
    );

    expect(page.headers.get("x-middleware-rewrite")).toBe(
      `${MISSIONARY_HOST}/missionary`,
    );
    expectOnlyTheStampedHostDownstream(page, "missionary page");

    const api = await missionaryModule.proxy(
      missionaryRequest("/api/missionary/tasks", { headers: stamped }),
    );

    expect(api.headers.get("x-middleware-next")).toBe("1");
    expectOnlyTheStampedHostDownstream(api, "missionary API");
  });

  it("admits only staff listed paths, refusing unstamped GET/HEAD /api/cms/public/ after WP6 part 2a retires those routes, stripping client x-asym-front-* and keeping bypass", async () => {
    const staffListed: [string, string][] = [
      ["GET", "/api/health/migrations"],
      ["GET", "/api/health/migrations/"],
      ["GET", "/%61pi/health/migrations"],
      ["POST", "/api/webhooks/stripe-payment-events"],
      ["POST", "/api/webhooks/stripe-connect"],
      ["POST", "/api/email/webhooks/resend"],
      [
        "POST",
        "/api/email/webhooks/resend/connection?id=7b1a4c5e-3f0d-4e55-9a51-0d4c5b7e2f10",
      ],
      ["POST", "/api/inngest"],
      ["POST", "/eve/v1/github"],
    ];

    for (const [method, path] of staffListed) {
      const res = await adminModule.proxy(
        adminRequest(path, {
          method,
          headers: {
            "content-type": "application/json",
            "x-asym-front-origin": "https://evil.example.test",
            "x-asym-front-custom": "forged",
            "x-vercel-protection-bypass": "health-bypass",
          },
          body: method === "POST" ? "{}" : undefined,
        }),
      );

      expect(res.status, `${method} ${path}`).toBe(200);
      expect(res.headers.get("x-middleware-next"), `${method} ${path}`).toBe(
        "1",
      );
      expect(
        res.headers.get("x-middleware-request-x-asym-front-origin"),
        `${method} ${path}`,
      ).toBeNull();
      expect(
        res.headers.get("x-middleware-request-x-asym-front-custom"),
        `${method} ${path}`,
      ).toBeNull();
      expect(
        res.headers.get("x-middleware-request-x-vercel-protection-bypass"),
        `${method} ${path}`,
      ).toBe("health-bypass");
    }

    const staffRefused: [string, string][] = [
      ["GET", "/api/cms/public/pages/home"],
      ["HEAD", "/api/cms/public/navigation"],
      ["GET", "/api/cms/public/x"],
      ["POST", "/api/cms/public/x"],
      ["PUT", "/api/cms/public/x"],
      ["GET", "/api/cms/publicx"],
      ["GET", "/api/cms/public/%2e%2e/donors"],
      ["GET", "/api/cms/public/a%5cb"],
      ["POST", "/api/webhooks/stripe-x"],
      ["POST", "/api/webhooks/stripe"],
      [
        "POST",
        "/api/email/webhooks/resend/7b1a4c5e-3f0d-4e55-9a51-0d4c5b7e2f10",
      ],
      ["POST", "/api/email/webhooks/resend/connection/more"],
      ["GET", "/api/health/migrationsx"],
      ["POST", "/eve/v1/githubx"],
      ["GET", "/%E0%A4%A"],
    ];

    for (const [method, path] of staffRefused) {
      const res = await adminModule.proxy(
        adminRequest(path, {
          method,
          ...(method === "POST" || method === "PUT"
            ? { headers: { "content-type": "application/json" }, body: "{}" }
            : undefined),
        }),
      );

      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.headers.get("cache-control"), `${method} ${path}`).toBe(
        "no-store",
      );
    }

    for (const unnormalized of [
      "/api/cms/public/%2e/pages",
      "/api/cms/public/a/%2e%2e/b",
      "/api/cms/public/a%5cb",
    ]) {
      const rawReq = adminRequest("/");
      Object.defineProperty(rawReq.nextUrl, "pathname", {
        value: unnormalized,
        configurable: true,
      });

      await expect(
        admitFromFront(rawReq, {
          prefix: "/admin",
          key: adminKey,
          exempt: STAFF_EXEMPT_PATHS,
          readOnlyPrefixes: STAFF_READ_ONLY_EXEMPT_PREFIXES,
        }),
        unnormalized,
      ).resolves.toEqual({ kind: "refused" });
    }
  });

  it("enforces missionary's own explicit list and refuses staff-only listed paths (N5 part 2: on Core's name a stamped page serves the row its address names)", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    vi.stubEnv("FRONT_STAMP_KEY", missionaryKey);

    for (const [method, path] of [["GET", "/api/health/migrations"]] as const) {
      const res = await missionaryModule.proxy(
        missionaryRequest(path, {
          method,
          headers: {
            "content-type": "application/json",
            "x-asym-front-origin": "https://evil.example.test",
            "x-vercel-protection-bypass": "health-bypass",
          },
        }),
      );

      expect(res.status, `${method} ${path}`).toBe(200);
      expect(res.headers.get("x-middleware-next")).toBe("1");
      expect(
        res.headers.get("x-middleware-request-x-asym-front-origin"),
      ).toBeNull();
      expect(
        res.headers.get("x-middleware-request-x-vercel-protection-bypass"),
      ).toBe("health-bypass");
    }

    for (const [method, path] of [
      ["POST", "/api/inngest"],
      ["POST", "/api/webhooks/stripe"],
      ["POST", "/api/webhooks/stripe-connect"],
      ["POST", "/api/email/webhooks/resend"],
      ["POST", "/api/email/webhooks/resend/connection"],
      ["POST", "/eve/v1/github"],
      ["GET", "/api/cms/public/pages/home"],
      ["GET", "/%E0%A4%A"],
    ] as const) {
      const res = await missionaryModule.proxy(
        missionaryRequest(path, {
          method,
          ...(method === "POST"
            ? { headers: { "content-type": "application/json" }, body: "{}" }
            : undefined),
        }),
      );

      expect(res.status, `${method} ${path}`).toBe(403);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }

    state.userId = USER;
    state.rows = [
      {
        id: ROW_MISS,
        user_id: USER,
        tenant_id: TA,
        role: "missionary",
        staff_role: null,
        is_tenant_admin: false,
        updated_at: "2026-11-24T00:00:00.000000+00:00",
      },
    ];

    const valid = await signFrontStamp(
      FRONT_ORIGIN,
      "/missionary",
      missionaryKey,
    );

    const stampedRes = await missionaryModule.proxy(
      missionaryRequest(`/${TA}`, {
        headers: {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: valid,
        },
      }),
    );

    expect(stampedRes.status).toBe(200);
    expect(stampedRes.headers.get("location")).toBeNull();
    expect(
      stampedRes.headers.get("x-middleware-request-x-asym-assignment"),
    ).toBe(ROW_MISS);
  });

  it("enforces same-origin API writes and refuses foreign Origin with 403 when stamped", async () => {
    const valid = await signFrontStamp(FRONT_ORIGIN, "/admin", adminKey);

    const sameOrigin = await adminModule.proxy(
      adminRequest("/api/profile", {
        method: "POST",
        headers: {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: valid,
          origin: FRONT_ORIGIN,
          "content-type": "application/json",
        },
        body: "{}",
      }),
    );

    expect(sameOrigin.status).toBe(200);
    expect(sameOrigin.headers.get("x-middleware-next")).toBe("1");

    const foreignOrigin = await adminModule.proxy(
      adminRequest("/api/profile", {
        method: "POST",
        headers: {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: valid,
          origin: OTHER_ORIGIN,
          "content-type": "application/json",
        },
        body: "{}",
      }),
    );

    expect(foreignOrigin.status).toBe(403);
    await expect(foreignOrigin.json()).resolves.toEqual({
      error: "Mutation origin not accepted.",
    });

    const studioForeign = await adminModule.proxy(
      adminRequest("/web-studio/api/pages", {
        method: "POST",
        headers: {
          [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
          [FRONT_STAMP_HEADER]: valid,
          origin: OTHER_ORIGIN,
          "content-type": "application/json",
        },
        body: "{}",
      }),
    );

    expect(studioForeign.status).toBe(403);
    await expect(studioForeign.json()).resolves.toEqual({
      errors: [
        {
          message:
            "Web Studio only accepts changes made from Web Studio itself.",
        },
      ],
    });
  });

  it("logs FRONT_STAMP_KEY once per process without its value when switch is ON and the key is invalid", async () => {
    const errorSpy = vi.spyOn(console, "error").mockReturnValue(undefined);

    const shortSecret = `short-${randomBytes(6).toString("hex")}`;
    vi.stubEnv("FRONT_STAMP_KEY", shortSecret);

    const first = await adminModule.proxy(adminRequest("/donors"));
    expect(first.status).toBe(403);
    const logged = errorSpy.mock.calls.map((args) => args.join(" ")).join("\n");
    expect(logged).toContain("FRONT_STAMP_KEY");
    expect(logged).not.toContain(shortSecret);
    expect(errorSpy).toHaveBeenCalledOnce();

    const second = await adminModule.proxy(adminRequest("/donors"));
    expect(second.status).toBe(403);
    expect(errorSpy).toHaveBeenCalledOnce();
    errorSpy.mockRestore();
  });
});

describe("dashboard admission when switch is OFF", () => {
  it("admits unstamped requests as today while stripping all client x-asym-front-* headers", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("CORE_APP_BASE_PATH", "");

    const adminRes = await adminModule.proxy(
      new NextRequest(`${ADMIN_HOST}/api/admin/funds`, {
        headers: {
          "x-asym-front-origin": FRONT_ORIGIN,
          "x-asym-front-stamp": "v1.1.forged",
          "x-asym-front-custom": "forged",
        },
      }),
    );

    expect(adminRes.status).toBe(200);
    expect(adminRes.headers.get("x-middleware-next")).toBe("1");
    expect(
      adminRes.headers.get("x-middleware-request-x-asym-front-origin"),
    ).toBeNull();
    expect(
      adminRes.headers.get("x-middleware-request-x-asym-front-stamp"),
    ).toBeNull();
    expect(
      adminRes.headers.get("x-middleware-request-x-asym-front-custom"),
    ).toBeNull();

    const missionaryRes = await missionaryModule.proxy(
      new NextRequest(`${MISSIONARY_HOST}/api/missionary/tasks`, {
        headers: {
          "x-asym-front-origin": FRONT_ORIGIN,
          "x-asym-front-extra": "forged",
        },
      }),
    );

    expect(missionaryRes.status).toBe(200);
    expect(missionaryRes.headers.get("x-middleware-next")).toBe("1");
    expect(
      missionaryRes.headers.get("x-middleware-request-x-asym-front-origin"),
    ).toBeNull();
    expect(
      missionaryRes.headers.get("x-middleware-request-x-asym-front-extra"),
    ).toBeNull();
  });
});
