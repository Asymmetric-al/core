import { randomBytes } from "node:crypto";
import { isCoreName } from "../../../../packages/auth/core-names";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  config: {
    url: "https://example.supabase.co" as string | null,
    key: "anon-key" as string | null,
  },
  clientsBuilt: 0,
  cookieReads: 0,
  getUserCalls: 0,
  rpcCalls: [] as string[],
  user: null as { id: string } | null,
  listAnswer: {
    data: true as unknown,
    error: null as null | { code: string; message: string },
  },
  rpcThrows: false,
  refresh: false,
}));

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: state.config.url,
    key: state.config.key,
    keyType: state.config.key ? "anon" : null,
  }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: {
      cookies: {
        getAll(): unknown;
        setAll(
          cookies: { name: string; value: string; options?: unknown }[],
          headers?: Record<string, string>,
        ): void;
      };
    },
  ) => {
    state.clientsBuilt += 1;
    return {
      auth: {
        getUser: async () => {
          state.getUserCalls += 1;
          options.cookies.getAll();
          if (state.refresh) {
            options.cookies.setAll(
              [
                {
                  name: "sb-test-auth-token",
                  value: "rotated-session",
                  options: { path: "/", sameSite: "lax" },
                },
              ],
              {
                "Cache-Control":
                  "private, no-cache, no-store, must-revalidate, max-age=0",
                Expires: "0",
                Pragma: "no-cache",
              },
            );
          }
          return { data: { user: state.user }, error: null };
        },
      },
      rpc: async (fn: string) => {
        state.rpcCalls.push(fn);
        if (fn !== "caller_is_platform_operator") {
          return { data: [], error: null };
        }
        if (state.rpcThrows) throw new Error("network down");
        return state.listAnswer;
      },
    };
  },
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: () => ({
      abortSignal: async () => ({ data: [], error: null }),
    }),
  }),
}));

const { proxy } = await import("../../../../apps/admin/proxy");
const { frontNotFound, frontRefusal, signFrontStamp } =
  await import("../../../../packages/auth/front");

const OPS = "ops.example:3130";
const TENANT = "00000000-0000-0000-0000-000000000001";
const USER = "00000000-0000-4000-8000-0000000000a1";
const PROTECTED_CACHE = "private, no-store, no-transform, max-age=0";
const SESSION_CACHE = "private, no-cache, no-store, must-revalidate, max-age=0";
const AREA_ONLY = [
  "cdn-cache-control",
  "vercel-cdn-cache-control",
  "referrer-policy",
] as const;

type Mode = { name: "off" | "on"; base: string };
const MODES: Mode[] = [
  { name: "off", base: "" },
  { name: "on", base: "/admin" },
];

let stampKey = "";

function request(
  mode: Mode,
  path: string,
  init: {
    host?: string;
    method?: string;
    headers?: Record<string, string>;
  } = {},
) {
  const host = init.host ?? OPS;
  const req = new NextRequest(`http://${OPS}${mode.base}${path}`, {
    method: init.method ?? "GET",
    headers: { host, ...init.headers },
    ...(mode.base ? { nextConfig: { basePath: mode.base } } : {}),
  });
  const cookies = req.cookies;
  Object.defineProperty(req, "cookies", {
    configurable: true,
    get() {
      state.cookieReads += 1;
      return cookies;
    },
  });
  return req;
}

async function expectSameAs(response: Response, expected: Response) {
  expect(response.status).toBe(expected.status);
  expect([...response.headers.entries()].sort()).toEqual(
    [...expected.headers.entries()].sort(),
  );
  expect(await response.text()).toBe("");
}

function expectNoSessionRead() {
  expect(state.clientsBuilt).toBe(0);
  expect(state.cookieReads).toBe(0);
  expect(state.getUserCalls).toBe(0);
  expect(state.rpcCalls).toEqual([]);
}

function expectNoAreaHeaders(response: Response) {
  for (const name of AREA_ONLY) {
    expect(response.headers.get(name), name).toBeNull();
  }
}

