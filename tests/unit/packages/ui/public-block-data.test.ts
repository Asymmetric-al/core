import { describe, expect, it } from "vitest";

import {
  isRawBlock,
  parseCallToActionBlock,
  parseFaqBlock,
  parseHeroBlock,
  parseImpactStatsBlock,
  parseMediaFeatureBlock,
  parseRichTextBlock,
  parseTestimonialBlock,
} from "../../../../packages/ui/components/public/blocks/block-data";

describe("public block data readers", () => {
  it("accepts only non-array objects as stored blocks", () => {
    expect(isRawBlock({})).toBe(true);
    expect(isRawBlock({ blockType: "hero" })).toBe(true);
    expect(isRawBlock(null)).toBe(false);
    expect(isRawBlock([])).toBe(false);
    expect(isRawBlock("hero")).toBe(false);
    expect(isRawBlock(undefined)).toBe(false);
  });

  it("keeps non-blank text as written and drops blank or non-text values", () => {
    expect(
      parseTestimonialBlock({
        quote: "  Faithful partners  ",
        attribution: "   ",
        role: 42,
      }),
    ).toEqual({
      quote: "  Faithful partners  ",
      attribution: null,
      role: null,
    });
  });

  it("offers the hero button only when both its label and a public link are set", () => {
    expect(
      parseHeroBlock({ primaryCtaLabel: "Give", primaryCtaHref: "/give" })
        .primaryAction,
    ).toEqual({ label: "Give", href: "/give" });
    expect(
      parseHeroBlock({ primaryCtaLabel: "Give" }).primaryAction,
    ).toBeNull();
    expect(
      parseHeroBlock({ primaryCtaLabel: " ", primaryCtaHref: "/give" })
        .primaryAction,
    ).toBeNull();
    expect(
      parseHeroBlock({
        primaryCtaLabel: "Give",
        primaryCtaHref: "//evil.example/give",
      }).primaryAction,
    ).toBeNull();
  });

  it("labels a call to action with a destination but no label as Open, and opens a new tab only for true", () => {
    expect(parseCallToActionBlock({ buttonHref: "/give" })).toEqual({
      headline: null,
      copy: null,
      action: { label: "Open", href: "/give" },
      openInNewTab: false,
    });
    expect(
      parseCallToActionBlock({ buttonHref: "/give", openInNewTab: "true" })
        .openInNewTab,
    ).toBe(false);
    expect(
      parseCallToActionBlock({ buttonHref: "/give", openInNewTab: true })
        .openInNewTab,
    ).toBe(true);
    expect(parseCallToActionBlock({ buttonLabel: "Give" }).action).toBeNull();
  });

  it("keeps whitespace in image alternatives and ignores non-text links and alternatives", () => {
    const assetId = "00000000-0000-4000-8000-0000000000af";

    const hero = parseHeroBlock({
      backgroundImageId: assetId,
      backgroundImageAlt: "  ",
      primaryCtaLabel: "Give",
      primaryCtaHref: ["/give"],
    });

    expect(hero.releaseImage).toEqual({ assetId, alt: "  " });
    expect(hero.primaryAction).toBeNull();
    expect(
      parseMediaFeatureBlock({ mediaId: assetId, mediaAlt: 42 }).releaseImage,
    ).toEqual({ assetId, alt: "" });
    expect(parseCallToActionBlock({ buttonHref: ["/give"] }).action).toBeNull();
  });

  it("reads list items only from object entries of a list", () => {
    expect(
      parseFaqBlock({
        heading: "Questions",
        items: [
          { question: "Why?", answer: "Because." },
          null,
          ["nested"],
          "text",
          { question: "", answer: 7 },
        ],
      }),
    ).toEqual({
      heading: "Questions",
      items: [
        { question: "Why?", answer: "Because." },
        { question: null, answer: null },
      ],
    });
    expect(parseImpactStatsBlock({ items: { value: "12" } }).items).toEqual([]);
    expect(
      parseImpactStatsBlock({
        items: [{ value: "12", label: "Wells", description: " " }],
      }).items,
    ).toEqual([{ value: "12", label: "Wells", description: null }]);
  });

  it("passes a rich text body through unparsed and nulls a missing one", () => {
    const body = { root: { children: [] } };

    expect(parseRichTextBlock({ heading: "Story", body })).toEqual({
      heading: "Story",
      body,
    });
    expect(parseRichTextBlock({})).toEqual({ heading: null, body: null });
  });
});
