import {
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import { randomBytes } from "node:crypto";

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
  FRONT_ORIGIN_HEADER,
  FRONT_STAMP_HEADER,
  resetFrontConfigLogForTests,
  verifyFrontStamp,
} from "../../../packages/auth/front";

const donorModule = await import("../../../apps/donor/proxy");

const adminTunnel =
  await import("../../../apps/admin/app/api/monitoring/route");

const missionaryTunnel =
  await import("../../../apps/missionary/app/api/monitoring/route");

function freshKey(): string {
  return randomBytes(32).toString("hex").slice(0, 32);
}

const ADMIN_ORIGIN = "http://localhost:25051";
const MISSIONARY_ORIGIN = "http://localhost:25052";
const FRONT_ONE = "https://one.asymmetric.al";
const FRONT_TWO = "https://two.asymmetric.al";

let adminKey: string;
let missionaryKey: string;

const readFrontName = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = postgrestRequestUrl(input);

    if (
      url.href !==
        "https://example.supabase.co/rest/v1/rpc/resolve_verified_host" ||
      init?.method !== "POST"
    ) {
      throw new Error(`Unexpected front routing request: ${url.pathname}`);
    }

    const { p_host: host } = await parsePostgrestJsonBody(
      init,
      z.strictObject({ p_host: z.string() }),
    );

    const data = ["one.asymmetric.al", "two.asymmetric.al"].includes(host)
      ? [
          {
            tenant_id: "00000000-0000-0000-0000-000000000001",
            site_id: "00000000-0000-4000-8000-000000000011",
            generation: 1,
            surfaces: ["website", "donor_account", "staff", "missionary"],
            state: "active",
            is_home: true,
          },
        ]
      : [];

    return Response.json(data);
  },
);

beforeEach(() => {
  stubSupabasePublicEnv();
  vi.stubGlobal("fetch", readFrontName);
  resetFrontConfigLogForTests();
  adminKey = freshKey();
  missionaryKey = freshKey();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "");
  vi.stubEnv("FRONT_ADMIN_ORIGIN", ADMIN_ORIGIN);
  vi.stubEnv("FRONT_MISSIONARY_ORIGIN", MISSIONARY_ORIGIN);
  vi.stubEnv("FRONT_STAMP_KEY_ADMIN", adminKey);
  vi.stubEnv("FRONT_STAMP_KEY_MISSIONARY", missionaryKey);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();

  const failure = readFrontName.mock.settledResults.find(
    (result) => result.type !== "fulfilled",
  );

  if (failure) {
    throw new Error("Front routing did not complete its lookup", {
      cause: failure,
    });
  }
});