beforeEach(() => {
  state.config = { url: "https://example.supabase.co", key: "anon-key" };
  state.clientsBuilt = 0;
  state.cookieReads = 0;
  state.getUserCalls = 0;
  state.rpcCalls = [];
  state.user = null;
  state.listAnswer = { data: true, error: null };
  state.rpcThrows = false;
  state.refresh = false;
  stampKey = randomBytes(32).toString("hex").slice(0, 32);
  vi.stubEnv("OPERATIONS_NAMES", OPS);
  vi.stubEnv("FRONT_STAMP_KEY", stampKey);
  vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(MODES)(
  "AL-2675 WP2c part 2a, T2: the admin proxy's admission of /operator, switch $name",
  (mode) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode.name === "on" ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", mode.base);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    it.each([
      `/${TENANT}/operator`,
      `/${TENANT}/operator/`,
      `/${TENANT}~finance/operator/x`,
      `/${TENANT}/%6Fperator`,
    ])(
      "refuses the area inside a tenant address (%s) with frontNotFound(), before any session read",
      async (path) => {
        await expectSameAs(await proxy(request(mode, path)), frontNotFound());
        await expectSameAs(
          await proxy(request(mode, path, { host: "unlisted.example" })),
          frontNotFound(),
        );
        expectNoSessionRead();
      },
    );

    it.each([
      ["x-asym-front-stamp", "forged"],
      ["x-asym-front-stamp", ""],
      ["x-asym-front-origin", "https://one.example.test"],
    ])(
      "refuses a request carrying %s, valid or not, with frontNotFound() before any session read, on a listed or unlisted host",
      async (header, value) => {
        for (const host of [OPS, "unlisted.example"]) {
          await expectSameAs(
            await proxy(
              request(mode, "/operator", {
                host,
                headers: { [header]: value },
              }),
            ),
            frontNotFound(),
          );
        }
        expectNoSessionRead();
      },
    );

    it("refuses the front's own stamped request for /operator (an organization's name) with frontNotFound()", async () => {
      const origin = "https://one.example.test";
      const stamp = await signFrontStamp(origin, "/admin", stampKey);
      await expectSameAs(
        await proxy(
          request(mode, "/operator", {
            headers: {
              "x-asym-front-origin": origin,
              "x-asym-front-stamp": stamp,
            },
          }),
        ),
        frontNotFound(),
      );
      expectNoSessionRead();
    });

    it.each([
      "core-admin-git-feature.vercel.app",
      "127.0.0.1:3130",
      "ops.example:3131",
      "ops.example",
      " ops.example:3130",
      "x.ops.example:3130",
    ])("refuses the unlisted host %j before any session read", async (host) => {
      const core = isCoreName(host.trim(), process.env);
      for (const path of ["/operator", "/operator/does-not-exist"]) {
        const response = await proxy(request(mode, path, { host }));
        await expectSameAs(
          response,
          mode.name === "on" && core ? frontRefusal() : frontNotFound(),
        );
      }
      expectNoSessionRead();
    });

    it("refuses a listed host whose x-forwarded-host names another host, before any session read", async () => {
      await expectSameAs(
        await proxy(
          request(mode, "/operator", {
            headers: { "x-forwarded-host": "evil.example" },
          }),
        ),
        mode.name === "on" ? frontRefusal() : frontNotFound(),
      );
      expectNoSessionRead();
    });

    it("refuses every host while OPERATIONS_NAMES is unset", async () => {
      vi.stubEnv("OPERATIONS_NAMES", "");
      await expectSameAs(
        await proxy(request(mode, "/operator")),
        frontNotFound(),
      );
      expectNoSessionRead();
    });

    it.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])(
      "refuses %s on a listed host with frontNotFound() before any session read",
      async (method) => {
        state.user = { id: USER };
        await expectSameAs(
          await proxy(request(mode, "/operator", { method })),
          frontNotFound(),
        );
        expectNoSessionRead();
      },
    );

    it("answers 503, empty and no-store, when the Supabase configuration is missing, building no client", async () => {
      state.config = { url: null, key: "anon-key" };
      let response = await proxy(request(mode, "/operator"));
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).toBe("");
      state.config = { url: "https://example.supabase.co", key: null };
      response = await proxy(request(mode, "/operator"));
      expect(response.status).toBe(503);
      expectNoSessionRead();
      expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(
        /example\.supabase\.co|anon-key/,
      );
    });

    it("sends an anonymous visitor on a listed host to sign-in, on the request's own origin, private and uncached (D-18, fix round 1, R6: the cookie module's one cache header)", async () => {
      const response = await proxy(request(mode, "/operator/anything"));
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(
        `http://${OPS}${mode.base}/login?next=%2Foperator`,
      );
      expect(response.headers.get("cache-control")).toBe(SESSION_CACHE);
      expectNoAreaHeaders(response);
      expect(state.rpcCalls).not.toContain("caller_is_platform_operator");
    });

    it("keeps the cookies a refresh wrote on the sign-in redirect (D-18, fix round 1, R6: the cookie module's one cache header)", async () => {
      state.refresh = true;
      const response = await proxy(request(mode, "/operator"));
      expect(response.status).toBe(307);
      expect(response.headers.get("set-cookie")).toContain(
        "sb-test-auth-token=rotated-session",
      );
      expect(response.headers.get("cache-control")).toBe(SESSION_CACHE);
    });

    it.each(["/operator", "/operator/zzz", "/%6Fperator"])(
      "refuses a signed-in person who is not on the list (%s) with frontNotFound(), header for header",
      async (path) => {
        state.user = { id: USER };
        state.listAnswer = { data: false, error: null };
        await expectSameAs(await proxy(request(mode, path)), frontNotFound());
        expect(state.rpcCalls).toEqual(["caller_is_platform_operator"]);
      },
    );

    it("B6: refuses a person who is not on the list though their session passed a second factor enrolled directly through Auth", async () => {
      state.user = {
        id: USER,
        factors: [{ id: "f1", factor_type: "totp", status: "verified" }],
      } as unknown as { id: string };
      state.listAnswer = { data: false, error: null };
      await expectSameAs(
        await proxy(request(mode, "/operator")),
        frontNotFound(),
      );
      expect(state.rpcCalls).toEqual(["caller_is_platform_operator"]);
    });

    it("keeps a rotated refresh token on the refusal of a person who is not on the list", async () => {
      state.user = { id: USER };
      state.refresh = true;
      state.listAnswer = { data: false, error: null };
      const response = await proxy(request(mode, "/operator"));
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
      expect(response.headers.get("set-cookie")).toContain(
        "sb-test-auth-token=rotated-session",
      );
      expect(response.headers.get("pragma")).toBe("no-cache");
      expectNoAreaHeaders(response);
    });

    it.each([
      ["an error", { data: null, error: { code: "PGRST202", message: "x" } }],
      ["null", { data: null, error: null }],
      ["a string", { data: "true", error: null }],
      ["a number", { data: 1, error: null }],
      ["an object", { data: { ok: true }, error: null }],
    ])(
      "answers 503, empty and no-store, when the list read gives %s",
      async (_label, answer) => {
        state.user = { id: USER };
        state.listAnswer = answer as typeof state.listAnswer;
        const response = await proxy(request(mode, "/operator"));
        expect(response.status).toBe(503);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.text()).toBe("");
        expectNoAreaHeaders(response);
      },
    );

    it("answers 503 when the list read throws", async () => {
      state.user = { id: USER };
      state.rpcThrows = true;
      const response = await proxy(request(mode, "/operator"));
      expect(response.status).toBe(503);
      expect(await response.text()).toBe("");
    });

    it.each(["GET", "HEAD"])(
      "admits an operator's %s with the four protected headers and strips every x-asym-* request header",
      async (method) => {
        state.user = { id: USER };
        const response = await proxy(
          request(mode, "/operator", {
            method,
            headers: {
              "x-asym-tenant": TENANT,
              "x-asym-assignment": USER,
              "x-asym-address-prefix": `/${TENANT}`,
              "x-asym-tenant-rewrite": "forged",
              "x-asym-name-tenant": TENANT,
              "x-asym-pathname": "/settings",
              "x-asym-role-class": "staff",
              "x-asym-anything": "x",
            },
          }),
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("x-middleware-next")).toBe("1");
        expect(response.headers.get("cache-control")).toBe(PROTECTED_CACHE);
        expect(response.headers.get("cdn-cache-control")).toBe("no-store");
        expect(response.headers.get("vercel-cdn-cache-control")).toBe(
          "no-store",
        );
        expect(response.headers.get("referrer-policy")).toBe("no-referrer");
        const overridden = (
          response.headers.get("x-middleware-override-headers") ?? ""
        ).split(",");
        expect(overridden).toContain("host");
        expect(overridden.filter((name) => name.startsWith("x-asym-"))).toEqual(
          [],
        );
        expect(
          [...response.headers.keys()].filter((name) =>
            name.startsWith("x-middleware-request-x-asym-"),
          ),
        ).toEqual([]);
        expect(state.rpcCalls).toEqual(["caller_is_platform_operator"]);
      },
    );

    it("admits an operator on every path of the area", async () => {
      state.user = { id: USER };
      for (const path of ["/operator/", "/operator/zzz", "/%6Fperator"]) {
        const response = await proxy(request(mode, path));
        expect(response.status, path).toBe(200);
        expect(response.headers.get("referrer-policy"), path).toBe(
          "no-referrer",
        );
      }
    });

    it("carries a refresh's cookies to the browser and to the page, and still marks the answer private", async () => {
      state.user = { id: USER };
      state.refresh = true;
      const response = await proxy(
        request(mode, "/operator", {
          headers: { cookie: "sb-test-auth-token=old-session" },
        }),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("set-cookie")).toContain(
        "sb-test-auth-token=rotated-session",
      );
      expect(response.headers.get("x-middleware-request-cookie")).toContain(
        "sb-test-auth-token=rotated-session",
      );
      expect(response.headers.get("cache-control")).toBe(PROTECTED_CACHE);
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    });

    it.each(["/", "/settings", "/operators", "/login", `/${TENANT}/settings`])(
      "leaves %s, which is not the area, to the existing flow",
      async (path) => {
        const response = await proxy(request(mode, path));
        expect(state.rpcCalls).not.toContain("caller_is_platform_operator");
        expect(response.headers.get("referrer-policy")).toBeNull();
      },
    );

    it("refuses /api/operator/domains inside a tenant address, with front headers, or on an unlisted host before any session read", async () => {
      await expectSameAs(
        await proxy(request(mode, `/${TENANT}/api/operator/domains`)),
        frontNotFound(),
      );
      const origin = "https://one.example.test";
      const stamp = await signFrontStamp(origin, "/admin", stampKey);
      await expectSameAs(
        await proxy(
          request(mode, "/api/operator/domains", {
            headers: {
              "x-asym-front-origin": origin,
              "x-asym-front-stamp": stamp,
            },
          }),
        ),
        frontNotFound(),
      );
      await expectSameAs(
        await proxy(
          request(mode, "/api/operator/domains", { host: "unlisted.example" }),
        ),
        frontNotFound(),
      );
      expectNoSessionRead();
    });

    it("refuses cross-origin POST and non-GET/HEAD/POST methods on /api/operator/domains before any session read", async () => {
      state.user = { id: USER };
      for (const method of ["PUT", "PATCH", "DELETE"]) {
        await expectSameAs(
          await proxy(request(mode, "/api/operator/domains", { method })),
          frontNotFound(),
        );
      }
      const crossOrigin = await proxy(
        request(mode, "/api/operator/domains", {
          method: "POST",
          headers: {
            origin: "https://evil.example",
            "content-type": "application/json",
          },
        }),
      );
      expect(crossOrigin.status).toBe(403);
      expect(crossOrigin.headers.get("cache-control")).toBe("no-store");
      expectNoSessionRead();
    });

    it("answers 401 JSON no-store for an unauthenticated /api/operator/domains request, 404 for a non-operator, and admits an operator GET and same-origin POST stripped", async () => {
      const anonRes = await proxy(request(mode, "/api/operator/domains"));
      expect(anonRes.status).toBe(401);
      expect(anonRes.headers.get("cache-control")).toBe(PROTECTED_CACHE);
      expect(anonRes.headers.get("referrer-policy")).toBe("no-referrer");
      expect(await anonRes.json()).toEqual({
        error: "Operator authentication is required.",
        code: "UNAUTHENTICATED",
      });

      state.user = { id: USER };
      state.listAnswer = { data: false, error: null };
      await expectSameAs(
        await proxy(request(mode, "/api/operator/domains")),
        frontNotFound(),
      );

      state.listAnswer = { data: true, error: null };
      const getRes = await proxy(
        request(mode, "/api/operator/domains", {
          headers: {
            "x-asym-tenant": TENANT,
            "x-asym-assignment": USER,
          },
        }),
      );
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get("x-middleware-next")).toBe("1");
      expect(getRes.headers.get("cache-control")).toBe(PROTECTED_CACHE);
      expect(getRes.headers.get("referrer-policy")).toBe("no-referrer");
      expect(
        [...getRes.headers.keys()].filter((name) =>
          name.startsWith("x-middleware-request-x-asym-"),
        ),
      ).toEqual([]);

      const postRes = await proxy(
        request(mode, "/api/operator/domains/attach", {
          method: "POST",
          headers: {
            origin: `http://${OPS}`,
            "content-type": "application/json",
            "x-asym-tenant": TENANT,
          },
        }),
      );
      expect(postRes.status).toBe(200);
      expect(postRes.headers.get("x-middleware-next")).toBe("1");
      expect(postRes.headers.get("cache-control")).toBe(PROTECTED_CACHE);
      expect(postRes.headers.get("referrer-policy")).toBe("no-referrer");
    });
  },
);

