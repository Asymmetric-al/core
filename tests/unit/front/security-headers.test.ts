import "../helpers/isolated-next-config";
import {
  DONOR_CODE_ROUTE_PATHS,
  DONOR_CODE_ROUTE_PREFIXES,
} from "../../../apps/donor/lib/route-policy";
import { PERMANENT_PUBLIC_PAGE_SEGMENTS } from "../../../packages/lib/cms/public-page";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { z } from "zod";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  POLICY_PAGES,
  POLICY_REPORT_PATH,
  STORAGE_PATHS,
  contentPolicy,
  securityHeaderRules,
} from "../../../scripts/security/headers.mjs";

const { pathToRegexp } = z
  .object({
    pathToRegexp: z.function({
      input: [
        z.string(),
        z.array(z.unknown()),
        z.object({
          strict: z.boolean(),
          sensitive: z.boolean(),
          delimiter: z.string(),
        }),
      ],
      output: z.instanceof(RegExp),
    }),
  })
  .parse(createRequire(import.meta.url)("next/dist/compiled/path-to-regexp"));

const headerRules = z.array(
  z.object({
    source: z.string(),
    headers: z.array(z.object({ key: z.string(), value: z.string() })),
  }),
);

type Rule = z.infer<typeof headerRules>[number];

type App = "admin" | "donor" | "missionary";

const SUPABASE = "https://abcdefghijklmnop.supabase.co";

const SENTRY_DSN =
  "https://0123456789abcdef@o4500000000000000.ingest.us.sentry.io/4500000000000001";

const TENANT = "00000000-0000-4000-8000-000000000001";

const ENV = {
  NODE_ENV: "production",
  NEXT_PUBLIC_SUPABASE_URL: SUPABASE,
  NEXT_PUBLIC_SENTRY_DSN: SENTRY_DSN,
};

const BASE = (storage: string, reportUri: string) =>
  [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${SUPABASE}/storage/v1/object/public/`,
    `connect-src 'self'${storage}`,
    "frame-src 'none'",
    "worker-src blob:",
    `report-uri ${reportUri}`,
  ].join("; ");

const VIDEO_FRAMES =
  "frame-src https://www.youtube-nocookie.com https://player.vimeo.com";

const UPLOADS = ` ${SUPABASE}/storage/v1/object/upload/sign/`;

const EXPECTED: Record<App, Record<string, string>> = {
  admin: {
    base: BASE(UPLOADS, "/api/csp-report"),
    "/pdf": BASE(UPLOADS, "/api/csp-report")
      .replace(
        "script-src 'self' 'unsafe-inline'",
        "script-src 'self' 'unsafe-inline' https://editor.unlayer.com",
      )
      .replace("frame-src 'none'", "frame-src https://editor.unlayer.com"),
    "/mobilize/locations": BASE(UPLOADS, "/api/csp-report")
      .replace(
        `img-src 'self' data: blob: ${SUPABASE}/storage/v1/object/public/`,
        `img-src 'self' data: blob: ${SUPABASE}/storage/v1/object/public/ https://basemaps.cartocdn.com https://*.basemaps.cartocdn.com`,
      )
      .replace(
        `connect-src 'self'${UPLOADS}`,
        `connect-src 'self'${UPLOADS} https://basemaps.cartocdn.com https://*.basemaps.cartocdn.com`,
      )
      .replace("worker-src blob:", "worker-src blob: 'self'"),
  },
  donor: {
    base: BASE("", "/api/csp-report").replace(
      "worker-src blob:",
      "worker-src 'none'",
    ),
    "/checkout": BASE("", "/api/csp-report")
      .replace("worker-src blob:", "worker-src 'none'")
      .replace(
        "script-src 'self' 'unsafe-inline'",
        "script-src 'self' 'unsafe-inline' https://js.stripe.com https://*.js.stripe.com https://challenges.cloudflare.com",
      )
      .replace(
        `connect-src 'self';`,
        `connect-src 'self' https://api.stripe.com;`,
      )
      .replace(
        "frame-src 'none'",
        "frame-src https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://challenges.cloudflare.com",
      ),
  },
  missionary: { base: BASE(UPLOADS, "/api/csp-report") },
};

const DENIED =
  "camera=(), microphone=(), geolocation=(), interest-cohort=(), browsing-topics=()";

const LOCATION_ON_ITS_PAGE =
  "camera=(), microphone=(), geolocation=(self), interest-cohort=(), browsing-topics=()";