describe("front routing in apps/donor/proxy.ts when switch is ON", () => {
  it("rewrites exact /admin and /missionary prefixes with path, query, and valid per-dashboard stamp while stripping forged headers (D-18, N3 PR 1: the front admits a dashboard by the verified-name lookup; FRONT_NAMES is gone, so both names have a row)", async () => {
    const adminReq = new NextRequest(
      `${FRONT_ONE}/admin/care/directory?tab=open&page=2`,
      {
        headers: {
          host: "one.asymmetric.al",
          "x-forwarded-host": "evil.example.test",
          [FRONT_ORIGIN_HEADER]: "https://evil.example.test",
          [FRONT_STAMP_HEADER]: "v1.1.forged",
          "x-asym-front-extra": "forged",
          "x-vercel-protection-bypass": "client-bypass",
          "x-vercel-set-bypass-cookie": "samesitenone",
        },
      },
    );

    const adminRes = await donorModule.proxy(adminReq);
    expect(adminRes.headers.get("x-middleware-rewrite")).toBe(
      `${ADMIN_ORIGIN}/admin/care/directory?tab=open&page=2`,
    );
    expect(
      adminRes.headers.get("x-middleware-request-x-forwarded-host"),
    ).toBeNull();
    expect(
      adminRes.headers.get("x-middleware-request-x-asym-front-extra"),
    ).toBeNull();
    expect(
      adminRes.headers.get("x-middleware-request-x-vercel-protection-bypass"),
    ).toBeNull();
    expect(
      adminRes.headers.get("x-middleware-request-x-vercel-set-bypass-cookie"),
    ).toBeNull();

    const stampedOrigin = adminRes.headers.get(
      `x-middleware-request-${FRONT_ORIGIN_HEADER}`,
    );

    const stampedHeader = adminRes.headers.get(
      `x-middleware-request-${FRONT_STAMP_HEADER}`,
    );

    expect(stampedOrigin).toBe(FRONT_ONE);
    await expect(
      verifyFrontStamp(stampedOrigin, "/admin", stampedHeader, {
        key: adminKey,
      }),
    ).resolves.toBe(true);
    await expect(
      verifyFrontStamp(stampedOrigin, "/admin", stampedHeader, {
        key: missionaryKey,
      }),
    ).resolves.toBe(false);

    const missReq = new NextRequest(`${FRONT_TWO}/missionary`, {
      headers: { host: "two.asymmetric.al" },
    });

    const missRes = await donorModule.proxy(missReq);
    expect(missRes.headers.get("x-middleware-rewrite")).toBe(
      `${MISSIONARY_ORIGIN}/missionary`,
    );

    const missOrigin = missRes.headers.get(
      `x-middleware-request-${FRONT_ORIGIN_HEADER}`,
    );

    const missStamp = missRes.headers.get(
      `x-middleware-request-${FRONT_STAMP_HEADER}`,
    );

    expect(missOrigin).toBe(FRONT_TWO);
    await expect(
      verifyFrontStamp(missOrigin, "/missionary", missStamp, {
        key: missionaryKey,
      }),
    ).resolves.toBe(true);
    await expect(
      verifyFrontStamp(missOrigin, "/missionary", missStamp, {
        key: adminKey,
      }),
    ).resolves.toBe(false);
  });

  it("carries the visitor's address the platform set into the stamp, never one a client sent (N4 1b, issue 2877 item 2)", async () => {
    const res = await donorModule.proxy(
      new NextRequest(`${FRONT_ONE}/admin/login`, {
        headers: {
          host: "one.asymmetric.al",
          "x-forwarded-for": "198.51.100.7, 10.0.0.1",
          "x-asym-front-visitor": "203.0.113.66",
        },
      }),
    );

    const visitor = res.headers.get(
      "x-middleware-request-x-asym-front-visitor",
    );

    expect(visitor).toBe("198.51.100.7");
    await expect(
      verifyFrontStamp(
        res.headers.get(`x-middleware-request-${FRONT_ORIGIN_HEADER}`),
        "/admin",
        res.headers.get(`x-middleware-request-${FRONT_STAMP_HEADER}`),
        { key: adminKey },
        Date.now(),
        "198.51.100.7",
      ),
    ).resolves.toBe(true);
  });

  it.each([
    "/about-us",
    "/administration",
    "/missionary-stories",
    "/admin.json",
  ])(
    "keeps non-dashboard path %s on the front, where only the public catch-all would answer it, with the application's not-found page on Core's name and none of the client's x-asym-front-* or x-forwarded-host",
    async (path) => {
      const res = await donorModule.proxy(
        new NextRequest(`${FRONT_ONE}${path}`, {
          headers: {
            host: "one.asymmetric.al",
            "x-forwarded-host": "evil.example.test",
            "x-asym-front-origin": FRONT_ONE,
            "x-asym-front-stamp": "v1.1.forged",
          },
        }),
      );

      expect(res.headers.get("x-middleware-rewrite")).toBe(
        `${FRONT_ONE}/help/not-found`,
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");

      for (const name of [
        "x-asym-front-origin",
        "x-asym-front-stamp",
        "x-forwarded-host",
      ]) {
        expect(
          res.headers.get(`x-middleware-request-${name}`),
          name,
        ).toBeNull();
      }
    },
  );

  it.each(["/privacy", "/terms", "/help/about", "/api/health"])(
    "keeps non-dashboard path %s on the front and strips client x-asym-front-* and x-forwarded-host on Core's name",
    async (path) => {
      const res = await donorModule.proxy(
        new NextRequest(`${FRONT_ONE}${path}`, {
          headers: {
            host: "one.asymmetric.al",
            "x-forwarded-host": "evil.example.test",
            "x-asym-front-origin": FRONT_ONE,
            "x-asym-front-stamp": "v1.1.forged",
            "x-asym-front-extra": "forged",
          },
        }),
      );

      expect(res.headers.get("x-middleware-rewrite")).toBeNull();
      expect(res.headers.get("x-middleware-next")).toBe("1");
      expect(
        res.headers.get("x-middleware-request-x-forwarded-host"),
      ).toBeNull();
      expect(
        res.headers.get("x-middleware-request-x-asym-front-origin"),
      ).toBeNull();
      expect(
        res.headers.get("x-middleware-request-x-asym-front-stamp"),
      ).toBeNull();
      expect(
        res.headers.get("x-middleware-request-x-asym-front-extra"),
      ).toBeNull();
    },
  );

  it("returns 404 no-store with no rewrite for an unknown host or incomplete configuration (D-18, N3 PR 1: the front admits a dashboard by the verified-name lookup; FRONT_NAMES is gone: an unknown host is one with no row)", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined);

    const unknownHost = await donorModule.proxy(
      new NextRequest("https://unknown.example.test/admin/donors", {
        headers: { host: "unknown.example.test" },
      }),
    );

    expect(unknownHost.status).toBe(404);
    expect(unknownHost.headers.get("cache-control")).toBe("no-store");
    expect(unknownHost.headers.get("x-middleware-rewrite")).toBeNull();

    for (const [envVar, value] of [
      ["FRONT_ADMIN_ORIGIN", ""],
      ["FRONT_MISSIONARY_ORIGIN", ""],
      ["FRONT_STAMP_KEY_ADMIN", "short"],
      ["FRONT_STAMP_KEY_MISSIONARY", ""],
    ] as const) {
      vi.stubEnv(envVar, value);

      const res = await donorModule.proxy(
        new NextRequest(`${FRONT_ONE}/admin`, {
          headers: { host: "one.asymmetric.al" },
        }),
      );

      expect(res.status, envVar).toBe(404);
      expect(res.headers.get("cache-control"), envVar).toBe("no-store");
      expect(res.headers.get("x-middleware-rewrite"), envVar).toBeNull();
      vi.stubEnv("FRONT_ADMIN_ORIGIN", ADMIN_ORIGIN);
      vi.stubEnv("FRONT_MISSIONARY_ORIGIN", MISSIONARY_ORIGIN);
      vi.stubEnv("FRONT_STAMP_KEY_ADMIN", adminKey);
      vi.stubEnv("FRONT_STAMP_KEY_MISSIONARY", missionaryKey);
    }
  });

  it("refuses plain http upstream origins off loopback while accepting localhost, 127.0.0.1, and [::1]", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined);

    for (const badUpstream of [
      "http://core-admin.vercel.app",
      "http://localhost.evil.test:25051",
      "http://127.0.0.1.evil.test:25051",
    ]) {
      vi.stubEnv("FRONT_ADMIN_ORIGIN", badUpstream);

      const res = await donorModule.proxy(
        new NextRequest(`${FRONT_ONE}/admin/donors`, {
          headers: { host: "one.asymmetric.al" },
        }),
      );

      expect(res.status, badUpstream).toBe(404);
      expect(res.headers.get("cache-control"), badUpstream).toBe("no-store");
      expect(res.headers.get("x-middleware-rewrite"), badUpstream).toBeNull();
    }

    for (const loopbackUpstream of [
      "http://localhost:25051",
      "http://127.0.0.1:25051",
      "http://[::1]:25051",
      "https://admin.example.test",
    ]) {
      vi.stubEnv("FRONT_ADMIN_ORIGIN", loopbackUpstream);

      const res = await donorModule.proxy(
        new NextRequest(`${FRONT_ONE}/admin/donors`, {
          headers: { host: "one.asymmetric.al" },
        }),
      );

      expect(res.headers.get("x-middleware-rewrite"), loopbackUpstream).toBe(
        `${loopbackUpstream}/admin/donors`,
      );
    }
  });

  it("logs missing or invalid front config once per process naming the variable and never its value (D-18, N3 PR 1: the front admits a dashboard by the verified-name lookup; FRONT_NAMES is gone, so no list is named)", async () => {
    const errorSpy = vi.spyOn(console, "error").mockReturnValue(undefined);

    const secretOrigin = `http://bad-${randomBytes(6).toString("hex")}.vercel.app`;
    const secretKey = `short-${randomBytes(6).toString("hex")}`;

    vi.stubEnv("FRONT_ADMIN_ORIGIN", secretOrigin);
    vi.stubEnv("FRONT_STAMP_KEY_ADMIN", secretKey);

    const req = () =>
      new NextRequest(`${FRONT_ONE}/admin/donors`, {
        headers: { host: "one.asymmetric.al" },
      });

    const first = await donorModule.proxy(req());
    expect(first.status).toBe(404);
    const firstCalls = errorSpy.mock.calls.map((args) => args.join(" "));
    expect(firstCalls.some((line) => line.includes("FRONT_ADMIN_ORIGIN"))).toBe(
      true,
    );
    expect(
      firstCalls.some((line) => line.includes("FRONT_STAMP_KEY_ADMIN")),
    ).toBe(true);
    expect(firstCalls.some((line) => line.includes("FRONT_NAMES"))).toBe(false);
    expect(firstCalls.join("\n")).not.toContain(secretOrigin);
    expect(firstCalls.join("\n")).not.toContain(secretKey);

    const countAfterFirst = errorSpy.mock.calls.length;
    const second = await donorModule.proxy(req());
    expect(second.status).toBe(404);
    expect(errorSpy).toHaveBeenCalledTimes(countAfterFirst);
  });
});

