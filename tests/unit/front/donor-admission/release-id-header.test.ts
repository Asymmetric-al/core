import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
    },
    rpc: async (fn: string) => {
      throw new Error(fn);
    },
  }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    state.lookupClients += 1;

    return {
      rpc: (fn: string, args: { p_host: string }) => {
        if (fn !== "resolve_verified_host") {
          throw new Error(fn);
        }

        state.lookups.push(args.p_host);
        const answer = state.answer(args.p_host, state.lookups.length);

        return { abortSignal: () => Promise.resolve(answer) };
      },
    };
  },
}));

const donorModule = await import("../../../../apps/donor/proxy");

beforeEach(() => {
  resetOnMode(state);
});

afterEach(() => {
  vi.unstubAllEnvs();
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
