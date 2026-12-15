import { describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  normalizeStoredPostContent,
  postContentHasSubstance,
} from "../../../../../packages/api/src/posts/content";
import { forReader } from "../../../../../packages/api/src/posts/select";
import {
  postUpdateSchema,
  postWriteSchema,
} from "../../../../../packages/api/src/schemas/posts";

const ID = "0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e";
const custody = { url: `/api/media/${ID}`, type: "image" as const };

const legacy = {
  url: "https://images.unsplash.com/photo-1",
  type: "image" as const,
};

describe("WP7 2a: an update names custody images only, and readers are given nothing else", () => {
  it("a write names its media items by their custody address; a web address is refused", () => {
    expect(
      postWriteSchema.safeParse({ content: "<p>Hi</p>", media: [custody] })
        .success,
    ).toBe(true);
    expect(
      postWriteSchema.safeParse({
        content: "<p>Hi</p>",
        media: [{ ...custody, url: `/missionary/api/media/${ID}` }],
      }).data?.media,
    ).toEqual([custody]);
    expect(
      postWriteSchema.safeParse({ content: "<p>Hi</p>", media: [legacy] })
        .success,
    ).toBe(false);
    expect(postUpdateSchema.safeParse({ media: [legacy] }).success).toBe(false);
  });

  it("rejects legacy-only images and removes legacy HTML images from a mixed update", () => {
    const html = '<img alt="old" src="https://example.org/old.jpg">';

    const doc = JSON.stringify({
      type: "doc",
      content: [{ type: "image", attrs: { src: legacy.url } }],
    });

    for (const content of [html, doc]) {
      expect(postWriteSchema.safeParse({ content }).success).toBe(false);
      expect(postUpdateSchema.safeParse({ content }).success).toBe(false);
    }

    expect(normalizeStoredPostContent(`News${html}`)).toBe("News");
  });

  it("a reader, the author included, is given custody media items, no legacy image address and no legacy image in the text", () => {
    const row = {
      id: "post-1",
      author_user_id: "author",
      media: [legacy, custody],
      image_url: "https://images.unsplash.com/photo-2",
      content: JSON.stringify({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Hi" }] },
          { type: "image", attrs: { src: "https://x.test/old.png" } },
          { type: "image", attrs: { src: `/api/media/${ID}` } },
        ],
      }),
    };

    for (const reader of ["author", "someone else"]) {
      const shown = forReader(row, reader);
      expect(shown.media, reader).toEqual([custody]);
      expect(shown.image_url, reader).toBeNull();

      const document = z
        .object({
          content: z.array(
            z.object({ type: z.string(), attrs: z.unknown().optional() }),
          ),
        })
        .parse(JSON.parse(z.string().parse(shown.content)));

      const images = document.content.filter((node) => node.type === "image");

      expect(
        images.map(
          (node) => z.object({ src: z.string() }).parse(node.attrs).src,
        ),
        reader,
      ).toEqual([`/api/media/${ID}`]);
    }
  });
});

test.each([
  ["<p>&nbsp;<br></p>", false],
  ["<picture><source></picture>", false],
  ["<video>Video fallback</video><audio>Audio fallback</audio>", false],
  ["<!-- from <a<b --> <p>Real update</p>", true],
  ["<video></video><input type=image>", false],
  ["<img alt=it's>", false],
  ["<fo<fo<bar>o>o>", false],
  ["News <img alt=it's>", true],
  ["<strong>1 &lt; 2</strong>", true],
])(
  "uses the surviving visible text to validate a legacy update: %s",
  (input, expected) => {
    expect(postContentHasSubstance(String(input))).toBe(expected);
    expect(postWriteSchema.safeParse({ content: input }).success).toBe(
      expected,
    );
    expect(postUpdateSchema.safeParse({ content: input }).success).toBe(
      expected,
    );
  },
);
