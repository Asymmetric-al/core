import { readFileSync } from "node:fs";

import {
  publicPageAncestorPaths,
  sanitizePublicCmsHref,
} from "@asym/lib/cms/public-page";
import {
  CORE_SHARED_HOSTS,
  extractCoreAddressReferences,
} from "@asym/lib/payments/checkout-designations";
import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import { CORE_LINK_CASES } from "../acceptance/issue-2680/core-link-cases";
import { readCheckoutLink } from "../../../apps/donor/app/(public)/(solid)/checkout/checkout-targets";
import {
  computePublishDigest,
  normalizeSitePagePath,
  serializeNavigationForPublish,
  serializePageForPublish,
} from "../../../apps/admin/src/cms/publish-serializer";
import { findPageStarter } from "../../../apps/admin/src/cms/starters";
import { serializePublishedPageLike } from "../../../apps/admin/src/cms/preview/serialize-published-page";

const MEDIA_HERO = "11111111-1111-4111-8111-111111111111";
const MEDIA_FEATURE = "22222222-2222-4222-8222-222222222222";
const MEDIA_LEXICAL = "33333333-3333-4333-8333-333333333333";
const PAGE_ABOUT = "44444444-4444-4444-8444-444444444444";
const PAGE_HOME = "55555555-5555-4555-8555-555555555555";
const WORKER_REF = "66666666-6666-4666-8666-666666666666";
const FUND_REF = "77777777-7777-4777-8777-777777777777";

