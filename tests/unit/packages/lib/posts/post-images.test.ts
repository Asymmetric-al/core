import { describe, expect, it } from "vitest";

import {
  mapPostImages,
  normalizeStoredPostContent,
  withholdPostImages,
} from "../../../../../packages/lib/posts/link-policy";

const ID = "0b9f8a52-3c1e-4d7a-9e21-5f6a7b8c9d0e";

const doc = (...nodes: unknown[]) =>
  JSON.stringify({
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
      ...nodes,
    ],
  });
const image = (src: string) => ({
  type: "image",
  attrs: { src, alt: null, title: null, width: "100%" },
});
const imagesOf = (content: string) =>
  (
    JSON.parse(content) as {
      content: { type: string; attrs?: { src: string } }[];
    }
  ).content
    .filter((node) => node.type === "image")
    .map((node) => node.attrs!.src);

describe("WP7 2a: an update's images are custody images or none (never-item 7)", () => {
  it("stores an update's text with its custody images at their canonical address and every other image dropped", () => {
    expect(
      imagesOf(
        normalizeStoredPostContent(
          doc(
            image(`/missionary/api/media/${ID}`),
            image("https://example.test/editor-images/old.png"),
            image(`/api/media/${ID}?variant=w320`),
          ),
        ),
      ),
    ).toEqual([`/api/media/${ID}`, `/api/media/${ID}?variant=w320`]);
  });

  it("withholds every image that is not a custody image from what readers are given, rich text and old HTML alike", () => {
    expect(
      imagesOf(
        withholdPostImages(
          doc(image("https://example.test/old.png"), image(`/api/media/${ID}`)),
        ),
      ),
    ).toEqual([`/api/media/${ID}`]);
    expect(
      withholdPostImages(
        '<p>Old <img src="https://example.test/a.png" alt="a"> text</p>',
      ),
    ).toBe("<p>Old  text</p>");
  });

  it("gives readers each custody image at their own app's address", () => {
    const shown = mapPostImages(
      JSON.parse(doc(image(`/api/media/${ID}`), image("https://x.test/a.png"))),
      (path) => `/missionary${path}`,
    );
    expect(imagesOf(JSON.stringify(shown))).toEqual([
      `/missionary/api/media/${ID}`,
    ]);
  });

  it("leaves text without images as it was", () => {
    const text = doc();
    expect(normalizeStoredPostContent(text)).toBe(text);
    expect(withholdPostImages(text)).toBe(text);
    expect(normalizeStoredPostContent("<p>Old HTML</p>")).toBe(
      "<p>Old HTML</p>",
    );
  });
});
