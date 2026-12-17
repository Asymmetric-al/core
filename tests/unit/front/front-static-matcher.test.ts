import "../helpers/isolated-next-config";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { constructRequest } from "next/dist/experimental/testing/server/utils";
import { z } from "zod";
import * as pageStaticInfo from "next/dist/build/analysis/get-page-static-info";
import { getMiddlewareRouteMatcher } from "next/dist/shared/lib/router/utils/middleware-route-matcher";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import {
  assert,
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const network = vi.hoisted(() => {
  const reached: string[] = [];

  const fetchSpy = vi.fn(async (input: unknown) => {
    reached.push(String(input));
    throw new Error("a test reached the network");
  });

  vi.stubGlobal("fetch", fetchSpy);

  return { reached, fetchSpy };
});

const donorModule = await import("../../../apps/donor/proxy");
const adminModule = await import("../../../apps/admin/proxy");
const missionaryModule = await import("../../../apps/missionary/proxy");

const serveUnderPaths =
  await import("../../../scripts/release/serve-under-paths.mjs");

const releaseRequest =
  await import("../../../apps/donor/lib/public-release-request");

type MatcherEntry =
  | string
  | {
      source: string;
      has?: { type: string; key: string; value?: string }[];
      missing?: { type: string; key: string; value?: string }[];
    };

const SERVICE_WORKER_MATCHER: MatcherEntry = {
  source: "/:path*",
  has: [{ type: "header", key: "service-worker" }],
};

const condition = z.union([
  z.object({
    type: z.enum(["header", "cookie", "query"]),
    key: z.string(),
    value: z.string().optional(),
  }),
  z.object({ type: z.literal("host"), value: z.string() }),
]);

const { getMiddlewareMatchers } = z
  .object({
    getMiddlewareMatchers: z.function({
      input: [
        z.array(z.unknown()),
        z.object({ basePath: z.string().optional() }),
      ],
      output: z.array(
        z.looseObject({
          regexp: z.string(),
          originalSource: z.string(),
          has: z.array(condition).optional(),
          missing: z.array(condition).optional(),
        }),
      ),
    }),
  })
  .parse(pageStaticInfo);

const SEGMENT =
  "(?:\\.?(?:[^/.%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))|\\.\\.(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd])))(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))*";

function donorProxyRunsOnRawPath(
  pathname: string,
  headers: Record<string, string> = {},
): boolean {
  const matchers = getMiddlewareMatchers(donorModule.config.matcher, {});

  return getMiddlewareRouteMatcher(matchers)(
    pathname,
    constructRequest({ url: pathname, headers: { ...headers } }),
    {},
  );
}

function donorRewriteFor(pathname: string): string | null {
  const rewrites = serveUnderPaths.serveUnderPathsDonorRewrites({
    CORE_SERVE_UNDER_PATHS: "1",
    FRONT_ADMIN_ORIGIN: "https://a.example.test",
    FRONT_MISSIONARY_ORIGIN: "https://m.example.test",
  });

  for (const rule of rewrites?.beforeFiles ?? []) {
    const match = getPathMatch(rule.source, {
      strict: true,
      removeUnnamedParams: true,
      sensitive: false,
    });

    if (match(pathname) !== false) {
      return rule.destination;
    }
  }

  return null;
}

beforeEach(() => {
  vi.stubGlobal("fetch", network.fetchSpy);
});

afterEach(() => {
  assert.deepStrictEqual(network.reached.splice(0), []);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const DASHBOARD_STATIC_FILES = [
  "/admin/_next/static/chunks/a.js",
  "/missionary/_next/static/css/a.css",
  "/admin/_next/image?url=%2Fx.png&w=64&q=75",
  "/admin/_next/",
  "/missionary/_next/",
];

const STILL_RUN = [
  "/admin",
  "/admin/",
  "/admin/_next",
  "/admin/_nextx/a",
  "/Admin/_next/a",
  "/admin/x/_next/a",
  "/x/admin/_next/a",
  "/admin/eve/v1/session",
  "/missionary",
  "/missionary/_next",
  "/missionary/_nextx/a",
  "/Missionary/_next/a",
  "/missionary/x/_next/a",
  "/administration/_next/a",
];

const NEXT_SAFE = `_next/(?:(?:${SEGMENT})(?:/|$))*$`;
const ADMIN_MATCHER = `/((?!${NEXT_SAFE}|maplibre/|api/monitoring$|[^/]+\\.(?:ico|svg|png|jpg|jpeg|gif|webp|webmanifest|json|txt|xml)$).*)`;
const MISSIONARY_MATCHER = `/((?!${NEXT_SAFE}|api/monitoring$|[^/]+\\.(?:ico|svg|png|jpg|jpeg|gif|webp|webmanifest|json|txt|xml)$).*)`;

describe("the donor proxy's matcher and the dashboards' static files", () => {
  it.each(DASHBOARD_STATIC_FILES)(
    "skips the dashboard static path %s",
    (url) => {
      expect(
        unstable_doesMiddlewareMatch({ config: donorModule.config, url }),
      ).toBe(false);
    },
  );

  it.each(STILL_RUN)("still runs on %s", (url) => {
    expect(
      unstable_doesMiddlewareMatch({ config: donorModule.config, url }),
    ).toBe(true);
  });

  it("holds the matcher as one string literal inside export const config", () => {
    const source = readFileSync("apps/donor/proxy.ts", "utf-8");
    const start = source.indexOf("export const config = {");
    expect(start).toBeGreaterThan(-1);
    const block = source.slice(start);

    const literals = [...block.matchAll(/^\s*("(?:[^"\\]|\\.)*"),?\s*$/gm)].map(
      (match) => z.string().parse(JSON.parse(z.string().parse(match[1]))),
    );

    expect(literals).toHaveLength(1);
    expect(donorModule.config).toEqual({
      matcher: [...literals, SERVICE_WORKER_MATCHER],
    });
    expect(block).toMatch(/\bmatcher:\s*\[/);
  });

  it("leaves the staff and missionary matchers as they are plus the service-worker header matcher", () => {
    expect(adminModule.config).toEqual({
      matcher: ["/", ADMIN_MATCHER, SERVICE_WORKER_MATCHER],
    });
    expect(missionaryModule.config).toEqual({
      matcher: ["/", MISSIONARY_MATCHER, SERVICE_WORKER_MATCHER],
    });
  });
});

const RAW_DASHBOARD_ASSETS = [
  "/admin/_next/static/chunks/a.js",
  "/admin/_next/static/immutable/chunks/a.css",
  "/admin/_next/static/a..b.js",
  "/admin/_next/static/.a.js",
  "/admin/_next/static/..a.js",
  "/admin/_next/static/.../a.js",
  "/admin/_next/static/a.json",
  "/admin/_next/image",
  "/missionary/_next/static/css/a.css",
  "/missionary/_next/static/chunks/a..b.js",
  "/admin/_next/static/chunks/app/%28app%29/page.js",
  "/admin/_next/static/chunks/app/%5Bid%5D/page.js",
  "/admin/_next/static/chunks/%5Bturbopack%5D_browser_dev_hmr-client_hmr-client_ts_0e27i7-3y4qvy._.js",
  "/admin/_next/static/chunks/06-o_%40sentry_core_build_esm_0ex94xiyt9zt7._.js",
  "/missionary/_next/static/chunks/app/%28app%29/page.js",
  "/missionary/_next/static/chunks/app/%5bid%5d/page.js",
];

const RAW_DOT_SEGMENTS = [
  "/admin/_next/.",
  "/admin/_next/..",
  "/admin/_next/../../donor-dashboard",
  "/admin/_next/../../donor-dashboard.rsc",
  "/admin/_next/../../donor-dashboard.segments/_tree.segment.rsc",
  "/admin/_next/./../../donor-dashboard",
  "/admin/_next/../../checkout",
  "/admin/_next/../../api/donate",
  "/admin/_next/../../eve/v1/info",
  "/admin/_next/static/.",
  "/admin/_next/static/..",
  "/admin/_next/static/./a.js",
  "/admin/_next/static/../chunks/a.js",
  "/admin/_next/static/../../../donor-dashboard",
  "/admin/_next//static/a.js",
  "/admin/_next/static//a.js",
  "/missionary/_next/.",
  "/missionary/_next/..",
  "/missionary/_next/../../donor-dashboard",
  "/missionary/_next/../../api/health",
  "/admin/_next/static/%2e/chunks/a.js",
  "/admin/_next/static/%2E/chunks/a.js",
  "/admin/_next/static/%2e%2e/api/health",
  "/admin/_next/%2e%2e/donor-dashboard",
  "/admin/_next/static/%252e/chunks/a.js",
  "/admin/_next/static/%2f/chunks/a.js",
  "/missionary/_next/static/%2e/chunks/a.js",
  "/missionary/_next/static/%2e%2e/api/health",
  "/missionary/_next/static/%252e/chunks/a.js",
  "/admin/_next/static/%2F/chunks/a.js",
  "/admin/_next/static/%5c/chunks/a.js",
  "/admin/_next/static/%5C/chunks/a.js",
  "/admin/_next/static/a\\b.js",
  "/admin/_next/static/%25/chunks/a.js",
  "/admin/_next/static/%00/chunks/a.js",
  "/admin/_next/static/%1f/chunks/a.js",
  "/admin/_next/static/%/chunks/a.js",
  "/admin/_next/static/%ZZ/chunks/a.js",
  "/admin/_next/static/chunks/app/%28app%29/%2e%2e/api/health",
  "/missionary/_next/static/%5c/chunks/a.js",
  "/missionary/_next/static/%00/chunks/a.js",
];

const UNRELATED_ROUTES = [
  "/",
  "/workers",
  "/workers/1",
  "/workers/1.rsc",
  "/workers/1.segments/_tree.segment.rsc",
  "/about",
  "/login",
  "/donor-dashboard",
];

describe("the donor proxy's matcher on raw paths, before any dot segment is resolved", () => {
  it.each([...RAW_DASHBOARD_ASSETS, "/admin/_next/", "/missionary/_next/"])(
    "skips the dashboard asset %s",
    (pathname) => {
      expect(donorProxyRunsOnRawPath(pathname)).toBe(false);
    },
  );

  it.each(RAW_DOT_SEGMENTS)(
    "runs on %s, which holds an empty, . or .. segment",
    (pathname) => {
      expect(donorProxyRunsOnRawPath(pathname)).toBe(true);
    },
  );

  it.each([...STILL_RUN, ...UNRELATED_ROUTES])(
    "still runs on %s",
    (pathname) => {
      expect(donorProxyRunsOnRawPath(pathname)).toBe(true);
    },
  );

  it("skips a dashboard asset exactly when the rewrite with the switch on takes it", () => {
    for (const pathname of [...RAW_DASHBOARD_ASSETS, ...RAW_DOT_SEGMENTS]) {
      expect(donorRewriteFor(pathname) !== null, pathname).toBe(
        !donorProxyRunsOnRawPath(pathname),
      );
    }
  });

  it("uses the one segment rule of serve-under-paths.mjs for both prefixes", () => {
    expect(serveUnderPaths.DASHBOARD_ASSET_SEGMENT).toBe(SEGMENT);
    const [literal] = donorModule.config.matcher;

    for (const prefix of ["admin", "missionary"]) {
      expect(literal).toContain(
        `|${prefix}/_next/(?:(?:${SEGMENT})(?:/|$))*$|`,
      );
    }

    expect(literal).not.toContain("|admin/_next/|");
    expect(literal).not.toContain("|missionary/_next/|");
  });
});

const ROOT_METADATA_FILE =
  /^(?:(?:favicon|icon\d*|apple-icon\d*|opengraph-image\d*|twitter-image\d*)\.(?:ico|jpg|jpeg|png|gif|svg)|robots\.txt|sitemap\.xml|manifest\.(?:json|webmanifest))$/;

const ROOT_METADATA_ROUTE =
  /^(?:icon|apple-icon|opengraph-image|twitter-image|robots|sitemap|manifest)\d*\.(?:js|jsx|ts|tsx|mjs)$/;

function appFilesAtTheRoot(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory()) {
      return [entry.name];
    }

    return entry.name.startsWith("(")
      ? appFilesAtTheRoot(path.join(dir, entry.name))
      : [];
  });
}

const APP_ROOT_FILES = appFilesAtTheRoot("apps/donor/app");

const PUBLIC_ROOT_FILES = execFileSync(
  "git",
  ["ls-files", "--", "apps/donor/public/"],
  { encoding: "utf-8" },
)
  .split("\n")
  .map((file) => file.slice("apps/donor/public/".length))
  .filter((name) => name !== "" && !name.includes("/"));

const ROOT_FILES_THAT_EXIST = [
  ...PUBLIC_ROOT_FILES,
  ...APP_ROOT_FILES.filter((name) => ROOT_METADATA_FILE.test(name)),
].sort();

describe("the root file names the donor proxy skips are the files that exist", () => {
  it("lists exactly the files public/ and the app's metadata serve at the root", () => {
    expect([...releaseRequest.DONOR_ROOT_STATIC_FILES].sort()).toEqual(
      ROOT_FILES_THAT_EXIST,
    );
  });

  it("has no metadata route at the root, which would answer a root file name in code", () => {
    expect(
      APP_ROOT_FILES.filter((name) => ROOT_METADATA_ROUTE.test(name)),
    ).toEqual([]);
  });

  it.each(ROOT_FILES_THAT_EXIST)("skips /%s", (name) => {
    expect(donorProxyRunsOnRawPath(`/${name}`)).toBe(false);
  });

  it.each([
    "/favicon.ico",
    "/robots.txt",
    "/sitemap.xml",
    "/site.webmanifest",
    "/x.json",
    "/about-us.json",
    "/apple-touch-icon.png",
    "/Icon.svg",
    "/xicon.svg",
    "/icon.svgx",
    "/og-image.PNG",
    "/og-image.png.json",
    "/a/icon.svg",
  ])("runs on %s, which no file at the root holds", (pathname) => {
    expect(donorProxyRunsOnRawPath(pathname)).toBe(true);
  });

  it("holds the list in the matcher's literal, and no rule by extension", () => {
    const [literal] = donorModule.config.matcher;

    const names = releaseRequest.DONOR_ROOT_STATIC_FILES.map((name) =>
      name.replaceAll(".", "\\."),
    ).join("|");

    expect(literal).toContain(`|maplibre/|(?:${names})$).*)`);
    expect(literal).not.toContain("[^/]+\\.(?:");
  });
});

const TUNNEL = "/api/monitoring";
const DATA_TUNNEL = `/_next/data/build-1${TUNNEL}`;

const BEFORE_THE_TUNNEL: Record<"admin" | "donor" | "missionary", string[]> = {
  admin: [
    "/",
    `/((?!${NEXT_SAFE}|maplibre/|[^/]+\\.(?:ico|svg|png|jpg|jpeg|gif|webp|webmanifest|json|txt|xml)$).*)`,
  ],
  missionary: [
    "/",
    `/((?!${NEXT_SAFE}|[^/]+\\.(?:ico|svg|png|jpg|jpeg|gif|webp|webmanifest|json|txt|xml)$).*)`,
  ],
  donor: [
    `/((?!${NEXT_SAFE}|admin/_next/(?:(?:${SEGMENT})(?:/|$))*$|missionary/_next/(?:(?:${SEGMENT})(?:/|$))*$|maplibre/|(?:icon\\.svg|og-image\\.png)$).*)`,
  ],
};

const MATCHERS_NOW = {
  admin: adminModule.config.matcher,
  donor: donorModule.config.matcher,
  missionary: missionaryModule.config.matcher,
};

const AROUND_THE_TUNNEL = [
  "/",
  "/api",
  "/api/",
  TUNNEL,
  `${TUNNEL}/`,
  `${TUNNEL}x`,
  `${TUNNEL}/x`,
  `${TUNNEL}.json`,
  `${TUNNEL}.rsc`,
  `${TUNNEL}//`,
  "/api/Monitoring",
  "/API/monitoring",
  "/api//monitoring",
  "/api/./monitoring",
  "/api/x/../monitoring",
  "/api/%6Donitoring",
  "/api/monitoring%2F",
  "/monitoring",
  "/x/api/monitoring",
  "/admin/api/monitoring",
  "/missionary/api/monitoring",
  DATA_TUNNEL,
  `${DATA_TUNNEL}.json`,
  "/_next/data/build-1/api/csp-report",
  "/api/csp-report",
  "/api/auth/sign-in",
  "/_next/static/chunks/a.js",
  "/admin/_next/static/chunks/a.js",
  "/favicon.ico",
  "/icon.svg",
  "/maplibre/x",
  "/login",
  "/donor-dashboard",
];

function runsOn(
  matcher: MatcherEntry[],
  pathname: string,
  basePath = "",
  headers: Record<string, string> = {},
): boolean {
  const matchers = getMiddlewareMatchers(matcher, basePath ? { basePath } : {});

  return getMiddlewareRouteMatcher(matchers)(
    pathname,
    constructRequest({ url: pathname, headers: { ...headers } }),
    {},
  );
}

describe.each(["admin", "donor", "missionary"] as const)(
  "the %s proxy leaves out the error tunnel by its exact address (AL-2671 N6 part 3c)",
  (app) => {
    it("skips the tunnel and its Pages data spelling, and runs everywhere else it ran before, with routing off", () => {
      for (const pathname of AROUND_THE_TUNNEL) {
        expect(runsOn(MATCHERS_NOW[app], pathname), pathname).toBe(
          pathname === TUNNEL || pathname === DATA_TUNNEL
            ? false
            : runsOn(BEFORE_THE_TUNNEL[app], pathname),
        );
      }
    });

    it("skips the Pages data spelling only without .json, the form Next answers with 404 before any page", () => {
      expect(runsOn(BEFORE_THE_TUNNEL[app], DATA_TUNNEL)).toBe(true);
      expect(runsOn(MATCHERS_NOW[app], DATA_TUNNEL)).toBe(false);
      expect(runsOn(MATCHERS_NOW[app], `${DATA_TUNNEL}.json`)).toBe(true);
    });

    it("differs from its matcher before the tunnel by that one exclusion", () => {
      expect(
        MATCHERS_NOW[app]
          .filter((entry): entry is string => typeof entry === "string")
          .map((entry) => entry.replace("api/monitoring$|", "")),
      ).toEqual(BEFORE_THE_TUNNEL[app]);
    });
  },
);

describe.each([
  ["admin", "/admin"],
  ["missionary", "/missionary"],
] as const)(
  "the %s proxy with routing on, under its base path (AL-2671 N6 part 3c)",
  (app, base) => {
    it("skips only the tunnel and its Pages data spelling under its base path", () => {
      for (const pathname of AROUND_THE_TUNNEL.map(
        (suffix) => `${base}${suffix}`,
      )) {
        expect(runsOn(MATCHERS_NOW[app], pathname, base), pathname).toBe(
          pathname === `${base}${TUNNEL}` ||
            pathname === `${base}${DATA_TUNNEL}`
            ? false
            : runsOn(BEFORE_THE_TUNNEL[app], pathname, base),
        );
      }
    });

    it("leaves the front's proxy to forward the dashboard's tunnel with its stamp", () => {
      expect(runsOn(MATCHERS_NOW.donor, `${base}${TUNNEL}`)).toBe(true);
    });
  },
);

describe("Service-Worker header refusal across proxies, static assets, and redirects (AL-2671 N6 part 3d)", () => {
  const proxies = {
    admin: adminModule.proxy,
    donor: donorModule.proxy,
    missionary: missionaryModule.proxy,
  } as const;

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["admin", "donor", "missionary"] as const)(
    "%s proxy refuses Service-Worker: script with 403, empty body, no-store, and nosniff before auth or routing",
    async (app) => {
      for (const routing of ["0", "1"] as const) {
        vi.stubEnv("CORE_SERVE_UNDER_PATHS", routing);

        const request = new NextRequest("https://app.asymmetric.al/login", {
          headers: { "Service-Worker": "script" },
        });

        const response = await proxies[app](request);
        expect(response.status).toBe(403);
        await expect(response.text()).resolves.toBe("");
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      }
    },
  );

  it.each([
    [
      "admin",
      "",
      [
        "/_next/static/chunks/a.js",
        "/maplibre/worker.js",
        "/icon.svg",
        "/api/monitoring",
      ],
    ],
    [
      "admin",
      "/admin",
      [
        "/admin/_next/static/chunks/a.js",
        "/admin/maplibre/worker.js",
        "/admin/icon.svg",
        "/admin/api/monitoring",
      ],
    ],
    [
      "donor",
      "",
      [
        "/_next/static/chunks/a.js",
        "/maplibre/worker.js",
        "/admin/_next/static/chunks/a.js",
        "/missionary/_next/static/chunks/a.js",
        "/icon.svg",
        "/api/monitoring",
      ],
    ],
    [
      "missionary",
      "",
      ["/_next/static/chunks/a.js", "/icon.svg", "/api/monitoring"],
    ],
    [
      "missionary",
      "/missionary",
      [
        "/missionary/_next/static/chunks/a.js",
        "/missionary/icon.svg",
        "/missionary/api/monitoring",
      ],
    ],
  ] as const)(
    "%s matcher (basePath=%j) runs on static/excluded paths when Service-Worker header is present and skips them when absent",
    (app, basePath, paths) => {
      for (const pathname of paths) {
        expect(
          runsOn(MATCHERS_NOW[app], pathname, basePath),
          `without header: ${pathname}`,
        ).toBe(false);
        expect(
          runsOn(MATCHERS_NOW[app], pathname, basePath, {
            "service-worker": "script",
          }),
          `with Service-Worker header: ${pathname}`,
        ).toBe(true);
      }
    },
  );

  it("excludes Service-Worker header requests from configured Next.js redirects in all three apps", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("VERCEL_TARGET_ENV", "");

    const { nextConfig: adminConfig } =
      await import("../../../apps/admin/next.config");

    const donorConfig = (await import("../../../apps/donor/next.config"))
      .default;

    const missionaryConfig = (
      await import("../../../apps/missionary/next.config")
    ).default;

    for (const [app, config, fewest] of [
      ["admin", adminConfig, 1],
      ["donor", donorConfig, 0],
      ["missionary", missionaryConfig, 1],
    ] as const) {
      const rules = (await config.redirects?.()) ?? [];
      expect(rules.length, app).toBeGreaterThanOrEqual(fewest);

      for (const rule of rules) {
        expect(rule.missing, `${app} redirect ${rule.source}`).toEqual(
          expect.arrayContaining([{ type: "header", key: "service-worker" }]),
        );
      }
    }
  });

  it("donor refuses a Service-Worker request for /home before its proxy redirects /home to /", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");

    const ordinary = await donorModule.proxy(
      new NextRequest("https://app.asymmetric.al/home"),
    );

    expect(ordinary.status).toBe(308);
    expect(new URL(ordinary.headers.get("location") ?? "").pathname).toBe("/");

    const refused = await donorModule.proxy(
      new NextRequest("https://app.asymmetric.al/home", {
        headers: { "Service-Worker": "script" },
      }),
    );

    expect(refused.status).toBe(403);
    expect(refused.headers.get("location")).toBeNull();
    await expect(refused.text()).resolves.toBe("");
  });
});

