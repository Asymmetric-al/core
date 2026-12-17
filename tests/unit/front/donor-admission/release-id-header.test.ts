import {
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import { donorRequest, forwarded, resetOnMode, SITE_A } from "./fixtures";

import type { Answer } from "./fixtures";

const RELEASE_ID = "x-asym-release-id";
const FORGED = "00000000-0000-4000-8000-0000000000ff";

const state = vi.hoisted(() => ({
  userId: null as string | null,
  rows: [] as unknown[],
  refreshCookie: true,
  sessionReads: 0,
  lookups: [] as string[],
  lookupClients: 0,
  offMode: false,
  answer: (() => ({ data: [], error: null })) as (
    host: string,
    callIndex: number,
  ) => Answer,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: A public path must never ask for a user while stripping a forged release ID. An empty session can answer getUser locally, invisible to the name lookup transport.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => {
        state.sessionReads += 1;

        return { data: { user: null } };
      },
    },
    rpc: async (fn: string) => {
      throw new Error(fn);
    },
  }),
}));

const donorModule = await import("../../../../apps/donor/proxy");

const resolveSite = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = postgrestRequestUrl(input);

    if (
      url.href !==
        "https://example.supabase.co/rest/v1/rpc/resolve_verified_host" ||
      init?.method !== "POST"
    ) {
      throw new Error(`Unexpected release lookup: ${url.pathname}`);
    }

    const { p_host: host } = await parsePostgrestJsonBody(
      init,
      z.strictObject({ p_host: z.literal(SITE_A) }),
    );

    state.lookups.push(host);
    const answer = state.answer(host, state.lookups.length);

    return answer.error === null
      ? Response.json(answer.data)
      : Response.json(answer.error, { status: 400 });
  },
);

beforeEach(() => {
  stubSupabasePublicEnv();
  vi.stubGlobal("fetch", resolveSite);
  resetOnMode(state);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  const failure = resolveSite.mock.settledResults.find(
    (result) => result.type !== "fulfilled",
  );

  if (failure) {
    throw new Error("Release header probe made an invalid read", {
      cause: failure,
    });
  }
});

describe.each([
  ["unset", undefined],
  ["false", "false"],
] as const)(
  "release admission %s: a client-sent x-asym-release-id never reaches the app on an organization's name",
  (_label, releases) => {
    describe.each([
      ["paths off", undefined],
      ["paths on", "1"],
    ] as const)("%s", (_paths, paths) => {
      beforeEach(() => {
        vi.stubEnv("PUBLIC_RELEASES_ENABLED", releases);
        vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);
      });

      it.each(["/privacy", "/terms", "/help/about", "/api/health"])(
        "%s is forwarded without it",
        async (path) => {
          const res = await donorModule.proxy(
            donorRequest(SITE_A, path, { headers: { [RELEASE_ID]: FORGED } }),
          );

          expect(res.headers.get("x-middleware-next"), path).toBe("1");
          expect(forwarded(res, RELEASE_ID), path).toBeNull();
          expect(state.lookups, path).toEqual([SITE_A]);
          expect(state.sessionReads, path).toBe(0);
        },
      );
    });
  },
);