const FIXED = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": DENIED,
  "x-frame-options": "DENY",
  "x-dns-prefetch-control": "off",
};

function headersFor(rules: Rule[], pathname: string) {
  const sent: Record<string, string> = {};

  for (const rule of rules) {
    const pattern = pathToRegexp(rule.source, [], {
      strict: true,
      sensitive: false,
      delimiter: "/",
    });

    if (!pattern.test(pathname)) {
      continue;
    }

    for (const { key, value } of rule.headers) {
      sent[key.toLowerCase()] = value;
    }
  }

  return sent;
}

async function configs() {
  const admin = (await import("../../../apps/admin/next.config")).nextConfig;

  const missionary = (await import("../../../apps/missionary/next.config"))
    .default;

  const donor = (await import("../../../apps/donor/next.config")).default;

  return { admin, donor, missionary };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("VERCEL_TARGET_ENV", "");

  for (const [name, value] of Object.entries(ENV)) {
    vi.stubEnv(name, value);
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the one header list", () => {
  it("keeps player frames off private previews and every reserved donor address", () => {
    const policy = (rules: Rule[], pathname: string) =>
      headersFor(rules, pathname)["content-security-policy-report-only"];

    const donor = securityHeaderRules("donor", { env: ENV });
    const admin = securityHeaderRules("admin", { env: ENV });
    expect
      .soft(policy(admin, "/web-studio/preview/pages/42"))
      .toBe(EXPECTED.admin.base);

    for (const address of [
      ...DONOR_CODE_ROUTE_PATHS,
      ...DONOR_CODE_ROUTE_PREFIXES.flatMap((prefix) => [
        prefix,
        `${prefix}example`,
      ]),
      ...PERMANENT_PUBLIC_PAGE_SEGMENTS.flatMap((segment) => [
        `/${segment}`,
        `/${segment}/example`,
      ]),
      "/index",
      "/give/reading",
      "/missionaries/team/reading",
    ]) {
      expect
        .soft(policy(donor, address), address)
        .toBe(
          address === "/checkout" || address.startsWith("/checkout/")
            ? EXPECTED.donor["/checkout"]
            : EXPECTED.donor.base,
        );
    }
  });

  it("admits just the two player frames on released pages", () => {
    const rules = securityHeaderRules("donor", { env: ENV });

    for (const address of [
      "/",
      "/our-work/reading",
      "/give",
      "/give/",
      "/missionaries",
      "/missionaries/",
    ]) {
      const headers = headersFor(rules, address);

      expect(headers["content-security-policy-report-only"]).toBe(
        EXPECTED.donor.base?.replace("frame-src 'none'", VIDEO_FRAMES),
      );
      expect(headers["referrer-policy"]).toBe(
        "strict-origin-when-cross-origin",
      );
    }
  });

  it("sends every policy each app has exactly as pinned, so a new host or Storage path fails here", () => {
    for (const app of ["admin", "donor", "missionary"] as const) {
      expect(contentPolicy(app, { env: ENV })).toBe(EXPECTED[app].base);

      for (const page of POLICY_PAGES[app]) {
        expect(contentPolicy(app, { env: ENV, page: page.path })).toBe(
          EXPECTED[app][page.path],
        );
      }

      expect(Object.keys(EXPECTED[app])).toEqual([
        "base",
        ...POLICY_PAGES[app].map((page) => page.path),
      ]);
    }
  });

  it("admits the project's Storage by path only: public objects for images in all three, signed uploads for admin and missionary, never PostgREST, Auth or Realtime", () => {
    expect(STORAGE_PATHS).toEqual({
      images: "/storage/v1/object/public/",
      uploads: "/storage/v1/object/upload/sign/",
    });

    const storageSources = (app: App) =>
      [
        contentPolicy(app, { env: ENV }),
        ...POLICY_PAGES[app].map((page) =>
          contentPolicy(app, { env: ENV, page: page.path }),
        ),
      ].flatMap((policy) =>
        policy.split("; ").flatMap((directive) => {
          const [name, ...sources] = directive.split(" ");

          return sources
            .filter((source) => source.includes("supabase"))
            .map((source) => `${name} ${source}`);
        }),
      );

    const unique = (app: App) => [...new Set(storageSources(app))];
    expect(unique("admin")).toEqual([
      `img-src ${SUPABASE}/storage/v1/object/public/`,
      `connect-src ${SUPABASE}/storage/v1/object/upload/sign/`,
    ]);
    expect(unique("missionary")).toEqual([
      `img-src ${SUPABASE}/storage/v1/object/public/`,
      `connect-src ${SUPABASE}/storage/v1/object/upload/sign/`,
    ]);
    expect(unique("donor")).toEqual([
      `img-src ${SUPABASE}/storage/v1/object/public/`,
    ]);

    for (const app of ["admin", "donor", "missionary"] as const) {
      for (const source of storageSources(app)) {
        expect(source).not.toMatch(/\*|\/rest\/|\/auth\/|\/realtime\//);
      }
    }
  });

  it("admits no Storage when its address is unset or not a web address", () => {
    const policy = contentPolicy("admin", {
      env: { NEXT_PUBLIC_SUPABASE_URL: "postgres://x", NODE_ENV: "production" },
    });

    expect(policy).toContain("img-src 'self' data: blob:;");
    expect(policy).toContain("connect-src 'self';");
  });

  it("names no Sentry host on any page: each app sends its errors to its own address (AL-2671 N6 part 3c)", () => {
    for (const app of ["admin", "donor", "missionary"] as const) {
      for (const page of [
        undefined,
        ...POLICY_PAGES[app].map((entry) => entry.path),
      ]) {
        for (const basePath of ["", `/${app}`]) {
          const policy = contentPolicy(app, { env: ENV, page, basePath });
          expect(policy, `${app} ${page ?? "base"}`).not.toMatch(/sentry/i);
        }
      }
    }
  });

  it("refuses a wildcard in a configured host before it writes a policy (AL-2671 N6 part 3b, fix round)", () => {
    const env = { ...ENV, NEXT_PUBLIC_SUPABASE_URL: "https://*.supabase.co" };
    expect(() => contentPolicy("admin", { env })).toThrow(/wildcard/);
    expect(() => securityHeaderRules("donor", { env })).toThrow(/wildcard/);
  });

  it("admits eval only in development, where React's debugging needs it", () => {
    expect(
      contentPolicy("donor", { env: { ...ENV, NODE_ENV: "development" } }),
    ).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval';");
    expect(contentPolicy("donor", { env: ENV })).not.toContain("unsafe-eval");
  });

  it("refuses an app it does not know and a page an app does not have", () => {
    // @ts-expect-error AL-2728: Exercise runtime rejection of an unknown app outside the supported keys.
    expect(() => securityHeaderRules("front")).toThrow(/Unknown app/);
    expect(() => contentPolicy("missionary", { page: "/pdf" })).toThrow(
      /No policy page/,
    );
  });
});

describe("the three apps' headers, off", () => {
  it("sends the fixed headers and the base policy as report-only on every path of every app, and no header from before", async () => {
    const all = await configs();

    for (const app of ["admin", "donor", "missionary"] as const) {
      const rules = headerRules.parse(await all[app].headers?.());

      for (const pathname of ["/", "/login", "/api/profile", "/x.json"]) {
        const sent = headersFor(rules, pathname);
        expect(sent).toMatchObject(FIXED);
        expect(sent["content-security-policy-report-only"]).toBe(
          app === "donor" && pathname === "/"
            ? EXPECTED.donor.base?.replace("frame-src 'none'", VIDEO_FRAMES)
            : EXPECTED[app].base,
        );
        expect(sent).not.toHaveProperty("reporting-endpoints");
        expect(sent).not.toHaveProperty("content-security-policy");
        expect(sent).not.toHaveProperty("x-xss-protection");
      }

      expect(all[app].poweredByHeader).toBe(false);
    }
  });

  it("gives a policy page its hosts at every address it has, and no other path", async () => {
    const { admin, donor, missionary } = await configs();
    const adminRules = headerRules.parse(await admin.headers?.());
    const donorRules = headerRules.parse(await donor.headers?.());
    const missionaryRules = headerRules.parse(await missionary.headers?.());

    const policy = (rules: Rule[], pathname: string) =>
      headersFor(rules, pathname)["content-security-policy-report-only"];

    for (const pathname of [
      "/pdf",
      `/${TENANT}/pdf`,
      `/${TENANT}~finance/pdf`,
      "/~finance/pdf",
    ]) {
      expect(policy(adminRules, pathname)).toBe(EXPECTED.admin["/pdf"]);
    }

    for (const pathname of [
      "/mobilize/locations",
      `/${TENANT}/mobilize/locations`,
      "/maplibre/maplibre-gl-worker.mjs",
      "/maplibre/maplibre-gl-shared.mjs",
    ]) {
      expect(policy(adminRules, pathname)).toBe(
        EXPECTED.admin["/mobilize/locations"],
      );
    }

    for (const pathname of [
      "/pdfs",
      `/${TENANT}/pdf-templates`,
      "/web-studio/pdf",
      `/${TENANT}/mobilize`,
      `/${TENANT}/settings/pdf`,
    ]) {
      expect(policy(adminRules, pathname)).toBe(EXPECTED.admin.base);
    }

    for (const pathname of ["/checkout", "/checkout/x"]) {
      expect(policy(donorRules, pathname)).toBe(EXPECTED.donor["/checkout"]);
    }

    for (const pathname of [
      "/checkouts",
      "/workers/checkout",
      `/${TENANT}/checkout`,
    ]) {
      expect(policy(donorRules, pathname)).toBe(
        pathname.startsWith("/workers/")
          ? EXPECTED.donor.base
          : EXPECTED.donor.base?.replace("frame-src 'none'", VIDEO_FRAMES),
      );
    }

    for (const pathname of ["/pdf", "/checkout", "/mobilize/locations"]) {
      expect(policy(missionaryRules, pathname)).toBe(EXPECTED.missionary.base);
    }
  });

  it.each([
    "/api/admin/members/invitations",
    "/api/admin/workers/assignment-123/invite",
  ])("keeps no-referrer on the invitation API at %s", async (pathname) => {
    const { admin } = await configs();

    const headers = headersFor(
      headerRules.parse(await admin.headers?.()),
      pathname,
    );

    expect(headers["referrer-policy"]).toBe("no-referrer");
  });

  it("keeps the protected links' referrer and cache rules after the list, so they still win there", async () => {
    const all = await configs();

    for (const app of ["admin", "missionary"] as const) {
      const rules = headerRules.parse(await all[app].headers?.());

      for (const pathname of ["/invite", "/invite/abc", "/auth/link/abc"]) {
        const sent = headersFor(rules, pathname);
        expect(sent["referrer-policy"]).toBe("no-referrer");
        expect(sent["cache-control"]).toBe(
          "private, no-store, no-transform, max-age=0",
        );
        expect(sent["x-frame-options"]).toBe("DENY");
      }
    }

    const donorSent = headersFor(
      headerRules.parse(await all.donor.headers?.()),
      "/auth/link/abc",
    );

    expect(donorSent["referrer-policy"]).toBe("no-referrer");
    expect(donorSent["x-frame-options"]).toBe("DENY");
  });
});

describe("the three apps' headers, on", () => {
  beforeEach(() => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("FRONT_ADMIN_ORIGIN", "https://admin.example.test");
    vi.stubEnv("FRONT_MISSIONARY_ORIGIN", "https://missionary.example.test");
  });

  it("names each app's own report route under its base path by report-uri alone, and the front leaves the dashboards' paths to them", async () => {
    const { admin, donor, missionary } = await configs();

    for (const [config, prefix] of [
      [admin, "/admin"],
      [missionary, "/missionary"],
    ] as const) {
      const sent = headersFor(headerRules.parse(await config.headers?.()), "/");
      expect(sent).not.toHaveProperty("reporting-endpoints");
      expect(sent["content-security-policy-report-only"]?.split("; ")).toEqual(
        expect.arrayContaining([`report-uri ${prefix}${POLICY_REPORT_PATH}`]),
      );
    }

    const donorRules = headerRules.parse(await donor.headers?.());
    const donorSent = headersFor(donorRules, "/");
    expect(donorSent).not.toHaveProperty("reporting-endpoints");
    expect(
      donorSent["content-security-policy-report-only"]?.split("; "),
    ).toEqual(expect.arrayContaining([`report-uri ${POLICY_REPORT_PATH}`]));

    for (const pathname of ["/admin", "/admin/x", "/missionary/feed"]) {
      expect(headersFor(donorRules, pathname)).not.toHaveProperty(
        "content-security-policy-report-only",
      );
    }

    expect(
      headersFor(donorRules, "/checkout")[
        "content-security-policy-report-only"
      ],
    ).toBe(EXPECTED.donor["/checkout"]);
  });
});