const SAFE_OWN_NEXT_ASSETS = [
  "/_next/",
  "/_next/static/chunks/a.js",
  "/_next/static/a..b.js",
  "/_next/static/.a.js",
  "/_next/static/..a.js",
  "/_next/static/.../a.js",
  "/_next/image",
  "/_next/static/chunks/app/%28app%29/support-hub/page.js",
  "/_next/static/chunks/app/%28dashboard%29/donor-dashboard/settings/page.js",
  "/_next/static/chunks/app/%5Bid%5D/page.js",
  "/_next/static/chunks/app/%5bid%5d/page.js",
  "/_next/static/chunks/%5Bturbopack%5D_browser_dev_hmr-client_hmr-client_ts_0e27i7-3y4qvy._.js",
  "/_next/static/chunks/06-o_%40sentry_core_build_esm_0ex94xiyt9zt7._.js",
  "/_next/static/chunks/a%20b%2Bc%2Cd%3Ae.js",
  "/_next/static/chunks/a%2bb%2cc%3ad.js",
];

const OWN_NEXT_DOT_SEGMENTS = [
  "/_next/.",
  "/_next/..",
  "/_next/../api/health",
  "/_next/static/../api/monitoring",
  "/_next/static/./a.js",
  "/_next/static/..",
  "/_next/image/..",
  "/_next//static/a.js",
  "/_next/static//a.js",
  "/_next/static/%2e/chunks/a.js",
  "/_next/static/%2E/chunks/a.js",
  "/_next/static/%2e%2e/api/health",
  "/_next/static/%2E%2e/api/health",
  "/_next/static/.%2e/api/health",
  "/_next/static/%252e/chunks/a.js",
  "/_next/static/%2f/a.js",
  "/_next/static/%2F/a.js",
  "/_next/static/%5c/a.js",
  "/_next/static/%5C/a.js",
  "/_next/static/a\\b.js",
  "/_next/static/%25/a.js",
  "/_next/static/%2528/a.js",
  "/_next/static/%00/a.js",
  "/_next/static/%1f/a.js",
  "/_next/static/%7f/a.js",
  "/_next/static/%/a.js",
  "/_next/static/%2/a.js",
  "/_next/static/%ZZ/a.js",
  "/_next/static/foo%",
  "/_next/static/chunks/app/%28app%29/%2e%2e/api/health",
];