describe.each(MODES)(
  "AL-2671 N6 PR 1, invariant 4: the admin proxy's admission of /api/operator/*, switch $name",
  (mode) => {
    const origin = `http://${OPS}`;
    const sameOrigin = { origin, "sec-fetch-site": "same-origin" };
    const json = { ...sameOrigin, "content-type": "application/json" };

    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode.name === "on" ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", mode.base);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    it.each([
      ["GET", "/api/operator/mfa", sameOrigin],
      ["GET", "/api/operator/history", sameOrigin],
      ["POST", "/api/operator/mfa/enrol", json],
      ["POST", "/api/operator/mfa/verify", json],
      ["POST", "/api/operator/mfa/remove", json],
    ])(
      "admits an operator's %s %s, uncached, with every x-asym-* request header removed",
      async (method, path, headers) => {
        state.user = { id: USER };
        const response = await proxy(
          request(mode, path, {
            method,
            headers: { ...headers, "x-asym-tenant": TENANT },
          }),
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("x-middleware-next")).toBe("1");
        expect(response.headers.get("cache-control")).toBe(PROTECTED_CACHE);
        expect(response.headers.get("referrer-policy")).toBe("no-referrer");
        expect(
          [...response.headers.keys()].filter((name) =>
            name.startsWith("x-middleware-request-x-asym-"),
          ),
        ).toEqual([]);
        expect(state.rpcCalls).toEqual(["caller_is_platform_operator"]);
      },
    );

    it("answers a signed-out request 401, uncached, and never a redirect to sign-in (D-18, fix round 1, R6: the cookie module's one cache header)", async () => {
      const response = await proxy(request(mode, "/api/operator/mfa"));
      expect(response.status).toBe(401);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("cache-control")).toBe(SESSION_CACHE);
    });

    it("refuses an unlisted host before any session read", async () => {
      for (const path of ["/api/operator/mfa", "/api/operator/history"]) {
        await expectSameAs(
          await proxy(request(mode, path, { host: "unlisted.example" })),
          frontNotFound(),
        );
      }
      expectNoSessionRead();
    });

    it.each([
      `/${TENANT}/api/operator/mfa`,
      `/${TENANT}~finance/api/operator/history`,
      `/${TENANT}/api/%6Fperator/mfa`,
    ])(
      "refuses the routes inside a tenant address (%s) with frontNotFound(), before any session read",
      async (path) => {
        await expectSameAs(await proxy(request(mode, path)), frontNotFound());
        expectNoSessionRead();
      },
    );

    it("refuses a write from another site with 403 before any session read", async () => {
      state.user = { id: USER };
      const response = await proxy(
        request(mode, "/api/operator/mfa/verify", {
          method: "POST",
          headers: {
            origin: "https://evil.example",
            "sec-fetch-site": "cross-site",
            "content-type": "application/json",
          },
        }),
      );
      expect(response.status).toBe(403);
      expectNoSessionRead();
    });

    it.each(["PUT", "PATCH", "DELETE"])(
      "refuses %s with frontNotFound() before any session read",
      async (method) => {
        state.user = { id: USER };
        await expectSameAs(
          await proxy(
            request(mode, "/api/operator/mfa", { method, headers: json }),
          ),
          frontNotFound(),
        );
        expectNoSessionRead();
      },
    );
  },
);

