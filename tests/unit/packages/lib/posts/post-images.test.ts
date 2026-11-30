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

describe("legacy post formatting", () => {
  const formatted =
    '<h2>Update</h2><p>Pray for <strong>us</strong><br>and <em>visit</em> <a href="https://example.org">our page</a>.</p><blockquote><ol><li>First</li></ol></blockquote>';

  it.each([
    [formatted, formatted],
    ["<!-- from <a<b --> <p>Real update</p>", " <p>Real update</p>"],
    [
      '<p title="a<b<c">Safe text</p><p>Second paragraph</p>',
      "<p>Safe text</p><p>Second paragraph</p>",
    ],
    ['Intro<p title="a<b<c">News</p>', "Intro<p>News</p>"],
    [
      '<p>See <a href="https://example.org/?q=<a<b">link</a> and more.</p>',
      '<p>See <a href="https://example.org/?q=<a<b">link</a> and more.</p>',
    ],
    [
      '<p>See <a href="https://example.org/?q=&lt;a&lt;b">link</a> and more.</p>',
      '<p>See <a href="https://example.org/?q=<a<b">link</a> and more.</p>',
    ],
    [
      "<p>When x<y</p><p>Please pray for our clinic.</p>",
      "<p>When x</p><p>Please pray for our clinic.</p>",
    ],
    [
      "<p>Hello <b</p><p>Second paragraph</p>",
      "<p>Hello </p><p>Second paragraph</p>",
    ],
    ["News<img alt=it's>", "News"],
    ['News<img alt="it\'s">', "News"],
    [
      "News <picture><source></picture><audio></audio><video></video><track><input>",
      "News ",
    ],
    ['<p style="color:red" background="">hi</p>', "<p>hi</p>"],
    ["<object></object><embed><iframe></iframe><svg></svg><math></math>", ""],
    ["A <fo<bar>o> B", "A  B"],
    ["A <fo<fo<bar>o>o> B", "A  B"],
    ["A <fo<fo<fo<bar>o>o>o> B", "A  B"],
  ])(
    "keeps only text and supported markup across storage and projection: %s",
    (input, expected) => {
      for (const filter of [normalizeStoredPostContent, withholdPostImages]) {
        const once = filter(input);
        expect(once).toBe(expected);
        expect(filter(once)).toBe(once);
        expect(filter(filter(once))).toBe(once);
      }
      expect(withholdPostImages(normalizeStoredPostContent(input))).toBe(
        expected,
      );
    },
  );

  it("keeps legacy text that resembles a document in the HTML renderer on subsequent reads", () => {
    const original = '{"type":"doc","caption":"<p>Notice</p>"}';
    const stored = normalizeStoredPostContent(original + "<img>");
    expect(() => JSON.parse(stored)).toThrow();
    expect(withholdPostImages(stored)).toBe(stored);
  });
});
