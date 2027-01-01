import "next/dist/server/node-environment-baseline";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { createWorkStore } from "next/dist/server/async-storage/work-store";
import { z } from "zod";
import { DocumentScopeProvider } from "@asym/database/document-scope";
import {
  signSiteChromeProof,
  verifySiteChromeProof,
} from "@asym/auth/release-admission";
import { Suspense, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterEach,
  aroundEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { ReactElement, ReactNode } from "react";

const R1 = "00000000-0000-4000-8000-0000000000a1";
const S1 = "00000000-0000-4000-8000-0000000000b1";
const GEN = 1;
const HOST = "site-a.localhost:3168";

type ReleaseFixture = {
  headers: Headers;
  headerReads: number;
  page: {
    title: string;
    articleDate?: string;
    blocks: readonly {
      blockType: string;
      images?: { mediaId: string; mediaAlt: string }[];
    }[];
    family?: string;
    description?: string;
    summary?: string;
    content: {
      root: {
        type: string;
        children: {
          type: string;
          tag?: string;
          children: { type: string }[];
        }[];
      };
    } | null;
  } | null;
  site: import("@asym/api/cms/public").PublicSite | null;
};

const state = vi.hoisted((): ReleaseFixture => ({
  headers: new Headers(),
  headerReads: 0,
  page: null,
  site: null,
}));

const verifySiteChromeProofSpy = vi.fn(verifySiteChromeProof);

const readPublicRelease = vi.fn(
  (_host: string, _path: string, _releaseId: string) => {
    const page = state.page;

    return Response.json(
      page ? [{ body: { ...page, seoDescription: page.description } }] : [],
    );
  },
);

const readPublicSite = vi.fn((_host: string) => {
  const site = state.site;

  return Response.json(
    site
      ? [
          {
            name: site.name,
            navigation: { items: site.menu },
            footer_credit: site.footerCredit,
            site_id: site.siteId,
            generation: site.generation,
          },
        ]
      : [],
  );
});

const transport = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);

  if (
    url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
    request.method !== "POST" ||
    url.search
  ) {
    throw new Error("Unexpected public release request");
  }

  const args: unknown = await request.json();

  switch (url.pathname) {
    case "/rest/v1/rpc/admit_public_request_v2": {
      z.object({ p_host: z.string().min(1), p_path: z.string().min(1) })
        .strict()
        .parse(args);

      return Response.json([
        {
          tenant_id: "00000000-0000-4000-8000-0000000000d1",
          release_id: R1,
          site_id: S1,
          generation: GEN,
          listed: true,
        },
      ]);
    }

    case "/rest/v1/rpc/read_public_release": {
      const release = z
        .object({
          p_host: z.string(),
          p_path: z.string(),
          p_release_id: z.string(),
        })
        .strict()
        .parse(args);

      return readPublicRelease(
        release.p_host,
        release.p_path,
        release.p_release_id,
      );
    }

    case "/rest/v1/rpc/read_public_site": {
      const site = z.object({ p_host: z.string() }).strict().parse(args);

      return readPublicSite(site.p_host);
    }

    default: {
      throw new Error(`Unexpected public release read: ${url.pathname}`);
    }
  }
});

aroundEach(async (run) => {
  const close: (() => void)[] = [];
  const pending: Promise<unknown>[] = [];
  const failures: unknown[] = [];

  const work = createWorkStore({
    page: "/[[...cmsSlug]]/page",
    buildId: "unit",
    deploymentId: "",
    previouslyRevalidatedTags: [],
    renderOpts: {
      waitUntil(task) {
        pending.push(task);
      },
      onClose(notify) {
        close.push(notify);
      },
      onAfterTaskError(error) {
        failures.push(error);
      },
      cacheLifeProfiles: {
        default: { stale: 0, revalidate: 0, expire: 60 },
        max: { stale: 300, revalidate: 2_592_000, expire: 31_536_000 },
      },
      cacheComponents: true,
      validationLevel: "warning",
      staticPageGenerationTimeout: 60,
      experimental: {
        authInterrupts: false,
        useCacheTimeout: 60_000,
        durableUseCacheEntries: false,
      },
    },
  });

  await workAsyncStorage.run(work, () =>
    workUnitAsyncStorage.run(
      {
        type: "cache",
        phase: "render",
        implicitTags: undefined,
        draftMode: undefined,
        consumerWillServerCache: false,
        revalidate: 0,
        expire: 0,
        stale: 0,
        tags: [],
        explicitRevalidate: undefined,
        explicitExpire: undefined,
        explicitStale: undefined,
        hmrRefreshHash: undefined,
        isHmrRefresh: false,
        serverComponentsHmrCache: undefined,
        forceRevalidate: false,
        outerOwnerStack: undefined,
        pendingNestedCacheMetadata: new Set(),
        fallbackRootParamsPrerender: null,
        rootParams: {},
        readRootParamNames: new Set(),
        dynamicNestedCacheError: undefined,
      },
      run,
    ),
  );

  for (const notify of close) {
    notify();
  }

  while (pending.length > 0) {
    await Promise.all(pending.splice(0));
  }

  if (failures.length > 0) {
    throw new AggregateError(failures, "Failed public release task");
  }
});