const OPERATOR_TRANSPORT: [string, string][] = [
  ["/operator.segments/_full.segment.rsc", "/operator"],
  ["/operator.segments/_full.segment", "/operator"],
  ["/operator.segments/_tree.segment.rsc", "/operator"],
  ["/operator.segments/(operator)/operator/__PAGE__.segment.rsc", "/operator"],
  ["/operator.rsc", "/operator"],
  ["/operator.rsc.rsc", "/operator"],
  ["/%6Fperator.rsc", "/operator"],
  ["/operator%2Esegments/_full.segment.rsc", "/operator"],
  ["/operator%2Ersc", "/operator"],
];

const TENANT_OPERATOR_TRANSPORT = [
  `/${TENANT}/operator.segments/_full.segment.rsc`,
  `/${TENANT}/operator.segments/_full.segment`,
  `/${TENANT}/operator.rsc`,
  `/${TENANT}~finance/operator.segments/_full.segment.rsc`,
  `/${TENANT}/%6Fperator.rsc`,
];

describe.each(MODES)(
  "AL-2910 carry item 1: the operator area's segment-prefetch and .rsc forms, switch $name",
  (mode) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode.name === "on" ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", mode.base);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    it.each(TENANT_OPERATOR_TRANSPORT)(
      "refuses %s inside a tenant address with frontNotFound(), before any session read",
      async (path) => {
        state.user = { id: USER };
        for (const host of [OPS, "unlisted.example"]) {
          await expectSameAs(
            await proxy(request(mode, path, { host })),
            frontNotFound(),
          );
        }
        expectNoSessionRead();
      },
    );

    it.each(OPERATOR_TRANSPORT)(
      "refuses %s off the operations host as its page %s is refused, before any session read",
      async (transport, page) => {
        state.user = { id: USER };
        for (const host of [
          "core-admin-git-feature.vercel.app",
          "127.0.0.1:3130",
          "unlisted.example",
        ]) {
          const expected = await proxy(request(mode, page, { host }));
          expect(expected.status, host).not.toBe(200);
          await expectSameAs(
            await proxy(request(mode, transport, { host })),
            expected,
          );
        }
        expectNoSessionRead();
      },
    );

    it.each(OPERATOR_TRANSPORT)(
      "refuses %s when the front stamped it, before any session read",
      async (transport) => {
        state.user = { id: USER };
        const origin = "https://one.example.test";
        const stamp = await signFrontStamp(origin, "/admin", stampKey);
        await expectSameAs(
          await proxy(
            request(mode, transport, {
              headers: {
                "x-asym-front-origin": origin,
                "x-asym-front-stamp": stamp,
              },
            }),
          ),
          frontNotFound(),
        );
        expectNoSessionRead();
      },
    );

    it.each(OPERATOR_TRANSPORT)(
      "holds %s on the operations host to the operator list, as its page %s",
      async (transport) => {
        const signedOut = await proxy(request(mode, transport));
        expect(signedOut.status).toBe(307);
        expect(signedOut.headers.get("location")).toContain("/login");

        state.user = { id: USER };
        state.listAnswer = { data: false, error: null };
        await expectSameAs(
          await proxy(request(mode, transport)),
          frontNotFound(),
        );
        expect(state.rpcCalls).toEqual(["caller_is_platform_operator"]);

        state.listAnswer = { data: true, error: null };
        const admitted = await proxy(request(mode, transport));
        expect(admitted.status).toBe(200);
        expect(admitted.headers.get("cache-control")).toBe(PROTECTED_CACHE);
        expect(admitted.headers.get("referrer-policy")).toBe("no-referrer");
      },
    );
  },
);

