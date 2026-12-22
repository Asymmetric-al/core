import {
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import {
  donorRequest,
  hostRow,
  resetOnMode,
  TA,
} from "./donor-admission/fixtures";

import type { AdmissionState } from "./donor-admission/fixtures";

const MEMBER_BEARER = "member-bearer-token";
const ASSET = "00000000-0000-4000-8000-000000000001";
const ACTIVE = "active.hope-mission.org";

type MediaAdmissionState = AdmissionState & {
  handlingMedia: boolean;
  handlerTokens: (string | null)[];
  handlerAuthorization: (string | null)[];
  mediaAdmissions: string[];
};

const state = vi.hoisted<MediaAdmissionState>(() => ({
  userId: null,
  rows: [],
  refreshCookie: false,
  sessionReads: 0,
  lookups: [],
  lookupClients: 0,
  offMode: false,
  answer: () => ({ data: [], error: null }),
  handlingMedia: false,
  handlerTokens: [],
  handlerAuthorization: [],
  mediaAdmissions: [],
}));

const mediaRpc = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = postgrestRequestUrl(input);

  if (
    url.origin !== "https://example.supabase.co" ||
    init?.method !== "POST" ||
    url.search
  ) {
    throw new Error(`Unexpected media request: ${url.pathname}`);
  }

  if (url.pathname === "/rest/v1/rpc/admit_public_media") {
    const args = await parsePostgrestJsonBody(
      init,
      z.strictObject({ p_host: z.string(), p_asset_id: z.literal(ASSET) }),
    );

    state.mediaAdmissions.push(args.p_host);

    return Response.json([]);
  }

  if (
    url.pathname !== "/rest/v1/rpc/resolve_verified_host" &&
    url.pathname !== "/rest/v1/rpc/admit_public_request_v2"
  ) {
    throw new Error(`Unexpected media RPC: ${url.pathname}`);
  }

  const args = await parsePostgrestJsonBody(
    init,
    z.strictObject({
      p_host: z.string(),
      p_path: z.string().nullable().optional(),
    }),
  );

  state.lookups.push(args.p_host);
  const answer = state.answer(args.p_host, state.lookups.length);

  return answer.error === null
    ? Response.json(answer.data)
    : Response.json(answer.error, { status: 400 });
});

beforeEach(() => {
  vi.stubGlobal("fetch", mediaRpc);

  return stubSupabasePublicEnv();
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Record the media handler's authorization at SSR construction and tokens passed to getUser. A credential removed before transport would otherwise hide an attempted session read.
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: { global?: { headers: Record<string, string> } },
  ) => {
    if (state.handlingMedia) {
      state.handlerAuthorization.push(
        options.global?.headers.Authorization ?? null,
      );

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
    }

    return {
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
    };
  },
  parseCookieHeader: () => [],
}));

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

  state.handlingMedia = true;
  let answered: Response;

  try {
    answered = await mediaGet(handled, {
      params: Promise.resolve({ assetId }),
    });
  } finally {
    state.handlingMedia = false;
  }

  return {
    status: answered.status,
    cacheControl: answered.headers.get("cache-control"),
    vary: answered.headers.get("vary"),
    robots: answered.headers.get("x-robots-tag"),
    body: await answered.text(),
  };
}

const forwardedCredentials: {
  authorization: string | null;
  cookie: string | null;
}[] = [];

const ROUTE_REFUSAL = {
  status: 404,
  cacheControl: "no-store",
  vary: "Host",
  robots: null,
  body: "",
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  const failure = mediaRpc.mock.settledResults.find(
    (result) => result.type !== "fulfilled",
  );

  if (failure) {
    throw new Error("Unhandled media admission read", { cause: failure });
  }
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
        await expect(
          throughTheDonorApp({}, request),
          JSON.stringify(request),
        ).resolves.toEqual(ROUTE_REFUSAL);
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
        await expect(
          throughTheDonorApp({}, request),
          JSON.stringify(request),
        ).resolves.toEqual(ROUTE_REFUSAL);
      }

      expect(state.mediaAdmissions).toEqual([]);

      state.answer = () => ({ data: [], error: null });
      await expect(
        throughTheDonorApp({}, { host: "unknown.hope-mission.org" }),
      ).resolves.toEqual(ROUTE_REFUSAL);
      expect(state.lookups).toEqual([]);
      expect(state.mediaAdmissions).toEqual(["unknown.hope-mission.org"]);
    });
  },
);
