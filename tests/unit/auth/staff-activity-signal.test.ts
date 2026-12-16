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

const session = vi.hoisted(() => ({
  rpc: vi.fn<
    (
      name: string,
      args: { p_touch?: boolean; p_tenant_id?: string | null },
    ) => Promise<{ data: object; error: null }>
  >(),
  signOut: vi.fn(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The activity tests must distinguish a cookie limit check from a renewal when a bearer is also present, without changing any real staff session.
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
const cookie = "sb-local-db-auth-token.0=fixture; asym-session=fixture";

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

  session.rpc.mockReset().mockResolvedValue({
    data: {
      state: "active",
      user_id: "user",
      session_id: "session",
      proof: null,
    },
    error: null,
  });
  session.signOut.mockReset().mockResolvedValue({ error: null });
  bearer.mockReset().mockResolvedValue({
    state: "active",
    user_id: "user",
    session_id: "session",
    proof: null,
  });

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  assert.deepEqual(unexpected.splice(0), []);
});

type Kind = {
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};

const sameOrigin = (host: string) => ({
  origin: `http://${host}`,
  "sec-fetch-site": "same-origin",
  "sec-fetch-mode": "cors",
  "sec-fetch-dest": "empty",
});

const signal = (host: string) => ({
  ...sameOrigin(host),
  "x-asym-activity": "1",
});

function kinds(host: string): [string, Kind, boolean][] {
  return [
    [
      "a document load",
      {
        path: "/dashboard",
        headers: {
          "sec-fetch-site": "none",
          "sec-fetch-mode": "navigate",
          "sec-fetch-dest": "document",
          "sec-fetch-user": "?1",
        },
      },
      false,
    ],
    [
      "a static prefetch as Proxy sees it",
      {
        path: "/dashboard",
        headers: { ...sameOrigin(host), "next-url": "/" },
      },
      false,
    ],
    [
      "a runtime prefetch whose Flight headers reached Proxy",
      {
        path: "/dashboard",
        headers: {
          ...sameOrigin(host),
          "next-url": "/",
          "next-router-prefetch": "3",
        },
      },
      false,
    ],
    [
      "a router refresh",
      {
        path: "/dashboard",
        headers: {
          ...sameOrigin(host),
          "next-url": "/dashboard",
          "next-router-state-tree": "%5B%22%22%5D",
        },
      },
      false,
    ],
    [
      "a client read",
      { path: "/api/admin/workers", headers: sameOrigin(host) },
      false,
    ],
    [
      "a refetch when the window is shown again",
      { path: "/api/admin/workers", headers: sameOrigin(host) },
      false,
    ],
    [
      "a timer's read of the deadlines",
      { path: "/api/auth/activity", headers: signal(host) },
      false,
    ],
    [
      "a server action",
      {
        path: "/dashboard",
        method: "POST",
        headers: {
          ...sameOrigin(host),
          "next-action": "0123456789abcdef",
          "content-type": "text/plain;charset=UTF-8",
        },
        body: "[]",
      },
      false,
    ],
    [
      "a write to the app's own API",
      {
        path: "/api/admin/workers",
        method: "POST",
        headers: { ...signal(host), "content-type": "application/json" },
        body: "{}",
      },
      false,
    ],
    [
      "the activity signal without its header",
      {
        path: "/api/auth/activity",
        method: "POST",
        headers: sameOrigin(host),
      },
      false,
    ],
    [
      "the activity signal with a header value other than 1",
      {
        path: "/api/auth/activity",
        method: "POST",
        headers: { ...sameOrigin(host), "x-asym-activity": "true" },
      },
      false,
    ],
    [
      "the activity signal sent with PUT",
      { path: "/api/auth/activity", method: "PUT", headers: signal(host) },
      false,
    ],
    [
      "a POST below the activity path",
      {
        path: "/api/auth/activity/extra",
        method: "POST",
        headers: signal(host),
      },
      false,
    ],
    [
      "the activity signal from a sibling site that names this origin",
      {
        path: "/api/auth/activity",
        method: "POST",
        headers: { ...signal(host), "sec-fetch-site": "same-site" },
      },
      false,
    ],
    [
      "the activity signal from another site",
      {
        path: "/api/auth/activity",
        method: "POST",
        headers: {
          origin: "https://elsewhere.example",
          "sec-fetch-site": "cross-site",
          "x-asym-activity": "1",
        },
      },
      false,
    ],
    [
      "the activity signal from another site that sends no Fetch Metadata",
      {
        path: "/api/auth/activity",
        method: "POST",
        headers: {
          origin: "https://elsewhere.example",
          "x-asym-activity": "1",
        },
      },
      false,
    ],
    [
      "the activity signal with neither Fetch Metadata nor Origin",
      {
        path: "/api/auth/activity",
        method: "POST",
        headers: { "x-asym-activity": "1" },
      },
      false,
    ],
    [
      "the activity signal, same-origin by Fetch Metadata",
      { path: "/api/auth/activity", method: "POST", headers: signal(host) },
      true,
    ],
    [
      "the activity signal, same-origin by Origin where Fetch Metadata is absent",
      {
        path: "/api/auth/activity",
        method: "POST",
        headers: { origin: `http://${host}`, "x-asym-activity": "1" },
      },
      true,
    ],
  ];
}

const REFUSED_BEFORE_THE_CHECK = new Set([
  "the activity signal from another site",
  "the activity signal from another site that sends no Fetch Metadata",
  "the activity signal with neither Fetch Metadata nor Origin",
]);

function touches(): boolean[] {
  return session.rpc.mock.calls.flatMap(([name, args]) =>
    name === "check_staff_session" ? [args.p_touch !== false] : [],
  );
}

describe.each([false, true])(
  "only a person's activity signal renews the idle limit, paths=%s",
  (on) => {
    const host = "admin.localhost";

    it.each(kinds(host))("%s", async (label, kind, renews) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", on ? "1" : undefined);

      const response = await gate(
        new NextRequest(`http://${host}${kind.path}`, {
          method: kind.method ?? "GET",
          headers: { host, cookie, ...kind.headers },
          body: kind.body,
        }),
      );

      const refused = REFUSED_BEFORE_THE_CHECK.has(label);

      const admittedStatus = kind.path === "/dashboard" ? 307 : 200;

      expect(response.status).toBe(refused ? 403 : admittedStatus);

      expect(touches()).toEqual(refused ? [] : [renews]);
      expect(
        session.rpc.mock.calls.filter(
          ([name]) => name === "check_staff_session",
        ),
      ).toEqual(
        refused
          ? []
          : [["check_staff_session", { p_tenant_id: null, p_touch: renews }]],
      );
    });
  },
);

describe("a bearer caller renews only with the activity signal", () => {
  const claims = Buffer.from(
    JSON.stringify({ role: "authenticated" }),
  ).toString("base64url");

  const authorization = `Bearer fixture.${claims}.signature`;
  const host = "admin.localhost";

  it.each([
    ["a read of its API", "/api/admin/reports", "GET", {}, false],
    [
      "an Eve request",
      "/eve/v1/session",
      "POST",
      { origin: `http://${host}`, "content-type": "application/json" },
      false,
    ],
    [
      "the activity signal without its header",
      "/api/auth/activity",
      "POST",
      { origin: `http://${host}` },
      false,
    ],
    [
      "the activity signal with no Origin",
      "/api/auth/activity",
      "POST",
      { "x-asym-activity": "1" },
      false,
    ],
    [
      "the activity signal naming this origin",
      "/api/auth/activity",
      "POST",
      { origin: `http://${host}`, "x-asym-activity": "1" },
      true,
    ],
  ] as const)("%s", async (_label, path, method, headers, renews) => {
    await gate(
      new NextRequest(`http://${host}${path}`, {
        method,
        headers: { host, authorization, ...headers },
        body: method === "POST" && path.startsWith("/eve/") ? "{}" : undefined,
      }),
    );
    expect(bearer).toHaveBeenCalledWith(expect.any(String), null, renews);
  });
});

const userClaims = Buffer.from(
  JSON.stringify({ role: "authenticated" }),
).toString("base64url");

const userBearer = `Bearer fixture.${userClaims}.signature`;

describe("a request the activity handler does not answer renews nothing", () => {
  const host = "admin.localhost";

  it.each([
    ["a bearer", { authorization: userBearer }],
    ["a cookie", { cookie }],
    ["a bearer and a cookie", { authorization: userBearer, cookie }],
  ])(
    "the signal at an organization's address with %s is answered 404 by Proxy",
    async (_label, credentials) => {
      const response = await gate(
        new NextRequest(`http://${host}/${tenant}/api/auth/activity`, {
          method: "POST",
          headers: { host, ...signal(host), ...credentials },
        }),
      );

      expect(response.status).toBe(404);
      expect(touches()).not.toContain(true);

      for (const call of bearer.mock.calls) {
        expect(call[2]).toBe(false);
      }
    },
  );

  it.each([
    ["a bearer", { authorization: userBearer }],
    ["a cookie", { cookie }],
  ])(
    "the signal on an organization's name with %s, which the handler refuses",
    async (_label, credentials) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      const named = "give-hope-demo.localhost";
      await gate(
        new NextRequest(`http://${named}/api/auth/activity`, {
          method: "POST",
          headers: { host: named, ...signal(named), ...credentials },
        }),
        { nameTenantId: tenant, nameGeneration: 1 },
      );
      expect(touches()).not.toContain(true);

      for (const call of bearer.mock.calls) {
        expect(call[2]).toBe(false);
      }
    },
  );
});

