import type { Database } from "@asym/database/types";
import type { CookieMethodsServer } from "@supabase/ssr";
import type { SupabaseClientOptions } from "@supabase/supabase-js";
import { createAuthRequests } from "../../auth/next-auth-request";
import { callerFetch } from "./admin/organization-funds-fixture";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Council on the joined release, JB13: `getAuthContext` authenticates a
 * request's `Authorization: Bearer` token before its cookies, so the client a
 * handler reads with must act as that same credential. These five handlers
 * read on a cookie-only client: a bearer-only request read as nobody, and a
 * request with one person's bearer and another person's cookies read as the
 * cookie's person. Each must read with the bearer when there is one (the
 * bearer-first request client), sending the resolved scope, and with the
 * cookies otherwise (the metrics route keeping its own cookie refresh).
 */

const BEARER = "token-of-the-person-resolved";

const OTHER_COOKIE = {
  name: "sb-example-auth-token",
  value: `base64-${Buffer.from(
    JSON.stringify({
      access_token: "other-person",
      refresh_token: "refresh",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    }),
  ).toString("base64url")}`,
};

const TENANT = "00000000-0000-4000-8000-0000000000d1";
const ROW = "00000000-0000-4000-8000-00000000d0d1";
const USER = "00000000-0000-4000-9000-0000000000d1";

const h = vi.hoisted(() => ({
  clients: new Array<{
    headers: Record<string, string>;
    cookies: { name: string; value: string }[];
  }>(),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The bearer precedence check inspects the headers and cookie callback at client construction, before a handler can skip I/O.
vi.mock("@supabase/ssr", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@supabase/ssr")>();

  return {
    ...sdk,
    createServerClient: (
      url: string,
      key: string,
      options: SupabaseClientOptions<"public"> & {
        cookies: CookieMethodsServer;
      },
    ) => {
      const headers = options.global?.headers;

      const cookies = options.cookies.getAll();

      if (cookies instanceof Promise) {
        throw new TypeError("Unexpected asynchronous cookie jar");
      }

      h.clients.push({
        headers: headers ?? {},
        cookies: (cookies ?? []).map(({ name, value }) => ({ name, value })),
      });

      return sdk.createServerClient<Database>(url, key, options);
    },
  };
});

const requests = createAuthRequests();
const POST_ID = "11111111-2222-4333-8444-555555555555";

type Call = (headers: Record<string, string>) => Promise<Response | undefined>;

const handlers: [string, Call][] = [
  [
    "feed preferences",
    async (headers) => {
      const { GET } =
        await import("../../../../packages/api/src/feed-preferences/index");

      return await GET(
        new Request("http://localhost/api/feed-preferences", { headers }),
      );
    },
  ],
  [
    "a post's comments",
    async (headers) => {
      const { GET } =
        await import("../../../../packages/api/src/posts/comments");

      return await GET(
        new NextRequest(`http://localhost/api/posts/${POST_ID}/comments`, {
          headers,
        }),
        { params: Promise.resolve({ postId: POST_ID }) },
      );
    },
  ],
  [
    "a reaction",
    async (headers) => {
      const { createReactionRouteHandlers } =
        await import("../../../../packages/api/src/posts/reaction-route-handlers");

      const config: Parameters<typeof createReactionRouteHandlers>[0]["apply"] =
        {
          kind: "like",
          failureMessage: "failed",
        };

      const { POST } = createReactionRouteHandlers({
        apply: config,
        remove: config,
      });

      return await POST(
        new NextRequest(`http://localhost/api/posts/${POST_ID}/like`, {
          method: "POST",
          headers,
        }),
        { params: Promise.resolve({ postId: POST_ID }) },
      );
    },
  ],
  [
    "a missionary's metrics, with no service-key client",
    async (headers) => {
      const { GET } =
        await import("../../../../packages/api/src/missionaries/metrics");

      return await GET(
        new NextRequest("http://localhost/api/missionaries/m-1/metrics", {
          headers,
        }),
        { params: Promise.resolve({ id: "m-1" }) },
      );
    },
  ],
];

const transport = vi.fn<typeof fetch>();

async function invoke(
  name: string,
  call: Call,
  headers: Record<string, string>,
) {
  const token = headers.authorization ? BEARER : "other-person";
  const role = name === "feed preferences" ? "donor" : "staff";

  const userId =
    token === BEARER ? USER : "00000000-0000-4000-9000-0000000000d2";

  const dispatch = callerFetch(
    {
      userId,
      email: null,
      profileId: "00000000-0000-4000-8000-0000000000d9",
      tenantId: TENANT,
      assignmentId: ROW,
      role,
      staffRole: role === "staff" ? "development" : null,
      isTenantAdmin: role === "staff",
      revision: "1",
    },
    async (url, request) => {
      const operation = `${request.method} ${url.pathname}`;

      const expected = new Map([
        ["feed preferences", ["POST /rest/v1/rpc/donor_own_feed_context"]],
        ["a post's comments", ["GET /rest/v1/posts"]],
        ["a reaction", ["POST /rest/v1/rpc/react_to_ministry_update"]],
        [
          "a missionary's metrics, with no service-key client",
          [
            "GET /rest/v1/missionaries",
            "POST /rest/v1/rpc/staff_resolve_metrics_worker",
          ],
        ],
      ]);

      if (!expected.get(name)?.includes(operation)) {
        throw new Error(`Unexpected session request ${operation}`);
      }

      return Response.json([]);
    },
    token,
  );

  transport.mockImplementation(async (input, init) => {
    const request = new Request(input, init);

    if (new URL(request.url).origin !== "https://example.supabase.co") {
      throw new Error("Unexpected session destination");
    }

    return await dispatch(request);
  });

  const input = {
    ...headers,
    host: "localhost:3000",
    "x-asym-role-class": role,
  };

  await requests.inRequest(
    new Request("http://localhost:3000", { headers: input }),
    async () => {
      const response = await call(input);

      if (!response) {
        throw new Error("Missing handler response");
      }

      return response;
    },
  );
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "example-anon-key");
  vi.stubGlobal("fetch", transport);
  h.clients.length = 0;
});