const { isEvePath, isOperatorApiPath, isOperatorAreaPath } =
  await import("../../../../packages/auth/operator-area");

const SHARED_STAFF_HOST = "admin.asymmetric.al";
const ORGANIZATION_HOST = "giving.example.org";
const PREFETCH_HEADERS: Record<string, string>[] = [
  { rsc: "1" },
  { "next-router-prefetch": "1" },
  { "next-router-segment-prefetch": "/_tree" },
];

type ProtectedRow = {
  shape: string;
  path: string;
  page: string;
  headers?: Record<string, string>;
  answer: "refused";
};

const encoded = (text: string, times: number) => {
  let value = text;
  for (let round = 1; round < times; round += 1)
    value = value.replace(/%/g, "%25");
  return value;
};

const ENCODINGS = [2, 3, 4];
const ROOTS = [
  { page: "/operator", word: "/%6Fperator", rest: "" },
  { page: "/operator/domains", word: "/%6Fperator", rest: "/domains" },
  { page: "/api/operator/domains", word: "/api/%6Fperator", rest: "/domains" },
  { page: "/settings/eve", word: "/settings/%65ve", rest: "" },
  {
    page: "/api/admin/eve/governance",
    word: "/api/admin/%65ve",
    rest: "/governance",
  },
];

const PROTECTED_ROWS: ProtectedRow[] = [
  ...ROOTS.flatMap(({ page, word, rest }) =>
    ENCODINGS.flatMap((times): ProtectedRow[] => [
      {
        shape: `encoded ${times} times`,
        path: `${encoded(word, times)}${rest}`,
        page,
        answer: "refused",
      },
      {
        shape: `encoded ${times} times, .rsc`,
        path: `${encoded(word, times)}${rest}.rsc`,
        page,
        answer: "refused",
      },
      {
        shape: `encoded ${times} times, segment prefetch`,
        path: `${encoded(word, times)}${rest}.segments/_full.segment.rsc`,
        page,
        answer: "refused",
      },
    ]),
  ),
  ...[
    ["/OPERATOR", "/operator"],
    ["/Operator/domains", "/operator/domains"],
    ["/API/Operator/domains", "/api/operator/domains"],
    ["/Settings/Eve", "/settings/eve"],
    ["/Settings/EVE.segments/_full.segment.rsc", "/settings/eve"],
    ["/api/Admin/EVE/governance", "/api/admin/eve/governance"],
  ].map(([path, page]): ProtectedRow => ({
    shape: "mixed case",
    path: path!,
    page: page!,
    answer: "refused",
  })),
  ...[
    ["/operator/.rsc", "/operator"],
    ["/operator/index.segments/_tree.segment.rsc", "/operator"],
    ["/api/operator/.rsc", "/api/operator/domains"],
    ["/settings/eve/.rsc", "/settings/eve"],
    ["/settings/eve/.segments/_full.segment.rsc", "/settings/eve"],
  ].map(([path, page]): ProtectedRow => ({
    shape: "a suffix after a trailing slash",
    path: path!,
    page: page!,
    answer: "refused",
  })),
  ...[
    ["//operator", "/operator"],
    ["//api/operator/domains", "/api/operator/domains"],
    ["/settings//eve", "/settings/eve"],
    ["/api//admin/eve/governance", "/api/admin/eve/governance"],
  ].map(([path, page]): ProtectedRow => ({
    shape: "a repeated slash",
    path: path!,
    page: page!,
    answer: "refused",
  })),
  ...[
    ["/operator;x", "/operator"],
    ["/operator;x/domains", "/operator/domains"],
    ["/api/operator;x/domains", "/api/operator/domains"],
    ["/settings;x/eve", "/settings/eve"],
    ["/settings/eve;x", "/settings/eve"],
    ["/api/admin/eve;x/governance", "/api/admin/eve/governance"],
  ].map(([path, page]): ProtectedRow => ({
    shape: "; inside a segment",
    path: path!,
    page: page!,
    answer: "refused",
  })),
  ...[
    ["/operator%2Fdomains", "/operator/domains"],
    ["/api%2Foperator/domains", "/api/operator/domains"],
    ["/settings%2Feve", "/settings/eve"],
    ["/settings%252Feve", "/settings/eve"],
    ["/api/admin%2Feve/governance", "/api/admin/eve/governance"],
  ].map(([path, page]): ProtectedRow => ({
    shape: "%2F inside a segment",
    path: path!,
    page: page!,
    answer: "refused",
  })),
  ...[
    ["/_next/data/build-id/operator.json", "/operator"],
    ["/_next/data/build-id/operator/domains.json", "/operator/domains"],
    ["/_next/data/build-id/settings/eve.json", "/settings/eve"],
  ].map(([path, page]): ProtectedRow => ({
    shape: "the _next/data form",
    path: path!,
    page: page!,
    answer: "refused",
  })),
  ...["/operator", "/settings/eve"].flatMap((page) =>
    PREFETCH_HEADERS.map((headers): ProtectedRow => ({
      shape: `prefetch header ${Object.keys(headers)[0]} on the plain path`,
      path: page,
      page,
      headers,
      answer: "refused",
    })),
  ),
];

