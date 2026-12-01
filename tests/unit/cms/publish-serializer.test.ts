import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  computePublishDigest,
  normalizeSitePagePath,
  serializeNavigationForPublish,
  serializePageForPublish,
} from "../../../apps/admin/src/cms/publish-serializer";

const MEDIA_HERO = "11111111-1111-4111-8111-111111111111";
const MEDIA_FEATURE = "22222222-2222-4222-8222-222222222222";
const MEDIA_LEXICAL = "33333333-3333-4333-8333-333333333333";
const PAGE_ABOUT = "44444444-4444-4444-8444-444444444444";
const PAGE_HOME = "55555555-5555-4555-8555-555555555555";
const WORKER_REF = "66666666-6666-4666-8666-666666666666";
const FUND_REF = "77777777-7777-4777-8777-777777777777";

describe("AL-2680 publish serializer", () => {
  it("never imports isomorphic-dompurify, jsdom, or html/sanitize", () => {
    const source = readFileSync(
      "apps/admin/src/cms/publish-serializer.ts",
      "utf8",
    );
    expect(source).not.toMatch(/isomorphic-dompurify|jsdom|html\/sanitize/);
  });

  it("normalizes bare home to / and single slugs to /<slug>, refusing reserved and non-normalized slugs", () => {
    expect(normalizeSitePagePath("home")).toBe("/");
    expect(normalizeSitePagePath("about-us")).toBe("/about-us");
    expect(normalizeSitePagePath("give")).toBe("/give");

    for (const bad of [
      "",
      "   ",
      "About",
      "a/b",
      "lang",
      "give/monthly",
      "admin",
      "checkout",
      "web-studio",
      "api",
      "foo bar",
    ]) {
      expect(() => normalizeSitePagePath(bad), bad).toThrow();
    }
  });

  it("serializes all 7 frozen blocks, drops unknown blocks, extracts media and worker/fund refs, and sanitizes links", () => {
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
          {
            blockType: "unknown-future-block",
            secret: "must-be-dropped",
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

    const blocks = serialized.body.blocks as Array<Record<string, unknown>>;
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
    expect(nav).toEqual({
      label: "Main Menu",
      items: [
        { label: "Home", href: "/", openInNewTab: false },
        { label: "About", href: "/about-us", openInNewTab: false },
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
          items: [{ label: "Bad", href: "javascript:alert(1)" }],
        },
        sitePagePaths,
      ),
    ).toThrow();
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
});