describe.each(["off", "on"] as const)(
  "the browser's permissions, routing %s (AL-2671 N6 part 3b, fix round)",
  (mode) => {
    beforeEach(() => {
      if (mode === "off") {
        return;
      }

      vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
      vi.stubEnv("FRONT_ADMIN_ORIGIN", "https://admin.example.test");
      vi.stubEnv("FRONT_MISSIONARY_ORIGIN", "https://missionary.example.test");
    });

    it("keeps the donor's opt-out from interest cohorts on all three apps, and denies camera, microphone and location", async () => {
      const all = await configs();

      for (const app of ["admin", "donor", "missionary"] as const) {
        const rules = headerRules.parse(await all[app].headers?.());

        for (const pathname of [
          "/",
          "/checkout",
          "/pdf",
          "/mobilize",
          `/${TENANT}/mobilize`,
          "/api/profile",
        ]) {
          expect(
            headersFor(rules, pathname)["permissions-policy"],
            `${app} ${pathname}`,
          ).toBe(DENIED);
        }
      }
    });

    it("lets the staff Locations map ask for the location on that page only, for its own origin", async () => {
      const { admin, donor, missionary } = await configs();
      const adminRules = headerRules.parse(await admin.headers?.());

      for (const pathname of [
        "/mobilize/locations",
        "/mobilize/locations/x",
        `/${TENANT}/mobilize/locations`,
        `/${TENANT}~finance/mobilize/locations`,
        "/~finance/mobilize/locations",
      ]) {
        expect(
          headersFor(adminRules, pathname)["permissions-policy"],
          pathname,
        ).toBe(LOCATION_ON_ITS_PAGE);
      }

      for (const pathname of [
        "/mobilize/locationsx",
        `/${TENANT}/mobilize`,
        "/maplibre/maplibre-gl-worker.mjs",
        "/web-studio/mobilize/locations",
      ]) {
        expect(
          headersFor(adminRules, pathname)["permissions-policy"],
          pathname,
        ).toBe(DENIED);
      }

      for (const config of [donor, missionary]) {
        expect(
          headersFor(
            headerRules.parse(await config.headers?.()),
            "/mobilize/locations",
          )["permissions-policy"],
        ).toBe(DENIED);
      }
    });

    it("sends the donor app exactly these headers on a page and on checkout, and no X-XSS-Protection", async () => {
      const rules = headerRules.parse(
        await (await configs()).donor.headers?.(),
      );

      const page = {
        "content-security-policy-report-only": [
          "default-src 'self'",
          "base-uri 'self'",
          "object-src 'none'",
          "form-action 'self'",
          "frame-ancestors 'none'",
          "script-src 'self' 'unsafe-inline'",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob: https://abcdefghijklmnop.supabase.co/storage/v1/object/public/",
          "connect-src 'self'",
          VIDEO_FRAMES,
          "worker-src 'none'",
          "report-uri /api/csp-report",
        ].join("; "),
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin",
        "permissions-policy":
          "camera=(), microphone=(), geolocation=(), interest-cohort=(), browsing-topics=()",
        "x-frame-options": "DENY",
        "x-dns-prefetch-control": "off",
      };

      expect(headersFor(rules, "/")).toEqual(page);
      expect(headersFor(rules, "/about")).toEqual(page);
      expect(headersFor(rules, "/checkout")).toEqual({
        ...page,
        "content-security-policy-report-only": page[
          "content-security-policy-report-only"
        ]
          .replace(
            "script-src 'self' 'unsafe-inline'",
            "script-src 'self' 'unsafe-inline' https://js.stripe.com https://*.js.stripe.com https://challenges.cloudflare.com",
          )
          .replace(
            "connect-src 'self'",
            "connect-src 'self' https://api.stripe.com",
          )
          .replace(
            VIDEO_FRAMES,
            "frame-src https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://challenges.cloudflare.com",
          ),
      });
    });
  },
);

describe("what the list replaced", () => {
  it("rebuilds an app when the list changes", () => {
    const turbo = z
      .object({
        tasks: z.object({ build: z.object({ inputs: z.array(z.string()) }) }),
      })
      .parse(
        JSON.parse(
          readFileSync(path.join(process.cwd(), "turbo.json"), "utf-8"),
        ),
      );

    expect(turbo.tasks.build.inputs).toContain(
      "$TURBO_ROOT$/scripts/security/headers.mjs",
    );
  });

  it("leaves no preconnect or DNS prefetch to another origin in the three layouts", () => {
    for (const app of ["admin", "donor", "missionary"]) {
      const layout = readFileSync(
        path.join(process.cwd(), `apps/${app}/app/layout.tsx`),
        "utf-8",
      );

      expect(layout).not.toMatch(/rel="(?:preconnect|dns-prefetch)"/);
      expect(layout).not.toContain("getSupabasePublicConfig");
    }
  });
});
