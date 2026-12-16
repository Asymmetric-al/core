import { afterEach, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";
import { NON_PAGE_FIRST_SEGMENTS } from "../../../../packages/lib/payments/checkout-designations";

vi.mock("../../../../scripts/load-workspace-env.mjs", () => ({
  loadWorkspaceEnvironment: () => ({}),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function cacheRules(mode: string, keeps: (value: string) => boolean) {
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode);
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("VERCEL_TARGET_ENV", "");
  vi.stubEnv("FRONT_ADMIN_ORIGIN", "https://a.example.test");
  vi.stubEnv("FRONT_MISSIONARY_ORIGIN", "https://m.example.test");

  const { pathToRegexp } = z
    .object({
      pathToRegexp: z.function({
        input: [z.string()],
        output: z.instanceof(RegExp),
      }),
    })
    .parse(await import("next/dist/compiled/path-to-regexp"));

  const config = (await import("../../../../apps/donor/next.config")).default;

  const rules = ((await config.headers?.()) ?? []).filter((rule) =>
    rule.headers.some(
      (header) =>
        header.key.toLowerCase() === "cache-control" && keeps(header.value),
    ),
  );

  return {
    count: rules.length,
    matches: (path: string) =>
      rules.some((rule) => pathToRegexp(rule.source).test(path)),
    matching: (path: string) =>
      rules
        .filter((rule) => pathToRegexp(rule.source).test(path))
        .map((rule) => rule.source),
  };
}

async function yearLongRules(mode: string) {
  const rules = await cacheRules(mode, (value) => value.includes("immutable"));
  expect(rules.count).toBe(3);

  return rules.matches;
}

const keptByASharedCache = (value: string) =>
  /\bpublic\b|immutable|\bs-maxage=(?!0\b)\d|\bmax-age=(?!0\b)\d/.test(value);

const PAGE_SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isPagePath(path: string) {
  const segments = path.slice(1).split("/");

  return (
    path.startsWith("/") &&
    segments.length <= 10 &&
    segments.every(
      (segment, index) =>
        PAGE_SEGMENT.test(segment) &&
        (index !== 0 ||
          (segment !== "home" && !NON_PAGE_FIRST_SEGMENTS.has(segment))),
    )
  );
}

const EXTENSION_LETTERS = [
  "svg",
  "jpg",
  "jpeg",
  "png",
  "gif",
  "ico",
  "webp",
  "avif",
  "js",
  "mjs",
  "css",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "xml",
  "txt",
  "json",
  "map",
];

const PAGE_PATHS_ENDING_IN_EXTENSION_LETTERS = [
  "/mexico",
  "/puerto-rico",
  "/regions/mexico",
  "/updates-gif",
  "/team-js",
  "/sitemap-xml",
  "/robots-txt",
  ...EXTENSION_LETTERS.flatMap((letters) => [
    `/${letters}`,
    `/a${letters}`,
    `/news-${letters}`,
    `/regions/${letters}`,
    `/regions/field-${letters}`,
  ]),
];

const FILES_SERVED_FOR_A_YEAR = [
  "/og-image.png",
  "/icon.svg",
  "/maplibre/maplibre-gl-shared.mjs",
  "/maplibre/maplibre-gl-worker.mjs",
  "/_next/static/chunks/a1b2c3.js",
  "/_next/static/css/a1b2c3.css",
  "/_next/static/media/a1b2c3.woff2",
];

describe.each([
  ["off", ""],
  ["on", "1"],
])(
  "no rule that lets a browser or a shared cache keep an answer matches a page address, switch %s",
  (_label, mode) => {
    it("every address the cases name is one the page-path rule accepts (guard)", () => {
      expect(
        PAGE_PATHS_ENDING_IN_EXTENSION_LETTERS.filter(
          (path) => !isPagePath(path),
        ),
      ).toEqual([]);
    });

    it("a page whose address ends in a file extension's letters matches none of them", async () => {
      const rules = await cacheRules(mode, keptByASharedCache);
      expect(rules.count).toBe(5);
      expect(
        PAGE_PATHS_ENDING_IN_EXTENSION_LETTERS.flatMap((path) =>
          rules.matching(path).map((source) => `${path} ${source}`),
        ),
      ).toEqual([]);
    });

    it.each(FILES_SERVED_FOR_A_YEAR)(
      "the year-long rules still match %s, a file they are for",
      async (path) => {
        const matches = await yearLongRules(mode);
        expect(matches(path)).toBe(true);
      },
    );

    it.each(["/sitemap.xml", "/robots.txt"])(
      "the day-long rule still matches %s",
      async (path) => {
        const rules = await cacheRules(mode, (value) =>
          value.includes("max-age=86400"),
        );

        expect(rules.matches(path)).toBe(true);
      },
    );
  },
);

describe.each([
  ["off", ""],
  ["on", "1"],
])("the year-long asset cache rules, switch %s", (_label, mode) => {
  it.each([
    "/api/nope.png",
    "/api/x/y.js",
    "/api/nope.woff2",
    "/auth/nope.css",
    "/auth/x/y.svg",
    "/API/nope.png",
  ])(
    "never match %s: a miss under /api or /auth is the donor app's own uncached 404",
    async (path) => {
      const matches = await yearLongRules(mode);
      expect(matches(path)).toBe(false);
    },
  );

  it.each([
    "/og-image.png",
    "/icon.svg",
    "/maplibre/maplibre-gl-shared.mjs",
    "/workers/x.png",
    "/apiary.png",
    "/authors/x.css",
    "/api.png",
  ])("still match %s (guard)", async (path) => {
    const matches = await yearLongRules(mode);
    expect(matches(path)).toBe(true);
  });
});

test("on, the rules still leave the dashboards' paths to the dashboards (guard)", async () => {
  const matches = await yearLongRules("1");

  for (const path of [
    "/admin/_next/static/chunks/a.js",
    "/admin/x.png",
    "/missionary/x.css",
  ]) {
    expect(matches(path), path).toBe(false);
  }
});
