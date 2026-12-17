import {
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import { BaseNextRequest } from "next/dist/server/base-http";
import * as pageStaticInfo from "next/dist/build/analysis/get-page-static-info";
import { getMiddlewareRouteMatcher } from "next/dist/shared/lib/router/utils/middleware-route-matcher";
import { getRouteMatcher } from "next/dist/shared/lib/router/utils/route-matcher";
import { getRouteRegex } from "next/dist/shared/lib/router/utils/route-regex";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import { resolveDonorPath } from "../../../../apps/donor/lib/route-policy";
import {
  donorRequest,
  HOME_B,
  rawPathRequest,
  resetOnMode,
  SITE_A,
  TA,
} from "./fixtures";

import type { Answer } from "./fixtures";

const R1 = "00000000-0000-4000-8000-0000000000a1";

type Call = { fn: string; args: { p_host: string; p_path: string | null } };

const state = {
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
  calls: [] as Call[],
};

const donorModule = await import("../../../../apps/donor/proxy");

const releaseRequest =
  await import("../../../../apps/donor/lib/public-release-request");

const { getMiddlewareMatchers } = z
  .object({
    getMiddlewareMatchers: z.function({
      input: [
        z.array(z.union([z.string(), z.looseObject({ source: z.string() })])),
        z.strictObject({}),
      ],
      output: z.array(
        z.looseObject({ regexp: z.string(), originalSource: z.string() }),
      ),
    }),
  })
  .parse(pageStaticInfo);

class MatcherRequest extends BaseNextRequest<null> {
  headers = {};
  fetchMetrics = undefined;
}

function proxyRunsOn(pathname: string): boolean {
  const matchers = getMiddlewareMatchers(donorModule.config.matcher, {});

  return getMiddlewareRouteMatcher(matchers)(
    pathname,
    new MatcherRequest("GET", pathname, null),
    {},
  );
}

const catchAll = getRouteMatcher(getRouteRegex("/[[...cmsSlug]]"));

function nextParams(rawPathname: string): string[] | undefined {
  const params = catchAll(rawPathname);

  if (params === false) {
    throw new Error(`the catch-all does not match ${rawPathname}`);
  }

  const { cmsSlug } = params;

  if (cmsSlug !== undefined && !Array.isArray(cmsSlug)) {
    throw new TypeError("Expected catch-all segments");
  }

  return cmsSlug;
}

function rendererHeaders(request: Request, response: Response): Headers {
  const overridden = response.headers.get("x-middleware-override-headers");

  if (!overridden) {
    return new Headers(request.headers);
  }

  const headers = new Headers();

  for (const name of overridden.split(",")) {
    const value = response.headers.get(`x-middleware-request-${name}`);

    if (value !== null) {
      headers.set(name, value);
    }
  }

  return headers;
}

const admitPage = vi.fn(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = postgrestRequestUrl(input);

    if (
      init?.method !== "POST" ||
      url.href !==
        "https://example.supabase.co/rest/v1/rpc/admit_public_request_v2"
    ) {
      throw new Error(`Unexpected public page read: ${url.pathname}`);
    }

    const args = await parsePostgrestJsonBody(
      init,
      z.strictObject({
        p_host: z.string(),
        p_path: z.string().nullable(),
      }),
    );

    state.calls.push({ fn: "admit_public_request_v2", args });

    return Response.json([
      {
        tenant_id: TA,
        release_id: R1,
        listed: true,
        site_id: "00000000-0000-4000-8000-0000000000b1",
        generation: 1,
      },
    ]);
  },
);

beforeEach(() => {
  stubSupabasePublicEnv();
  vi.stubGlobal("fetch", admitPage);
  resetOnMode(state);
  state.calls = [];
  vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  const failure = admitPage.mock.settledResults.find(
    (result) => result.type !== "fulfilled",
  );

  if (failure) {
    throw new Error("Invalid public release admission", { cause: failure });
  }
});

