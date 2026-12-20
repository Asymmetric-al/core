import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, test } from "vitest";

import { renderPublicCmsPageContent } from "@asym/lib/cms/public-page-renderer";

import { serializePageForPublish } from "../../../apps/admin/src/cms/publish-serializer";

function renderLinkMarkup(
  url: unknown,
  fields?: { linkType: "custom"; url: string; newTab?: boolean },
) {
  const content = {
    root: {
      children: [
        {
          type: "paragraph",
          children: [
            {
              type: "link",
              ...(fields ? { fields } : { url }),
              children: [{ type: "text", text: "link" }],
            },
          ],
        },
      ],
    },
  };

  return renderToStaticMarkup(
    <>{renderPublicCmsPageContent(content, "page_link")}</>,
  );
}

describe("renderPublicCmsPageContent", () => {
  const assetId = "00000000-0000-4000-8000-0000000000af";

  function upload(mediaId: unknown, alt?: unknown, relationTo = "media") {
    return renderToStaticMarkup(
      <>
        {renderPublicCmsPageContent(
          {
            root: {
              children: [
                { type: "upload", relationTo, mediaId, alt },
                {
                  type: "paragraph",
                  children: [{ type: "text", text: "Next paragraph" }],
                },
              ],
            },
          },
          "release",
        )}
      </>,
    );
  }

  it("renders the published upload as a lazy same-origin image with text alternatives", () => {
    const markup = upload(assetId, "<a>Landscape</a>");
    expect(markup).toMatch(/<figure>.*<img\b.*<\/figure>/);
    expect(markup).toContain(`src="/api/media/${assetId}?variant=w960"`);
    expect(markup).toContain('alt="&lt;a&gt;Landscape&lt;/a&gt;"');
    expect(markup).toContain('loading="lazy"');
    expect(markup).toContain('decoding="async"');
    expect(upload(assetId)).toContain('alt=""');
    expect(upload(assetId, null, "documents")).toBe("<p>Next paragraph</p>");
  });

  it.each([
    null,
    "",
    assetId.toUpperCase(),
    `{${assetId}}`,
    `${assetId}\n`,
    `/api/media/${assetId}`,
    `https://example.org/${assetId}`,
    `%2F${assetId}`,
    "data:image/png,content",
    { id: assetId },
  ])(
    "drops a noncanonical upload and keeps the surrounding text (%j)",
    (value) => {
      expect(upload(value)).toBe("<p>Next paragraph</p>");
    },
  );

  it("renders the supported Lexical subset on the server", () => {
    const content = {
      root: {
        children: [
          {
            type: "heading",
            tag: "h2",
            children: [{ type: "text", text: "About", format: 1 }],
          },
          {
            type: "paragraph",
            children: [
              { type: "text", text: "Hello ", format: 0 },
              { type: "text", text: "world", format: 2 },
            ],
          },
        ],
      },
    };

    const markup = renderToStaticMarkup(
      <>{renderPublicCmsPageContent(content, "page_1")}</>,
    );

    expect(markup).toBe(
      "<h2><strong>About</strong></h2><p>Hello <em>world</em></p>",
    );
  });

  it.each([
    // oxlint-disable-next-line no-script-url -- AL-2728: A script URL in rich text must render the words without an anchor.
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "relative-page",
    "../admin",
    "//example.org/path",
    // Browsers read a backslash after the first slash as a second slash.
    "/\\example.org/path",
  ])("draws no link for the refused URL %s, only its words", (url) => {
    expect(renderLinkMarkup(url)).toBe("<p>link</p>");
  });

  it.each([
    ["/about", "/about"],
    ["#section", "#section"],
    ["https://example.org/path", "https://example.org/path"],
    ["mailto:hello@example.org", "mailto:hello@example.org"],
    ["https:team", "/team"],
  ])(
    "draws the Lexical link URL %s as the parse step judged it",
    (url, expectedHref) => {
      expect(renderLinkMarkup(url)).toBe(
        `<p><a href="${expectedHref}">link</a></p>`,
      );
    },
  );

  it("reads a published link's address from its fields, and opens a new-tab link safely", () => {
    expect(
      renderLinkMarkup(undefined, {
        linkType: "custom",
        url: "https://example.org/partners",
        newTab: true,
      }),
    ).toBe(
      '<p><a href="https://example.org/partners" target="_blank" rel="noopener noreferrer">link</a></p>',
    );
    expect(
      renderLinkMarkup(undefined, { linkType: "custom", url: "https:team" }),
    ).toBe('<p><a href="/team">link</a></p>');
  });

  it("falls back to the node URL only when the field URL is nullish", () => {
    const children = [{ type: "text", text: "Visit" }];
    const link = { type: "link", url: "/fallback", children };

    const content = {
      root: {
        children: [
          { ...link, fields: { url: false } },
          { ...link, fields: { url: null } },
        ],
      },
    };

    expect(
      renderToStaticMarkup(<>{renderPublicCmsPageContent(content, "links")}</>),
    ).toBe('Visit<a href="/fallback">Visit</a>');
  });

  it("returns null for malformed or empty content", () => {
    expect(renderPublicCmsPageContent(null, "page_3")).toBeNull();
    expect(renderPublicCmsPageContent({ root: {} }, "page_3")).toBeNull();
  });

  it("demotes authored level-one headings to h2 so the page title remains the only h1", () => {
    const content = {
      root: {
        children: [
          {
            type: "heading",
            tag: "h1",
            children: [{ type: "text", text: "Authored headline" }],
          },
        ],
      },
    };

    const markup = renderToStaticMarkup(
      <>{renderPublicCmsPageContent(content, "page_h1")}</>,
    );

    expect(markup).toBe("<h2>Authored headline</h2>");
  });
});

test("preserves published list structure, check states, tabs and separators", () => {
  const item = (label: string, checked?: boolean) => ({
    type: "listitem",
    checked,
    children: [{ type: "text", text: label }],
  });

  const children = [
    {
      type: "list",
      listType: "number",
      tag: "ol",
      start: 4,
      children: [item("Fourth")],
    },
    { type: "list", listType: "bullet", tag: "ul", children: [item("Bullet")] },
    {
      type: "list",
      listType: "check",
      tag: "ul",
      children: [item("Done", true), item("Pending", false)],
    },
    { type: "horizontalrule" },
    { type: "tab" },
  ];

  const { body } = serializePageForPublish(
    {
      slug: "notes",
      title: "Notes",
      legacyContentFallback: true,
      content: { root: { type: "root", children } },
    },
    { sitePagePaths: new Map(), mediaAltById: new Map() },
  );

  const html = renderToStaticMarkup(
    <>{renderPublicCmsPageContent(body.content, "notes")}</>,
  );

  expect(html).toContain('<ol start="4"><li>Fourth</li></ol>');
  expect(html).toContain("<ul><li>Bullet</li></ul>");
  expect(html.match(/type="checkbox"/g)).toHaveLength(2);
  expect(html.match(/checked=""/g)).toHaveLength(1);
  expect(html).toContain("<hr/>");
  expect(html).toContain("\t");
});