describe.each(["admin", "donor", "missionary"] as const)(
  "the %s proxy refuses dot and empty segments under /_next/ (AL-2671 N6 part 3e)",
  (app) => {
    it.each(SAFE_OWN_NEXT_ASSETS)("still skips safe asset %s", (pathname) => {
      expect(runsOn(MATCHERS_NOW[app], pathname)).toBe(false);
    });

    it.each(OWN_NEXT_DOT_SEGMENTS)(
      "does not skip %s under the compiled matcher",
      (pathname) => {
        expect(runsOn(MATCHERS_NOW[app], pathname)).toBe(true);
      },
    );

    describe.runIf(app !== "donor")(`under /${app} basePath`, () => {
      it.each(SAFE_OWN_NEXT_ASSETS)(
        `still skips /${app}%s under basePath`,
        (pathname) => {
          expect(
            runsOn(MATCHERS_NOW[app], `/${app}${pathname}`, `/${app}`),
          ).toBe(false);
        },
      );

      it.each(OWN_NEXT_DOT_SEGMENTS)(
        `does not skip /${app}%s under basePath`,
        (pathname) => {
          expect(
            runsOn(MATCHERS_NOW[app], `/${app}${pathname}`, `/${app}`),
          ).toBe(true);
        },
      );
    });

    it("refuses real NextRequest encoded /_next/ segments and raw initURL dot segments with 404, empty body, no-store, and nosniff", async () => {
      const mod = {
        admin: adminModule,
        donor: donorModule,
        missionary: missionaryModule,
      }[app];

      const metaSymbol = Symbol.for("NextInternalRequestMeta");

      const encodedPaths =
        app === "donor"
          ? [
              "/_next/static/%252e/chunks/a.js",
              "/_next/static/%2f/a.js",
              "/_next/static/%2F/a.js",
              "/_next/static/%5c/a.js",
              "/_next/static/%5C/a.js",
              "/_next/static/%00/a.js",
              "/_next/static/%ZZ/a.js",
              "/_next/static/chunks/app/%28app%29/%252e/api/health",
              "/admin/_next/static/%252e/chunks/a.js",
              "/admin/_next/static/%5c/a.js",
              "/missionary/_next/static/%252e/chunks/a.js",
              "/missionary/_next/static/%00/a.js",
            ]
          : [
              "/_next/static/%252e/chunks/a.js",
              "/_next/static/%2f/a.js",
              "/_next/static/%2F/a.js",
              "/_next/static/%5c/a.js",
              "/_next/static/%5C/a.js",
              "/_next/static/%00/a.js",
              "/_next/static/%ZZ/a.js",
              "/_next/static/chunks/app/%28app%29/%252e/api/health",
            ];

      for (const routing of ["0", "1"] as const) {
        vi.stubEnv("CORE_SERVE_UNDER_PATHS", routing);

        for (const encodedPath of encodedPaths) {
          const request = new NextRequest(
            `https://app.asymmetric.al${encodedPath}`,
          );

          const response = await mod.proxy(request);
          expect(
            response.status,
            `${app} routing=${routing} ${encodedPath}`,
          ).toBe(404);
          await expect(response.text(), encodedPath).resolves.toBe("");
          expect(response.headers.get("cache-control"), encodedPath).toBe(
            "no-store",
          );
          expect(
            response.headers.get("x-content-type-options"),
            encodedPath,
          ).toBe("nosniff");
        }
      }

      const rawInitUrls =
        app === "donor"
          ? [
              "https://app.asymmetric.al/_next/static/./chunks/a.js",
              "https://app.asymmetric.al/_next/static/%2e/chunks/a.js",
              "https://app.asymmetric.al/_next/static/chunks/app/%28app%29/%2e%2e/api/health",
              "https://app.asymmetric.al/admin/_next/static/./chunks/a.js",
              "https://app.asymmetric.al/admin/_next/static/%2e%2e/api/health",
              "https://app.asymmetric.al/missionary/_next/static/%2e%2e/api/health",
            ]
          : [
              "https://app.asymmetric.al/_next/static/./chunks/a.js",
              "https://app.asymmetric.al/_next/static/%2e/chunks/a.js",
              `https://app.asymmetric.al/${app}/_next/static/%2e/chunks/a.js`,
              "https://app.asymmetric.al/_next/static/chunks/app/%28app%29/%2e%2e/api/health",
            ];

      for (const initURL of rawInitUrls) {
        const request = new NextRequest(
          "https://app.asymmetric.al/_next/static/chunks/a.js",
        );

        Object.assign(request, { [metaSymbol]: { initURL } });
        const response = await mod.proxy(request);
        expect(response.status, `${app} initURL=${initURL}`).toBe(404);
        await expect(response.text(), initURL).resolves.toBe("");
        expect(response.headers.get("cache-control"), initURL).toBe("no-store");
        expect(response.headers.get("x-content-type-options"), initURL).toBe(
          "nosniff",
        );
      }

      for (const safeEncodedPath of [
        "/_next/static/chunks/app/%28app%29/support-hub/page.js",
        "/_next/static/chunks/app/%28dashboard%29/donor-dashboard/settings/page.js",
        "/_next/static/chunks/app/%5Bid%5D/page.js",
        "/_next/static/chunks/%5Bturbopack%5D_browser_dev_hmr-client_hmr-client_ts_0e27i7-3y4qvy._.js",
        "/_next/static/chunks/06-o_%40sentry_core_build_esm_0ex94xiyt9zt7._.js",
      ]) {
        vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");

        const request = new NextRequest(
          `https://app.asymmetric.al${safeEncodedPath}`,
        );

        const response = await mod.proxy(request);

        const refusedByNextTraversal =
          response.status === 404 &&
          response.headers.get("cache-control") === "no-store" &&
          response.headers.get("x-content-type-options") === "nosniff";

        expect(refusedByNextTraversal, `${app} ${safeEncodedPath}`).toBe(false);
      }

      vi.unstubAllEnvs();
    });
  },
);