describe("the one predicate for a path the proxy never sees", () => {
  it.each([
    "/",
    "/about-us",
    "/about-us/team",
    "/about-us.json",
    "/x.json",
    "/x.JSON",
    "/x.json/",
    "/.json",
    "/a/b.json",
    "/favicon.ico",
    "/robots.txt",
    "/sitemap.xml",
    "/icon.svg",
    "/og-image.png",
    "/site.webmanifest",
    "/maplibre",
    "/maplibre/",
    "/maplibre/about-us",
    "/maplibre/style.json",
    "/_next",
    "/_next/static/chunks/a.js",
    "/_next/image",
    "/admin/_next/static/a.js",
    "/admin/_next/static/../a.js",
    "/admin/_next/./a.js",
    "/admin/_next//a.js",
    "/missionary/_next/static/a.css",
    "/_next/x/../y",
    "/_next/..",
    "/_next/static/%2e/a.js",
    "/_next/static/%2e%2e/api/health",
    "/admin/_next/static/%2e/a.js",
    "/missionary/_next/static/%2e%2e/a.js",
    "/_next/static/chunks/app/%28app%29/support-hub/page.js",
    "/_next/static/chunks/app/%28dashboard%29/donor-dashboard/settings/page.js",
    "/_next/static/chunks/app/%5Bid%5D/page.js",
    "/_next/static/chunks/%5Bturbopack%5D_browser_dev_hmr-client_hmr-client_ts_0e27i7-3y4qvy._.js",
    "/_next/static/chunks/06-o_%40sentry_core_build_esm_0ex94xiyt9zt7._.js",
    "/admin/_next/static/chunks/app/%28app%29/page.js",
    "/missionary/_next/static/chunks/app/%28app%29/page.js",
    "/_next/static/%2f/a.js",
    "/_next/static/%5c/a.js",
    "/_next/static/%252e/a.js",
    "/_next/static/%00/a.js",
    "/_next/static/%ZZ/a.js",
    "/missionary/_next/x/../y",
    "/about-us.rsc",
    "/about-us.segments/_tree.segment.rsc",
    "/privacy",
    "/api/x.json",
    "/donor-dashboard/x.json",
    "/api/monitoring",
    "/api/monitoring/",
    "/api/monitoringx",
    "/api/monitoring/x",
    "/api/Monitoring",
    "/admin/api/monitoring",
  ])("decides %s as the proxy's matcher does", (path) => {
    expect(releaseRequest.isProxySkippedPath(path)).toBe(!proxyRunsOn(path));
  });

  it("skips legitimate percent-encoded Next.js asset paths and refuses traversal or malformed escapes", () => {
    for (const safePath of [
      "/_next/static/chunks/app/%28app%29/support-hub/page.js",
      "/_next/static/chunks/app/%28dashboard%29/donor-dashboard/settings/page.js",
      "/_next/static/chunks/app/%5Bid%5D/page.js",
      "/_next/static/chunks/%5Bturbopack%5D_browser_dev_hmr-client_hmr-client_ts_0e27i7-3y4qvy._.js",
      "/_next/static/chunks/06-o_%40sentry_core_build_esm_0ex94xiyt9zt7._.js",
      "/admin/_next/static/chunks/app/%28app%29/page.js",
      "/missionary/_next/static/chunks/app/%28app%29/page.js",
    ]) {
      expect(releaseRequest.isProxySkippedPath(safePath), safePath).toBe(true);
      expect(proxyRunsOn(safePath), safePath).toBe(false);
    }

    for (const unsafePath of [
      "/_next/static/%2e/a.js",
      "/_next/static/%2E/a.js",
      "/_next/static/%2f/a.js",
      "/_next/static/%2F/a.js",
      "/_next/static/%5c/a.js",
      "/_next/static/%5C/a.js",
      "/_next/static/a\\b.js",
      "/_next/static/%25/a.js",
      "/_next/static/%252e/a.js",
      "/_next/static/%00/a.js",
      "/_next/static/%1f/a.js",
      "/_next/static/%/a.js",
      "/_next/static/%ZZ/a.js",
      "/admin/_next/static/%2e%2e/api/health",
      "/missionary/_next/static/%5c/a.js",
    ]) {
      expect(releaseRequest.isProxySkippedPath(unsafePath), unsafePath).toBe(
        false,
      );
      expect(proxyRunsOn(unsafePath), unsafePath).toBe(true);
    }
  });

  it("leaves the error tunnel's exact address to its own route, and no other spelling (AL-2671 N6 part 3c)", () => {
    expect(releaseRequest.isProxySkippedPath("/api/monitoring")).toBe(true);
    expect(releaseRequest.publicPagePath(["api", "monitoring"])).toBeNull();

    for (const path of [
      "/api/monitoring/",
      "/api/monitoringx",
      "/monitoring",
    ]) {
      expect(releaseRequest.isProxySkippedPath(path), path).toBe(false);
    }
  });
});

