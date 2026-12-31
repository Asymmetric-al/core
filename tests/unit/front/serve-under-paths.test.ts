import "../helpers/isolated-next-config";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { buildCustomRoute } from "next/dist/lib/build-custom-route";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { prepareDestination } from "next/dist/shared/lib/router/utils/prepare-destination";
import {
  afterAll,
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { APP_BASE_PATHS as PACKAGE_APP_BASE_PATHS } from "../../../packages/database/app-base-path";
import { APP_BASE_PATHS as REEXPORTED_APP_BASE_PATHS } from "../../../packages/database/document-reload";
import { canonicalUpstreamOrigin } from "../../../packages/env/src/front-origin";
import {
  APP_BASE_PATHS as SCRIPT_APP_BASE_PATHS,
  CORE_SERVE_UNDER_PATHS_ENV,
  DASHBOARD_ASSET_SEGMENT,
  frontUpstreamOrigin,
  isProductionBuildTarget,
  resolveServeUnderPaths,
  serveUnderPathsBuildEnv,
  serveUnderPathsDonorHeaders,
  serveUnderPathsDonorRewrites,
  serveUnderPathsNextConfig,
} from "../../../scripts/release/serve-under-paths.mjs";
import { securityHeaderRules } from "../../../scripts/security/headers.mjs";

const network = vi.hoisted(() => {
  const reached: string[] = [];

  const fetchSpy = vi.fn(async (input: unknown) => {
    reached.push(String(input));
    throw new Error("a test reached the network");
  });

  vi.stubGlobal("fetch", fetchSpy);

  return { reached, fetchSpy };
});

const turboConfig = z.object({
  tasks: z.object({
    build: z.object({ env: z.array(z.string()), inputs: z.array(z.string()) }),
  }),
});

function readTurboConfig(file: string) {
  return turboConfig.parse(
    JSON.parse(readFileSync(path.join(process.cwd(), file), "utf-8")),
  );
}

const ON = { [CORE_SERVE_UNDER_PATHS_ENV]: "1" };
const ADMIN_UPSTREAM = "https://a.example.test";
const MISSIONARY_UPSTREAM = "https://m.example.test";

const ORIGIN_VARIABLES = [
  "FRONT_ADMIN_ORIGIN",
  "FRONT_MISSIONARY_ORIGIN",
] as const;

const BOTH_UPSTREAMS = {
  FRONT_ADMIN_ORIGIN: ADMIN_UPSTREAM,
  FRONT_MISSIONARY_ORIGIN: MISSIONARY_UPSTREAM,
};

const BUILD_NEEDS =
  "CORE_SERVE_UNDER_PATHS=1 needs it when the donor app is built";

const ASSET_SEGMENT =
  "(?:\\.?(?:[^/.%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))|\\.\\.(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd])))(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))*";

const EXPECTED_DONOR_REWRITES = {
  beforeFiles: [
    {
      source: `/admin/_next/:path(${ASSET_SEGMENT})+`,
      destination: "https://a.example.test/admin/_next/:path+",
    },
    {
      source: `/missionary/_next/:path(${ASSET_SEGMENT})+`,
      destination: "https://m.example.test/missionary/_next/:path+",
    },
  ],
  afterFiles: [],
  fallback: [],
};

const INVALID_UPSTREAMS = [
  " https://a.example.test",
  "https://a.example.test/",
  "HTTPS://A.EXAMPLE.TEST",
  "https://a.example.test/admin",
  "http://a.example.test",
  "https://user@a.example.test",
  // oxlint-disable-next-line eslint/no-script-url -- AL-2728: Both front upstream origins must refuse this script URL without echoing it.
  "javascript:alert(1)",
];

const UPSTREAM_PARITY_VALUES = [
  undefined,
  null,
  "",
  "https://admin.example.test",
  "https://missionary.example.test",
  "http://localhost:25051",
  "http://127.0.0.1:25052",
  "http://[::1]:25051",
  "https://missionary.example.test:8443",
  "https://admin.example.test/",
  "HTTPS://ADMIN.EXAMPLE.TEST",
  "https://Admin.Example.Test",
  "https://admin.example.test/admin",
  "https://admin.example.test:443",
  "http://core-admin.vercel.app",
  "http://localhost.evil.test:25051",
  "http://127.0.0.1.evil.test:25051",
  "http://localhost:3030",
  "http://127.0.0.1:3031",
  "http://[::1]:3032",
  "http://127.1:3030",
  "ftp://a.example.test",
  "http://localhost",
  "http://127.0.0.1",
  "http://[::1]",
  "http://127.0.0.2:3030",
  "http://localhost:80",
  "http://127.0.0.1:80",
  "https://a.example.test?q=1",
  "https://a.example.test#h",
  "https://a.example.test ",
  ...INVALID_UPSTREAMS,
];

function donorRewrites(env: Record<string, string | undefined>) {
  expect(serveUnderPathsDonorRewrites).toBeTypeOf("function");

  return serveUnderPathsDonorRewrites(env);
}

function donorRefusal(env: Record<string, string | undefined>) {
  expect(serveUnderPathsDonorRewrites).toBeTypeOf("function");

  try {
    serveUnderPathsDonorRewrites(env);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }

  return null;
}

function envThatRefusesOrigins(
  values: Record<PropertyKey, string | undefined>,
) {
  return new Proxy(values, {
    get(target, property) {
      if (
        property === "FRONT_ADMIN_ORIGIN" ||
        property === "FRONT_MISSIONARY_ORIGIN"
      ) {
        throw new Error(`read ${property}`);
      }

      return target[property];
    },
  });
}

function upstreamsWith(
  variable: (typeof ORIGIN_VARIABLES)[number],
  value: string | undefined,
) {
  const env = { ...ON, ...BOTH_UPSTREAMS };

  if (value === undefined) {
    Reflect.deleteProperty(env, variable);
  } else {
    env[variable] = value;
  }

  return env;
}

beforeEach(() => {
  vi.stubGlobal("fetch", network.fetchSpy);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  assert.deepEqual(network.reached.splice(0), []);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("CORE_SERVE_UNDER_PATHS build switch", () => {
  it("defaults to off when unset or 0, and enables on 1", () => {
    expect(resolveServeUnderPaths({})).toBe(false);
    expect(resolveServeUnderPaths({ [CORE_SERVE_UNDER_PATHS_ENV]: "" })).toBe(
      false,
    );
    expect(resolveServeUnderPaths({ [CORE_SERVE_UNDER_PATHS_ENV]: "0" })).toBe(
      false,
    );
    expect(resolveServeUnderPaths({ [CORE_SERVE_UNDER_PATHS_ENV]: "1" })).toBe(
      true,
    );
  });

  it.each(["yes", "true", "2", "false", "on", " 1 ", "01"])(
    "throws on invalid switch value %j",
    (value) => {
      expect(() =>
        resolveServeUnderPaths({ [CORE_SERVE_UNDER_PATHS_ENV]: value }),
      ).toThrow(/CORE_SERVE_UNDER_PATHS/);
    },
  );

  it.each([
    { VERCEL_ENV: "production" },
    { VERCEL_ENV: "PRODUCTION" },
    { VERCEL_ENV: " Production " },
    { VERCEL_TARGET_ENV: "production" },
    { VERCEL_TARGET_ENV: "PRODUCTION" },
    { VERCEL_TARGET_ENV: "Production", VERCEL_ENV: "preview" },
    { VERCEL_TARGET_ENV: "core-development", VERCEL_ENV: "production" },
  ])("allows the approved switch on a production target %j", (targetEnv) => {
    expect(isProductionBuildTarget(targetEnv)).toBe(true);
    expect(
      resolveServeUnderPaths({
        [CORE_SERVE_UNDER_PATHS_ENV]: "1",
        ...targetEnv,
      }),
    ).toBe(true);
  });

  it.each([
    {},
    { VERCEL_ENV: "preview" },
    { VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "core-development" },
    { VERCEL_ENV: "development", VERCEL_TARGET_ENV: "development" },
  ])("allows enabled builds outside production %j", (targetEnv) => {
    expect(isProductionBuildTarget(targetEnv)).toBe(false);
    expect(
      resolveServeUnderPaths({
        [CORE_SERVE_UNDER_PATHS_ENV]: "1",
        ...targetEnv,
      }),
    ).toBe(true);
  });

  it("allows off builds even on production", () => {
    expect(
      resolveServeUnderPaths({
        VERCEL_ENV: "production",
        VERCEL_TARGET_ENV: "production",
      }),
    ).toBe(false);
    expect(
      resolveServeUnderPaths({
        [CORE_SERVE_UNDER_PATHS_ENV]: "0",
        VERCEL_ENV: "production",
        VERCEL_TARGET_ENV: "production",
      }),
    ).toBe(false);
  });

  it("returns basePath and inlined env per app in off and on modes", () => {
    expect(serveUnderPathsNextConfig("admin", {})).toEqual({
      env: { CORE_APP_BASE_PATH: "", CORE_SERVE_UNDER_PATHS: "0" },
    });
    expect(serveUnderPathsNextConfig("missionary", {})).toEqual({
      env: { CORE_APP_BASE_PATH: "", CORE_SERVE_UNDER_PATHS: "0" },
    });
    expect(serveUnderPathsNextConfig("donor", {})).toEqual({
      env: { CORE_APP_BASE_PATH: "", CORE_SERVE_UNDER_PATHS: "0" },
    });

    const on = { [CORE_SERVE_UNDER_PATHS_ENV]: "1" };
    expect(serveUnderPathsNextConfig("admin", on)).toEqual({
      basePath: "/admin",
      env: { CORE_APP_BASE_PATH: "/admin", CORE_SERVE_UNDER_PATHS: "1" },
    });
    expect(serveUnderPathsNextConfig("missionary", on)).toEqual({
      basePath: "/missionary",
      env: { CORE_APP_BASE_PATH: "/missionary", CORE_SERVE_UNDER_PATHS: "1" },
    });
    expect(serveUnderPathsNextConfig("donor", on)).toEqual({
      env: { CORE_APP_BASE_PATH: "", CORE_SERVE_UNDER_PATHS: "1" },
    });
    expect(serveUnderPathsBuildEnv("donor", on)).toEqual({
      CORE_APP_BASE_PATH: "",
      CORE_SERVE_UNDER_PATHS: "1",
    });
  });

  it("lists CORE_SERVE_UNDER_PATHS in turbo.json build env and serve-under-paths.mjs in build inputs", () => {
    const turbo = readTurboConfig("turbo.json");

    expect(turbo.tasks.build.env).toContain(CORE_SERVE_UNDER_PATHS_ENV);
    expect(turbo.tasks.build.inputs).toContain(
      "$TURBO_ROOT$/scripts/release/serve-under-paths.mjs",
    );
  });

  it("keeps the prefix tables in serve-under-paths.mjs and app-base-path.ts equal", () => {
    expect(SCRIPT_APP_BASE_PATHS).toEqual(PACKAGE_APP_BASE_PATHS);
    expect(REEXPORTED_APP_BASE_PATHS).toBe(PACKAGE_APP_BASE_PATHS);
  });
});

describe("donor header rules for serving under paths", () => {
  const sampleRules = [
    {
      source: "/(.*)",
      headers: [
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ],
    },
    {
      source: "/:all*(svg|jpg|jpeg|png|gif|ico|webp|avif)",
      headers: [
        { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
      ],
    },
    {
      source: "/:all*(js|css)",
      headers: [
        { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
      ],
    },
    {
      source: "/:all*(woff|woff2|ttf|otf|eot)",
      headers: [
        { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
      ],
    },
    {
      source: "/sitemap.xml",
      headers: [{ key: "Cache-Control", value: "public, max-age=86400" }],
    },
  ];

  it("returns the exact rules untouched when off", () => {
    expect(serveUnderPathsDonorHeaders(sampleRules, {})).toEqual(sampleRules);
  });

  it("skips /admin and /missionary on both security and immutable rules when on", async () => {
    const { pathToRegexp } = z
      .object({
        pathToRegexp: z.function({
          input: [z.string()],
          output: z.instanceof(RegExp),
        }),
      })
      .parse(
        createRequire(import.meta.url)("next/dist/compiled/path-to-regexp"),
      );

    const rules = z.array(z.object({ source: z.string() })).parse(
      serveUnderPathsDonorHeaders(sampleRules, {
        [CORE_SERVE_UNDER_PATHS_ENV]: "1",
      }),
    );

    const [security, image, css, font, sitemap] = rules;
    assert.isDefined(security);
    assert.isDefined(css);
    assert.isDefined(image);
    assert.isDefined(font);
    const securityRe = pathToRegexp(security.source);
    const cssRe = pathToRegexp(css.source);
    const imgRe = pathToRegexp(image.source);
    const fontRe = pathToRegexp(font.source);

    for (const kept of [
      "/",
      "/workers",
      "/administration",
      "/missionary-stories",
      "/admin.json",
      "/invite/x",
    ]) {
      expect(securityRe.test(kept), `security should match ${kept}`).toBe(true);
    }

    for (const skipped of [
      "/admin",
      "/admin/",
      "/admin/invite/x",
      "/admin/x.css",
      "/missionary",
      "/missionary/",
      "/missionary/invite/x",
      "/missionary/x.css",
    ]) {
      expect(securityRe.test(skipped), `security should skip ${skipped}`).toBe(
        false,
      );
    }

    expect(cssRe.test("/x.css")).toBe(true);
    expect(cssRe.test("/assets/app.js")).toBe(true);
    expect(cssRe.test("/administration/app.css")).toBe(true);
    expect(cssRe.test("/missionary-stories/app.css")).toBe(true);
    expect(cssRe.test("/admin/x.css")).toBe(false);
    expect(cssRe.test("/missionary/x.css")).toBe(false);
    expect(cssRe.test("/admin/deep/a.js")).toBe(false);
    expect(cssRe.test("/missionary/deep/a.js")).toBe(false);

    expect(imgRe.test("/logo.png")).toBe(true);
    expect(imgRe.test("/admin/logo.png")).toBe(false);
    expect(imgRe.test("/missionary/logo.png")).toBe(false);

    expect(fontRe.test("/fonts/inter.woff2")).toBe(true);
    expect(fontRe.test("/admin/fonts/inter.woff2")).toBe(false);
    expect(fontRe.test("/missionary/fonts/inter.woff2")).toBe(false);

    assert.isDefined(sitemap);
    expect(sitemap.source).toBe("/sitemap.xml");
  });
});

describe("the donor's rewrites of the dashboards' static files", () => {
  it.each([
    {},
    { [CORE_SERVE_UNDER_PATHS_ENV]: "" },
    { [CORE_SERVE_UNDER_PATHS_ENV]: "0" },
  ])("is off for %j and reads neither origin", (values) => {
    expect(donorRewrites(envThatRefusesOrigins(values))).toBeUndefined();
  });

  it("sends each dashboard's /_next/ to its own origin when on", () => {
    const rewrites = donorRewrites({ ...ON, ...BOTH_UPSTREAMS });
    expect(rewrites).toStrictEqual(EXPECTED_DONOR_REWRITES);

    for (const entry of rewrites?.beforeFiles ?? []) {
      expect(Object.keys(entry)).toEqual(["source", "destination"]);
    }
  });

  it.each(
    ORIGIN_VARIABLES.flatMap((variable) => [
      [variable, undefined] as const,
      [variable, ""] as const,
    ]),
  )("refuses a missing %s (%j) by name", (variable, value) => {
    const message = donorRefusal(upstreamsWith(variable, value));
    expect(message).toMatch(new RegExp(`^${variable} is missing`));
    expect(message).toContain(BUILD_NEEDS);
    expect(message).not.toContain(ADMIN_UPSTREAM);
    expect(message).not.toContain(MISSIONARY_UPSTREAM);
  });

  it("names the staff origin first when both are missing", () => {
    expect(donorRefusal({ ...ON })).toMatch(/^FRONT_ADMIN_ORIGIN is missing/);
  });

  it.each(
    ORIGIN_VARIABLES.flatMap((variable) =>
      INVALID_UPSTREAMS.map((value) => [variable, value] as const),
    ),
  )("refuses %s = %j as invalid without printing it", (variable, value) => {
    const message = donorRefusal(upstreamsWith(variable, value));
    expect(message).toMatch(new RegExp(`^${variable} is invalid`));
    expect(message).toContain(BUILD_NEEDS);
    expect(message).not.toContain(value);
    expect(message).not.toContain(value.trim());
    expect(message).not.toContain("a.example.test");
    expect(message).not.toContain("m.example.test");
  });

  it("accepts loopback upstream origins", () => {
    expect(
      donorRewrites({
        ...ON,
        FRONT_ADMIN_ORIGIN: "http://localhost:3030",
        FRONT_MISSIONARY_ORIGIN: "http://127.0.0.1:3031",
      })?.beforeFiles.map((entry) => entry.destination),
    ).toEqual([
      "http://localhost:3030/admin/_next/:path+",
      "http://127.0.0.1:3031/missionary/_next/:path+",
    ]);
    expect(
      donorRewrites({
        ...ON,
        FRONT_ADMIN_ORIGIN: "http://[::1]:3032",
        FRONT_MISSIONARY_ORIGIN: "http://[::1]:3033",
      })?.beforeFiles.map((entry) => entry.destination),
    ).toEqual([
      "http://[::1]:3032/admin/_next/:path+",
      "http://[::1]:3033/missionary/_next/:path+",
    ]);
  });

  it("validates both upstreams on production and refuses an invalid switch before reading them", () => {
    expect(
      serveUnderPathsDonorRewrites({
        ...ON,
        ...BOTH_UPSTREAMS,
        VERCEL_ENV: "production",
      }),
    ).toEqual(EXPECTED_DONOR_REWRITES);

    const badSwitch = donorRefusal(
      envThatRefusesOrigins({ [CORE_SERVE_UNDER_PATHS_ENV]: "2" }),
    );

    expect(badSwitch).toMatch(/^Invalid CORE_SERVE_UNDER_PATHS value/);
  });

  it("copies the shared upstream-origin rule exactly", () => {
    expect(frontUpstreamOrigin).toBeTypeOf("function");

    for (const value of UPSTREAM_PARITY_VALUES) {
      expect(frontUpstreamOrigin(value), String(value)).toBe(
        canonicalUpstreamOrigin(value),
      );
    }

    expect(frontUpstreamOrigin("https://admin.example.test")).toBe(
      "https://admin.example.test",
    );
    expect(frontUpstreamOrigin("http://[::1]:25051")).toBe(
      "http://[::1]:25051",
    );
    expect(frontUpstreamOrigin("http://core-admin.vercel.app")).toBeNull();
  });
});

const REWRITTEN_ASSETS = [
  "/admin/_next/static/chunks/a.js",
  "/admin/_next/static/immutable/chunks/a.css",
  "/admin/_next/static/a..b.js",
  "/admin/_next/static/.a.js",
  "/admin/_next/static/..a.js",
  "/admin/_next/static/.../a.js",
  "/admin/_next/image",
  "/missionary/_next/static/css/a.css",
  "/admin/_next/static/chunks/app/%28app%29/page.js",
  "/admin/_next/static/chunks/app/%5Bid%5D/page.js",
  "/admin/_next/static/chunks/%5Bturbopack%5D_browser_dev_hmr-client_hmr-client_ts_0e27i7-3y4qvy._.js",
  "/admin/_next/static/chunks/06-o_%40sentry_core_build_esm_0ex94xiyt9zt7._.js",
  "/missionary/_next/static/chunks/app/%28app%29/page.js",
  "/missionary/_next/static/chunks/app/%5bid%5d/page.js",
];

const NOT_REWRITTEN = [
  "/admin/_next",
  "/admin/_next/",
  "/admin/_next/.",
  "/admin/_next/..",
  "/admin/_next/./a",
  "/admin/_next/static/..",
  "/admin/_next/static/./a.js",
  "/admin/_next/static/../chunks/a.js",
  "/admin/_next//a",
  "/admin/_next/static//a.js",
  "/admin/_next/../../eve/v1/info",
  "/admin/_next/../../eve/v1/github",
  "/admin/_next/static/../../../eve/v1/health",
  "/Admin/_next/../../eve/v1/info",
  "/missionary/_next/.",
  "/missionary/_next/../../api/health",
  "/missionary/_next/static/../../../missionary/login",
  "/admin/_next/static/%2e/chunks/a.js",
  "/admin/_next/static/%2e%2e/api/health",
  "/admin/_next/%2e%2e/donor-dashboard",
  "/missionary/_next/static/%2E/chunks/a.js",
  "/missionary/_next/static/%2e%2e/api/health",
  "/admin/_next/static/%2f/chunks/a.js",
  "/admin/_next/static/%2F/chunks/a.js",
  "/admin/_next/static/%5c/chunks/a.js",
  "/admin/_next/static/%5C/chunks/a.js",
  "/admin/_next/static/a\\b.js",
  "/admin/_next/static/%25/chunks/a.js",
  "/admin/_next/static/%252e/chunks/a.js",
  "/admin/_next/static/%00/chunks/a.js",
  "/admin/_next/static/%1f/chunks/a.js",
  "/admin/_next/static/%/chunks/a.js",
  "/admin/_next/static/%ZZ/chunks/a.js",
  "/admin/_next/static/chunks/app/%28app%29/%2e%2e/api/health",
  "/missionary/_next/static/%5c/chunks/a.js",
  "/missionary/_next/static/%00/chunks/a.js",
];

function enabledRewrites() {
  const rewrites = serveUnderPathsDonorRewrites({ ...ON, ...BOTH_UPSTREAMS });
  assert.isDefined(rewrites);

  return rewrites.beforeFiles;
}

function serverRewrite(pathname: string) {
  for (const rule of enabledRewrites()) {
    const params = getPathMatch(rule.source, {
      strict: true,
      removeUnnamedParams: true,
      sensitive: false,
    })(pathname);

    if (params !== false) {
      return { rule, params };
    }
  }

  return null;
}

function manifestRewrite(pathname: string) {
  return (
    enabledRewrites().find((rule) =>
      new RegExp(buildCustomRoute("rewrite", rule).regex).test(pathname),
    ) ?? null
  );
}

describe("the enabled rewrites of the dashboards' static files, on raw paths", () => {
  it("builds each source from the one segment rule", () => {
    expect(DASHBOARD_ASSET_SEGMENT).toBe(ASSET_SEGMENT);
    expect(enabledRewrites().map((rule) => rule.source)).toEqual([
      `/admin/_next/:path(${ASSET_SEGMENT})+`,
      `/missionary/_next/:path(${ASSET_SEGMENT})+`,
    ]);
  });

  it.each(REWRITTEN_ASSETS)(
    "sends %s to its dashboard's origin, same path",
    (pathname) => {
      const matched = serverRewrite(pathname);
      assert.isNotNull(matched);
      expect(manifestRewrite(pathname)?.source).toBe(matched.rule.source);

      const { parsedDestination } = prepareDestination({
        appendParamsToQuery: false,
        destination: matched.rule.destination,
        params: matched.params,
        query: {},
      });

      const origin = pathname.startsWith("/admin/")
        ? ADMIN_UPSTREAM
        : MISSIONARY_UPSTREAM;

      expect(
        `${parsedDestination.protocol}//${parsedDestination.hostname}${parsedDestination.pathname}`,
      ).toBe(`${origin}${pathname}`);
    },
  );

  it.each(NOT_REWRITTEN)(
    "does not rewrite %s, which is not one or more plain segments",
    (pathname) => {
      expect(serverRewrite(pathname)).toBeNull();
      expect(manifestRewrite(pathname.toLowerCase())).toBeNull();
    },
  );

  it("still matches a source without regard to case, after the proxy ran", () => {
    expect(serverRewrite("/Admin/_next/static/chunks/a.js")?.rule.source).toBe(
      `/admin/_next/:path(${ASSET_SEGMENT})+`,
    );
  });
});

describe("the three next.config.ts files in off and on modes", () => {
  it("marks preview responses private even when development replaces Cache-Control", async () => {
    const { nextConfig } = await import("../../../apps/admin/next.config");
    const rules = await nextConfig.headers?.();

    const preview = rules?.find(
      (rule) => rule.source === "/web-studio/preview/:path*",
    );

    expect(preview?.headers).toContainEqual({
      key: "Cache-Control",
      value: "private, no-store, no-transform, max-age=0",
    });
  });

  it("keeps security headers and asset rules and lets the donor proxy handle /home after admission when serve-under-paths is off", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("VERCEL_TARGET_ENV", "");

    const adminMod = await import("../../../apps/admin/next.config");
    const missionaryMod = await import("../../../apps/missionary/next.config");
    const donorMod = await import("../../../apps/donor/next.config");

    const adminCfg = adminMod.nextConfig;
    expect(adminCfg.basePath).toBeUndefined();
    expect(adminCfg.env?.CORE_APP_BASE_PATH).toBe("");
    expect(adminCfg.env?.CORE_SERVE_UNDER_PATHS).toBe("0");
    expect((await adminCfg.headers?.())?.map((h) => h.source)).toEqual([
      ...securityHeaderRules("admin").map((rule) => rule.source),
      "/api/admin/members/invitations",
      "/api/admin/workers/:assignmentId/invite",
      "/web-studio/preview/:path*",
      "/:address*/settings/agents/connect",
      "/invite",
      "/invite/:path*",
      "/auth/link/:path*",
    ]);
    expect((await adminCfg.redirects?.())?.map((r) => r.source)).toEqual([
      "/mc",
      "/mc/",
      "/mc/:path*",
    ]);

    const missionaryCfg = missionaryMod.default;
    expect(missionaryCfg.basePath).toBeUndefined();
    expect(missionaryCfg.env?.CORE_APP_BASE_PATH).toBe("");
    expect(missionaryCfg.env?.CORE_SERVE_UNDER_PATHS).toBe("0");
    expect((await missionaryCfg.headers?.())?.map((h) => h.source)).toEqual([
      ...securityHeaderRules("missionary").map((rule) => rule.source),
      "/invite",
      "/invite/:path*",
      "/auth/link/:path*",
    ]);
    expect((await missionaryCfg.redirects?.())?.map((r) => r.source)).toEqual([
      "/ministry-updates",
      "/:prefix([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?:~[a-z_]+)?)/ministry-updates",
      "/email-studio",
      "/:prefix([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?:~[a-z_]+)?)/email-studio",
    ]);
    expect(Object.hasOwn(adminCfg, "skipTrailingSlashRedirect")).toBe(false);
    expect(Object.hasOwn(missionaryCfg, "skipTrailingSlashRedirect")).toBe(
      false,
    );

    const donorCfg = donorMod.default;
    expect(donorCfg.basePath).toBeUndefined();
    expect(donorCfg.env?.CORE_APP_BASE_PATH).toBe("");
    expect(donorCfg.env?.CORE_SERVE_UNDER_PATHS).toBe("0");
    expect((await donorCfg.headers?.())?.map((h) => h.source)).toEqual([
      "/(.*)",
      "/((?!(?:admin|api|auth|care|checkout|choose-organization|cookies|donor-dashboard|forgot-password|funds|help|home|index|invite|lang|login|maplibre|missionary|no-access|operator|privacy|projects|register|sign|terms|web-studio|workers)(?:/|$)|(?:give|missionaries)/.+)[a-z0-9/-]*)",
      "/checkout/:rest*",
      "/((?!(?:api|auth)(?:/|$)).*[.](?:svg|jpg|jpeg|png|gif|ico|webp|avif))",
      "/((?!(?:api|auth)(?:/|$)).*[.](?:mjs|js|css))",
      "/((?!(?:api|auth)(?:/|$)).*[.](?:woff|woff2|ttf|otf|eot))",
      "/sitemap.xml",
      "/robots.txt",
      "/auth/link/:path*",
    ]);
    expect(donorCfg.redirects).toBeUndefined();
    expect(donorCfg.skipTrailingSlashRedirect).toBe(true);
    expect(donorCfg.images?.formats).toEqual(["image/avif", "image/webp"]);
    expect(donorCfg.rewrites).toBeUndefined();
  });

  it("keeps the page on which a person connects a program out of every cache and every referrer", async () => {
    const adminMod = await import("../../../apps/admin/next.config");
    const rules = await adminMod.nextConfig.headers?.();

    expect(
      rules?.find(
        ({ source }) => source === "/:address*/settings/agents/connect",
      )?.headers,
    ).toEqual([
      {
        key: "Cache-Control",
        value: "private, no-store, no-transform, max-age=0",
      },
      { key: "CDN-Cache-Control", value: "no-store" },
      { key: "Vercel-CDN-Cache-Control", value: "no-store" },
      { key: "Referrer-Policy", value: "no-referrer" },
    ]);
  });

  it("loads the donor config off with no rewrites whatever the origins hold", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("VERCEL_TARGET_ENV", "");
    vi.stubEnv("FRONT_ADMIN_ORIGIN", "not an origin");
    vi.stubEnv("FRONT_MISSIONARY_ORIGIN", "http://m.example.test");

    const donorMod = await import("../../../apps/donor/next.config");

    expect(donorMod.default.rewrites).toBeUndefined();
    expect(donorMod.default.env?.CORE_SERVE_UNDER_PATHS).toBe("0");
  });

  it("sets basePath, inlined env, donor header skips and the donor's static-file rewrites when CORE_SERVE_UNDER_PATHS=1, and leaves the dashboards' redirects and trailing-slash 308s to their proxies (D-18, N2 part 2a: on, redirects() is [] and skipTrailingSlashRedirect is true, so nothing answers before the name is admitted)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("VERCEL_TARGET_ENV", "");
    vi.stubEnv("FRONT_ADMIN_ORIGIN", ADMIN_UPSTREAM);
    vi.stubEnv("FRONT_MISSIONARY_ORIGIN", MISSIONARY_UPSTREAM);

    const adminMod = await import("../../../apps/admin/next.config");
    const missionaryMod = await import("../../../apps/missionary/next.config");
    const donorMod = await import("../../../apps/donor/next.config");

    const adminCfg = adminMod.nextConfig;
    expect(adminCfg.basePath).toBe("/admin");
    expect(adminCfg.env?.CORE_APP_BASE_PATH).toBe("/admin");
    expect(adminCfg.env?.CORE_SERVE_UNDER_PATHS).toBe("1");
    expect((await adminCfg.headers?.())?.map((h) => h.source)).toEqual([
      ...securityHeaderRules("admin").map((rule) => rule.source),
      "/api/admin/members/invitations",
      "/api/admin/workers/:assignmentId/invite",
      "/web-studio/preview/:path*",
      "/:address*/settings/agents/connect",
      "/invite",
      "/invite/:path*",
      "/auth/link/:path*",
    ]);
    await expect(adminCfg.redirects?.()).resolves.toEqual([]);
    expect(adminCfg.skipTrailingSlashRedirect).toBe(true);

    const missionaryCfg = missionaryMod.default;
    expect(missionaryCfg.basePath).toBe("/missionary");
    expect(missionaryCfg.env?.CORE_APP_BASE_PATH).toBe("/missionary");
    expect(missionaryCfg.env?.CORE_SERVE_UNDER_PATHS).toBe("1");
    expect((await missionaryCfg.headers?.())?.map((h) => h.source)).toEqual([
      ...securityHeaderRules("missionary").map((rule) => rule.source),
      "/invite",
      "/invite/:path*",
      "/auth/link/:path*",
    ]);
    await expect(missionaryCfg.redirects?.()).resolves.toEqual([]);
    expect(missionaryCfg.skipTrailingSlashRedirect).toBe(true);

    const donorCfg = donorMod.default;
    expect(donorCfg.basePath).toBeUndefined();
    expect(donorCfg.env?.CORE_APP_BASE_PATH).toBe("");
    expect(donorCfg.env?.CORE_SERVE_UNDER_PATHS).toBe("1");
    const donorHeaders = await donorCfg.headers?.();
    expect(donorHeaders?.[0]?.source).not.toBe("/(.*)");
    expect(donorHeaders?.[2]?.source).not.toBe("/:all*(js|css)");
    expect(donorCfg.skipTrailingSlashRedirect).toBe(true);
    await expect(donorCfg.rewrites?.()).resolves.toStrictEqual(
      EXPECTED_DONOR_REWRITES,
    );
  });

  it.each(ORIGIN_VARIABLES)(
    "refuses to load the donor config when CORE_SERVE_UNDER_PATHS=1 and %s is missing",
    async (variable) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      vi.stubEnv("VERCEL_ENV", "");
      vi.stubEnv("VERCEL_TARGET_ENV", "");
      vi.stubEnv("FRONT_ADMIN_ORIGIN", ADMIN_UPSTREAM);
      vi.stubEnv("FRONT_MISSIONARY_ORIGIN", MISSIONARY_UPSTREAM);
      vi.stubEnv(variable, "");

      await expect(import("../../../apps/donor/next.config")).rejects.toThrow(
        new RegExp(`^${variable} is missing`),
      );
    },
  );

  it("refuses to load the donor config when CORE_SERVE_UNDER_PATHS=1 and an origin is invalid, without printing it", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("VERCEL_TARGET_ENV", "");
    vi.stubEnv("FRONT_ADMIN_ORIGIN", ADMIN_UPSTREAM);
    vi.stubEnv("FRONT_MISSIONARY_ORIGIN", "http://m.example.test");

    let failure: unknown;

    try {
      await import("../../../apps/donor/next.config");
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(Error);
    assert.instanceOf(failure, Error);
    expect(failure.message).toMatch(/^FRONT_MISSIONARY_ORIGIN is invalid/);
    expect(failure.message).not.toContain("m.example.test");
  });

  it("loads admin next.config when CORE_SERVE_UNDER_PATHS=1 on production", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("VERCEL_TARGET_ENV", "");

    expect(
      (await import("../../../apps/admin/next.config")).nextConfig.basePath,
    ).toBe("/admin");
  });

  it("hashes both origins in the donor build and leaves the root build env alone", () => {
    const donorTurbo = readTurboConfig("apps/donor/turbo.json");

    expect(donorTurbo.tasks.build.env).toEqual([
      "$TURBO_EXTENDS$",
      "EXPOSE_TESTING_API",
      "VERCEL_GIT_COMMIT_SHA",
      "GIT_SHA",
      "GITHUB_SHA",
      "FRONT_ADMIN_ORIGIN",
      "FRONT_MISSIONARY_ORIGIN",
    ]);
    expect(donorTurbo.tasks.build.inputs).toEqual([
      "$TURBO_EXTENDS$",
      "$TURBO_ROOT$/scripts/copy-maplibre-worker-assets.mjs",
      "$TURBO_ROOT$/scripts/resolve-monorepo-root.mjs",
      "$TURBO_ROOT$/scripts/sentry/next-config.mjs",
      "$TURBO_ROOT$/supabase/migrations/*.sql",
      "$TURBO_ROOT$/apps/admin/src/migrations/*.ts",
      "$TURBO_ROOT$/scripts/release/migration-heads.mjs",
    ]);

    const rootTurbo = readTurboConfig("turbo.json");

    expect(rootTurbo.tasks.build.env).toContain(CORE_SERVE_UNDER_PATHS_ENV);
    expect(rootTurbo.tasks.build.env).not.toContain("FRONT_ADMIN_ORIGIN");
    expect(rootTurbo.tasks.build.env).not.toContain("FRONT_MISSIONARY_ORIGIN");
  });
});
