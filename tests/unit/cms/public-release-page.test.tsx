import { signSiteChromeProof } from "@asym/auth/release-admission";
import { Suspense } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReactElement, ReactNode } from "react";

const R1 = "00000000-0000-4000-8000-0000000000a1";
const S1 = "00000000-0000-4000-8000-0000000000b1";
const GEN = 1;
const HOST = "site-a.localhost:3168";

const state = vi.hoisted(() => ({
  headers: new Headers(),
  headerReads: 0,
  page: null as unknown,
  site: null as unknown,
}));

const readPublicRelease = vi.hoisted(() =>
  vi.fn(
    async (..._args: [string, string, string, string, number]) => state.page,
  ),
);

const readPublicSite = vi.hoisted(() =>
  vi.fn(async (_host: string) => state.site),
);

vi.mock("next/headers", () => ({
  headers: async () => {
    state.headerReads += 1;
    return state.headers;
  },
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

vi.mock("@asym/auth/tenant-navigation", () => ({
  TenantLink: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a data-policy-aware="" {...props}>
      {children}
    </a>
  ),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    ...rest
  }: {
    href: string;
    children: ReactNode;
    prefetch?: unknown;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@asym/api/cms/public", () => ({
  readPublicRelease,
  readPublicSite,
  readPublicWorkerFrame: async () => null,
  readPublicProjectFrame: async () => null,
}));

vi.mock("@asym/api/donate/guest/giving-accepted", () => ({
  acceptedGivingTargets: async () => new Set(),
  givableOrganizationFunds: async () => [],
}));

vi.mock("@asym/api/donate/public-organization-funds", () => ({
  listPublicOrganizationFundsForHost: async () => [],
}));

const PAGE_MODULE =
  "../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]/page";

type PageModule = {
  default: (props: {
    params: Promise<{ cmsSlug?: string[] }>;
  }) => Promise<ReactElement>;
  generateMetadata: (props: {
    params: Promise<{ cmsSlug?: string[] }>;
  }) => Promise<Record<string, unknown>>;
};

async function loadPage(): Promise<PageModule> {
  return (await import(PAGE_MODULE)) as PageModule;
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
  vi.stubEnv("PUBLIC_RELEASES_ENABLED", "true");
  vi.stubEnv("FRONT_STAMP_KEY", "test-site-chrome-signing-key-32b");
  state.headers = await liveHeaders();
  state.headerReads = 0;
  state.page = ABOUT;
  state.site = SITE;
  readPublicRelease.mockClear();
  readPublicSite.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the public page refuses before any read", () => {
  it("reads nothing, not even the headers, while the switch is off", async () => {
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "false");
    const page = await loadPage();
    await expect(page.default(propsFor(["about-us"]))).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
    expect(state.headerReads).toBe(0);
    expect(readPublicRelease).not.toHaveBeenCalled();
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
      await expect(page.default(propsFor(cmsSlug))).rejects.toThrow(
        "NEXT_NOT_FOUND",
      );
      await expect(page.generateMetadata(propsFor(cmsSlug))).resolves.toEqual({
        title: "Page not found",
      });
      expect(state.headerReads).toBe(0);
      expect(readPublicRelease).not.toHaveBeenCalled();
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
    await expect(page.default(propsFor(["about-us"]))).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
    expect(readPublicRelease).not.toHaveBeenCalled();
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
    expect(readPublicRelease).toHaveBeenCalledWith(HOST, path, R1, S1, GEN);
  });

  it("takes the host the proxy admitted, trimmed, and no forwarded host", async () => {
    state.headers = await liveHeaders({
      host: ` ${HOST} `,
      "x-forwarded-host": "other.example",
    });
    const page = await loadPage();
    await page.default(propsFor(["about-us"]));
    expect(readPublicRelease).toHaveBeenCalledWith(
      HOST,
      "/about-us",
      R1,
      S1,
      GEN,
    );
  });

  it("is not found when admission no longer answers that release", async () => {
    state.page = null;
    const page = await loadPage();
    await expect(page.default(propsFor(["about-us"]))).rejects.toThrow(
      "NEXT_NOT_FOUND",
    );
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
    expect(readPublicRelease).toHaveBeenCalledWith(
      HOST,
      "/about-us",
      R1,
      S1,
      GEN,
    );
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

  it.each<[string, Record<string, string>]>([
    ["missing x-asym-pathname (proxy skipped)", { host: HOST }],
    [
      "proxy-skipped /maplibre/ path",
      { host: HOST, "x-asym-pathname": "/maplibre/about-us" },
    ],
    [
      "proxy-skipped /og-image.png path",
      { host: HOST, "x-asym-pathname": "/og-image.png" },
    ],
    [
      "spoofed x-asym-pathname without server-verified proxy proof",
      {
        host: HOST,
        "x-asym-pathname": "/",
        "x-asym-release-id": R1,
      },
    ],
    [
      "spoofed x-asym-pathname with forged proxy proof",
      {
        host: HOST,
        "x-asym-pathname": "/",
        "x-asym-release-id": R1,
        "x-asym-site-chrome":
          "v1.9999999999.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      },
    ],
  ])(
    "gates Site chrome so %s does not call readPublicSite or render Site chrome",
    async (_label, values) => {
      state.headers = new Headers(values);
      const chrome =
        await import("../../../apps/donor/app/(public)/site-chrome");
      const headerHtml = renderToStaticMarkup(await chrome.SiteHeader());
      const footerHtml = renderToStaticMarkup(await chrome.SiteFooterBrand());
      expect(readPublicSite).not.toHaveBeenCalled();
      expect(headerHtml).not.toContain(SITE.name);
      expect(footerHtml).toBe("");
    },
  );

  it("includes x-asym-pathname and x-asym-site-chrome in PAGE_SCOPE_HEADERS so common header stripping removes spoofed headers", async () => {
    const { PAGE_SCOPE_HEADERS, PATHNAME_HEADER, SITE_CHROME_STAMP_HEADER } =
      await import("../../../packages/auth/request-headers");
    expect(PAGE_SCOPE_HEADERS).toContain(PATHNAME_HEADER);
    expect(PAGE_SCOPE_HEADERS).toContain(SITE_CHROME_STAMP_HEADER);
  });

  it("rejects a valid proxy proof when replayed for another host or pathname", async () => {
    const otherHostStamp = await signSiteChromeProof(
      "other.localhost:3168",
      "/about-us",
    );
    const otherPathStamp = await signSiteChromeProof(HOST, "/privacy");
    expect(otherHostStamp).not.toBeNull();
    expect(otherPathStamp).not.toBeNull();
    const chrome = await import("../../../apps/donor/app/(public)/site-chrome");
    for (const stamp of [otherHostStamp, otherPathStamp]) {
      if (!stamp) throw new Error("expected non-null proof");
      state.headers = new Headers({
        host: HOST,
        "x-asym-pathname": "/about-us",
        "x-asym-site-chrome": stamp,
      });
      const headerHtml = renderToStaticMarkup(await chrome.SiteHeader());
      expect(readPublicSite).not.toHaveBeenCalled();
      expect(headerHtml).not.toContain(SITE.name);
    }
  });

  it.each<[string, unknown]>([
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
    ])
      expect(html).toContain(words);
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
    expect(html).toMatch(
      /<a(?=[^>]*data-policy-aware)(?=[^>]*href="\/checkout\?fund=general")[^>]*>/,
    );
    expect(html).toMatch(
      /<a href="https:\/\/example\.org\/partners" target="_blank" rel="noopener noreferrer">our partner network<\/a>/,
    );
    expect(html).toContain("a link that must not run");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain('href="#"');
  });
});

describe("AL-2680 WP7 4e: the page holds its frame, and the home page its fund list, each in a boundary of its own", () => {
  const ROUTE = "../../../apps/donor/app/(public)/(solid)/[[...cmsSlug]]";

  type Element = { type: unknown; props: Record<string, unknown> };

  function elements(node: unknown): Element[] {
    if (Array.isArray(node)) return node.flatMap(elements);
    if (node === null || typeof node !== "object" || !("props" in node))
      return [];
    const element = node as Element;
    return [element, ...elements(element.props.children)];
  }

  async function tree(cmsSlug?: string[]) {
    const page = await loadPage();
    return elements(await page.default(propsFor(cmsSlug)));
  }

  async function parts() {
    const frames = (await import(`${ROUTE}/release-frames`)) as Record<
      string,
      unknown
    >;
    const list = (await import(`${ROUTE}/support-our-ministry`)) as Record<
      string,
      unknown
    >;
    return {
      WorkerFrame: frames.WorkerFrame,
      ProjectFrame: frames.ProjectFrame,
      SupportOurMinistry: list.SupportOurMinistry,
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
        [
          kinds.WorkerFrame,
          kinds.ProjectFrame,
          kinds.SupportOurMinistry,
        ].includes(element.type),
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

  it("a link to /#support-our-ministry lands at once: the home page draws that anchor around the list's boundary, not inside it, with no placeholder, and no other page draws one", async () => {
    const kinds = await parts();
    const home = await tree(undefined);
    const anchors = home.filter(
      (element) => element.props.id === "support-our-ministry",
    );
    expect(anchors).toHaveLength(1);
    const inside = elements(anchors[0]!.props.children);
    const boundaries = boundaryOf(home, kinds.SupportOurMinistry);
    expect(boundaries).toHaveLength(1);
    expect(inside).toContain(boundaries[0]);
    expect(boundaries[0]!.props.fallback).toBeNull();
    expect(
      (await tree(["about-us"])).some(
        (element) => element.props.id === "support-our-ministry",
      ),
    ).toBe(false);
  });

  it("what streams in late comes after everything the page draws, so its arrival moves nothing above it: a frame is the article's last part, the list the page's last", async () => {
    const page = await loadPage();
    const parts = (node: unknown): Element[] =>
      [(node as Element).props.children]
        .flat()
        .filter(
          (child): child is Element =>
            child !== null && typeof child === "object" && "props" in child,
        );
    state.page = { ...ABOUT, family: "missionary" };
    const article = parts(await page.default(propsFor(["about-us"]))).find(
      (element) => element.type === "article",
    );
    const lastOfArticle = parts(article).at(-1);
    expect(lastOfArticle?.type).toBe(Suspense);
    expect(lastOfArticle?.props.fallback).toBeNull();
    state.page = ABOUT;
    expect(
      parts(await page.default(propsFor(undefined))).at(-1)?.props.id,
    ).toBe("support-our-ministry");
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
    const { SiteFooterCredit } =
      await import("../../../apps/donor/app/(public)/site-chrome");

    for (const site of [SITE, null]) {
      state.site = site;
      const html = renderToStaticMarkup(
        <Footer credit={await SiteFooterCredit()} />,
      );
      expect(html).not.toContain("https://asymmetric.al/");
      expect(html).not.toContain("Asymmetric.al");
    }
  });

  it("shows the credit on an organization host only when that Site turns footerCredit on", async () => {
    const { Footer } = await import("@asym/ui/components/public/footer");
    const { SiteFooterCredit } =
      await import("../../../apps/donor/app/(public)/site-chrome");
    state.site = { ...SITE, footerCredit: true };
    const html = renderToStaticMarkup(
      <Footer credit={await SiteFooterCredit()} />,
    );
    expect(html).toContain("https://asymmetric.al/");
    expect(html).toContain("Asymmetric.al");
  });

  it("always shows the credit on Core's own host without calling readPublicSite", async () => {
    const { Footer } = await import("@asym/ui/components/public/footer");
    const { SiteFooterCredit } =
      await import("../../../apps/donor/app/(public)/site-chrome");
    state.headers = new Headers({
      host: "localhost:3168",
      "x-asym-pathname": "/privacy",
    });
    const html = renderToStaticMarkup(
      <Footer credit={await SiteFooterCredit()} />,
    );
    expect(readPublicSite).not.toHaveBeenCalled();
    expect(html).toContain("https://asymmetric.al/");
    expect(html).toContain("Asymmetric.al");
  });
});

describe("public layout metadata separates Core's identity from organization hosts", () => {
  it("omits Core defaults and sets applicationName to the Site name on an organization host", async () => {
    const { generateMetadata } =
      await import("../../../apps/donor/app/(public)/layout");
    const metadata = await generateMetadata();
    expect(metadata.applicationName).toBe(SITE.name);
    for (const forbidden of [
      "keywords",
      "authors",
      "creator",
      "publisher",
      "twitter",
      "verification",
      "other",
      "category",
      "metadataBase",
      "manifest",
    ]) {
      expect(metadata).not.toHaveProperty(forbidden);
    }
    expect(metadata.openGraph).toEqual({
      type: "website",
      siteName: SITE.name,
    });
    expect(metadata.openGraph).not.toHaveProperty("images");
  });

  it("keeps Core's full metadata defaults on Core's own host without calling readPublicSite", async () => {
    const { siteConfig } = await import("@asym/config/site");
    const { generateMetadata } =
      await import("../../../apps/donor/app/(public)/layout");
    state.headers = new Headers({
      host: "localhost:3168",
      "x-asym-pathname": "/privacy",
    });
    const metadata = await generateMetadata();
    expect(readPublicSite).not.toHaveBeenCalled();
    expect(metadata.applicationName).toBe(siteConfig.name);
    expect(metadata.keywords).toEqual([...siteConfig.keywords]);
    expect(metadata.authors).toEqual([
      { name: siteConfig.name, url: siteConfig.url },
    ]);
    expect(metadata.creator).toBe(siteConfig.name);
    expect(metadata.publisher).toBe(siteConfig.name);
    expect(metadata.openGraph).toMatchObject({
      siteName: siteConfig.name,
      images: [expect.objectContaining({ url: siteConfig.ogImage })],
    });
    expect(metadata.twitter).toMatchObject({
      creator: siteConfig.social.twitter,
      images: [siteConfig.ogImage],
    });
    expect(metadata).toHaveProperty("verification");
    expect(metadata).toHaveProperty("other");
  });
});

describe("Y1: chrome belongs to the admitted Site and generation of the request", () => {
  const S2 = "00000000-0000-4000-8000-0000000000b2";

  it.each<[string, { siteId: string; generation: number }]>([
    ["another Site", { siteId: S2, generation: GEN + 1 }],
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
      const brandHtml = renderToStaticMarkup(await chrome.SiteFooterBrand());
      const footerHtml = renderToStaticMarkup(
        <Footer credit={await chrome.SiteFooterCredit()} />,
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

describe("Y3: organization names stay neutral when PUBLIC_RELEASES_ENABLED is off", () => {
  it("gives an organization host neutral metadata and no footer credit while public releases are off", async () => {
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "false");
    state.headers = new Headers({
      host: HOST,
      "x-asym-pathname": "/privacy",
    });
    const chrome = await import("../../../apps/donor/app/(public)/site-chrome");
    const layout = await import("../../../apps/donor/app/(public)/layout");
    const { Footer } = await import("@asym/ui/components/public/footer");

    const metadata = await layout.generateMetadata();
    const headerHtml = renderToStaticMarkup(await chrome.SiteHeader());
    const brandHtml = renderToStaticMarkup(await chrome.SiteFooterBrand());
    const footerHtml = renderToStaticMarkup(
      <Footer credit={await chrome.SiteFooterCredit()} />,
    );

    expect(readPublicSite).not.toHaveBeenCalled();
    for (const forbidden of [
      "keywords",
      "authors",
      "creator",
      "publisher",
      "twitter",
      "verification",
      "other",
      "category",
      "metadataBase",
      "applicationName",
    ]) {
      expect(metadata).not.toHaveProperty(forbidden);
    }
    expect(metadata.openGraph).not.toHaveProperty("images");
    expect(headerHtml).not.toMatch(/give ?hope/i);
    expect(brandHtml).not.toMatch(/give ?hope/i);
    expect(footerHtml).not.toContain("https://asymmetric.al/");
  });

  it("keeps Core defaults and footer credit on Core's host while public releases are off", async () => {
    vi.stubEnv("PUBLIC_RELEASES_ENABLED", "false");
    state.headers = new Headers({
      host: "localhost:3168",
      "x-asym-pathname": "/privacy",
    });
    const { siteConfig } = await import("@asym/config/site");
    const chrome = await import("../../../apps/donor/app/(public)/site-chrome");
    const layout = await import("../../../apps/donor/app/(public)/layout");
    const { Footer } = await import("@asym/ui/components/public/footer");

    const metadata = await layout.generateMetadata();
    const footerHtml = renderToStaticMarkup(
      <Footer credit={await chrome.SiteFooterCredit()} />,
    );

    expect(readPublicSite).not.toHaveBeenCalled();
    expect(metadata.applicationName).toBe(siteConfig.name);
    expect(metadata.keywords).toEqual([...siteConfig.keywords]);
    expect(footerHtml).toContain("https://asymmetric.al/");
  });
});

describe("Y4: legal and checkout leaves carry no Core social image on organization hosts", () => {
  async function resolveRouteMetadata(mod: {
    metadata?: Record<string, unknown>;
    generateMetadata?: () => Promise<Record<string, unknown>>;
  }) {
    if (typeof mod.generateMetadata === "function") {
      return mod.generateMetadata();
    }
    return mod.metadata ?? {};
  }

  async function composeWithPublicLayout(leafMod: {
    metadata?: Record<string, unknown>;
    generateMetadata?: () => Promise<Record<string, unknown>>;
  }) {
    const layout = await import("../../../apps/donor/app/(public)/layout");
    const layoutMeta = await layout.generateMetadata();
    const leafMeta = await resolveRouteMetadata(leafMod);
    return { ...layoutMeta, ...leafMeta };
  }

  it("strips Core social card images and identity from privacy and checkout on an organization host", async () => {
    const privacy =
      (await import("../../../apps/donor/app/(public)/(solid)/privacy/page")) as {
        metadata?: Record<string, unknown>;
        generateMetadata?: () => Promise<Record<string, unknown>>;
      };
    const checkout =
      (await import("../../../apps/donor/app/(public)/(solid)/checkout/page")) as {
        metadata?: Record<string, unknown>;
        generateMetadata?: () => Promise<Record<string, unknown>>;
      };

    const privacyMeta = await composeWithPublicLayout(privacy);
    expect(privacyMeta.title).toEqual({ absolute: "Privacy Policy" });
    expect(privacyMeta.applicationName).toBe(SITE.name);
    expect(privacyMeta.openGraph).not.toHaveProperty("images");
    expect(privacyMeta.twitter).not.toHaveProperty("images");
    expect(privacyMeta.twitter).not.toHaveProperty("creator");
    expect(JSON.stringify(privacyMeta)).not.toMatch(/og-image.png|give ?hope/i);

    const checkoutMeta = await composeWithPublicLayout(checkout);
    expect(checkoutMeta.title).toEqual({ absolute: "Complete Your Donation" });
    expect(checkoutMeta.applicationName).toBe(SITE.name);
    expect(checkoutMeta.referrer).toBe("no-referrer");
    expect(checkoutMeta.robots).toEqual({ index: false, follow: false });
    expect(checkoutMeta.openGraph).not.toHaveProperty("images");
    expect(checkoutMeta.twitter).not.toHaveProperty("images");
    expect(checkoutMeta.twitter).not.toHaveProperty("creator");
    expect(JSON.stringify(checkoutMeta)).not.toMatch(
      /og-image.png|give ?hope/i,
    );
  });

  it("keeps Core social preview image and Twitter creator on Core's host for privacy and checkout", async () => {
    const { siteConfig } = await import("@asym/config/site");
    state.headers = new Headers({
      host: "localhost:3168",
      "x-asym-pathname": "/privacy",
    });
    const privacy =
      (await import("../../../apps/donor/app/(public)/(solid)/privacy/page")) as {
        metadata?: Record<string, unknown>;
        generateMetadata?: () => Promise<Record<string, unknown>>;
      };
    const checkout =
      (await import("../../../apps/donor/app/(public)/(solid)/checkout/page")) as {
        metadata?: Record<string, unknown>;
        generateMetadata?: () => Promise<Record<string, unknown>>;
      };

    const privacyMeta = await composeWithPublicLayout(privacy);
    expect(privacyMeta.openGraph).toMatchObject({
      images: [expect.objectContaining({ url: siteConfig.ogImage })],
    });
    expect(privacyMeta.twitter).toMatchObject({
      images: [siteConfig.ogImage],
      creator: siteConfig.social.twitter,
    });

    const checkoutMeta = await composeWithPublicLayout(checkout);
    expect(checkoutMeta.referrer).toBe("no-referrer");
    expect(checkoutMeta.openGraph).toMatchObject({
      images: [expect.objectContaining({ url: siteConfig.ogImage })],
    });
    expect(checkoutMeta.twitter).toMatchObject({
      images: [siteConfig.ogImage],
      creator: siteConfig.social.twitter,
    });
  });
});

describe("Y5: Core routes outside the public group keep Core defaults on Core's host and stay neutral on org hosts", () => {
  async function resolveMeta(mod: {
    metadata?: Record<string, unknown>;
    generateMetadata?: () => Promise<Record<string, unknown>>;
  }) {
    return typeof mod.generateMetadata === "function"
      ? mod.generateMetadata()
      : (mod.metadata ?? {});
  }

  it("composes Core metadata defaults on login and the dashboard layout on Core's host", async () => {
    const { siteConfig } = await import("@asym/config/site");
    state.headers = new Headers({
      host: "localhost:3168",
      "x-asym-pathname": "/login",
    });
    const login =
      (await import("../../../apps/donor/app/(auth)/login/page")) as {
        metadata?: Record<string, unknown>;
        generateMetadata?: () => Promise<Record<string, unknown>>;
      };
    const dashboardGroup =
      (await import("../../../apps/donor/app/(dashboard)/layout")) as {
        metadata?: Record<string, unknown>;
        generateMetadata?: () => Promise<Record<string, unknown>>;
      };
    const dashboardLeaf =
      (await import("../../../apps/donor/app/(dashboard)/donor-dashboard/layout")) as {
        metadata?: Record<string, unknown>;
      };

    const loginMeta = await resolveMeta(login);
    expect(loginMeta.metadataBase).toEqual(new URL(siteConfig.url));
    expect(loginMeta.keywords).toEqual([...siteConfig.keywords]);
    expect(loginMeta.creator).toBe(siteConfig.name);
    expect(loginMeta.publisher).toBe(siteConfig.name);
    expect(loginMeta.openGraph).toMatchObject({
      siteName: siteConfig.name,
      images: [expect.objectContaining({ url: siteConfig.ogImage })],
    });
    expect(loginMeta.twitter).toMatchObject({
      creator: siteConfig.social.twitter,
      images: [siteConfig.ogImage],
    });
    expect(loginMeta).toHaveProperty("verification");
    expect(loginMeta).toHaveProperty("other");

    const dashboardMeta = {
      ...(await resolveMeta(dashboardGroup)),
      ...(dashboardLeaf.metadata ?? {}),
    };
    expect(dashboardMeta.metadataBase).toEqual(new URL(siteConfig.url));
    expect(dashboardMeta.title).toEqual({
      default: `${siteConfig.name} | ${siteConfig.tagline}`,
      template: `%s | ${siteConfig.name}`,
    });
    expect(dashboardMeta.keywords).toEqual([...siteConfig.keywords]);
    expect(dashboardMeta.openGraph).toMatchObject({
      siteName: siteConfig.name,
      images: [expect.objectContaining({ url: siteConfig.ogImage })],
    });
    expect(dashboardMeta.twitter).toMatchObject({
      creator: siteConfig.social.twitter,
      images: [siteConfig.ogImage],
    });
    expect(dashboardMeta.robots).toMatchObject({ index: false, follow: false });
  });

  it("keeps login and the dashboard layout neutral on an organization host", async () => {
    state.headers = new Headers({
      host: HOST,
      "x-asym-pathname": "/login",
    });
    const login =
      (await import("../../../apps/donor/app/(auth)/login/page")) as {
        metadata?: Record<string, unknown>;
        generateMetadata?: () => Promise<Record<string, unknown>>;
      };
    const dashboardGroup =
      (await import("../../../apps/donor/app/(dashboard)/layout")) as {
        metadata?: Record<string, unknown>;
        generateMetadata?: () => Promise<Record<string, unknown>>;
      };

    const loginMeta = await resolveMeta(login);
    const dashboardMeta = await resolveMeta(dashboardGroup);
    for (const meta of [loginMeta, dashboardMeta]) {
      for (const forbidden of [
        "metadataBase",
        "keywords",
        "authors",
        "creator",
        "publisher",
        "openGraph",
        "twitter",
        "verification",
        "other",
        "applicationName",
      ]) {
        expect(meta).not.toHaveProperty(forbidden);
      }
    }
  });
});