function releaseCache() {
  const unit = workUnitAsyncStorage.getStore();

  if (unit?.type !== "cache") {
    throw new Error("Missing release cache");
  }

  return unit;
}

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Release rendering counts request header reads and varies the admission stamp without a running Next server.
vi.mock("next/headers", () => ({
  headers: async () => {
    state.headerReads += 1;

    return state.headers;
  },
}));

async function loadPage() {
  return await import("../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/page");
}

const propsFor = (cmsSlug?: string[]) => ({
  params: Promise.resolve(cmsSlug === undefined ? {} : { cmsSlug }),
});

const text = (value: string) => ({ type: "text", text: value, format: 0 });

const ABOUT = {
  title: "About our ministry",
  summary: "Who we are and how we serve.",
  description: "Who we are and how we serve.",
  blocks: [
    {
      blockType: "hero",
      headline: "Who we are",
      backgroundImageId: "00000000-0000-4000-8000-0000000000f1",
      primaryCtaLabel: "Meet the team",
      primaryCtaHref: "https:team",
    },
    {
      blockType: "rich-text",
      heading: "Our story",
      body: {
        root: {
          type: "root",
          children: [
            {
              type: "paragraph",
              children: [
                {
                  type: "link",
                  fields: {
                    linkType: "custom",
                    url: "https://example.org/partners",
                    newTab: true,
                  },
                  children: [text("our partner network")],
                },
                text(" and "),
                {
                  type: "link",
                  // oxlint-disable-next-line no-script-url -- AL-2728: The released rich-text link must lose its literal script URL and retain its text.
                  fields: { linkType: "custom", url: "javascript:alert(1)" },
                  children: [text("a link that must not run")],
                },
              ],
            },
          ],
        },
      },
    },
    {
      blockType: "media-feature",
      title: "Field work",
      body: "Workers in the field.",
      mediaId: "00000000-0000-4000-8000-0000000000f1",
    },
    {
      blockType: "call-to-action",
      headline: "Join the work",
      buttonLabel: "Give today",
      buttonHref: "/checkout?fund=general",
    },
    {
      blockType: "faq",
      heading: "Questions",
      items: [{ question: "How are gifts used?", answer: "For the work." }],
    },
    {
      blockType: "impact-stats",
      heading: "Our reach",
      items: [{ value: "42", label: "Families sent" }],
    },
    {
      blockType: "testimonial",
      quote: "<b>Bold claim</b><script>window.__releaseMarkup = 1</script>",
      attribution: "A ministry partner",
    },
    {
      blockType: "unknown-widget",
      html: "<iframe src='https://example.org'></iframe>",
    },
  ],
  content: null,
};

const SITE = {
  name: "Harbor Light Mission",
  menu: [{ label: "About us", href: "/about-us" }],
  footerCredit: false,
  siteId: S1,
  generation: GEN,
};

async function liveHeaders(extra: Record<string, string> = {}) {
  const host = extra.host ?? HOST;
  const pathname = extra["x-asym-pathname"] ?? "/about-us";

  const stamp =
    extra["x-asym-site-chrome"] ??
    (await signSiteChromeProof(host, pathname)) ??
    "";

  return new Headers({
    host,
    "x-asym-release-id": R1,
    "x-asym-site-id": S1,
    "x-asym-name-generation": String(GEN),
    "x-asym-pathname": pathname,
    "x-asym-site-chrome": stamp,
    ...extra,
  });
}

beforeEach(async () => {
  vi.stubGlobal("fetch", transport);
  vi.stubEnv("__NEXT_USE_CACHE", "1");
  vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
  vi.stubEnv("FRONT_STAMP_KEY", "test-site-chrome-signing-key-32b");
  state.headers = await liveHeaders();
  state.headerReads = 0;
  state.page = ABOUT;
  state.site = SITE;
  readPublicRelease.mockClear();
  readPublicSite.mockClear();
  verifySiteChromeProofSpy.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();

  if (
    transport.mock.settledResults.some((result) => result.type !== "fulfilled")
  ) {
    throw new Error("Unexpected release transport failure");
  }
});