describe("Proxy renews only the credential the activity handler reads", () => {
  const host = "admin.localhost";

  const anon = Buffer.from(JSON.stringify({ role: "anon" })).toString(
    "base64url",
  );

  it.each([
    ["a malformed bearer", "Bearer junk"],
    ["a bearer of another role", `Bearer fixture.${anon}.signature`],
  ])(
    "%s beside a valid cookie: the handler answers on the bearer, so the cookie is not renewed",
    async (_label, authorization) => {
      await gate(
        new NextRequest(`http://${host}/api/auth/activity`, {
          method: "POST",
          headers: { host, ...signal(host), authorization, cookie },
        }),
      );
      expect(touches()).toEqual([false]);
    },
  );

  it("a user's bearer beside a valid cookie: the bearer is renewed and the cookie only checked", async () => {
    await gate(
      new NextRequest(`http://${host}/api/auth/activity`, {
        method: "POST",
        headers: { host, ...signal(host), authorization: userBearer, cookie },
      }),
    );
    expect(bearer).toHaveBeenCalledWith(expect.any(String), null, true);
    expect(touches()).toEqual([false]);
  });
});

describe("an Eve call with a valid bearer", () => {
  const host = "admin.localhost";

  it.each([
    ["alone", {}],
    ["beside a valid cookie", { cookie }],
  ])(
    "%s reaches the Eve handler, not a redirect",
    async (_label, credentials) => {
      const response = await gate(
        new NextRequest(`http://${host}/eve/v1/session`, {
          method: "POST",
          headers: {
            host,
            origin: `http://${host}`,
            "content-type": "application/json",
            authorization: userBearer,
            ...credentials,
          },
          body: "{}",
        }),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(response.headers.get("location")).toBeNull();
    },
  );
});