describe("the index alias with its transport suffix retained or stripped", () => {
  it.each(["/index", "/index.rsc"])("admits %s as home", async (raw) => {
    await donorModule.proxy(rawPathRequest(SITE_A, raw));
    expect(
      state.calls
        .filter((call) => call.fn === "admit_public_request_v2")
        .map((call) => call.args.p_path),
    ).toEqual(["/"]);
  });

  it.each(["/%69ndex", "/%69ndex.rsc", "/i%6edex", "/inde%78.rsc"])(
    "refuses %s before admission",
    async (raw) => {
      const response = await donorModule.proxy(rawPathRequest(SITE_A, raw));
      expect(response.status).toBe(404);
      expect(state.calls).toEqual([]);
    },
  );
});

describe("the one host function", () => {
  it.each<[string, string, Record<string, string>]>([
    ["a port", SITE_A, {}],
    ["upper case", SITE_A.toUpperCase(), {}],
    ["a trailing dot", SITE_A.replace(":", ".:"), {}],
    ["a forwarded host", SITE_A, { "x-forwarded-host": HOME_B }],
    ["spaces around the name", ` ${SITE_A} `, {}],
  ])(
    "%s: the renderer reads the host the proxy admitted",
    async (_label, host, extra) => {
      const request = donorRequest(SITE_A, "/about-us", {
        headers: { host, ...extra },
      });

      const response = await donorModule.proxy(request);

      const admitted = state.calls.find(
        (call) => call.fn === "admit_public_request_v2",
      )?.args.p_host;

      expect(admitted).toBe(host.trim());
      expect(
        releaseRequest.publicRequestHost(rendererHeaders(request, response)),
      ).toBe(admitted);
    },
  );

  it("reads no host from an empty header", () => {
    expect(
      releaseRequest.publicRequestHost(new Headers({ host: "  " })),
    ).toBeNull();
    expect(releaseRequest.publicRequestHost(new Headers())).toBeNull();
  });
});

describe("the renderer's page path is the proxy's after decoding", () => {
  it.each([
    ["the home", "/"],
    ["a page", "/about-us"],
    ["a deeper page", "/about-us/team"],
    ["an encoded slash", "/about%2Fus"],
    ["an encoded lower-case slash", "/about%2fus"],
    ["an encoded dot segment", "/%2E%2E/about-us"],
    ["an encoded dot in a name", "/about%2Eus"],
    ["an encoded hyphen", "/about%2Dus"],
    ["a double encoding", "/about%252Dus"],
    ["upper case", "/About-Us"],
    ["a trailing slash", "/about-us/"],
    ["a backslash", "/about%5Cus"],
    ["a root file name no file holds", "/about-us.json"],
  ])("%s (%s)", (_label, raw) => {
    expect(releaseRequest.publicPagePath(nextParams(raw))).toBe(
      resolveDonorPath(raw)?.pathname ?? null,
    );
  });

  it.each([
    ["a file at the root the proxy skips", ["og-image.png"]],
    ["a path under /maplibre/", ["maplibre", "about-us"]],
    ["an empty segment", ["about-us", ""]],
  ])("refuses %s", (_label, segments) => {
    expect(releaseRequest.publicPagePath(segments)).toBeNull();
  });
});
