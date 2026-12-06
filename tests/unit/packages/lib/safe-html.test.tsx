import { JSDOM } from "jsdom";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SafeHtml } from "../../../../packages/lib/components/safe-html";
import { sanitizeRichTextHtml } from "../../../../packages/lib/html/sanitize";

describe("safe rich HTML boundary", () => {
  it("removes scripts, executable links, event handlers and SVG", () => {
    const result = sanitizeRichTextHtml(
      '<p>Hello<script>alert(1)</script><a href="javascript:alert(1)" onclick="alert(1)">safe</a></p><svg onload="alert(1)"></svg>',
    );
    expect(result).toBe("<p>Hello<a>safe</a></p>");
  });

  it("preserves ordinary formatted content and HTTPS links", () => {
    const html =
      '<p><strong>Giving</strong> &amp; care <a href="https://example.com">details</a></p>';
    expect(sanitizeRichTextHtml(html)).toBe(html);
  });

  it.each([undefined, null, ""])(
    "renders absent content as empty HTML (%s)",
    (value) => {
      expect(sanitizeRichTextHtml(value)).toBe("");
      expect(renderToStaticMarkup(<SafeHtml html={value} />)).toBe(
        "<div></div>",
      );
    },
  );

  it("renders sanitized malformed HTML with the same safe content", () => {
    const markup = renderToStaticMarkup(
      <SafeHtml html='<p><strong>Safe<img src="javascript:alert(1)" onerror="alert(1)">' />,
    );
    const dom = new JSDOM(markup);
    try {
      expect(dom.window.document.body.textContent).toBe("Safe");
      const image = dom.window.document.querySelector("img");
      expect(image).not.toBeNull();
      expect(image?.hasAttribute("src")).toBe(false);
      expect(image?.hasAttribute("onerror")).toBe(false);
      expect(dom.window.document.querySelector("strong")?.textContent).toBe(
        "Safe",
      );
    } finally {
      dom.window.close();
    }
  });
  it("strips inline styles, forms, controls, embeds and unsafe URLs while keeping safe formatting", () => {
    const markup = renderToStaticMarkup(
      <SafeHtml html='<p StYlE="color: red"><strong>Giving</strong> &amp; <em>care</em> <a href="https://example.test/details" target="_blank" rel="noopener noreferrer">details</a><a href="jav&#x61;script:alert(1)" onclick="alert(1)">unsafe link</a><a href="data:text/html,<script>alert(1)</script>">data link</a><a href="//evil.test/phish">proto-rel</a></p><ul><li>One</li></ul><blockquote>Quote</blockquote><form action="https://evil.test"><input name="pw" type="password"><textarea>secret</textarea><select><option>a</option></select><button type="submit">Sign in</button></form><iframe srcdoc="bad"></iframe><object data="https://evil.test"></object><embed src="https://evil.test"><math><mi>x</mi></math>' />,
    );
    const dom = new JSDOM(markup);
    try {
      const document = dom.window.document;
      expect(document.querySelector("[style]")).toBeNull();
      expect(document.querySelector("strong")?.textContent).toBe("Giving");
      expect(document.querySelector("em")?.textContent).toBe("care");
      expect(document.querySelector("ul li")?.textContent).toBe("One");
      expect(document.querySelector("blockquote")?.textContent).toBe("Quote");
      expect(document.querySelectorAll("a")[0]?.href).toBe(
        "https://example.test/details",
      );
      expect(document.querySelectorAll("a")[1]?.hasAttribute("href")).toBe(
        false,
      );
      expect(document.querySelectorAll("a")[2]?.hasAttribute("href")).toBe(
        false,
      );
      expect(document.querySelectorAll("a")[3]?.hasAttribute("href")).toBe(
        false,
      );
      expect(
        document.querySelector(
          "script, iframe, object, embed, math, form, input, button, textarea, select, [onclick], [style]",
        ),
      ).toBeNull();
    } finally {
      dom.window.close();
    }
  });

  it("strips data: image URIs, author target/rel opener attributes, and arbitrary CSS class attributes", () => {
    const markup = renderToStaticMarkup(
      <SafeHtml
        html={
          '<p class="fixed inset-0 z-50"><a href="https://example.test/x" target="staff" rel="opener" class="fixed inset-0 z-50">Click</a><a href="https://example.test/y" target="_blank">Blank</a><img src="data:image/svg+xml,<svg onload=alert(1)>" alt="svg"><img src="data:image/png;base64,iVBORw0KGgo=" alt="png"></p>'
        }
      />,
    );
    const dom = new JSDOM(markup);
    try {
      const document = dom.window.document;
      const images = [...document.querySelectorAll("img")];
      expect(images).toHaveLength(2);
      for (const img of images) {
        expect(img.hasAttribute("src")).toBe(false);
      }
      const links = [...document.querySelectorAll("a")];
      expect(links).toHaveLength(2);
      for (const link of links) {
        expect(link.hasAttribute("target")).toBe(false);
        expect(link.hasAttribute("rel")).toBe(false);
        expect(link.hasAttribute("class")).toBe(false);
      }
      expect(document.querySelector("[class]")).toBeNull();
    } finally {
      dom.window.close();
    }
  });
});
