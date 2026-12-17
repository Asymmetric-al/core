import { describe, expect, it } from "vitest";

import {
  isAllowedPostLinkHref,
  legacyPostText,
  mapPostImages,
  normalizePostLinkHref,
  normalizeStoredPostContent,
} from "../../../../packages/lib/posts/link-policy";

describe("posts/link-policy", () => {
  it.each([null, undefined, { type: "doc" }])(
    "returns %j unchanged when there are no images to map",
    (input) => {
      expect(mapPostImages(input, (path) => path)).toBe(input);
    },
  );

  it("normalizes full https URLs and rejects non-http(s) schemes", () => {
    expect(normalizePostLinkHref("https://example.com/path")).toBe(
      "https://example.com/path",
    );
    expect(normalizePostLinkHref("http://example.com/")).toBe(
      "http://example.com/",
    );
    // oxlint-disable-next-line eslint/no-script-url -- AL-2728: normalizePostLinkHref must return null for this script URL in a post.
    expect(normalizePostLinkHref("javascript:alert(1)")).toBeNull();
    expect(normalizePostLinkHref("ftp://files.example/")).toBeNull();
  });

  it("accepts bare hostnames by assuming https", () => {
    expect(normalizePostLinkHref("example.com")).toBe("https://example.com/");
  });

  it("rejects empty, leading/trailing whitespace, and internal spaces", () => {
    expect(normalizePostLinkHref("")).toBeNull();
    expect(normalizePostLinkHref("  https://a.com  ")).toBeNull();
    expect(normalizePostLinkHref("https://a com")).toBeNull();
  });

  it("keeps a mailto link to one plain address and nothing more (ruling of 29 November, WP7 1d item 16)", () => {
    expect(normalizePostLinkHref("mailto:pat@example.org")).toBe(
      "mailto:pat@example.org",
    );
    expect(
      normalizePostLinkHref("MAILTO:pat.lee+news@mission.example.org"),
    ).toBe("mailto:pat.lee+news@mission.example.org");
    expect(isAllowedPostLinkHref("mailto:pat@example.org")).toBe(true);

    for (const refused of [
      "mailto:pat@example.org?subject=Hello",
      "mailto:pat@example.org?cc=lee@example.org",
      "mailto:?to=pat@example.org",
      "mailto:pat@example.org,lee@example.org",
      "mailto:pat@example.org;lee@example.org",
      "mailto:pat@example.org%2Clee@example.org",
      "mailto:pat@example.org&bcc=lee@example.org",
      "mailto:pat@example.org\nBcc: lee@example.org",
      "mailto: pat@example.org",
      "mailto:pat",
      "mailto:@example.org",
      "mailto:pat@example",
      "mailto:pat@@example.org",
    ]) {
      expect(normalizePostLinkHref(refused), refused).toBeNull();
    }
  });

  it("isAllowedPostLinkHref mirrors normalizePostLinkHref truthiness", () => {
    expect(isAllowedPostLinkHref("https://ok.test")).toBe(true);
    expect(isAllowedPostLinkHref("not a url")).toBe(false);
  });
});

describe("a legacy post whose sanitized markup changes when parsed again", () => {
  it.each([
    [
      "<pre>\n\n<b>a&amp;b</b> &lt; c\u00A0d</pre><p>after</p>",
      "\na&amp;b &lt; c&nbsp;dafter",
      "\na&b < c\u00A0dafter",
    ],
    ["<p>x</p><pre>\n\ny</pre>", "x\ny", "x\ny"],
    ["<pre>\n\n</pre>", "\n", "\n"],
    [
      "<pre>\n\n&lt;b&gt;x&lt;/b&gt;</pre>",
      "\n&lt;b&gt;x&lt;/b&gt;",
      "\n<b>x</b>",
    ],
  ])("keeps only its text, escaped: %j", (content, stored, text) => {
    expect(normalizeStoredPostContent(content)).toBe(stored);
    expect(legacyPostText(content)).toBe(text);
  });
});

describe("a stored text node's null mark", () => {
  const doc = (marks: unknown[]) =>
    JSON.stringify({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "a", marks }] },
      ],
    });

  it("is dropped, and the other marks are kept in order", () => {
    const alone: unknown = JSON.parse(normalizeStoredPostContent(doc([null])));

    const mixed: unknown = JSON.parse(
      normalizeStoredPostContent(doc([null, { type: "bold" }, "x", 7])),
    );

    expect(alone).toEqual({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "a" }] }],
    });
    expect(mixed).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "a", marks: [{ type: "bold" }, "x", 7] },
          ],
        },
      ],
    });
  });
});