describe("front routing in apps/donor/proxy.ts when switch is OFF", () => {
  it("sends nothing to a dashboard and strips client x-asym-front-* headers (/admin/donors now answers the donor app's reserved 404, so the stripping is shown on a public page: N3 rest PR 1, F2)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");

    const forged = {
      host: "one.asymmetric.al",
      "x-asym-front-origin": FRONT_ONE,
      "x-asym-front-stamp": "v1.1.forged",
      "x-asym-front-custom": "forged",
    };

    const adminPathRes = await donorModule.proxy(
      new NextRequest(`${FRONT_ONE}/admin/donors`, { headers: forged }),
    );

    expect(adminPathRes.headers.get("x-middleware-rewrite")).toBeNull();
    expect(adminPathRes.status).toBe(404);
    expect(adminPathRes.headers.get("cache-control")).toBe("no-store");

    const publicPathRes = await donorModule.proxy(
      new NextRequest(`${FRONT_ONE}/privacy`, { headers: forged }),
    );

    expect(publicPathRes.headers.get("x-middleware-rewrite")).toBeNull();
    expect(publicPathRes.headers.get("x-middleware-next")).toBe("1");
    expect(
      publicPathRes.headers.get("x-middleware-request-x-asym-front-origin"),
    ).toBeNull();
    expect(
      publicPathRes.headers.get("x-middleware-request-x-asym-front-stamp"),
    ).toBeNull();
    expect(
      publicPathRes.headers.get("x-middleware-request-x-asym-front-custom"),
    ).toBeNull();
  });
});