const NEIGHBOURS = [
  "/operators",
  "/operatorx",
  "/Operators",
  "/operators;x",
  "/api/operators",
  "/api/operatorx/domains",
  "/settings/eve-something",
  "/settings/everyone",
  "/settings/eve-something.rsc",
  "/api/admin/evening",
  "/api/admin/evening.segments/_full.segment.rsc",
];

describe.each(MODES)(
  "AL-2910 fix round item 1: one bounded normalization for /operator, /api/operator and Eve, switch $name",
  (mode) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode.name === "on" ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", mode.base);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    it.each(PROTECTED_ROWS.map((row) => [row.shape, row.path, row] as const))(
      "%s: %s is refused like its page on the shared staff address and an organization's address, before any session read",
      async (_shape, _path, row) => {
        expect(row.answer).toBe("refused");
        state.user = { id: USER };
        for (const host of [SHARED_STAFF_HOST, ORGANIZATION_HOST]) {
          const page = await proxy(request(mode, row.page, { host }));
          expect(page.status, `${host} ${row.page}`).not.toBe(200);
          expect(page.status, `${host} ${row.page}`).toBeLessThan(500);
          await expectSameAs(
            await proxy(
              request(mode, row.path, { host, headers: row.headers }),
            ),
            await proxy(request(mode, row.page, { host })),
          );
        }
        expectNoSessionRead();
      },
    );

    it.each(NEIGHBOURS)(
      "lets %s, which only resembles a protected root, through the gate",
      async (path) => {
        expect(isOperatorAreaPath(path)).toBe(false);
        expect(isOperatorApiPath(path)).toBe(false);
        expect(isEvePath(path)).toBe(false);
        state.user = { id: USER };
        const control = path.replace(/operator|eve/i, (word) =>
          "z".repeat(word.length),
        );
        const response = await proxy(
          request(mode, path, { host: SHARED_STAFF_HOST }),
        );
        const ordinary = await proxy(
          request(mode, control, { host: SHARED_STAFF_HOST }),
        );
        expect(response.status).toBe(ordinary.status);
        if (mode.name === "on") {
          await expectSameAs(response, frontRefusal());
        }
      },
    );
  },
);