afterEach(async () => {
  try {
    await requests.settle();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }

  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected session transport", { cause: result.value });
    }
  }
});

/** The session clients the handler built to read with. */
function sessionClients(count = 1) {
  expect(h.clients.length).toBeGreaterThan(0);

  expect(h.clients).toHaveLength(count);
  expect(h.clients.at(-1)?.headers).toMatchObject({
    "x-asym-tenant": TENANT,
    "x-asym-assignment": ROW,
  });

  return h.clients;
}

describe("a handler reads as the credential the request was authenticated with", () => {
  it.each(handlers)(
    "%s: a bearer-only request reads as the bearer, with the resolved scope",
    async (_handler, call) => {
      await invoke(_handler, call, { authorization: `Bearer ${BEARER}` });

      for (const client of sessionClients()) {
        expect(client.headers.Authorization).toBe(`Bearer ${BEARER}`);
        expect(client.headers).toMatchObject({
          "x-asym-tenant": TENANT,
          "x-asym-assignment": ROW,
        });
      }
    },
  );

  it.each(handlers)(
    "%s: a bearer for one person and cookies for another read as the bearer's person, never the cookies'",
    async (_handler, call) => {
      await invoke(_handler, call, {
        authorization: `Bearer ${BEARER}`,
        cookie: `${OTHER_COOKIE.name}=${OTHER_COOKIE.value}`,
      });

      for (const client of sessionClients()) {
        expect(client.headers.Authorization).toBe(`Bearer ${BEARER}`);
        expect(client.cookies).toEqual([]);
      }
    },
  );

  it.each(handlers)(
    "%s: a request with cookies only still reads as its cookie session",
    async (_handler, call) => {
      await invoke(_handler, call, {
        cookie: `${OTHER_COOKIE.name}=${OTHER_COOKIE.value}`,
      });

      for (const client of sessionClients(2)) {
        expect(client.headers.Authorization).toBeUndefined();
        expect(client.cookies).toEqual([OTHER_COOKIE]);
      }
    },
  );
});
