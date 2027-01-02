import { describe, expect, it } from "vitest";
import { z } from "zod";

import { serializePageForPublish } from "../../../apps/admin/src/cms/publish-serializer";

import type { JsonBodyObject } from "../../../apps/admin/lib/value-guards";

const TOO_LONG = "This page is too long to publish. Split it into two pages.";

const options = {
  mediaAltById: new Map<string, string>(),
  sitePagePaths: new Map<string, string>(),
};

const paragraph = (text: string): JsonBodyObject => ({
  type: "paragraph",
  children: [{ type: "text", text }],
});

const prose = (...children: JsonBodyObject[]) => ({
  root: { type: "root", children },
});

const text = (value: string) => ({
  blockType: "rich-text",
  body: prose(paragraph(value)),
});

const quote = (value = "Thank you") => ({
  blockType: "testimonial",
  quote: value,
  attribution: "Ruth",
});

const page = (layout: JsonBodyObject[], more: JsonBodyObject = {}) => ({
  title: "Our story",
  slug: "our-story",
  layout,
  ...more,
});

const publish = (doc: JsonBodyObject) => serializePageForPublish(doc, options);

const bytes = (doc: JsonBodyObject) =>
  Buffer.byteLength(JSON.stringify(publish(doc).body), "utf-8");

function nested(levels: number) {
  let node: JsonBodyObject = { type: "text", text: "a" };

  for (let level = 3; level <= levels; level += 1) {
    node = { type: "listitem", children: [node] };
  }

  return { blockType: "rich-text", body: prose(node) };
}

const picture = (index: number) => ({
  media: `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`,
});

const gallery = (count: number, first = 0) => ({
  blockType: "gallery",
  images: Array.from({ length: count }, (_, index) => picture(first + index)),
});

describe("What one published page can carry", () => {
  it("publishes 50 sections and refuses 51, saying how many there are", () => {
    const sections = Array.from({ length: 50 }, () => quote());
    expect(publish(page(sections)).body.blocks).toHaveLength(50);
    expect(() => publish(page([...sections, quote()]))).toThrow(
      `${TOO_LONG} It has 51 sections, and a page can have up to 50.`,
    );
  });

  it("counts the characters people see in one text section, not its bytes", () => {
    const longest = "🌍".repeat(100_000);
    expect(publish(page([text(longest)])).body.blocks).toHaveLength(1);
    expect(() => publish(page([quote(), text(`${longest}a`)]))).toThrow(
      `${TOO_LONG} The text in section 2 is too long.`,
    );
  });

  it("measures the page body when visitors read it, and leaves it alone when sections take its place", () => {
    const content = prose(paragraph("a".repeat(100_001)));
    const body = { content, legacyContentFallback: true };
    expect(() => publish(page([], body))).toThrow(
      `${TOO_LONG} The body text is too long.`,
    );
    expect(publish(page([quote()], body)).body.content).toBeNull();
    expect(
      publish(page([], { content, legacyContentFallback: false })).body.content,
    ).toBeNull();
  });

  it("names the incomplete section even when the unused body exceeds its limit", () => {
    expect(() =>
      publish(
        page([{ blockType: "hero" }], {
          content: prose(paragraph("a".repeat(100_001))),
          legacyContentFallback: true,
        }),
      ),
    ).toThrow(
      "Section 1 > Hero > Headline — Write a headline or remove this section.",
    );
  });

  it("publishes text 32 levels deep and explains how to repair deeper text, however deep", () => {
    expect(publish(page([nested(32)])).body.blocks).toHaveLength(1);

    for (const levels of [33, 200_000]) {
      expect(() => publish(page([quote(), nested(levels)]))).toThrow(
        "The text in section 2 has too many lists inside each other to publish. Move some of them out a level.",
      );
    }
  });

  it("publishes 100 different pictures, however often each appears, and refuses the next one", () => {
    expect(
      publish(page([gallery(100), gallery(100)])).mediaAssetIds,
    ).toHaveLength(100);
    expect(() => publish(page([gallery(100), gallery(1, 100)]))).toThrow(
      "This page has too many pictures to publish. It has 101, and a page can have up to 100.",
    );
  });

  it("publishes one MiB of page and refuses one byte more, naming the largest section", () => {
    const small = page([quote(), quote("a")]);
    const room = 1_048_576 - bytes(small);
    const full = page([quote(), quote("a".repeat(room + 1))]);
    expect(bytes(full)).toBe(1_048_576);
    expect(() => publish(page([quote(), quote("a".repeat(room + 2))]))).toThrow(
      `${TOO_LONG} Section 2 takes the most room.`,
    );
  });

  it("measures the page in bytes as they are stored, so other alphabets count in full", () => {
    const characters = "ह".repeat(350_000);
    expect(characters.length).toBeLessThan(1_048_576);
    expect(() => publish(page([quote(characters)]))).toThrow(
      `${TOO_LONG} Section 1 takes the most room.`,
    );
  });

  it("has room for one section of each kind at its own limit, in the widest characters", () => {
    const wide = (count: number) => "🌍".repeat(count);

    const doc = page([
      { blockType: "hero", headline: wide(120) },
      {
        blockType: "cards",
        schemaVersion: 1,
        heading: wide(120),
        introduction: wide(300),
        items: Array.from({ length: 12 }, () => ({
          title: wide(120),
          text: wide(600),
          buttonLabel: wide(120),
          buttonHref: `https://example.org/${"a".repeat(2028)}`,
        })),
      },
      {
        blockType: "faq",
        schemaVersion: 1,
        heading: wide(120),
        items: Array.from({ length: 30 }, () => ({
          question: wide(300),
          answer: wide(2000),
        })),
      },
      {
        blockType: "impact-stats",
        schemaVersion: 1,
        heading: wide(120),
        items: Array.from({ length: 8 }, () => ({
          label: wide(120),
          value: wide(40),
          description: wide(300),
        })),
      },
      gallery(100),
      text(wide(100_000)),
    ]);

    expect(z.array(z.unknown()).parse(publish(doc).body.blocks)).toHaveLength(
      6,
    );
  });
});