const UPPER_TENANT = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
const LOWER_TENANT = UPPER_TENANT.toLowerCase();
const MIXED_TENANT = "AaAaAaAa-aAaA-4AaA-8aAa-AaAaAaAaAaAa";

const TENANT_CONTAINED = [
  ["upper case", `/${UPPER_TENANT}/operator`],
  ["lower case", `/${LOWER_TENANT}/operator`],
  ["mixed case", `/${MIXED_TENANT}/operator`],
  ["upper case, an upper-case area", `/${UPPER_TENANT}/OPERATOR`],
  ["upper case, a trailing slash", `/${UPPER_TENANT}/operator/`],
  ["upper case, a deeper path", `/${UPPER_TENANT}/operator/domains/x`],
  ["upper case, an encoded slash", `/${UPPER_TENANT}%2Foperator`],
  ["lower case, an encoded slash", `/${LOWER_TENANT}%2foperator`],
  ["upper case, encoded letters in the area", `/${UPPER_TENANT}/%6Fperator`],
  ["an encoded letter in the id", `/%41${UPPER_TENANT.slice(1)}/operator`],
  [
    "an encoded lower letter in the id",
    `/%61${LOWER_TENANT.slice(1)}/operator`,
  ],
  ["the id encoded twice", `/%2541${UPPER_TENANT.slice(1)}/operator`],
  ["upper case with a sub-role", `/${UPPER_TENANT}~finance/operator`],
  ["an upper-case sub-role", `/${LOWER_TENANT}~FINANCE/operator`],
  ["upper case, .rsc", `/${UPPER_TENANT}/operator.rsc`],
  [
    "upper case, segment prefetch",
    `/${UPPER_TENANT}/operator.segments/_full.segment.rsc`,
  ],
  ["upper case, the operator API", `/${UPPER_TENANT}/api/operator/domains`],
] as const;

describe.each(MODES)(
  "AL-2910 review round 3: an /operator address inside a tenant address in any casing or encoding, switch $name",
  (mode) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode.name === "on" ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", mode.base);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    it.each(TENANT_CONTAINED)(
      "%s: refuses %s with frontNotFound() before any session read, signed out and signed in, on the operations host and off it",
      async (_shape, path) => {
        for (const user of [null, { id: USER }]) {
          state.user = user;
          for (const host of [OPS, "unlisted.example"]) {
            await expectSameAs(
              await proxy(request(mode, path, { host })),
              frontNotFound(),
            );
          }
        }
        expectNoSessionRead();
      },
    );

    it("still holds a direct /operator request to the session and the operator list", async () => {
      const signedOut = await proxy(request(mode, "/operator"));
      expect(signedOut.status).toBe(307);
      state.user = { id: USER };
      const admitted = await proxy(request(mode, "/operator"));
      expect(admitted.status).toBe(200);
      expect(state.rpcCalls).toEqual(["caller_is_platform_operator"]);
    });
  },
);
