import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import {
  donorRequest,
  expectRefused,
  forwarded,
  NAME,
  resetOnMode,
  SITE_A,
  TA,
  UNKNOWN,
} from "./fixtures";

import type { Answer, Init } from "./fixtures";

const GIVING_ENV = {
  GUEST_GIVING_ENABLED: "true",
  TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA",
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_51giving",
};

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
  admissionReads: 0,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Compare the two release-off paths without permitting even a local getUser call. The signed-out SDK could return without making a transport request.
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

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The off-mode assertions distinguish constructing a lookup client from reading a host or admitting a release. All three must remain independently countable.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    state.lookupClients += 1;

    return {
      rpc: (fn: string, args: { p_host: string }) => {
        if (fn === "admit_public_request_v2") {
          state.admissionReads += 1;
          throw new Error("no admission read while the switch is off");
        }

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

type Expected = "pass" | 404 | 503;

const SAME_ORIGIN_POST: Init = {
  method: "POST",
  headers: {
    "content-type": "application/json",
    origin: `http://${SITE_A}`,
  },
  body: "{}",
};

async function loadProxy(givingOpen: boolean) {
  vi.resetModules();

  for (const [key, value] of Object.entries(GIVING_ENV)) {
    vi.stubEnv(key, givingOpen ? value : undefined);
  }

  return (await import("../../../../apps/donor/proxy")).proxy;
}

beforeEach(() => {
  stubSupabasePublicEnv();
  resetOnMode(state);
  state.admissionReads = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each([
  ["unset", undefined],
  ["false", "false"],
  ["empty, read as off", ""],
  ["True, read as off", "True"],
  ["yes, read as off", "yes"],
] as const)("release admission %s", (_switchLabel, releases) => {
  describe.each([
    ["paths unset", undefined],
    ["paths 0", "0"],
    ["paths 1", "1"],
  ] as const)("%s: an organization's name answers as before", (_l, paths) => {
    const nameTenant = paths === "1" ? TA : null;

    function expectPassed(res: Response, label: string) {
      expect(res.status, label).toBe(200);
      expect(res.headers.get("x-middleware-next"), label).toBe("1");
      expect(res.headers.get("cache-control"), label).toBeNull();
      expect(res.headers.get("location"), label).toBeNull();
      expect(res.headers.get("set-cookie"), label).toBeNull();
      expect(forwarded(res, NAME), label).toBe(nameTenant);
      expect(forwarded(res, "x-asym-release-id"), label).toBeNull();
    }

    async function answerOf(
      proxy: Awaited<ReturnType<typeof loadProxy>>,
      host: string,
      path: string,
      init: Init,
      expected: Expected,
    ) {
      vi.stubEnv("PUBLIC_RELEASES_ENABLED", releases);
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);
      const res = await proxy(donorRequest(host, path, init));
      const label = `${init.method ?? "GET"} ${host}${path}`;

      if (expected === "pass") {
        expectPassed(res, label);
      } else {
        await expectRefused(res, label, expected);
      }

      expect(state.sessionReads, label).toBe(0);
    }

    it.each([
      "/",
      "/about-us",
      "/about-us.rsc",
      "/about-us.segments/_tree.segment.rsc",
      "/index.rsc",
      "/about",
      "/faq",
      "/financials",
      "/ways-to-give",
      "/privacy/missing",
    ])(
      "%s, a path only the public catch-all would answer, is the empty 404 with no lookup",
      async (path) => {
        const proxy = await loadProxy(true);
        await answerOf(proxy, SITE_A, path, {}, 404);
        expect(state.admissionReads, path).toBe(0);
        expect(state.lookups, path).toEqual([]);
        expect(state.lookupClients, path).toBe(0);
      },
    );

    it.each(["/help/not-found", "/help/not-found.rsc"])(
      "%s, the application's not-found route, which only Core's names are rewritten to, is the empty 404 with no lookup",
      async (path) => {
        const proxy = await loadProxy(true);
        await answerOf(proxy, SITE_A, path, {}, 404);
        expect(state.admissionReads, path).toBe(0);
        expect(state.lookups, path).toEqual([]);
        expect(state.lookupClients, path).toBe(0);
      },
    );

    it.each<[string, string, Init, Expected]>([
      [SITE_A, "/give/x", {}, 404],
      [SITE_A, "/workers", {}, 404],
      [SITE_A, "/privacy", {}, "pass"],
      [SITE_A, "/checkout", {}, "pass"],
      [SITE_A, "/api/checkout/config", {}, "pass"],
      [SITE_A, "/api/health", {}, "pass"],
      [SITE_A, "/api/donate", SAME_ORIGIN_POST, "pass"],
      [UNKNOWN, "/", {}, 404],
    ])("giving open: %s%s", async (host, path, init, expected) => {
      const proxy = await loadProxy(true);
      await answerOf(proxy, host, path, init, expected);
      expect(state.admissionReads, path).toBe(0);
    });

    it.each<[string, string, Init, Expected]>([
      [SITE_A, "/checkout", {}, 404],
      [SITE_A, "/api/checkout/config", {}, 404],
      [SITE_A, "/privacy", {}, "pass"],
    ])("giving closed: %s%s", async (host, path, init, expected) => {
      const proxy = await loadProxy(false);
      await answerOf(proxy, host, path, init, expected);
      expect(state.admissionReads, path).toBe(0);
    });

    it("an unavailable lookup answers 503", async () => {
      state.answer = () => ({ data: null, error: { message: "down" } });
      const proxy = await loadProxy(true);
      await answerOf(proxy, SITE_A, "/privacy", {}, 503);
      expect(state.admissionReads).toBe(0);
    });

    it("the media route passes to its own handler with no lookup and no name, even while the lookup is down (AL-2680 WP7 4f part 1, N1)", async () => {
      state.answer = () => ({ data: null, error: { message: "down" } });
      const proxy = await loadProxy(true);
      vi.stubEnv("PUBLIC_RELEASES_ENABLED", releases);
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", paths);

      for (const host of [SITE_A, UNKNOWN]) {
        const res = await proxy(donorRequest(host, "/api/media/x"));
        expect(res.status, host).toBe(200);
        expect(res.headers.get("x-middleware-next"), host).toBe("1");
        expect(res.headers.get("x-robots-tag"), host).toBeNull();
        expect(res.headers.get("set-cookie"), host).toBeNull();
        expect(forwarded(res, NAME), host).toBeNull();
        expect(forwarded(res, "x-asym-release-id"), host).toBeNull();
      }

      expect(state.lookups).toEqual([]);
      expect(state.admissionReads).toBe(0);
      expect(state.sessionReads).toBe(0);
    });
  });
});
