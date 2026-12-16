import { z } from "zod";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

import {
  mapPostImages,
  normalizeStoredPostContent,
  withholdPostImages,
} from "../../../../../packages/lib/posts/link-policy";
import { UPDATE_IMAGE_FIXTURES } from "../../../acceptance/issue-2680/update-image-fixtures";

const { DOMParser } = new JSDOM().window;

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

function imagesOf(content: string) {
  const nodes = z
    .object({ content: z.array(z.looseObject({ type: z.string() })) })
    .parse(JSON.parse(content));

  return nodes.content.flatMap((node) =>
    node.type === "image"
      ? [z.object({ src: z.string() }).parse(node.attrs).src]
      : [],
  );
}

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
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Hello" }] },
          image(`/api/media/${ID}`),
          image("https://x.test/a.png"),
        ],
      },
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
    const stored = normalizeStoredPostContent(`${original}<img>`);
    expect(() => {
      JSON.parse(stored);
    }).toThrow(SyntaxError);
    expect(withholdPostImages(stored)).toBe(stored);
  });
});

describe("an image element cannot be put back together by removing one (issue 2850 item 42)", () => {
  it.each([
    '<p>Old <im<img src="https://example.test/b.png">g src="https://example.test/a.png" onerror="x"> text</p>',
    '<p>Old <<img src="https://example.test/b.png">img src="https://example.test/a.png"> text</p>',
    '<p>Old <i<im<img src="https://example.test/c.png">g src="https://example.test/b.png">mg src="https://example.test/a.png"> text</p>',
    '<p>Old <img<img src="https://example.test/b.png"> src="https://example.test/a.png"> text</p>',
    '<p>Old <IMG SRC="https://example.test/a.png"><iMg src="https://example.test/b.png"> text</p>',
  ])(
    "gives readers no image element for %s, at the first pass or the second",
    (legacy) => {
      const once = withholdPostImages(legacy);
      const twice = withholdPostImages(once);

      for (const html of [once, twice]) {
        const page = new DOMParser().parseFromString(html, "text/html");
        expect(
          page.querySelectorAll(
            "img, picture, source, video, input, [style], [src], [srcset]",
          ),
        ).toHaveLength(0);
        expect(
          [...page.querySelectorAll("*")]
            .flatMap((element) => element.getAttributeNames())
            .filter((name) => name.startsWith("on")),
        ).toEqual([]);
      }

      expect(twice).toBe(once);
      expect(
        new DOMParser().parseFromString(once, "text/html").body.textContent,
      ).toContain("Old");
    },
  );
});

describe("item 41 (R5): TypeScript and SQL agree on rendered image nodes", () => {
  const ASSET = "11111111-1111-4111-8111-111111111111";
  const DECOY = "22222222-2222-4222-8222-222222222222";

  it.each(UPDATE_IMAGE_FIXTURES)(
    "extracts only rendered content image nodes for $label",
    (fixture) => {
      const seen: string[] = [];
      withholdPostImages(fixture.content(ASSET, DECOY), (path) => {
        seen.push(path.replace(/^\/api\/media\//, ""));

        return path;
      });
      expect(seen).toEqual(fixture.expected(ASSET, DECOY));
    },
  );
});