describe("the front hands a dashboard's error tunnel to that dashboard, which forwards it (AL-2671 N6 part 3c)", () => {
  const KEY = "0123456789abcdef0123456789abcdef";
  const DSN = `https://${KEY}@o1.ingest.example.test/2`;

  const BODY = `${JSON.stringify({ dsn: DSN })}
{"type":"event"}
{"message":"routed proof"}`;

  it.each([
    ["admin", ADMIN_ORIGIN, () => adminKey, adminTunnel],
    ["missionary", MISSIONARY_ORIGIN, () => missionaryKey, missionaryTunnel],
  ] as const)(
    "a report from the front's own page to /%s/api/monitoring reaches the error address once",
    async (app, origin, key, route) => {
      vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", DSN);

      const routed = await donorModule.proxy(
        new NextRequest(`${FRONT_ONE}/${app}/api/monitoring`, {
          method: "POST",
          headers: {
            host: "one.asymmetric.al",
            origin: FRONT_ONE,
            "content-type": "text/plain;charset=UTF-8",
          },
          body: BODY,
        }),
      );

      const target = routed.headers.get("x-middleware-rewrite");
      assert.isNotNull(target);
      expect(target).toBe(`${origin}/${app}/api/monitoring`);
      const headers = new Headers();

      for (const name of (
        routed.headers.get("x-middleware-override-headers") ?? ""
      ).split(",")) {
        const value = routed.headers.get(`x-middleware-request-${name}`);

        if (name && value !== null) {
          headers.set(name, value);
        }
      }

      headers.set("host", new URL(target).host);
      vi.stubEnv("CORE_APP_BASE_PATH", `/${app}`);
      vi.stubEnv("FRONT_STAMP_KEY", key());

      const forwarded: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: unknown) => {
          forwarded.push(String(input));

          if (
            String(input) !==
            `https://o1.ingest.example.test/api/2/envelope/?sentry_version=7&sentry_key=${KEY}`
          ) {
            throw new Error("Unexpected tunnel destination");
          }

          return new Response("{}", { status: 200 });
        }),
      );

      const response = await route.POST(
        new NextRequest(target, {
          method: "POST",
          headers,
          body: BODY,
          nextConfig: { basePath: `/${app}` },
        }),
      );

      expect(response.status).toBe(200);
      expect(forwarded).toEqual([
        `https://o1.ingest.example.test/api/2/envelope/?sentry_version=7&sentry_key=${KEY}`,
      ]);
    },
  );
});
