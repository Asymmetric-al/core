import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  expectNoAreaHeaders,
  NO_SESSION_READS,
  expectSameAs,
  installProxyHarness,
  MODES,
  OPS,
  PROTECTED_CACHE,
  request,
  SESSION_CACHE,
  state,
  TENANT,
  USER,
} from "./operator-area-proxy-harness";
import { isCoreName } from "../../../../packages/auth/core-names";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Operator admission must distinguish a failed list RPC from a negative answer and preserve refresh headers only after the host gate permits a session.
vi.mock("@supabase/ssr", async () =>
  (await import("./operator-area-proxy-harness")).supabaseSsrModule(),
);

const lookupHost = vi.fn<typeof fetch>(async () => {
  throw new Error("The operator proxy cannot consult a remote host directory");
});

beforeEach(() => {
  vi.stubGlobal("fetch", lookupHost);
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (lookupHost.mock.calls.length > 0) {
    throw new Error("Operator admission relied on a network lookup");
  }
});

const { proxy } = await import("../../../../apps/admin/proxy");

const { frontNotFound, frontRefusal, signFrontStamp } =
  await import("../../../../packages/auth/front");

installProxyHarness();

describe.each(MODES)(
  "AL-2675 WP2c part 2a, T2: the admin proxy's admission of /operator, switch $name",
  (mode) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode.name === "on" ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", mode.base);
      vi.spyOn(console, "error").mockReturnValue(undefined);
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
        expect(state).toMatchObject(NO_SESSION_READS);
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

        expect(state).toMatchObject(NO_SESSION_READS);
      },
    );

    it("refuses the front's own stamped request for /operator (an organization's name) with frontNotFound()", async () => {
      const origin = "https://one.example.test";
      const stamp = await signFrontStamp(origin, "/admin", state.stampKey);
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
      expect(state).toMatchObject(NO_SESSION_READS);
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

      expect(state).toMatchObject(NO_SESSION_READS);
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
      expect(state).toMatchObject(NO_SESSION_READS);
    });

    it("refuses every host while OPERATIONS_NAMES is unset", async () => {
      vi.stubEnv("OPERATIONS_NAMES", "");
      await expectSameAs(
        await proxy(request(mode, "/operator")),
        frontNotFound(),
      );
      expect(state).toMatchObject(NO_SESSION_READS);
    });

    it.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])(
      "refuses %s on a listed host with frontNotFound() before any session read",
      async (method) => {
        state.user = { id: USER };
        await expectSameAs(
          await proxy(request(mode, "/operator", { method })),
          frontNotFound(),
        );
        expect(state).toMatchObject(NO_SESSION_READS);
      },
    );

    it("answers 503, empty and no-store, when the Supabase configuration is missing, building no client", async () => {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
      let response = await proxy(request(mode, "/operator"));
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      await expect(response.text()).resolves.toBe("");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", undefined);
      response = await proxy(request(mode, "/operator"));
      expect(response.status).toBe(503);
      expect(state).toMatchObject(NO_SESSION_READS);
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
      };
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
      await expect(response.text()).resolves.toBe("");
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
        state.listAnswer = answer;
        const response = await proxy(request(mode, "/operator"));
        expect(response.status).toBe(503);
        expect(response.headers.get("cache-control")).toBe("no-store");
        await expect(response.text()).resolves.toBe("");
        expectNoAreaHeaders(response);
      },
    );

    it("answers 503 when the list read throws", async () => {
      state.user = { id: USER };
      state.rpcThrows = true;
      const response = await proxy(request(mode, "/operator"));
      expect(response.status).toBe(503);
      await expect(response.text()).resolves.toBe("");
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
      const stamp = await signFrontStamp(origin, "/admin", state.stampKey);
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
      expect(state).toMatchObject(NO_SESSION_READS);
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
      expect(state).toMatchObject(NO_SESSION_READS);
    });

    it("answers 401 JSON no-store for an unauthenticated /api/operator/domains request, 404 for a non-operator, and admits an operator GET and same-origin POST stripped", async () => {
      const anonRes = await proxy(request(mode, "/api/operator/domains"));
      expect(anonRes.status).toBe(401);
      expect(anonRes.headers.get("cache-control")).toBe(PROTECTED_CACHE);
      expect(anonRes.headers.get("referrer-policy")).toBe("no-referrer");
      await expect(anonRes.json()).resolves.toEqual({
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
      vi.spyOn(console, "error").mockReturnValue(undefined);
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

      expect(state).toMatchObject(NO_SESSION_READS);
    });

    it.each([
      `/${TENANT}/api/operator/mfa`,
      `/${TENANT}~finance/api/operator/history`,
      `/${TENANT}/api/%6Fperator/mfa`,
    ])(
      "refuses the routes inside a tenant address (%s) with frontNotFound(), before any session read",
      async (path) => {
        await expectSameAs(await proxy(request(mode, path)), frontNotFound());
        expect(state).toMatchObject(NO_SESSION_READS);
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
      expect(state).toMatchObject(NO_SESSION_READS);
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
        expect(state).toMatchObject(NO_SESSION_READS);
      },
    );
  },
);
