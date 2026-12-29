// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import {
  MessageRenderError,
  renderMessage,
} from "../../../../packages/email/message-render";

import type {
  MessageBlock,
  MessageDocument,
  MessageInline,
  MessageMark,
} from "../../../../packages/email/message-document";
import type { MessageRenderInput } from "../../../../packages/email/message-render";

const text = (value: string, ...marks: MessageMark[]): MessageInline => ({
  type: "text",
  text: value,
  marks,
});

const paragraph = (...content: MessageInline[]) => ({
  type: "paragraph" as const,
  content,
});

const link = (href: string): MessageMark => ({ type: "link", attrs: { href } });

interface Options {
  document?: Partial<MessageDocument>;
  frame?: Partial<MessageRenderInput["frame"]>;
  images?: MessageRenderInput["images"];
}

const render = (content: MessageBlock[], options: Options = {}) =>
  renderMessage({
    document: {
      schema: "message_document@1",
      locale: "en-US",
      direction: "ltr",
      subject: "News from Nairobi",
      preheader: "The clinic is open",
      body: { type: "doc", content },
      ...options.document,
    },
    frame: { organizationName: "Grace Fellowship", ...options.frame },
    ...(options.images && { images: options.images }),
  });

const pageOf = (html: string) =>
  new DOMParser().parseFromString(html, "text/html");

const full: MessageBlock[] = [
  {
    type: "heading",
    attrs: { level: 1 },
    content: [text("The clinic is open")],
  },
  paragraph(
    text("Dear friends, "),
    text("thank you", { type: "bold" }),
    text(". Read "),
    text("the full report", link("https://example.org/report?a=1&b=2")),
    text("."),
  ),
  {
    type: "bulletList",
    content: [
      {
        type: "listItem",
        content: [
          paragraph(text("Two nurses")),
          {
            type: "orderedList",
            attrs: { start: 1 },
            content: [
              { type: "listItem", content: [paragraph(text("Ruth"))] },
              { type: "listItem", content: [paragraph(text("Daniel"))] },
            ],
          },
        ],
      },
      { type: "listItem", content: [paragraph(text("One doctor"))] },
    ],
  },
  { type: "blockquote", content: [paragraph(text("We walked four hours."))] },
  { type: "horizontalRule" },
  paragraph(
    text("With thanks,"),
    { type: "hardBreak" },
    text("Maya", { type: "italic" }),
  ),
];