describe("AL-2680 publish serializer", () => {
  it("releases a dated article as an article, including its gallery, and refuses an undated or misplaced story", () => {
    const options = {
      mediaAltById: new Map([[MEDIA_FEATURE, "River"]]),
      sitePagePaths: new Map<string, string>(),
    };

    const article = {
      family: "article",
      title: "Visit",
      slug: "visit",
      articleDate: "2024-02-29",
      createdAt: "2026-02-20T00:00:00Z",
      layout: [
        {
          blockType: "gallery",
          images: [{ media: MEDIA_FEATURE }, { media: MEDIA_FEATURE }],
        },
      ],
    };

    expect(serializePageForPublish(article, options)).toMatchObject({
      subjectKind: "article",
      mediaAssetIds: [MEDIA_FEATURE],
      body: {
        family: "article",
        title: "Visit",
        articleDate: "2024-02-29",
        blocks: [
          {
            blockType: "gallery",
            images: [
              { mediaId: MEDIA_FEATURE, mediaAlt: "River" },
              { mediaId: MEDIA_FEATURE, mediaAlt: "River" },
            ],
          },
        ],
      },
    });
    expect(serializePublishedPageLike(article)).toMatchObject({
      pageType: "article",
      articleDate: "2024-02-29",
      layout: [
        { blockType: "gallery", images: [MEDIA_FEATURE, MEDIA_FEATURE] },
      ],
    });

    for (const articleDate of ["", null, undefined]) {
      expect(() =>
        serializePageForPublish({ ...article, articleDate }, options),
      ).toThrow("Choose a date before you publish this article.");
    }

    expect(() =>
      serializePageForPublish(
        { ...article, articleDate: "2026-02-31" },
        options,
      ),
    ).toThrow("This date doesn't exist. Choose another one.");

    expect(() =>
      serializePageForPublish({ ...article, slug: "home" }, options),
    ).toThrow(/home/i);
    expect(() =>
      serializePageForPublish(
        { ...article, layout: [{ blockType: "hero", headline: "Why" }] },
        options,
      ),
    ).toThrow(/Hero/);
    expect(() =>
      serializePageForPublish({ ...article, family: "unknown" }, options),
    ).toThrow(/kind/i);
  });

  it.each([
    { blockType: "form" },
    { blockType: "form", form: PAGE_HOME, schemaVersion: 99 },
  ])(
    "refuses a form even when the placement is incomplete or unrecognized",
    (block) => {
      expect(() =>
        serializePageForPublish(
          { title: "Contact", slug: "contact", layout: [block] },
          { mediaAltById: new Map(), sitePagePaths: new Map() },
        ),
      ).toThrow("This page has a form that can't receive messages yet.");
    },
  );

  it("never imports isomorphic-dompurify, jsdom, or html/sanitize", () => {
    const source = readFileSync(
      "apps/admin/src/cms/publish-serializer.ts",
      "utf-8",
    );

    expect(source).not.toMatch(/isomorphic-dompurify|jsdom|html\/sanitize/);
  });

  it("derives the ordered breadcrumb addresses from the live parent and keeps siblings out", () => {
    const path = normalizeSitePagePath("home", "/about/admin");
    expect(path).toBe("/about/admin/home");
    expect(publicPageAncestorPaths(path)).toEqual(["/about", "/about/admin"]);
    expect(publicPageAncestorPaths("/")).toEqual([]);
    expect(publicPageAncestorPaths("/about")).toEqual([]);
    expect(() => normalizeSitePagePath("page", "/index/section")).toThrow(
      /reserved/,
    );
    expect(() => normalizeSitePagePath("page", "/give")).toThrow(/reserved/);
    expect(() => normalizeSitePagePath("page", "/")).toThrow(/shorter address/);
  });

  it("normalizes bare home to / and single slugs to /<slug>, give, missionaries and donate included, refusing reserved and non-normalized slugs", () => {
    expect(normalizeSitePagePath("home")).toBe("/");
    expect(normalizeSitePagePath("about-us")).toBe("/about-us");
    expect(normalizeSitePagePath("give")).toBe("/give");
    expect(normalizeSitePagePath("missionaries")).toBe("/missionaries");
    expect(normalizeSitePagePath("donate")).toBe("/donate");

    for (const bad of [
      "",
      "   ",
      "About",
      "a/b",
      "lang",
      "missionaries/x",
      "give/monthly",
      "admin",
      "index",
      "checkout",
      "web-studio",
      "api",
      "foo bar",
    ]) {
      expect(() => normalizeSitePagePath(bad), bad).toThrow(/^Page slug /);
    }
  });

  it("binds both project starter placements as preview does, preserving separately labelled general giving and standard template links", () => {
    const project = findPageStarter("project");
    const standard = findPageStarter("standard");
    assert.isNotNull(project);
    assert.isNotNull(standard);

    const doc = {
      title: "Building a school",
      slug: "school",
      family: project.family,
      fundId: FUND_REF,
      layout: project.layout(),
    };

    const options = {
      mediaAltById: new Map<string, string>(),
      sitePagePaths: new Map<string, string>(),
    };

    const target = `/checkout?fund_id=${FUND_REF}`;

    const placements = [
      { primaryCtaHref: target },
      { blockType: "rich-text" },
      { buttonHref: target },
    ];

    expect(serializePublishedPageLike(doc).layout).toMatchObject(placements);

    const published = serializePageForPublish(
      {
        ...doc,
        layout: [
          ...doc.layout,
          {
            blockType: "call-to-action",
            headline: "Other ways",
            buttonLabel: "General giving",
            buttonHref: "/give",
          },
        ],
      },
      options,
    );

    expect(published.body.blocks).toMatchObject([
      ...placements,
      { buttonHref: "/give" },
    ]);
    expect(published.referencedFundIds).toEqual([FUND_REF]);
    expect(
      serializePageForPublish(
        {
          ...doc,
          family: standard.family,
          layout: standard.layout(),
        },
        options,
      ).body.blocks,
    ).toMatchObject([
      { primaryCtaHref: "/#support-our-ministry" },
      { blockType: "rich-text" },
      { buttonHref: "/#support-our-ministry" },
    ]);
  });

  it.each([
    { blockType: "carousel", secret: "private" },
    { blockType: "faq", schemaVersion: 99 },
    { blockType: "hero", children: [] },
  ])(
    "refuses $blockType with a repair before falling back to other text",
    (block) => {
      expect(() =>
        serializePageForPublish(
          {
            title: "News",
            slug: "news",
            legacyContentFallback: true,
            layout: [block],
          },
          { mediaAltById: new Map(), sitePagePaths: new Map() },
        ),
      ).toThrow(new RegExp(`${block.blockType}.*replace`, "i"));
    },
  );

  it("serializes the original seven sections, extracts media and worker/fund refs, and sanitizes links", () => {
    const mediaAltById = new Map<string, string>([
      [MEDIA_HERO, "Sunrise over hills"],
      [MEDIA_FEATURE, "Community well"],
      [MEDIA_LEXICAL, "Inline photo"],
    ]);

    const sitePagePaths = new Map<string, string>([
      [PAGE_HOME, "/"],
      [PAGE_ABOUT, "/about-us"],
    ]);

    const serialized = serializePageForPublish(
      {
        id: PAGE_ABOUT,
        family: "standard",
        title: "About Our Work",
        slug: "about-us",
        summary: "Stories from the field",
        seoDescription: "Read about our work",
        legacyContentFallback: false,
        layout: [
          {
            blockType: "hero",
            eyebrow: "Welcome",
            headline: "Serving Together",
            subheading: "In every season",
            backgroundImage: MEDIA_HERO.toUpperCase(),
            primaryCtaLabel: "Give now",
            primaryCtaHref: `/checkout?missionary_id=${WORKER_REF.toUpperCase()}`,
            secretExtra: "dropped",
          },
          {
            blockType: "rich-text",
            heading: "Our story",
            body: {
              root: {
                type: "root",
                version: 1,
                children: [
                  {
                    type: "paragraph",
                    version: 1,
                    children: [
                      {
                        type: "text",
                        text: "Support our project ",
                        format: 0,
                        version: 1,
                      },
                      {
                        type: "link",
                        version: 1,
                        fields: {
                          linkType: "custom",
                          url: `/checkout?fund_id=${FUND_REF.toUpperCase()}`,
                          newTab: false,
                        },
                        children: [
                          { type: "text", text: "here", format: 1, version: 1 },
                        ],
                      },
                      {
                        type: "link",
                        version: 1,
                        fields: {
                          linkType: "custom",
                          // oxlint-disable-next-line no-script-url -- AL-2728: Published rich text must exclude a link with this literal script URL.
                          url: "javascript:alert(1)",
                          newTab: false,
                        },
                        children: [
                          { type: "text", text: "bad", format: 0, version: 1 },
                        ],
                      },
                      {
                        type: "link",
                        version: 1,
                        fields: {
                          linkType: "internal",
                          doc: { relationTo: "pages", value: PAGE_HOME },
                        },
                        children: [
                          { type: "text", text: "home", format: 0, version: 1 },
                        ],
                      },
                    ],
                  },
                  {
                    type: "upload",
                    version: 1,
                    relationTo: "media",
                    value: MEDIA_LEXICAL.toUpperCase(),
                  },
                ],
              },
            },
          },
          {
            blockType: "media-feature",
            title: "Clean Water",
            body: "Building wells",
            media: { id: MEDIA_FEATURE.toUpperCase() },
            mediaCaption: "Well opening",
          },
          {
            blockType: "call-to-action",
            headline: "Partner",
            copy: "Join monthly",
            buttonLabel: "Start",
            buttonHref: "https://example.org/give",
            openInNewTab: true,
          },
          {
            blockType: "faq",
            heading: "Questions",
            items: [{ question: "How?", answer: "Directly." }],
          },
          {
            blockType: "impact-stats",
            heading: "Numbers",
            items: [{ label: "Wells", value: "12", description: "Completed" }],
          },
          {
            blockType: "testimonial",
            quote: "Grateful for the partnership.",
            attribution: "J. Doe",
            role: "Partner",
          },
        ],
      },
      { mediaAltById, sitePagePaths },
    );

    expect(serialized.path).toBe("/about-us");
    expect(serialized.subjectKind).toBe("standard");
    expect(serialized.ministryAssignmentId).toBeNull();
    expect(serialized.fundId).toBeNull();
    expect(serialized.mediaAssetIds).toEqual([
      MEDIA_HERO,
      MEDIA_FEATURE,
      MEDIA_LEXICAL,
    ]);
    expect(serialized.referencedWorkerIds).toEqual([WORKER_REF]);
    expect(serialized.referencedFundIds).toEqual([FUND_REF]);

    const blocks = z
      .array(z.looseObject({ blockType: z.string() }))
      .parse(serialized.body.blocks);

    expect(blocks.map((b) => b.blockType)).toEqual([
      "hero",
      "rich-text",
      "media-feature",
      "call-to-action",
      "faq",
      "impact-stats",
      "testimonial",
    ]);
    expect(blocks[0]).toEqual({
      blockType: "hero",
      eyebrow: "Welcome",
      headline: "Serving Together",
      subheading: "In every season",
      backgroundImageId: MEDIA_HERO,
      backgroundImageAlt: "Sunrise over hills",
      primaryCtaLabel: "Give now",
      primaryCtaHref: `/checkout?missionary_id=${WORKER_REF.toUpperCase()}`,
    });
    expect(blocks[2]).toEqual({
      blockType: "media-feature",
      title: "Clean Water",
      body: "Building wells",
      mediaId: MEDIA_FEATURE,
      mediaAlt: "Community well",
      mediaCaption: "Well opening",
    });
    expect(blocks[6]).toEqual({
      blockType: "testimonial",
      quote: "Grateful for the partnership.",
      attribution: "J. Doe",
      role: "Partner",
    });
    const richBody = JSON.stringify(blocks[1]);
    // oxlint-disable-next-line no-script-url -- AL-2728: The serialized rich-text body must contain no script scheme.
    expect(richBody).not.toContain("javascript:");
    expect(richBody).toContain('"/');
  });

  it("serializes navigation resolving internal page references and rejecting unknown pages or unsafe external hrefs", () => {
    const sitePagePaths = new Map<string, string>([
      [PAGE_HOME, "/"],
      [PAGE_ABOUT, "/about-us"],
    ]);

    const nav = serializeNavigationForPublish(
      {
        label: "Main Menu",
        items: [
          { label: "Home", page: PAGE_HOME.toUpperCase(), openInNewTab: false },
          { label: "About", page: { id: PAGE_ABOUT }, openInNewTab: false },
          {
            label: "Blog",
            href: "https://example.org/blog",
            openInNewTab: true,
          },
        ],
      },
      sitePagePaths,
    );

    expect(nav.body).toEqual({
      schemaVersion: 2,
      purpose: "primary",
      label: "Main Menu",
      items: [
        { label: "Home", href: "/", pageId: PAGE_HOME, openInNewTab: false },
        {
          label: "About",
          href: "/about-us",
          pageId: PAGE_ABOUT,
          openInNewTab: false,
        },
        {
          label: "Blog",
          href: "https://example.org/blog",
          openInNewTab: true,
        },
      ],
    });

    expect(() =>
      serializeNavigationForPublish(
        {
          label: "Broken",
          // oxlint-disable-next-line no-script-url -- AL-2728: Navigation must reject an item whose target is a script URL.
          items: [{ label: "Bad", href: "javascript:alert(1)" }],
        },
        sitePagePaths,
      ),
    ).toThrow(
      'Link 1 ("Bad") > Web address: Enter a full web address starting with https://.',
    );
    expect(() =>
      serializeNavigationForPublish(
        {
          label: "Main",
          items: [
            { label: "Blog", href: "https://example.org/blog" },
            { label: "Partner", href: "http://partner.example" },
          ],
        },
        sitePagePaths,
      ),
    ).toThrow(
      'Link 2 ("Partner") > Web address: Enter a full web address starting with https://.',
    );
  });

  it("computes deterministic canonical SHA-256 publish digest regardless of key order", () => {
    const d1 = computePublishDigest({
      pageSlug: "about-us",
      pageBody: { title: "About", summary: "Hi", blocks: [{ b: 2, a: 1 }] },
      navigationBody: { label: "Nav", items: [] },
      locale: "en",
      reach: "listed",
    });

    const d2 = computePublishDigest({
      reach: "listed",
      locale: "en",
      navigationBody: { items: [], label: "Nav" },
      pageBody: { blocks: [{ a: 1, b: 2 }], summary: "Hi", title: "About" },
      pageSlug: "about-us",
    });

    expect(d1).toMatch(/^[0-9a-f]{64}$/);
    expect(d1).toBe(d2);
  });

  it("R1: extracts worker and fund references with item labels from navigation items across query aliases, padded ids, paths, absolute URLs, and linked subject pages", () => {
    const workerA = "31111111-1111-4111-8111-111111111111";
    const workerB = "32222222-2222-4222-8222-222222222222";
    const workerC = "33333333-3333-4333-8333-333333333333";
    const workerD = "34444444-4444-4444-8444-444444444444";
    const fundA = "41111111-1111-4111-8111-111111111111";
    const pageLee = "51111111-1111-4111-8111-111111111111";

    const sitePagePaths = new Map<string, string>([
      [PAGE_HOME, "/"],
      [pageLee, "/meet-the-lees"],
    ]);

    const sitePageSubjects = new Map<
      string,
      { missionaryId: string | null; fundId: string | null }
    >([[pageLee, { missionaryId: workerD, fundId: null }]]);

    const nav = serializeNavigationForPublish(
      {
        label: "Main Menu",
        items: [
          {
            label: "Support the Lees",
            href: `https://hope.example/checkout?missionary_id=${workerA.toUpperCase()}`,
            openInNewTab: false,
          },
          {
            label: "Give to Worker B",
            href: `https://hope.example/checkout?workerId=+${workerB}`,
            openInNewTab: false,
          },
          {
            label: "Worker C Profile",
            href: `https://hope.example/workers/${workerC}`,
            openInNewTab: false,
          },
          {
            label: "Clean Water Fund",
            href: `https://hope.example/checkout?fund_id=%20${fundA}%20`,
            openInNewTab: false,
          },
          {
            label: "Meet Worker D",
            page: pageLee,
            openInNewTab: false,
          },
          {
            label: "External News",
            href: "https://example.org/news",
            openInNewTab: true,
          },
        ],
      },
      sitePagePaths,
      sitePageSubjects,
      new Set(["hope.example"]),
    );

    expect(nav.body.label).toBe("Main Menu");
    expect(nav.referencedWorkerIds).toEqual(
      [workerA, workerB, workerC, workerD].sort(),
    );
    expect(nav.referencedFundIds).toEqual([fundA]);
    expect(nav.referenceSources.workers.get(workerA)).toContain(
      'Navigation item "Support the Lees"',
    );
    expect(nav.referenceSources.workers.get(workerB)).toContain(
      'Navigation item "Give to Worker B"',
    );
    expect(nav.referenceSources.workers.get(workerC)).toContain(
      'Navigation item "Worker C Profile"',
    );
    expect(nav.referenceSources.workers.get(workerD)).toContain(
      'Navigation item "Meet Worker D"',
    );
    expect(nav.referenceSources.funds.get(fundA)).toContain(
      'Navigation item "Clean Water Fund"',
    );
  });

  it("R1: extracts worker and fund references from block links for workerId, padded ids, path shapes, absolute URLs, and agrees with checkout", () => {
    const workerAlias = "61111111-1111-4111-8111-111111111111";
    const workerPadded = "62222222-2222-4222-8222-222222222222";
    const workerPath = "63333333-3333-4333-8333-333333333333";
    const workerAbsolute = "64444444-4444-4444-8444-444444444444";
    const fundPath = "71111111-1111-4111-8111-111111111111";

    const serialized = serializePageForPublish(
      {
        title: "Giving Links",
        slug: "giving-links",
        family: "standard",
        layout: [
          {
            blockType: "hero",
            headline: "Hero",
            primaryCtaLabel: "Alias",
            primaryCtaHref: `/checkout?workerId=${workerAlias}`,
          },
          {
            blockType: "call-to-action",
            headline: "Padded",
            buttonLabel: "Support Padded",
            buttonHref: `/checkout?missionary_id=+${workerPadded}`,
          },
          {
            blockType: "call-to-action",
            headline: "By Path",
            buttonLabel: "View Worker",
            buttonHref: `/workers/${workerPath}`,
          },
          {
            blockType: "call-to-action",
            headline: "Absolute",
            buttonLabel: "Give Online",
            buttonHref: `https://hope.example/checkout?missionary_id=${workerAbsolute}`,
          },
          {
            blockType: "call-to-action",
            headline: "Fund Path",
            buttonLabel: "Support Project",
            buttonHref: `/funds/${fundPath}`,
          },
        ],
      },
      {
        mediaAltById: new Map(),
        sitePagePaths: new Map(),
        ownHosts: new Set(["hope.example"]),
      },
    );

    expect(serialized.referencedWorkerIds).toEqual(
      [workerAlias, workerPadded, workerPath, workerAbsolute].sort(),
    );
    expect(serialized.referencedFundIds).toEqual([fundPath]);

    const checkoutCases: {
      href: string;
      params: Record<string, string>;
      expectedKind: "missionary" | "fund";
      expectedId: string;
    }[] = [
      {
        href: `/checkout?workerId=${workerAlias}`,
        params: { workerId: workerAlias },
        expectedKind: "missionary",
        expectedId: workerAlias,
      },
      {
        href: `/checkout?missionary_id=+${workerPadded}`,
        params: { missionary_id: ` ${workerPadded}` },
        expectedKind: "missionary",
        expectedId: workerPadded,
      },
      {
        href: `/checkout?fund_id=%20${fundPath}%20`,
        params: { fund_id: ` ${fundPath} ` },
        expectedKind: "fund",
        expectedId: fundPath,
      },
    ];

    for (const c of checkoutCases) {
      expect(readCheckoutLink(c.params).target).toEqual({
        kind: c.expectedKind,
        id: c.expectedId,
      });
    }
  });

  it("A6: ignores external hosts like partner.example while resolving relative links, org verified hosts, and Core shared hosts", () => {
    const partnerFund = "72222222-2222-4222-8222-222222222222";
    const partnerWorker = "65555555-5555-4555-8555-555555555555";
    const ownHosts = new Set(["org-a.example", "donor.asymmetric.al"]);

    expect(
      extractCoreAddressReferences(
        `https://partner.example/projects/${partnerFund}`,
      ),
    ).toEqual({ workerIds: [], fundIds: [] });
    expect(
      extractCoreAddressReferences(
        `https://partner.example/workers/${partnerWorker}`,
      ),
    ).toEqual({ workerIds: [], fundIds: [] });
    expect(
      extractCoreAddressReferences(
        `//partner.example/checkout?workerId=${partnerWorker}`,
      ),
    ).toEqual({ workerIds: [], fundIds: [] });

    const serialized = serializePageForPublish(
      {
        title: "Partners",
        slug: "partners",
        family: "standard",
        layout: [
          {
            blockType: "call-to-action",
            headline: "Partner Org",
            buttonLabel: "Visit Partner",
            buttonHref: `https://partner.example/projects/${partnerFund}`,
          },
          {
            blockType: "call-to-action",
            headline: "Give via Core",
            buttonLabel: "Give via Core",
            buttonHref: `https://donor.asymmetric.al/checkout?workerId=${partnerWorker}`,
          },
        ],
      },
      {
        mediaAltById: new Map(),
        sitePagePaths: new Map(),
        ownHosts,
      },
    );

    expect(serialized.referencedFundIds).toEqual([]);
    expect(serialized.referencedWorkerIds).toEqual([partnerWorker]);
  });

  it("A1: treats relative and own-host typed page addresses (with or without locale or trailing slash) as page and subject references, and parses path-carried ids with and without app prefixes", () => {
    const janeWorker = "67777777-7777-4777-8777-777777777777";
    const waterFund = "78888888-8888-4888-8888-888888888888";
    const careWorker = "68888888-8888-4888-8888-888888888888";
    const adminPrefixedWorker = "69999999-9999-4999-8999-999999999999";
    const missionaryPrefixedWorker = "6aaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const pageJane = "52222222-2222-4222-8222-222222222222";
    const pageWater = "53333333-3333-4333-8333-333333333333";

    const sitePagePaths = new Map<string, string>([
      [PAGE_HOME, "/"],
      [pageJane, "/jane-lee-3a1b2c3d"],
      [pageWater, "/clean-water-9b8c7d6e"],
    ]);

    const sitePageSubjects = new Map<
      string,
      { missionaryId: string | null; fundId: string | null }
    >([
      [pageJane, { missionaryId: janeWorker, fundId: null }],
      [pageWater, { missionaryId: null, fundId: waterFund }],
    ]);

    const ownHosts = new Set(["org-a.example"]);

    expect(
      extractCoreAddressReferences(
        `/api/admin/member-care/directory/${careWorker}`,
      ).workerIds,
    ).toEqual([careWorker]);
    expect(
      extractCoreAddressReferences(
        `/admin/api/admin/member-care/directory/${careWorker}`,
      ).workerIds,
    ).toEqual([careWorker]);
    expect(
      extractCoreAddressReferences(
        `/admin/care/directory/${adminPrefixedWorker}`,
      ).workerIds,
    ).toEqual([adminPrefixedWorker]);
    expect(
      extractCoreAddressReferences(
        `/en/admin/api/admin/workers/${adminPrefixedWorker}`,
      ).workerIds,
    ).toEqual([adminPrefixedWorker]);
    expect(
      extractCoreAddressReferences(
        `/missionary/workers/${missionaryPrefixedWorker}`,
      ).workerIds,
    ).toEqual([missionaryPrefixedWorker]);

    const page = serializePageForPublish(
      {
        title: "Home",
        slug: "home",
        family: "standard",
        layout: [
          {
            blockType: "hero",
            headline: "Meet Our Team",
            primaryCtaLabel: "Meet Jane",
            primaryCtaHref: "/jane-lee-3a1b2c3d/",
          },
          {
            blockType: "call-to-action",
            headline: "Water Project",
            buttonLabel: "See Project",
            buttonHref: "/en/clean-water-9b8c7d6e",
          },
          {
            blockType: "rich-text",
            heading: "Stories",
            body: {
              root: {
                type: "root",
                version: 1,
                children: [
                  {
                    type: "paragraph",
                    version: 1,
                    children: [
                      {
                        type: "link",
                        version: 1,
                        fields: {
                          linkType: "custom",
                          url: "https://org-a.example/en-us/jane-lee-3a1b2c3d/?utm_source=web",
                          newTab: false,
                        },
                        children: [
                          { type: "text", text: "Read", format: 0, version: 1 },
                        ],
                      },
                    ],
                  },
                ],
              },
            },
          },
        ],
      },
      {
        mediaAltById: new Map(),
        sitePagePaths,
        sitePageSubjects,
        ownHosts,
      },
    );

    expect(page.referencedWorkerIds).toEqual([janeWorker]);
    expect(page.referencedFundIds).toEqual([waterFund]);
    expect(page.referencedPagePaths).toEqual([
      "/clean-water-9b8c7d6e",
      "/en-us/jane-lee-3a1b2c3d",
      "/en/clean-water-9b8c7d6e",
      "/jane-lee-3a1b2c3d",
    ]);

    const nav = serializeNavigationForPublish(
      {
        label: "Main",
        items: [
          {
            label: "Jane Typed URL",
            href: "https://org-a.example/jane-lee-3a1b2c3d/",
            openInNewTab: false,
          },
          {
            label: "Partner Site",
            href: "https://partner.example/jane-lee-3a1b2c3d",
            openInNewTab: true,
          },
        ],
      },
      sitePagePaths,
      sitePageSubjects,
      ownHosts,
    );

    expect(nav.referencedWorkerIds).toEqual([janeWorker]);
    expect(nav.referencedPagePaths).toEqual(["/jane-lee-3a1b2c3d"]);
  });

  it("3b items 12 and 17: a link whose first segment looks like a language code reads as written and without it, and https:/x opens on the same site", () => {
    const jlWorker = "6bbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const teamWorker = "6ccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const asiaWorker = "6ddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const pageJl = "54444444-4444-4444-8444-444444444444";
    const pageTeam = "56666666-6666-4666-8666-666666666666";
    const pageAsia = "57777777-7777-4777-8777-777777777777";

    const sitePagePaths = new Map<string, string>([
      [pageJl, "/jl"],
      [pageTeam, "/team"],
      [pageAsia, "/in-asia/jl"],
    ]);

    const sitePageSubjects = new Map<
      string,
      { missionaryId: string | null; fundId: string | null }
    >([
      [pageJl, { missionaryId: jlWorker, fundId: null }],
      [pageTeam, { missionaryId: teamWorker, fundId: null }],
      [pageAsia, { missionaryId: asiaWorker, fundId: null }],
    ]);

    const ownHosts = new Set(["org-a.example"]);

    const nav = (page: string) =>
      serializeNavigationForPublish(
        {
          label: "Main",
          items: [{ label: "Visit", page, openInNewTab: false }],
        },
        sitePagePaths,
        sitePageSubjects,
        ownHosts,
      );

    expect(nav(pageJl).referencedPagePaths).toEqual(["/", "/jl"]);
    expect(nav(pageJl).referencedWorkerIds).toEqual([jlWorker]);
    expect(nav(pageAsia).referencedPagePaths).toEqual(["/in-asia/jl", "/jl"]);
    expect(nav(pageAsia).referencedWorkerIds).toEqual(
      [asiaWorker, jlWorker].sort(),
    );

    const linking = (buttonHref: string) =>
      serializePageForPublish(
        {
          title: "Visit",
          slug: "visit",
          family: "standard",
          layout: [
            {
              blockType: "call-to-action",
              headline: "Visit",
              buttonLabel: "Visit",
              buttonHref,
            },
          ],
        },
        { mediaAltById: new Map(), sitePagePaths, sitePageSubjects, ownHosts },
      );

    expect(linking("https:/team").referencedPagePaths).toEqual(["/team"]);
    expect(linking("https:/team").referencedWorkerIds).toEqual([teamWorker]);
    expect(linking("https:team").referencedWorkerIds).toEqual([teamWorker]);
    expect(linking("http:/partner.example/team").referencedWorkerIds).toEqual(
      [],
    );
    expect(linking("https:/in-asia/jl").referencedPagePaths).toEqual([
      "/in-asia/jl",
      "/jl",
    ]);
    expect(linking("https:/in-asia/jl").referencedWorkerIds).toEqual(
      [asiaWorker, jlWorker].sort(),
    );
  });

  it("3b fix round item 1: a link whose host is not in the one plain form is refused naming the link, and an upper-case or backslashed own-site link reads as the worker it names", () => {
    const ownHosts = new Set(["org-a.example"]);
    const sitePagePaths = new Map<string, string>([[PAGE_ABOUT, "/about"]]);

    const page = (buttonHref: string) =>
      serializePageForPublish(
        {
          title: "Visit",
          slug: "visit",
          family: "standard",
          layout: [
            {
              blockType: "call-to-action",
              headline: "Visit",
              buttonLabel: "Visit",
              buttonHref,
            },
          ],
        },
        { mediaAltById: new Map(), sitePagePaths, ownHosts },
      );

    const menu = (href: string) =>
      serializeNavigationForPublish(
        {
          label: "Main",
          items: [{ label: "Visit", href, openInNewTab: false }],
        },
        sitePagePaths,
        undefined,
        ownHosts,
      );

    for (const href of [
      `https://asymmetric.al:/workers/${WORKER_REF}`,
      "https://org-a.example.:/about",
      `https://asymmetric%2eal/workers/${WORKER_REF}`,
      `https://user@asymmetric.al/workers/${WORKER_REF}`,
      "https://partner.example:/team",
    ]) {
      expect(() => page(href), href).toThrow(
        new RegExp(
          `Call-to-action block "Visit" links to ${href.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}, an address Web Studio cannot read`,
        ),
      );
      expect(() => menu(href), href).toThrow(
        href.includes("user@")
          ? /Link 1 .*Visit.*Web address: Remove the user name from this address/
          : /Link 1 .*Visit.*Web address: Enter a full web address/,
      );
    }

    expect(
      page(`https://ORG-A.EXAMPLE/workers/${WORKER_REF}`).referencedWorkerIds,
    ).toEqual([WORKER_REF]);
    expect(
      page(`https:\\\\org-a.example\\workers\\${WORKER_REF}`)
        .referencedWorkerIds,
    ).toEqual([WORKER_REF]);
    expect(
      menu(`https://org-a.example:443/workers/${WORKER_REF}`)
        .referencedWorkerIds,
    ).toEqual([WORKER_REF]);
  });

  it.each(CORE_LINK_CASES)(
    "3b fix round item 9: a call-to-action to $href publishes the targets of the shared link table, or is refused when the table says the link cannot be read or visitors could not open it",
    ({ href, pagePaths, workerIds, fundIds, unreadable }) => {
      const buttonHref = sanitizePublicCmsHref(href);

      const publish = () =>
        serializePageForPublish(
          {
            title: "Visit",
            slug: "visit",
            family: "standard",
            layout: [
              {
                blockType: "call-to-action",
                headline: "Visit",
                buttonLabel: "Visit",
                buttonHref: buttonHref ?? href,
              },
            ],
          },
          {
            mediaAltById: new Map(),
            sitePagePaths: new Map(),
            ownHosts: new Set(CORE_SHARED_HOSTS),
          },
        );

      const outcome = () => {
        try {
          const serialized = publish();

          return {
            pagePaths: serialized.referencedPagePaths,
            workerIds: serialized.referencedWorkerIds,
            fundIds: serialized.referencedFundIds,
          };
        } catch (error) {
          if (
            error instanceof Error &&
            error.message.includes("an address Web Studio cannot read")
          ) {
            return "unreadable";
          }

          if (
            error instanceof Error &&
            error.message ===
              `Call-to-action block "Visit" has a button link visitors cannot open: ${href}. Write a page address such as /about-us, or a full https:// address.`
          ) {
            return "refused";
          }

          throw error;
        }
      };

      const accepted = unreadable
        ? "unreadable"
        : { pagePaths, workerIds, fundIds };

      expect(outcome()).toEqual(buttonHref === null ? "refused" : accepted);
    },
  );

  it("B1 and B10(T10): refuses rich-text and navigation links to non-live pages naming the link, and keeps dropped unsafe custom link text inline without nesting paragraphs", () => {
    const unpublishedPageId = "54444444-4444-4444-8444-444444444444";
    const livePaths = new Map<string, string>([[PAGE_HOME, "/"]]);

    expect(() =>
      serializeNavigationForPublish(
        {
          label: "Main",
          items: [
            {
              label: "Draft Only Page",
              page: unpublishedPageId,
              openInNewTab: false,
            },
          ],
        },
        livePaths,
      ),
    ).toThrow(/Navigation item "Draft Only Page".*not live/i);

    expect(() =>
      serializePageForPublish(
        {
          title: "Home",
          slug: "home",
          family: "standard",
          layout: [
            {
              blockType: "rich-text",
              heading: "Intro",
              body: {
                root: {
                  type: "root",
                  version: 1,
                  children: [
                    {
                      type: "paragraph",
                      version: 1,
                      children: [
                        {
                          type: "link",
                          version: 1,
                          fields: {
                            linkType: "internal",
                            doc: {
                              relationTo: "pages",
                              value: unpublishedPageId,
                            },
                          },
                          children: [
                            {
                              type: "text",
                              text: "draft",
                              format: 0,
                              version: 1,
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              },
            },
          ],
        },
        { mediaAltById: new Map(), sitePagePaths: livePaths },
      ),
    ).toThrow(/Rich-text block "Intro".*not live/i);

    const inlineDropped = serializePageForPublish(
      {
        title: "Home",
        slug: "home",
        family: "standard",
        layout: [
          {
            blockType: "rich-text",
            heading: "Safety",
            body: {
              root: {
                type: "root",
                version: 1,
                children: [
                  {
                    type: "paragraph",
                    version: 1,
                    children: [
                      { type: "text", text: "Read ", format: 0, version: 1 },
                      {
                        type: "link",
                        version: 1,
                        fields: {
                          linkType: "custom",
                          // oxlint-disable-next-line no-script-url -- AL-2728: Dropping the script link must preserve its formatted inline children.
                          url: "javascript:alert(1)",
                        },
                        children: [
                          {
                            type: "text",
                            text: "our team",
                            format: 1,
                            version: 1,
                          },
                        ],
                      },
                      { type: "text", text: " here.", format: 0, version: 1 },
                    ],
                  },
                ],
              },
            },
          },
        ],
      },
      { mediaAltById: new Map(), sitePagePaths: livePaths },
    );

    const blocks = z
      .array(
        z.object({
          body: z.object({
            root: z.object({
              children: z.array(
                z.object({
                  type: z.string(),
                  children: z.array(
                    z.object({ type: z.string(), text: z.string().optional() }),
                  ),
                }),
              ),
            }),
          }),
        }),
      )
      .parse(inlineDropped.body.blocks);

    const block = blocks[0];
    assert.isDefined(block);
    const children1 = block.body.root.children[0];
    assert.isDefined(children1);
    const paragraphChildren = children1.children;
    expect(paragraphChildren.map((node) => node.type)).toEqual([
      "text",
      "text",
      "text",
    ]);
    expect(paragraphChildren.map((node) => node.text).join("")).toBe(
      "Read our team here.",
    );
  });
});

describe("AL-3339 ISM-03a: a menu publishes only what visitors will see", () => {
  const menu = (items: { label: string; page?: string; href?: string }[]) =>
    serializeNavigationForPublish(
      { label: "Main", items },
      new Map([[PAGE_ABOUT, "/about"]]),
      undefined,
      new Set(["org-a.example"]),
    ).body.items;

  const links = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      label: `Page ${index + 1}`,
      href: `https://partner.example/${index + 1}`,
    }));

  const first = { label: "Home", href: "https://partner.example/" };

  it("publishes 12 links and refuses 13", () => {
    expect(menu(links(12))).toHaveLength(12);
    expect(() => menu(links(13))).toThrow(
      /^A menu shows at most 12 links\. Remove some\.$/,
    );
  });

  it("counts a label in characters, so 60 emoji pass", () => {
    expect(menu([{ ...first, label: "🌍".repeat(60) }])).toHaveLength(1);
  });

  it.each([
    [
      "61 characters",
      "a".repeat(61),
      `Link 2 ("${"a".repeat(61)}"): Use 60 characters or fewer.`,
    ],
    [
      "61 emoji",
      "🌍".repeat(61),
      `Link 2 ("${"🌍".repeat(61)}"): Use 60 characters or fewer.`,
    ],
    [
      "a line separator",
      "Give\u2028now",
      'Link 2 ("Give\u2028now"): This text has a hidden character, such as a line break. Type it again.',
    ],
    [
      "a direction override",
      "Give\u202Enow",
      'Link 2 ("Give\u202Enow"): This text has a hidden character, such as a line break. Type it again.',
    ],
    ["only spaces", "   ", "Link 2: Write the text visitors see."],
  ])("refuses a label with %s, naming the link", (_case, label, message) => {
    expect(() =>
      menu([first, { label, href: "https://partner.example/give" }]),
    ).toThrow(new Error(message));
  });

  it.each([
    [
      "typed twice",
      { href: "https://partner.example/give" },
      { href: "https://partner.example/give" },
    ],
    [
      "spelled in two ways a browser opens alike",
      { href: "https://partner.example/give" },
      { href: "HTTPS://PARTNER.example:443/give" },
    ],
    ["of one page", { page: PAGE_ABOUT }, { page: PAGE_ABOUT }],
  ])("refuses a second link to an address %s", (_case, one, two) => {
    expect(() =>
      menu([first, { label: "Give", ...one }, { label: "Again", ...two }]),
    ).toThrow(
      new Error('Link 3 ("Again"): Link 2 already points here. Remove one.'),
    );
  });

  it("keeps a page beside its full address, and addresses that differ by query", () => {
    expect(
      menu([
        { label: "About", page: PAGE_ABOUT },
        { label: "About us", href: "https://org-a.example/about" },
        { label: "Team", href: "https://org-a.example/about?tab=team" },
      ]),
    ).toHaveLength(3);
  });
});

describe("AL-3339 ISM-03b: a page never publishes without the button an editor wrote", () => {
  const ADVICE =
    "Write a page address such as /about-us, or a full https:// address.";

  const publish = (block: Record<string, string>) =>
    serializePageForPublish(
      { title: "Visit", slug: "visit", family: "standard", layout: [block] },
      { mediaAltById: new Map(), sitePagePaths: new Map() },
    ).body.blocks;

  const callToAction = {
    blockType: "call-to-action",
    headline: "Help us build",
    buttonLabel: "Give",
    buttonHref: "/give",
  };

  const hero = { blockType: "hero", headline: "Welcome" };

  it.each([
    [
      "an address with no https",
      { buttonHref: "example.org/give" },
      `Call-to-action block "Give" has a button link visitors cannot open: example.org/give. ${ADVICE}`,
    ],
    [
      "an address of only spaces",
      { buttonHref: "  " },
      `Call-to-action block "Give" has no button link. ${ADVICE}`,
    ],
    [
      "a headline of only spaces",
      { headline: "  " },
      'Call-to-action block "Give" has a headline of only spaces. Write the text visitors see.',
    ],
    [
      "button text of only spaces",
      { buttonLabel: "  " },
      'Call-to-action block "Help us build" has button text of only spaces. Write the text visitors see.',
    ],
  ])("refuses a call to action with %s", (_case, change, message) => {
    expect(publish(callToAction)).toHaveLength(1);
    expect(() => publish({ ...callToAction, ...change })).toThrow(
      new Error(message),
    );
  });

  it("refuses a hero whose button visitors cannot open, naming the hero", () => {
    expect(() =>
      publish({
        ...hero,
        primaryCtaLabel: "Give",
        primaryCtaHref: "example.org/give",
      }),
    ).toThrow(
      new Error(
        `Hero block "Welcome" has a button link visitors cannot open: example.org/give. ${ADVICE}`,
      ),
    );
  });

  it.each<Record<string, string>>([
    {},
    { primaryCtaHref: "" },
    { primaryCtaHref: "  " },
  ])("publishes a hero with no address (%j) and no button", (address) => {
    expect(publish({ ...hero, ...address })).toMatchObject([
      { headline: "Welcome", primaryCtaHref: null },
    ]);
  });
});

describe("AL-3339 ISM-03c: Open in a new tab publishes true only for a web address", () => {
  const navItems = (
    items: {
      label: string;
      page?: string;
      href?: string;
      openInNewTab: boolean;
    }[],
  ) =>
    serializeNavigationForPublish(
      { label: "Main", items },
      new Map([[PAGE_ABOUT, "/about-us"]]),
    ).body.items;

  it("publishes openInNewTab true for an external https item with the box ticked", () => {
    expect(
      navItems([
        {
          label: "Partner",
          href: "https://partner.example/",
          openInNewTab: true,
        },
      ]),
    ).toEqual([
      {
        label: "Partner",
        href: "https://partner.example/",
        openInNewTab: true,
      },
    ]);
  });

  it("publishes openInNewTab false for an internal page even when the box is ticked", () => {
    expect(
      navItems([{ label: "About", page: PAGE_ABOUT, openInNewTab: true }]),
    ).toEqual([
      {
        label: "About",
        href: "/about-us",
        pageId: PAGE_ABOUT,
        openInNewTab: false,
      },
    ]);
  });

  it("publishes openInNewTab false for an external https item without the box ticked", () => {
    expect(
      navItems([
        {
          label: "Partner",
          href: "https://partner.example/",
          openInNewTab: false,
        },
      ]),
    ).toEqual([
      {
        label: "Partner",
        href: "https://partner.example/",
        openInNewTab: false,
      },
    ]);
  });

  it("applies oldLinks replacements to card buttons and records the current path in referencedPagePaths", () => {
    const serialized = serializePageForPublish(
      {
        title: "Home",
        slug: "home",
        family: "standard",
        layout: [
          {
            blockType: "cards",
            items: [
              {
                title: "Our team",
                text: "Meet the people serving here.",
                buttonLabel: "Meet them",
                buttonHref: "/about/team",
              },
            ],
          },
        ],
      },
      {
        oldLinks: new Map([["/about/team", "/work/team"]]),
        mediaAltById: new Map(),
        sitePagePaths: new Map([[PAGE_ABOUT, "/work/team"]]),
      },
    );

    expect(serialized.body.blocks).toEqual([
      expect.objectContaining({
        blockType: "cards",
        items: [
          expect.objectContaining({
            title: "Our team",
            buttonHref: "/work/team",
          }),
        ],
      }),
    ]);
    expect(serialized.referencedPagePaths).toEqual(["/work/team"]);
  });
});