describe("the public page refuses before any read", () => {
  it("reads nothing, not even the headers, while the switch is off", async () => {
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "false");
    const page = await loadPage();
    await expect(page.default(propsFor(["about-us"]))).rejects.toMatchObject({
      message: "NEXT_HTTP_ERROR_FALLBACK;404",
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    await expect(
      page.generateMetadata(propsFor(["about-us"])),
    ).resolves.toEqual({
      title: "Page not found",
    });
    expect(state.headerReads).toBe(0);
    expect(readPublicRelease).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    expect(releaseCache().explicitExpire).toBeUndefined();
  });

  it.each<[string, string[]]>([
    ["the app icon, a file at the root", ["icon.svg"]],
    ["the share image in public/", ["og-image.png"]],
    ["a path under /maplibre/", ["maplibre", "about-us"]],
    ["an empty segment", ["about-us", ""]],
    ["an encoded slash", ["about%2Fus"]],
    ["a dot segment", [".."]],
    ["a reserved name", ["api", "nope"]],
    ["a reserved name with a deeper path", ["give", "monthly"]],
    ["a code-owned route's missing child", ["privacy", "missing"]],
  ])(
    "%s, with a forged live release ID, renders nothing and reads nothing",
    async (_label, cmsSlug) => {
      const page = await loadPage();
      await expect(page.default(propsFor(cmsSlug))).rejects.toMatchObject({
        message: "NEXT_HTTP_ERROR_FALLBACK;404",
        digest: "NEXT_HTTP_ERROR_FALLBACK;404",
      });
      await expect(page.generateMetadata(propsFor(cmsSlug))).resolves.toEqual({
        title: "Page not found",
      });
      expect(state.headerReads).toBe(0);
      expect(readPublicRelease).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
      expect(releaseCache().explicitExpire).toBeUndefined();
    },
  );

  it.each<[string, Record<string, string>]>([
    [
      "no host",
      {
        "x-asym-release-id": R1,
        "x-asym-site-id": S1,
        "x-asym-name-generation": String(GEN),
      },
    ],
    [
      "a blank host",
      {
        host: "  ",
        "x-asym-release-id": R1,
        "x-asym-site-id": S1,
        "x-asym-name-generation": String(GEN),
      },
    ],
    [
      "no release ID",
      {
        host: HOST,
        "x-asym-site-id": S1,
        "x-asym-name-generation": String(GEN),
      },
    ],
    [
      "a release ID that is not one",
      {
        host: HOST,
        "x-asym-release-id": "1",
        "x-asym-site-id": S1,
        "x-asym-name-generation": String(GEN),
      },
    ],
    [
      "no site ID",
      {
        host: HOST,
        "x-asym-release-id": R1,
        "x-asym-name-generation": String(GEN),
      },
    ],
    [
      "a site ID that is not one",
      {
        host: HOST,
        "x-asym-release-id": R1,
        "x-asym-site-id": "not-a-uuid",
        "x-asym-name-generation": String(GEN),
      },
    ],
    [
      "no generation",
      {
        host: HOST,
        "x-asym-release-id": R1,
        "x-asym-site-id": S1,
      },
    ],
    [
      "a generation that is not a positive integer",
      {
        host: HOST,
        "x-asym-release-id": R1,
        "x-asym-site-id": S1,
        "x-asym-name-generation": "0",
      },
    ],
  ])("%s: not found, with no read", async (_label, values) => {
    state.headers = new Headers(values);
    const page = await loadPage();
    await expect(page.default(propsFor(["about-us"]))).rejects.toMatchObject({
      message: "NEXT_HTTP_ERROR_FALLBACK;404",
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    expect(readPublicRelease).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    expect(releaseCache().explicitExpire).toBeUndefined();
  });
});

describe("the public page reads its release by host, path and release ID", () => {
  it.each<[string, string[] | undefined, string]>([
    ["the home", undefined, "/"],
    ["a page", ["about-us"], "/about-us"],
    ["a deeper page", ["about-us", "team"], "/about-us/team"],
    ["a root file name no file holds", ["about-us.json"], "/about-us.json"],
    ["the icon a browser asks for", ["favicon.ico"], "/favicon.ico"],
  ])("%s", async (_label, cmsSlug, path) => {
    const page = await loadPage();
    await page.default(propsFor(cmsSlug));
    expect(readPublicRelease).toHaveBeenCalledWith(HOST, path, R1);
    expect(releaseCache().tags).toContain(`public-cms:site:${S1}:gen:${GEN}`);
  });

  it("takes the host the proxy admitted, trimmed, and no forwarded host", async () => {
    state.headers = await liveHeaders({
      host: ` ${HOST} `,
      "x-forwarded-host": "other.example",
    });
    const page = await loadPage();
    await page.default(propsFor(["about-us"]));
    expect(readPublicRelease).toHaveBeenCalledWith(HOST, "/about-us", R1);
    expect(releaseCache().tags).toContain(`public-cms:site:${S1}:gen:${GEN}`);
  });

  it("is not found when admission no longer answers that release", async () => {
    state.page = null;
    const page = await loadPage();
    await expect(page.default(propsFor(["about-us"]))).rejects.toMatchObject({
      message: "NEXT_HTTP_ERROR_FALLBACK;404",
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
  });

  it("names the page from the same read, with the served Site's own name and the page's own address, and no other name (AL-2680 4e part 2b)", async () => {
    const page = await loadPage();
    const title = `${ABOUT.title} | ${SITE.name}`;
    const address = `https://${HOST}/about-us`;
    await expect(
      page.generateMetadata(propsFor(["about-us"])),
    ).resolves.toEqual({
      title: { absolute: title },
      applicationName: SITE.name,
      description: ABOUT.description,
      alternates: { canonical: address },
      openGraph: {
        type: "website",
        url: address,
        title,
        description: ABOUT.description,
        siteName: SITE.name,
      },
      twitter: { card: "summary", title, description: ABOUT.description },
    });
    expect(readPublicRelease).toHaveBeenCalledWith(HOST, "/about-us", R1);
    expect(releaseCache().tags).toContain(`public-cms:site:${S1}:gen:${GEN}`);
    expect(readPublicSite).toHaveBeenCalledWith(HOST);
  });

  it("gives the home page its own address, never Core's", async () => {
    const page = await loadPage();
    const metadata = await page.generateMetadata(propsFor(undefined));
    expect(metadata.alternates).toEqual({ canonical: `https://${HOST}/` });
    expect(metadata.openGraph).toMatchObject({ url: `https://${HOST}/` });
  });

  it.each<[string, string]>([
    ["HarborLight.Org", "https://harborlight.org/about-us"],
    ["harborlight.org.", "https://harborlight.org/about-us"],
    ["harborlight.org:443", "https://harborlight.org/about-us"],
    ["harborlight.org:8443", "https://harborlight.org/about-us"],
    ["HarborLight.Org.:8443", "https://harborlight.org/about-us"],
    ["SITE-A.LOCALHOST.:3168", "https://site-a.localhost:3168/about-us"],
    ["site-a.localhost:443", "https://site-a.localhost/about-us"],
  ])(
    "normalizes host %s to canonical production origin %s matching admit_public_request",
    async (rawHost, expectedUrl) => {
      state.headers = await liveHeaders({ host: rawHost });
      const page = await loadPage();
      const metadata = await page.generateMetadata(propsFor(["about-us"]));
      expect(metadata.alternates).toEqual({ canonical: expectedUrl });
      expect(metadata.openGraph).toMatchObject({ url: expectedUrl });
    },
  );

  it.each<[string, Record<string, string>, boolean]>([
    ["missing x-asym-pathname (proxy skipped)", { host: HOST }, false],
    [
      "proxy-skipped /maplibre/ path",
      { host: HOST, "x-asym-pathname": "/maplibre/about-us" },
      false,
    ],
    [
      "proxy-skipped /og-image.png path",
      { host: HOST, "x-asym-pathname": "/og-image.png" },
      false,
    ],
    [
      "spoofed x-asym-pathname without server-verified proxy proof",
      {
        host: HOST,
        "x-asym-pathname": "/",
        "x-asym-release-id": R1,
        "x-asym-site-id": S1,
        "x-asym-name-generation": String(GEN),
      },
      true,
    ],
    [
      "spoofed x-asym-pathname with forged proxy proof",
      {
        host: HOST,
        "x-asym-pathname": "/",
        "x-asym-release-id": R1,
        "x-asym-site-id": S1,
        "x-asym-name-generation": String(GEN),
        "x-asym-site-chrome":
          "v1.9999999999.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      },
      true,
    ],
  ])(
    "gates Site chrome so %s does not call readPublicSite or render Site chrome",
    async (_label, values, reachesProofCheck) => {
      state.headers = new Headers(values);

      const chrome = (
        await import("../../../apps/donor/app/(public)/site-chrome")
      ).createSiteChrome(verifySiteChromeProofSpy);

      const headerHtml = renderToStaticMarkup(await chrome.SiteHeader());
      const footerHtml = renderToStaticMarkup(await chrome.siteFooterBrand());

      const proofCalls = verifySiteChromeProofSpy.mock.calls;
      expect(proofCalls.length > 0).toBe(reachesProofCheck);

      for (const args of proofCalls) {
        expect(args).toEqual([HOST, "/", values["x-asym-site-chrome"] ?? null]);
      }

      for (const result of verifySiteChromeProofSpy.mock.results) {
        await expect(result.value).resolves.toBe(false);
      }

      expect(readPublicSite).not.toHaveBeenCalled();
      expect(headerHtml).not.toContain(SITE.name);
      expect(footerHtml).toBe("");

      const production =
        await import("../../../apps/donor/app/(public)/site-chrome");

      const productionHeaderHtml = renderToStaticMarkup(
        await production.SiteHeader(),
      );

      const productionFooterHtml = renderToStaticMarkup(
        await production.siteFooterBrand(),
      );

      expect(readPublicSite).not.toHaveBeenCalled();
      expect(productionHeaderHtml).not.toContain(SITE.name);
      expect(productionFooterHtml).not.toContain(SITE.name);
    },
  );

  it("includes x-asym-pathname and x-asym-site-chrome in PAGE_SCOPE_HEADERS so common header stripping removes spoofed headers", async () => {
    const { PAGE_SCOPE_HEADERS, PATHNAME_HEADER, SITE_CHROME_STAMP_HEADER } =
      await import("../../../packages/auth/request-headers");

    expect(PAGE_SCOPE_HEADERS).toContain(PATHNAME_HEADER);
    expect(PAGE_SCOPE_HEADERS).toContain(SITE_CHROME_STAMP_HEADER);
  });

  it("rejects a valid proxy proof when replayed for another host or pathname and accepts one signed for the same host and pathname", async () => {
    const otherHostStamp = await signSiteChromeProof(
      "other.localhost:3168",
      "/about-us",
    );

    const otherPathStamp = await signSiteChromeProof(HOST, "/privacy");
    const matchingStamp = await signSiteChromeProof(HOST, "/about-us");
    expect(otherHostStamp).not.toBeNull();
    expect(otherPathStamp).not.toBeNull();
    expect(matchingStamp).not.toBeNull();

    const chrome = (
      await import("../../../apps/donor/app/(public)/site-chrome")
    ).createSiteChrome(verifySiteChromeProofSpy);

    const production =
      await import("../../../apps/donor/app/(public)/site-chrome");

    for (const stamp of [otherHostStamp, otherPathStamp]) {
      if (!stamp) {
        throw new Error("expected non-null proof");
      }

      verifySiteChromeProofSpy.mockClear();
      readPublicSite.mockClear();
      state.headers = new Headers({
        host: HOST,
        "x-asym-pathname": "/about-us",
        "x-asym-site-id": S1,
        "x-asym-name-generation": String(GEN),
        "x-asym-site-chrome": stamp,
      });
      const headerHtml = renderToStaticMarkup(await chrome.SiteHeader());
      expect(verifySiteChromeProofSpy).toHaveBeenCalledExactlyOnceWith(
        HOST,
        "/about-us",
        stamp,
      );
      await expect(
        verifySiteChromeProofSpy.mock.results[0]?.value,
      ).resolves.toBe(false);
      expect(readPublicSite).not.toHaveBeenCalled();
      expect(headerHtml).not.toContain(SITE.name);

      const productionHeaderHtml = renderToStaticMarkup(
        await production.SiteHeader(),
      );

      const productionFooterHtml = renderToStaticMarkup(
        await production.siteFooterBrand(),
      );

      expect(readPublicSite).not.toHaveBeenCalled();
      expect(productionHeaderHtml).not.toContain(SITE.name);
      expect(productionFooterHtml).not.toContain(SITE.name);
    }

    if (!matchingStamp) {
      throw new Error("expected non-null proof");
    }

    verifySiteChromeProofSpy.mockClear();
    readPublicSite.mockClear();
    state.headers = new Headers({
      host: HOST,
      "x-asym-pathname": "/about-us",
      "x-asym-site-id": S1,
      "x-asym-name-generation": String(GEN),
      "x-asym-site-chrome": matchingStamp,
    });
    const validHeaderHtml = renderToStaticMarkup(await chrome.SiteHeader());
    expect(verifySiteChromeProofSpy).toHaveBeenCalledExactlyOnceWith(
      HOST,
      "/about-us",
      matchingStamp,
    );
    await expect(verifySiteChromeProofSpy.mock.results[0]?.value).resolves.toBe(
      true,
    );
    expect(readPublicSite).toHaveBeenCalledExactlyOnceWith(HOST);
    expect(validHeaderHtml).toContain(SITE.name);
  });

  it.each<[string, ReleaseFixture["site"]]>([
    [
      "a Site whose name cannot be shown",
      {
        name: null,
        menu: [],
        footerCredit: false,
        siteId: S1,
        generation: GEN,
      },
    ],
    ["a Site that cannot be read", null],
  ])(
    "names the page alone for %s, and still gives its own address",
    async (_label, site) => {
      state.site = site;
      const page = await loadPage();
      const metadata = await page.generateMetadata(propsFor(["about-us"]));
      expect(metadata.title).toEqual({ absolute: ABOUT.title });
      expect(metadata).not.toHaveProperty("applicationName");
      expect(metadata.openGraph).not.toHaveProperty("siteName");
      expect(metadata.alternates).toEqual({
        canonical: `https://${HOST}/about-us`,
      });
    },
  );
});

describe("the public page draws the release through the block registry", () => {
  async function markup() {
    const page = await loadPage();

    return renderToStaticMarkup(await page.default(propsFor(["about-us"])));
  }

  it("shows an article day above the heading, in metadata and with the gallery in the public renderer", async () => {
    state.page = {
      family: "article",
      title: "News from the field",
      articleDate: "2024-02-29",
      blocks: [
        {
          blockType: "gallery",
          images: [
            {
              mediaId: "00000000-0000-4000-8000-0000000000f1",
              mediaAlt: "The field",
            },
          ],
        },
      ],
      content: null,
    };

    const html = await markup();
    expect(html).toMatch(
      /<time[^>]+2024-02-29[^>]*>February 29, 2024<\/time>.*<h1[^>]*>News from the field<\/h1>/,
    );
    expect(html).toContain('alt="The field"');
    const page = await loadPage();

    await expect(
      page.generateMetadata(propsFor(["about-us"])),
    ).resolves.toMatchObject({
      openGraph: { type: "article", publishedTime: "2024-02-29" },
    });
  });

  it("refuses a release containing a form even if its body claims it is a preview", async () => {
    state.page = { ...ABOUT, blocks: [{ blockType: "form" }] };

    await expect(markup()).rejects.toThrow("public_release_unavailable");
  });

  it("draws the title, the summary and the seven blocks, and drops an unknown block", async () => {
    const html = await markup();
    expect(html).toContain(">About our ministry</h1>");
    expect(html).toContain("Who we are and how we serve.");

    for (const words of [
      "Who we are",
      "Our story",
      "Field work",
      "Join the work",
      "How are gifts used?",
      "Families sent",
      "A ministry partner",
    ]) {
      expect(html).toContain(words);
    }

    expect(html).not.toContain("<iframe");
  });

  it("keeps stored markup as text and draws the two published image variants", async () => {
    const html = await markup();
    expect(html).toContain(
      "&lt;b&gt;Bold claim&lt;/b&gt;&lt;script&gt;window.__releaseMarkup = 1&lt;/script&gt;",
    );
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<script");
    expect(html.match(/<img\b/g)).toHaveLength(2);
    expect(html).toContain(
      'src="/api/media/00000000-0000-4000-8000-0000000000f1?variant=w1600"',
    );
    expect(html).toContain(
      'src="/api/media/00000000-0000-4000-8000-0000000000f1?variant=w960"',
    );
    expect(html).not.toContain("/_next/image");
  });

  it("writes every link as the address the parse step judged", async () => {
    const html = await markup();
    expect(html).toContain('href="/team"');
    expect(html).not.toContain("https:team");
    expect(html).toMatch(/<a[^>]*href="\/checkout\?fund=general"[^>]*>/);
    const page = await loadPage();

    const scope = {
      userId: "00000000-0000-4000-8000-0000000000c1",
      tenantId: "00000000-0000-4000-8000-0000000000d1",
      assignmentId: "00000000-0000-4000-8000-0000000000e1",
      addressPrefix: "/00000000-0000-4000-8000-0000000000d1",
    };

    const scoped = renderToStaticMarkup(
      <DocumentScopeProvider scope={scope}>
        {await page.default(propsFor(["about-us"]))}
      </DocumentScopeProvider>,
    );

    expect(scoped).toContain(
      'href="/00000000-0000-4000-8000-0000000000d1/checkout?fund=general"',
    );
    expect(html).toMatch(
      /<a href="https:\/\/example\.org\/partners" target="_blank" rel="noopener noreferrer">our partner network<\/a>/,
    );
    expect(html).toContain("a link that must not run");
    // oxlint-disable-next-line no-script-url -- AL-2728: The release markup must contain no script scheme, even in non-link text.
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain('href="#"');
  });
});

describe("AL-2680 WP7 4e: the page holds its frame, and the home page its fund list, each in a boundary of its own", () => {
  type FrameProps = { children?: ReactNode; fallback?: ReactNode; id?: string };

  type Element = ReactElement<FrameProps>;

  function elements(node: unknown): Element[] {
    if (Array.isArray(node)) {
      return node.flatMap(elements);
    }

    if (!isValidElement<FrameProps>(node)) {
      return [];
    }

    return [node, ...elements(node.props.children)];
  }

  async function tree(cmsSlug?: string[]) {
    const page = await loadPage();

    return elements(await page.default(propsFor(cmsSlug)));
  }

  async function parts() {
    const frames =
      await import("../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/release-frames");

    const list =
      await import("../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/support-our-ministry");

    const trail =
      await import("../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/public-page-trail");

    return {
      WorkerFrame: frames.WorkerFrame,
      ProjectFrame: frames.ProjectFrame,
      SupportOurMinistry: list.SupportOurMinistry,
      SupportOurMinistryLoading: list.SupportOurMinistryLoading,
      PublicPageTrail: trail.PublicPageTrail,
    };
  }

  function boundaryOf(all: Element[], type: unknown) {
    return all.filter(
      (element) =>
        element.type === Suspense &&
        elements(element.props.children).some((child) => child.type === type),
    );
  }

  it.each<[string, string, "WorkerFrame" | "ProjectFrame"]>([
    ["a worker's page", "missionary", "WorkerFrame"],
    ["a project's page", "project", "ProjectFrame"],
  ])(
    "%s holds that frame alone, given the admitted name, path and release ID and the page's title",
    async (_label, family, frame) => {
      state.page = { ...ABOUT, family };
      const all = await tree(["about-us"]);
      const kinds = await parts();
      const other = frame === "WorkerFrame" ? "ProjectFrame" : "WorkerFrame";
      const held = all.filter((element) => element.type === kinds[frame]);
      expect(held.map((element) => element.props)).toEqual([
        {
          host: HOST,
          path: "/about-us",
          releaseId: R1,
          pageTitle: ABOUT.title,
        },
      ]);
      expect(boundaryOf(all, kinds[frame])).toHaveLength(1);
      expect(all.some((element) => element.type === kinds[other])).toBe(false);
      expect(
        all.some((element) => element.type === kinds.SupportOurMinistry),
      ).toBe(false);
    },
  );

  it("a standard page holds no frame", async () => {
    const all = await tree(["about-us"]);
    const kinds = await parts();
    expect(
      all.filter((element) =>
        [kinds.WorkerFrame, kinds.ProjectFrame, kinds.SupportOurMinistry].some(
          (kind) => kind === element.type,
        ),
      ),
    ).toEqual([]);
  });

  it("the home page holds the organization's fund list for the admitted name, in a boundary of its own", async () => {
    const all = await tree(undefined);
    const kinds = await parts();
    expect(
      all
        .filter((element) => element.type === kinds.SupportOurMinistry)
        .map((element) => element.props),
    ).toEqual([{ host: HOST }]);
    expect(boundaryOf(all, kinds.SupportOurMinistry)).toHaveLength(1);
  });

  it("a link to /#support-our-ministry lands at once: the home page draws that anchor around the list's boundary, not inside it, keeps room there while the list is on its way, and no other page draws one", async () => {
    const kinds = await parts();
    const home = await tree(undefined);

    const anchors = home.filter(
      (element) => element.props.id === "support-our-ministry",
    );

    expect(anchors).toHaveLength(1);
    const anchor = anchors[0];
    assert.isDefined(anchor);
    const inside = elements(anchor.props.children);
    const boundaries = boundaryOf(home, kinds.SupportOurMinistry);
    expect(boundaries).toHaveLength(1);
    expect(inside).toContain(boundaries[0]);
    const boundary = boundaries[0];
    assert.isDefined(boundary);
    expect(boundary.props.fallback).toMatchObject({
      type: kinds.SupportOurMinistryLoading,
    });
    expect(
      (await tree(["about-us"])).some(
        (element) => element.props.id === "support-our-ministry",
      ),
    ).toBe(false);
  });

  it("what streams in late comes after everything the page draws, so its arrival moves nothing above it: a frame is the article's last part, the list the page's last", async () => {
    const page = await loadPage();

    const directChildren = (node: unknown): Element[] => {
      if (!isValidElement<FrameProps>(node)) {
        throw new Error("Missing page element");
      }

      return [node.props.children].flat().filter(isValidElement<FrameProps>);
    };

    state.page = { ...ABOUT, family: "missionary" };

    const article = directChildren(
      await page.default(propsFor(["about-us"])),
    ).find((element) => element.type === "article");

    const lastOfArticle = directChildren(article).at(-1);
    expect(lastOfArticle?.type).toBe(Suspense);
    expect(lastOfArticle?.props.fallback).toBeNull();
    state.page = ABOUT;
    expect(
      directChildren(await page.default(propsFor(undefined))).at(-1)?.props.id,
    ).toBe("support-our-ministry");
  });

  it("reserves one breadcrumb line in the Suspense fallback for nested pages and none for top-level pages", async () => {
    const kinds = await parts();
    const topLevel = await tree(["about-us"]);
    expect(boundaryOf(topLevel, kinds.PublicPageTrail)).toEqual([]);

    const nested = await tree(["about-us", "team"]);
    const trailBoundaries = boundaryOf(nested, kinds.PublicPageTrail);
    expect(trailBoundaries).toHaveLength(1);
    const fallback = trailBoundaries[0]?.props.fallback;

    if (
      !isValidElement<{ "aria-hidden"?: string; className?: string }>(fallback)
    ) {
      throw new Error("Expected a height-reserving Suspense fallback");
    }

    expect(fallback.props["aria-hidden"]).toBe("true");
    expect(fallback.props.className).toContain("mb-4");
    expect(fallback.props.className).toContain("h-5");
  });

  it("draws one heading of the first rank, the page's title: body h1 nodes are demoted and frames draw none of their own", async () => {
    state.page = {
      ...ABOUT,
      content: {
        root: {
          type: "root",
          children: [
            {
              type: "heading",
              tag: "h1",
              children: [text("Authored body heading")],
            },
          ],
        },
      },
    };
    const page = await loadPage();

    const html = renderToStaticMarkup(
      await page.default(propsFor(["about-us"])),
    );

    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toContain("<h2>Authored body heading</h2>");
  });
});

describe("the page draws no link a browser would read as another address than the one judged", () => {
  const LEAVES = "/team/..//partner.example/give";
  const ENCODED = "/team/%2e%2e//partner.example/give";
  const NO_SLASHES = "http:/checkout";

  function releaseLinking(href: string) {
    return {
      ...ABOUT,
      blocks: [
        {
          blockType: "hero",
          headline: "Who we are",
          primaryCtaLabel: "Meet the team",
          primaryCtaHref: href,
        },
        {
          blockType: "call-to-action",
          headline: "Join the work",
          buttonLabel: "Give today",
          buttonHref: href,
        },
      ],
      content: {
        root: {
          type: "root",
          children: [
            {
              type: "paragraph",
              children: [
                {
                  type: "link",
                  fields: { linkType: "custom", url: href },
                  children: [text("our partners")],
                },
              ],
            },
          ],
        },
      },
    };
  }

  async function markupLinking(href: string) {
    state.page = releaseLinking(href);
    const page = await loadPage();

    return renderToStaticMarkup(await page.default(propsFor(["about-us"])));
  }

  it("keeps the page without a generic checkout or replacement Give when the fund link is suppressed", async () => {
    const html = await markupLinking("");
    expect(html).toContain("Join the work");
    expect(html).toContain("our partners");
    expect(html).not.toContain("Give today");
    expect(html).not.toContain("href=");
    expect(html).not.toContain("/checkout");
  });

  it.each([LEAVES, ENCODED])(
    "%s: the hero, the call to action and the text draw no link, and the words stay",
    async (href) => {
      const html = await markupLinking(href);
      expect(html).not.toContain("href=");
      expect(html).not.toContain("partner.example");
      expect(html).toContain("our partners");
      expect(html).toContain("Join the work");
    },
  );

  it("http:/checkout is drawn as http://checkout/ in the hero, the call to action and the text", async () => {
    const html = await markupLinking(NO_SLASHES);
    expect(html.match(/href="http:\/\/checkout\/"/g)).toHaveLength(3);
    expect(html).not.toContain('href="http:/checkout"');
  });
});

describe("footer credit slot obeys default-off on organization hosts and always-on on Core", () => {
  it("hides the credit by default on an organization host and when the Site cannot be read", async () => {
    const { Footer } = await import("@asym/ui/components/public/footer");

    const { siteFooterCredit } =
      await import("../../../apps/donor/app/(public)/site-chrome");

    for (const site of [SITE, null]) {
      state.site = site;

      const html = renderToStaticMarkup(
        <Footer credit={await siteFooterCredit()} />,
      );

      expect(html).not.toContain("https://asymmetric.al/");
      expect(html).not.toContain("Asymmetric.al");
    }
  });

  it("shows the credit on an organization host only when that Site turns footerCredit on", async () => {
    const { Footer } = await import("@asym/ui/components/public/footer");

    const { siteFooterCredit } =
      await import("../../../apps/donor/app/(public)/site-chrome");

    state.site = { ...SITE, footerCredit: true };

    const html = renderToStaticMarkup(
      <Footer credit={await siteFooterCredit()} />,
    );

    expect(html).toContain("https://asymmetric.al/");
    expect(html).toContain("Asymmetric.al");
  });

  it("always shows the credit on Core's own host without calling readPublicSite", async () => {
    const { Footer } = await import("@asym/ui/components/public/footer");

    const { siteFooterCredit } =
      await import("../../../apps/donor/app/(public)/site-chrome");

    state.headers = new Headers({
      host: "localhost:3168",
      "x-asym-pathname": "/privacy",
    });

    const html = renderToStaticMarkup(
      <Footer credit={await siteFooterCredit()} />,
    );

    expect(readPublicSite).not.toHaveBeenCalled();
    expect(html).toContain("https://asymmetric.al/");
    expect(html).toContain("Asymmetric.al");
  });
});

describe("Y1: chrome belongs to the admitted Site and generation of the request", () => {
  const S2 = "00000000-0000-4000-8000-0000000000b2";

  it.each<[string, { siteId: string; generation: number }]>([
    ["another Site", { siteId: S2, generation: GEN }],
    [
      "a newer generation of the same Site",
      { siteId: S1, generation: GEN + 1 },
    ],
  ])(
    "returns neutral chrome, plain page title, and null soft-nav sync when readPublicSite answers %s",
    async (_label, moved) => {
      state.site = {
        name: "Beacon Field Fellowship",
        menu: [{ label: "Beacon Menu", href: "/beacon" }],
        footerCredit: true,
        siteId: moved.siteId,
        generation: moved.generation,
      };

      const chrome =
        await import("../../../apps/donor/app/(public)/site-chrome");

      const layout = await import("../../../apps/donor/app/(public)/layout");
      const { Footer } = await import("@asym/ui/components/public/footer");
      const page = await loadPage();

      const headerHtml = renderToStaticMarkup(await chrome.SiteHeader());
      const brandHtml = renderToStaticMarkup(await chrome.siteFooterBrand());

      const footerHtml = renderToStaticMarkup(
        <Footer credit={await chrome.siteFooterCredit()} />,
      );

      const syncEl = await chrome.SiteChromeSync();
      const pageMeta = await page.generateMetadata(propsFor(["about-us"]));
      const layoutMeta = await layout.generateMetadata();

      expect(headerHtml).not.toContain("Beacon Field Fellowship");
      expect(headerHtml).not.toContain("Beacon Menu");
      expect(brandHtml).not.toContain("Beacon Field Fellowship");
      expect(footerHtml).not.toContain("https://asymmetric.al/");
      expect(syncEl?.props).toEqual({ site: null });
      expect(pageMeta.title).toEqual({ absolute: ABOUT.title });
      expect(pageMeta).not.toHaveProperty("applicationName");
      expect(pageMeta.openGraph).not.toHaveProperty("siteName");
      expect(layoutMeta).not.toHaveProperty("applicationName");
      expect(layoutMeta.openGraph).not.toHaveProperty("siteName");
    },
  );
});
