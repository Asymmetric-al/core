import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  donorRequest,
  hostRow,
  resetOnMode,
  TA,
} from "./donor-admission/fixtures";

import type { Answer } from "./donor-admission/fixtures";

const MEMBER_BEARER = "member-bearer-token";
const ASSET = "00000000-0000-4000-8000-000000000001";
const ACTIVE = "active.hope-mission.org";

const state = vi.hoisted(() => ({
  userId: null as string | null,
  rows: [] as unknown[],
  refreshCookie: false,
  sessionReads: 0,
  lookups: [] as string[],
  lookupClients: 0,
  offMode: false,
  answer: (() => ({ data: [], error: null })) as (
    host: string,
    callIndex: number,
  ) => Answer,
  handlerTokens: [] as Array<string | null>,
  handlerAuthorization: [] as Array<string | null>,
  mediaAdmissions: [] as string[],
}));

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "https://example.supabase.co",
    key: "anon-key",
    keyType: "anon",
  }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => {
        state.sessionReads += 1;

        return { data: { user: null } };
      },
      signOut: async () => ({ error: null }),
    },
    rpc: async (fn: string) => {
      throw new Error(fn);
    },
  }),
  parseCookieHeader: () => [],
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: (fn: string, args: { p_host: string }) => {
      if (fn === "admit_public_media") {
        state.mediaAdmissions.push(args.p_host);

        return {
          abortSignal: () => Promise.resolve({ data: [], error: null }),
        };
      }

      if (fn !== "resolve_verified_host" && fn !== "admit_public_request_v2") {
        throw new Error(fn);
      }

      state.lookups.push(args.p_host);
      const answer = state.answer(args.p_host, state.lookups.length);

      return { abortSignal: () => Promise.resolve(answer) };
    },
  }),
}));

vi.mock(
  "../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("../../../packages/api/src/shared/request-session-client")
      >();

    return {
      ...original,
      createRequestSessionClient: async (request: Request) => {
        state.handlerAuthorization.push(request.headers.get("authorization"));

        return {
          auth: {
            getUser: async (token?: string) => {
              state.handlerTokens.push(token ?? null);

              return token === MEMBER_BEARER
                ? { data: { user: { id: "member" } }, error: null }
                : { data: { user: null }, error: null };
            },
          },
          rpc: async () => ({
            data: null,
            error: { message: "member media read" },
          }),
        };
      },
    };
  },
);

vi.mock("@asym/lib/monitoring/sentry", () => ({ captureError: vi.fn() }));

const donor = await import("../../../apps/donor/proxy");
const { GET: mediaGet } = await import("@asym/api/media/route");

function handlerRequest(sent: NextRequest, proxied: Response): NextRequest {
  const listed = proxied.headers.get("x-middleware-override-headers");
  const headers = new Headers(listed === null ? sent.headers : undefined);

  if (listed !== null) {
    for (const name of listed.split(",").map((entry) => entry.trim())) {
      const value = proxied.headers.get(`x-middleware-request-${name}`);

      if (name && value !== null) {
        headers.set(name, value);
      }
    }
  }

  return new NextRequest(sent.url, { headers });
}

async function throughTheDonorApp(
  headers: Record<string, string>,
  { host = ACTIVE, assetId = ASSET, query = "" } = {},
) {
  const sent = donorRequest(host, `/api/media/${assetId}${query}`, {
    headers,
  });

  const proxied = await donor.proxy(sent);
  expect(proxied.headers.get("x-middleware-next")).toBe("1");
  expect(proxied.headers.get("x-robots-tag")).toBeNull();
  const handled = handlerRequest(sent, proxied);
  forwardedCredentials.push({
    authorization: handled.headers.get("authorization"),
    cookie: handled.headers.get("cookie"),
  });

  const answered = await mediaGet(handled, {
    params: Promise.resolve({ assetId }),
  });

  return {
    status: answered.status,
    cacheControl: answered.headers.get("cache-control"),
    vary: answered.headers.get("vary"),
    robots: answered.headers.get("x-robots-tag"),
    body: await answered.text(),
  };
}

const forwardedCredentials: Array<{
  authorization: string | null;
  cookie: string | null;
}> = [];

const ROUTE_REFUSAL = {
  status: 404,
  cacheControl: "no-store",
  vary: "Host",
  robots: null,
  body: "",
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(["off", "on"] as const)(
  "routing mode %s: nothing on an organization's name carries a credential to an anonymous path (AL-2671)",
  (mode) => {
    beforeEach(() => {
      if (mode === "on") {
        resetOnMode(state);
      } else {
        vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
      }

      state.sessionReads = 0;
      state.lookups = [];
      state.handlerTokens = [];
      state.handlerAuthorization = [];
      state.mediaAdmissions = [];
      forwardedCredentials.length = 0;
      state.answer = (host) =>
        host === ACTIVE ? hostRow(TA) : { data: [], error: null };
    });

    it("the media handler answers a valid bearer and a session cookie exactly as it answers a caller with none", async () => {
      const none = await throughTheDonorApp({});

      const credentialed = await throughTheDonorApp({
        authorization: `Bearer ${MEMBER_BEARER}`,
        cookie: "sb-example-auth-token=member; consent=yes",
      });

      expect(credentialed).toEqual(none);
      expect(none.status).toBe(404);
      expect(state.handlerAuthorization).toEqual([]);
      expect(state.handlerTokens).toEqual([]);
      expect(state.sessionReads).toBe(0);
      expect(forwardedCredentials).toEqual([
        { authorization: null, cookie: null },
        { authorization: null, cookie: "consent=yes" },
      ]);
    });

    it("with public releases off, every media request is the route's own 404 even while the name lookup is down: the proxy looks nothing up (N1)", async () => {
      vi.stubEnv("PUBLIC_RELEASES_ENABLED", "false");
      state.answer = () => ({ data: null, error: { message: "down" } });

      for (const request of [
        {},
        { assetId: "not-a-uuid" },
        { query: "?variant=w4000" },
        { host: "unknown.hope-mission.org" },
      ]) {
        expect(
          await throughTheDonorApp({}, request),
          JSON.stringify(request),
        ).toEqual(ROUTE_REFUSAL);
      }

      expect(state.lookups).toEqual([]);
      expect(state.mediaAdmissions).toEqual([]);
    });

    it("with public releases on, a malformed request is refused by the route before any lookup, and a refused name gets the route's own refusal, not the proxy's (N1)", async () => {
      vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
      state.answer = () => ({ data: null, error: { message: "down" } });

      for (const request of [
        { assetId: "not-a-uuid" },
        { query: "?variant=original" },
      ]) {
        expect(
          await throughTheDonorApp({}, request),
          JSON.stringify(request),
        ).toEqual(ROUTE_REFUSAL);
      }

      expect(state.mediaAdmissions).toEqual([]);

      state.answer = () => ({ data: [], error: null });
      expect(
        await throughTheDonorApp({}, { host: "unknown.hope-mission.org" }),
      ).toEqual(ROUTE_REFUSAL);
      expect(state.lookups).toEqual([]);
      expect(state.mediaAdmissions).toEqual(["unknown.hope-mission.org"]);
    });
  },
);
