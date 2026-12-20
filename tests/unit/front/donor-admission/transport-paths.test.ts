import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import {
  BARE_B,
  D_A,
  D_B,
  donorRequest,
  expectRefused,
  forwarded,
  HOME_A,
  NAME,
  readInstalledNextTransport,
  READY_B,
  resetOnMode,
  SECOND_A,
  SITE_A,
  TA,
  TB,
  UNKNOWN,
  USER_D,
} from "./fixtures";

import type { Answer } from "./fixtures";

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

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Record even local session reads and control refresh writes while Next transport suffixes are normalized, so a rejected segment cannot silently touch Auth.
vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: {
      cookies: {
        setAll: (
          cookies: { name: string; value: string }[],
          headers: Record<string, string>,
        ) => void;
      };
    },
  ) => ({
    auth: {
      getUser: async () => {
        state.sessionReads += 1;

        if (state.refreshCookie) {
          options.cookies.setAll([{ name: "sb-refreshed", value: "fresh" }], {
            "Cache-Control": "private, no-store",
          });
        }

        return { data: { user: state.userId ? { id: state.userId } : null } };
      },
    },
    rpc: async (fn: string) => {
      if (fn !== "current_user_assignments") {
        throw new Error(fn);
      }

      return { data: state.rows, error: null };
    },
  }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Malformed transport spellings must fail before a name client exists. Count construction separately from the exact host sequence on admitted paths.
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    if (state.offMode) {
      throw new Error("no lookup client when the switch is off");
    }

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

const {
  NEXT_ROOT_TRANSPORT_PATH,
  NEXT_RSC_SEGMENT_STRIPPED_SUFFIX,
  NEXT_RSC_SEGMENT_SUFFIX,
  NEXT_RSC_SEGMENTS_DIR_SUFFIX,
  NEXT_RSC_SUFFIX,
  normalizeDonorPath,
} = await import("../../../../apps/donor/lib/route-policy");

beforeEach(() => {
  stubSupabasePublicEnv();
  resetOnMode(state);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("on: Next.js App Router transport paths", () => {
  const nextTransport = readInstalledNextTransport();
  const segDir = nextTransport.constants.RSC_SEGMENTS_DIR_SUFFIX;
  const segFullSuffix = nextTransport.constants.RSC_SEGMENT_SUFFIX;
  const segStrippedSuffix = nextTransport.strippedSegmentSuffix;
  const rscSuffix = nextTransport.constants.RSC_SUFFIX;

  const segPath = (page: string, segment = "_tree") =>
    `${page}${segDir}/${segment}${segStrippedSuffix}`;

  it("pins installed Next transport constants and adapter normalization from next/dist sources", () => {
    expect(NEXT_RSC_SEGMENTS_DIR_SUFFIX).toBe(segDir);
    expect(NEXT_RSC_SEGMENT_SUFFIX).toBe(segFullSuffix);
    expect(NEXT_RSC_SUFFIX).toBe(rscSuffix);
    expect(NEXT_RSC_SEGMENT_STRIPPED_SUFFIX).toBe(segStrippedSuffix);
    expect(NEXT_ROOT_TRANSPORT_PATH).toBe("/index");
    expect(segDir).toBe(".segments");
    expect(segFullSuffix).toBe(".segment.rsc");
    expect(rscSuffix).toBe(".rsc");
    expect(segStrippedSuffix).toBe(".segment");
    expect(nextTransport.constants.NEXT_DATA_SUFFIX).toBe(".json");
    expect(nextTransport.appPaths).toContain("url.replace(/\\.rsc($|\\?)/,");
    expect(nextTransport.adapter).toContain(
      "normalizeRscURL)(params.request.url)",
    );
    expect(nextTransport.segmentPrefixRsc).toContain("RSC_SEGMENTS_DIR_SUFFIX");
    expect(nextTransport.segmentPrefixRsc).toContain("RSC_SEGMENT_SUFFIX");
    expect(nextTransport.getPageStaticInfo).toContain(
      `ROOT_APP_ROUTE_TRANSPORT_MATCHER = \`/?index(?:\${APP_ROUTE_TRANSPORT_SUFFIX_MATCHER})\``,
    );
    expect(nextTransport.buildComplete).toContain(
      "outputs.appRoutes.push(output)",
    );
    expect(nextTransport.appRouteModule).not.toContain("segmentPrefetchRSC");

    expect(normalizeDonorPath(segPath("/login"))).toBe("/login");
    expect(normalizeDonorPath(segPath("/index"))).toBe("/");
    expect(normalizeDonorPath(`/login${segDir}/_tree${segFullSuffix}`)).toBe(
      "/login",
    );
    expect(normalizeDonorPath(`/login${rscSuffix}`)).toBe("/login");
    expect(normalizeDonorPath(`/index${rscSuffix}`)).toBe("/");
    expect(normalizeDonorPath("/index/about-us.rsc")).toBe("/index/about-us");
    expect(normalizeDonorPath(segPath("/index/about-us"))).toBe(
      "/index/about-us",
    );

    for (const path of [
      "/about-us%2ersc",
      "/privacy%2Ersc",
      "/%69ndex.rsc",
      "/%49ndex",
      "/%49ndex.rsc",
      "/%69ndex.segments/_tree.segment.rsc",
      "/about-us%2esegments/_tree.segment.rsc",
      "/about-us.segments/_tree%2esegment.rsc",
      "/about-us.segments/_tree.segment%2ersc",
    ]) {
      expect(normalizeDonorPath(path), path).toBeNull();
    }
  });

  it("refuses account segment prefetch paths on site-a, second-a and home-a with 404, zero lookups and zero session reads", async () => {
    const accountTargets = [
      "/login",
      "/register",
      "/forgot-password/reset",
      "/checkout",
      "/donor-dashboard",
      "/api/profile",
    ];

    const segmentPaths = [
      ...accountTargets.map((page) => segPath(page)),
      segPath("/login", "!KGF1dGgp/login/__PAGE__"),
      `/login${segDir}/_tree${segFullSuffix}`,
      segPath("/index/login"),
    ];

    state.userId = USER_D;
    state.rows = [D_A, D_B];

    for (const host of [SITE_A, SECOND_A, HOME_A]) {
      for (const p of segmentPaths) {
        state.lookups = [];
        state.sessionReads = 0;
        await expectRefused(
          await donorModule.proxy(donorRequest(host, p)),
          `${host} ${p}`,
        );
        expect(state.sessionReads, `${host} ${p}`).toBe(0);
        expect(state.lookups, `${host} ${p}`).toEqual([]);
      }
    }
  });

  it("on bare-b refuses root and /about-us segment prefetch paths with no lookup while releases are off, /privacy's after the lookup and /login's before it", async () => {
    state.userId = USER_D;
    state.rows = [D_A, D_B];

    for (const p of [
      segPath("/index"),
      segPath("/index", "!KHB1YmxpYyk/!KGhlcm8p/__PAGE__"),
      segPath("/about-us"),
    ]) {
      state.lookups = [];
      state.sessionReads = 0;
      await expectRefused(
        await donorModule.proxy(donorRequest(BARE_B, p)),
        `bare-b ${p}`,
      );
      expect(state.sessionReads, p).toBe(0);
      expect(state.lookups, p).toEqual([]);
    }

    state.lookups = [];
    await expectRefused(
      await donorModule.proxy(donorRequest(BARE_B, segPath("/privacy"))),
      "bare-b /privacy segment",
    );
    expect(state.lookups).toEqual([BARE_B]);

    state.userId = null;
    state.lookups = [];
    await expectRefused(
      await donorModule.proxy(
        donorRequest(BARE_B, segPath("/login"), { headers: { [NAME]: TA } }),
      ),
      "bare-b /login segment",
    );
    expect(state.lookups).toEqual([]);
  });

  it("refuses malformed segment prefetch paths and dashboard segment prefetch paths with 404 and zero lookups", async () => {
    const malformed = [
      `/login${segDir}/`,
      `/login${segDir}/x`,
      `/a${segDir}/b${segDir}/c${segStrippedSuffix}`,
      `/${segDir}/_tree${segStrippedSuffix}`,
      `/login${segDir}/${segStrippedSuffix}`,
      `/login${segDir}/_tree${segStrippedSuffix}/`,
      segPath("/admin"),
      segPath("/missionary"),
    ];

    for (const host of [SITE_A, BARE_B, HOME_A]) {
      for (const p of malformed) {
        state.lookups = [];
        state.lookupClients = 0;
        state.sessionReads = 0;
        await expectRefused(
          await donorModule.proxy(donorRequest(host, p)),
          `${host} ${p}`,
        );
        expect(state.lookups, `${host} ${p}`).toEqual([]);
        expect(state.lookupClients, `${host} ${p}`).toBe(0);
        expect(state.sessionReads, `${host} ${p}`).toBe(0);
      }
    }
  });

  it("never exempts proxy-received segment prefetch forms or leftover .rsc paths (such as raw /api/health.rsc.rsc after Next strips one .rsc)", async () => {
    const exemptTransports = [
      segPath("/api/health"),
      segPath("/api/health/migrations"),
      segPath("/api/playwright-ready"),
      `/api/health${rscSuffix}`,
    ];

    state.userId = USER_D;
    state.rows = [D_A, D_B];

    for (const host of [UNKNOWN, READY_B, SITE_A, SECOND_A]) {
      for (const p of exemptTransports) {
        state.lookups = [];
        state.sessionReads = 0;
        await expectRefused(
          await donorModule.proxy(donorRequest(host, p)),
          `${host} ${p}`,
        );
        expect(state.sessionReads, `${host} ${p}`).toBe(0);
        expect(state.lookups, `${host} ${p}`).toEqual([]);
      }
    }
  });

  it("refuses /login carrying next-router-segment-prefetch header on site-a and home-a", async () => {
    const headers = {
      rsc: "1",
      "next-router-prefetch": "1",
      "next-router-segment-prefetch": "/_tree",
    };

    state.userId = USER_D;
    state.rows = [D_A, D_B];
    state.lookups = [];
    state.sessionReads = 0;
    await expectRefused(
      await donorModule.proxy(donorRequest(SITE_A, "/login", { headers })),
      "site-a /login segment-prefetch header",
    );
    expect(state.sessionReads).toBe(0);
    expect(state.lookups).toEqual([]);

    state.userId = null;
    state.lookups = [];
    await expectRefused(
      await donorModule.proxy(
        donorRequest(HOME_A, "/login", { headers: { ...headers, [NAME]: TB } }),
      ),
      "home-a /login segment-prefetch header",
    );
    expect(state.lookups).toEqual([]);
  });

  it("maps leftover .rsc transport paths to their page class and refuses malformed .rsc forms with zero lookups", async () => {
    state.userId = USER_D;
    state.rows = [D_A, D_B];

    for (const host of [SITE_A, SECOND_A, HOME_A]) {
      for (const p of [`/login${rscSuffix}`, `/donor-dashboard${rscSuffix}`]) {
        state.lookups = [];
        state.sessionReads = 0;
        await expectRefused(
          await donorModule.proxy(donorRequest(host, p)),
          `${host} ${p}`,
        );
        expect(state.sessionReads, `${host} ${p}`).toBe(0);
        expect(state.lookups, `${host} ${p}`).toEqual([]);
      }
    }

    state.userId = null;

    state.lookups = [];
    state.sessionReads = 0;
    await expectRefused(
      await donorModule.proxy(donorRequest(BARE_B, `/privacy${rscSuffix}`)),
      `bare-b /privacy${rscSuffix}`,
    );
    expect(state.sessionReads).toBe(0);
    expect(state.lookups).toEqual([BARE_B]);

    const sitePrivacyRsc = await donorModule.proxy(
      donorRequest(SITE_A, `/privacy${rscSuffix}`),
    );

    expect(sitePrivacyRsc.headers.get("x-middleware-next")).toBe("1");
    expect(forwarded(sitePrivacyRsc, NAME)).toBe(TA);

    for (const bad of [
      `/admin${rscSuffix}`,
      `/missionary${rscSuffix}`,
      `/login${rscSuffix}${rscSuffix}`,
      `/${rscSuffix}`,
    ]) {
      state.lookups = [];
      state.lookupClients = 0;
      state.sessionReads = 0;
      await expectRefused(
        await donorModule.proxy(donorRequest(HOME_A, bad)),
        bad,
      );
      expect(state.lookups, bad).toEqual([]);
      expect(state.lookupClients, bad).toBe(0);
      expect(state.sessionReads, bad).toBe(0);
    }
  });
});