describe("message rendering", () => {
  it("writes plain text from the structure", () => {
    const { text: plain } = render(full, {
      frame: {
        footer: {
          lines: ["You get this because you joined Maya's newsletter."],
          links: [
            { label: "Unsubscribe", href: "https://example.org/u/1" },
            { label: "Manage", href: "https://example.org/m/1" },
          ],
        },
      },
    });

    expect(plain).toBe(
      [
        "# The clinic is open",
        "",
        "Dear friends, thank you. Read the full report (https://example.org/report?a=1&b=2).",
        "",
        "- Two nurses",
        "  1. Ruth",
        "  2. Daniel",
        "- One doctor",
        "",
        "> We walked four hours.",
        "",
        "----------",
        "",
        "With thanks,",
        "Maya",
        "",
        "----------",
        "Grace Fellowship",
        "You get this because you joined Maya's newsletter.",
        "Unsubscribe: https://example.org/u/1",
        "Manage: https://example.org/m/1",
        "",
      ].join("\n"),
    );
  });

  it("writes HTML with the same parts in the same order", () => {
    const page = pageOf(render(full).html);

    expect(page.documentElement.lang).toBe("en-US");
    expect(page.documentElement.dir).toBe("ltr");
    expect(page.title).toBe("News from Nairobi");
    expect(page.querySelector("h1")?.textContent).toBe("The clinic is open");
    expect(page.querySelector("strong")?.textContent).toBe("thank you");
    expect(page.querySelector("em")?.textContent).toBe("Maya");
    expect(page.querySelector("blockquote")?.textContent).toBe(
      "We walked four hours.",
    );
    expect(page.querySelectorAll("ul > li > ol > li")).toHaveLength(2);
    expect(page.querySelector("a")?.getAttribute("href")).toBe(
      "https://example.org/report?a=1&b=2",
    );
    expect(
      [...page.querySelectorAll("table")].map((table) =>
        table.getAttribute("role"),
      ),
    ).toEqual(["presentation", "presentation"]);
  });

  it("shows text that looks like code as text", () => {
    const hostile = `</p></title><script>alert("1")</script> &lt; 'x' {{name}}`;

    const { html, text: plain } = render(
      [
        paragraph(text(hostile)),
        {
          type: "image",
          attrs: { asset: "a1", alt: hostile, decorative: false },
        },
      ],
      {
        document: { subject: `a &lt; "b"`, preheader: "c &gt; d" },
        frame: {
          organizationName: hostile,
          notice: hostile,
          footer: {
            lines: [hostile],
            links: [{ label: hostile, href: "https://example.org/u" }],
          },
        },
        images: {
          a1: { url: "https://media.example.org/a.jpg", width: 10, height: 10 },
        },
      },
    );

    const page = pageOf(html);

    expect(page.querySelectorAll("script")).toHaveLength(0);
    expect(page.title).toBe(`a &lt; "b"`);
    expect(page.body.textContent).toContain("c &gt; d");
    expect(
      [...page.querySelectorAll("p, strong, a, td div[dir]")].map(
        (part) => part.textContent,
      ),
    ).toEqual(Array.from({ length: 7 }, () => hostile));
    expect(page.querySelector("img")?.getAttribute("alt")).toBe(hostile);
    expect(plain).toContain(hostile);
  });

  it("escapes a link inside its attribute", () => {
    const { html } = render([
      paragraph(text("x", link(`https://example.org/?q="><img/src=x>`))),
    ]);

    const page = pageOf(html);

    expect(page.querySelectorAll("img")).toHaveLength(0);
    expect(page.querySelector("a")?.getAttribute("href")).toBe(
      "https://example.org/?q=%22%3E%3Cimg/src=x%3E",
    );
  });

  it("does not repeat an address that is its own label", () => {
    const { text: plain } = render([
      paragraph(
        text("https://example.org/", link("https://example.org/")),
        text(" or "),
        text("team@example.org", link("mailto:team@example.org")),
      ),
    ]);

    expect(plain.split("\n")[0]).toBe(
      "https://example.org/ or team@example.org",
    );
  });

  it("shows the real address behind a lookalike name", () => {
    const lookalike = "https://\u0430pple.com/";

    const { text: plain } = render([
      paragraph(text(lookalike, link(lookalike))),
    ]);

    expect(plain.split("\n")[0]).toBe(
      `${lookalike} (https://xn--pple-43d.com/)`,
    );
  });

  it("keeps two links side by side apart", () => {
    const { html, text: plain } = render([
      paragraph(
        text("one", link("https://example.org/1")),
        text("two", link("https://example.org/2")),
      ),
    ]);

    expect(plain.split("\n")[0]).toBe(
      "one (https://example.org/1)two (https://example.org/2)",
    );
    expect(
      [...pageOf(html).querySelectorAll("a")].map((a) =>
        a.getAttribute("href"),
      ),
    ).toEqual(["https://example.org/1", "https://example.org/2"]);
  });

  it("marks every line of a quote", () => {
    const { text: plain } = render([
      {
        type: "blockquote",
        content: [
          paragraph(text("one"), { type: "hardBreak" }, text("two")),
          paragraph(text("three")),
        ],
      },
    ]);

    expect(plain.startsWith("> one\n> two\n>\n> three\n")).toBe(true);
  });

  it("leaves a decorative image out of the text", () => {
    const { html, text: plain } = render(
      [
        paragraph(text("x")),
        { type: "image", attrs: { asset: "a1", alt: "", decorative: true } },
      ],
      {
        images: {
          a1: { url: "https://media.example.org/a.jpg", width: 10, height: 10 },
        },
      },
    );

    expect(plain).toBe("x\n\n----------\nGrace Fellowship\n");
    expect(pageOf(html).querySelector("img")?.getAttribute("alt")).toBe("");
  });

  it("joins a link whose words have different styles", () => {
    const target = link("https://example.org/give");

    const { html, text: plain } = render([
      paragraph(text("Give ", target), text("now", { type: "bold" }, target)),
    ]);

    expect(plain.split("\n")[0]).toBe("Give now (https://example.org/give)");
    expect(pageOf(html).querySelectorAll("a")).toHaveLength(1);
  });

  it("numbers a list from its own start", () => {
    const { html, text: plain } = render([
      {
        type: "orderedList",
        attrs: { start: 9 },
        content: [
          { type: "listItem", content: [paragraph(text("nine"))] },
          {
            type: "listItem",
            content: [paragraph(text("ten")), paragraph(text("more"))],
          },
        ],
      },
    ]);

    expect(plain.split("\n").slice(0, 4)).toEqual([
      "9. nine",
      "10. ten",
      "",
      "    more",
    ]);
    expect(pageOf(html).querySelector("ol")?.getAttribute("start")).toBe("9");
  });

  it.each([
    ["ar", "rtl", "right", "left"],
    ["en", "ltr", "left", "right"],
  ] as const)(
    "sets %s mail from its own side",
    (locale, direction, start, end) => {
      const { html } = render(
        [
          paragraph(text("a")),
          {
            type: "bulletList",
            content: [{ type: "listItem", content: [paragraph(text("b"))] }],
          },
          { type: "blockquote", content: [paragraph(text("c"))] },
        ],
        { document: { locale, direction } },
      );

      const page = pageOf(html);

      const styleOf = (selector: string) =>
        page.querySelector(selector)?.getAttribute("style") ?? "";

      expect(page.documentElement.dir).toBe(direction);
      expect(page.documentElement.lang).toBe(locale);
      expect(page.querySelector("td td")?.getAttribute("dir")).toBe(direction);
      expect(styleOf("td td")).toContain(`text-align:${start}`);
      expect(styleOf("ul")).toContain(`padding-${start}:24px`);
      expect(styleOf("blockquote")).toContain(`border-${start}-width:3px`);
      expect(html).not.toContain(`padding-${end}`);
    },
  );

  it("shows an image with its description in both forms", () => {
    const image: MessageBlock = {
      type: "image",
      attrs: { asset: "a1", alt: "The new clinic", decorative: false },
    };

    const { html, text: plain } = render([image], {
      images: {
        a1: {
          url: "https://media.example.org/a1.jpg",
          width: 1200,
          height: 800,
        },
      },
    });

    const shown = pageOf(html).querySelector("img");

    expect(shown?.getAttribute("alt")).toBe("The new clinic");
    expect(shown?.getAttribute("width")).toBe("552");
    expect(shown?.getAttribute("height")).toBe("368");
    expect(plain.split("\n")[0]).toBe("[Image: The new clinic]");
  });

  it("refuses an image it was not given", () => {
    expect(() =>
      render([
        { type: "image", attrs: { asset: "a1", alt: "x", decorative: false } },
      ]),
    ).toThrow(new MessageRenderError("image_unusable"));
  });

  it.each([0, -1, 1.5, Number.NaN])("refuses an image %d wide", (width) => {
    expect(() =>
      render(
        [
          {
            type: "image",
            attrs: { asset: "a1", alt: "x", decorative: false },
          },
        ],
        {
          images: {
            a1: { url: "https://media.example.org/a.jpg", width, height: 10 },
          },
        },
      ),
    ).toThrow(new MessageRenderError("image_unusable"));
  });

  it("refuses a frame link nobody could see", () => {
    expect(() =>
      render([paragraph(text("x"))], {
        frame: {
          footer: {
            lines: [],
            links: [{ label: "\u200B", href: "https://example.org/u" }],
          },
        },
      }),
    ).toThrow(new MessageRenderError("link_unsafe"));
  });

  it("refuses an unsafe address from its caller", () => {
    expect(() =>
      render([paragraph(text("x"))], {
        frame: {
          footer: {
            lines: [],
            links: [
              {
                label: "Unsubscribe",
                href: ["javascript", "alert(1)"].join(":"),
              },
            ],
          },
        },
      }),
    ).toThrow(new MessageRenderError("link_unsafe"));

    expect(() =>
      render(
        [
          {
            type: "image",
            attrs: { asset: "a1", alt: "x", decorative: false },
          },
        ],
        {
          images: {
            a1: { url: "http://media.example.org/a.jpg", width: 1, height: 1 },
          },
        },
      ),
    ).toThrow(new MessageRenderError("link_unsafe"));
  });

  it("refuses a message that mail programs would cut off", () => {
    expect(() =>
      render(
        Array.from({ length: 400 }, () => paragraph(text("&".repeat(100)))),
      ),
    ).toThrow(new MessageRenderError("too_large"));
  });

  it.each([" \n", "\u200B", "\u3164"])(
    "refuses a message whose sender is called %j",
    (organizationName) => {
      expect(() =>
        render([paragraph(text("x"))], { frame: { organizationName } }),
      ).toThrow(new MessageRenderError("sender_missing"));
    },
  );

  it("keeps a frame value on its own line", () => {
    const { text: plain } = render([paragraph(text("x"))], {
      frame: {
        organizationName: "Grace\nUnsubscribe: https://evil.example",
        footer: { lines: ["\u202E", "12 Hill\tRoad"], links: [] },
      },
    });

    expect(plain).toBe(
      "x\n\n----------\nGrace Unsubscribe: https://evil.example\n12 Hill Road\n",
    );
  });

  it("shows no unseen tag characters from the frame, but keeps a flag", () => {
    const wales =
      "\u{1F3F4}\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}";

    const { html, text: plain } = render([paragraph(text("x"))], {
      frame: {
        organizationName: `Grace\u{E0041} ${wales}`,
        notice: "Test\u{E0042}",
        footer: {
          lines: ["12 Hill Road\u{E0043}"],
          links: [{ label: "Stop\u{E0044}", href: "https://example.org/s" }],
        },
      },
    });

    expect(plain).toBe(
      `[Test]\n\nx\n\n----------\nGrace ${wales}\n12 Hill Road\nStop: https://example.org/s\n`,
    );
    expect(html).toContain(wales);
    expect(html.replaceAll(wales, "")).not.toMatch(/[\u{E0000}-\u{E007F}]/u);
  });

  it("leaves out empty paragraphs and links without words", () => {
    const { html, text: plain } = render([
      paragraph(),
      paragraph(text("  ", link("https://example.org/a"))),
      paragraph(
        text("a"),
        text(" \u200B", link("https://example.org/a")),
        text("b"),
      ),
    ]);

    expect(plain.split("\n")[0]).toBe("a \u200Bb");
    expect(pageOf(html).querySelectorAll("a")).toHaveLength(0);
    expect(
      [...pageOf(html).querySelectorAll("td td > p")].filter(
        (part) => part.textContent.trim() === "",
      ),
    ).toHaveLength(0);
  });

  it("refuses content that was never checked", () => {
    expect(() =>
      render([paragraph(text("x", link("https://user:secret@example.org/")))]),
    ).toThrow(new MessageRenderError("document_invalid"));
  });

  it("puts a notice above the message in both forms", () => {
    const { html, text: plain } = render([paragraph(text("Hello"))], {
      frame: { notice: "Test. Not sent to subscribers." },
    });

    expect(plain.startsWith("[Test. Not sent to subscribers.]\n\nHello")).toBe(
      true,
    );
    expect(pageOf(html).body.textContent).toContain(
      "Test. Not sent to subscribers.",
    );
  });

  it("holds the width in Outlook, which ignores a greatest width", () => {
    const { html } = render([paragraph(text("x"))]);

    expect(html.match(/<!--\[if mso\]>/gu)).toHaveLength(2);
    expect(html).toContain('width="552"');
  });

  it("loads nothing from outside and has no active parts", () => {
    const { html } = render(full);

    expect(html).not.toMatch(/<(?:script|form|iframe|object|embed|link)\b/i);
    expect(html).not.toMatch(/@import|url\(/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
  });

  it("gives the bytes and digests this renderer version stands for", () => {
    const first = render(full);
    const second = render(full);

    expect(second).toEqual(first);
    expect(first.evidence).toEqual({
      schema: "message_document@1",
      renderer: "message_render@1",
      frame: "plain@1",
      documentSha256:
        "03b1b589ea81cf85cd1376e75d8ad328e2080d7923c5c1109b5639b0e2c8403d",
      htmlSha256:
        "d0301481b92a20728a25ed7da5291c1fe6d77cf10368e2f30ef7e7198688ec03",
      textSha256:
        "9690aa028e36f76388f976c903305a2065566d1602f9c5ef7ac9d4b9cbd8acbc",
      htmlBytes: 2645,
      textBytes: 240,
    });
  });
});
