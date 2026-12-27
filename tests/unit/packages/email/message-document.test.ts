import { describe, expect, it } from "vitest";

import {
  canonicalMessageDocument,
  messageDocumentSchema,
  messageProblems,
  messageReadinessProblems,
  normalizeMessageLink,
} from "../../../../packages/email/message-document";

import type { MessageDocument } from "../../../../packages/email/message-document";

const paragraph = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

type Input = Parameters<typeof messageDocumentSchema.safeParse>[0];

const documentWith = <Content>(
  content: readonly Content[],
  extra?: Partial<Record<keyof MessageDocument | "html", string>>,
) => ({
  schema: "message_document@1",
  locale: "en-US",
  direction: "ltr",
  subject: "News from Nairobi",
  preheader: "The clinic is open",
  body: { type: "doc", content },
  ...extra,
});

const codesOf = (input: Input) => {
  const result = messageDocumentSchema.safeParse(input);

  return result.success
    ? []
    : messageProblems(result.error).map(({ code, path }) => `${code} ${path}`);
};

const parsed = (input: Input) => messageDocumentSchema.parse(input);

const listOf = <First, Second>(first?: First, second?: Second) => ({
  type: "bulletList",
  content: [
    {
      type: "listItem",
      content: [first, second].filter((part) => part !== undefined),
    },
  ],
});

const unseen = (value: string) =>
  Array.from(value, (letter) =>
    String.fromCodePoint(0xe_00_00 + (letter.codePointAt(0) ?? 0)),
  ).join("");

const flag = (region: string) => `\u{1F3F4}${unseen(region)}\u{E007F}`;

describe("message document", () => {
  it("accepts every node and mark and keeps their meaning", () => {
    const input = documentWith([
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Hello" }],
      },
      {
        type: "paragraph",
        content: [
          { type: "text", text: "Read " },
          {
            type: "text",
            text: "the report",
            marks: [
              { type: "link", attrs: { href: "https://example.org/report" } },
              { type: "bold" },
            ],
          },
          { type: "hardBreak" },
          { type: "text", text: "today", marks: [{ type: "italic" }] },
        ],
      },
      {
        type: "orderedList",
        attrs: { start: 3 },
        content: [{ type: "listItem", content: [paragraph("Third")] }],
      },
      listOf(
        paragraph("one"),
        listOf(paragraph("two"), listOf(paragraph("three"))),
      ),
      { type: "blockquote", content: [paragraph("Well done")] },
      { type: "horizontalRule" },
      {
        type: "image",
        attrs: { asset: "asset-1", alt: "The new clinic", decorative: false },
      },
    ]);

    const document = parsed(input);

    expect(document.body.content.map(({ type }) => type)).toEqual([
      "heading",
      "paragraph",
      "orderedList",
      "bulletList",
      "blockquote",
      "horizontalRule",
      "image",
    ]);
    expect(parsed(JSON.parse(canonicalMessageDocument(document)))).toEqual(
      document,
    );
  });

  it("gives the same bytes for the same meaning and other bytes for another", () => {
    const joined = documentWith([
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "Thank you",
            marks: [{ type: "bold" }, { type: "italic" }],
          },
        ],
      },
    ]);

    const split = documentWith([
      {
        content: [
          {
            marks: [{ type: "italic" }, { type: "bold" }],
            text: "Thank ",
            type: "text",
          },
          {
            type: "text",
            text: "you",
            marks: [{ type: "bold" }, { type: "italic" }],
          },
        ],
        type: "paragraph",
      },
    ]);

    const bytes = canonicalMessageDocument(parsed(joined));

    expect(canonicalMessageDocument(parsed(split))).toBe(bytes);
    expect(
      canonicalMessageDocument(parsed(documentWith([paragraph("Thank you")]))),
    ).not.toBe(bytes);
  });

  it("treats composed and decomposed letters as the same text", () => {
    const composed = parsed(documentWith([paragraph("caf\u00E9")]));
    const decomposed = parsed(documentWith([paragraph("cafe\u0301")]));

    expect(canonicalMessageDocument(decomposed)).toBe(
      canonicalMessageDocument(composed),
    );
  });

  it.each([
    [
      "a table",
      { type: "table", content: [] },
      "unsupported body.content.0.type",
    ],
    [
      "raw HTML",
      { type: "html", html: "<b>x</b>" },
      "unsupported body.content.0.type",
    ],
    [
      "an unknown attribute",
      { type: "paragraph", attrs: { style: "display:none" }, content: [] },
      "unsupported body.content.0",
    ],
    [
      "a heading of level 4",
      { type: "heading", attrs: { level: 4 }, content: [] },
      "unsupported body.content.0.attrs.level",
    ],
    [
      "an unknown mark",
      {
        type: "paragraph",
        content: [{ type: "text", text: "x", marks: [{ type: "strike" }] }],
      },
      "unsupported body.content.0.content.0.marks.0.type",
    ],
    [
      "an image by address",
      { type: "image", attrs: { src: "https://t.example/p.gif", alt: "x" } },
      "unsupported body.content.0.attrs",
    ],
  ])("refuses %s and names the place", (_name, node, expected) => {
    expect(codesOf(documentWith([node]))).toContain(expected);
  });

  it.each([
    ["javascript", "alert(1)"].join(":"),
    ["JaVaScRiPt", "alert(1)"].join(":"),
    "java\nscript:alert(1)",
    "data:text/html,<b>x</b>",
    "file:///etc/passwd",
    "//example.org/x",
    "/relative",
    "https://user:secret@example.org/",
    "https://exa mple.org/",
    "mailto:a@example.org?bcc=b@example.org",
    "",
  ])("refuses the link %j", (href) => {
    expect(normalizeMessageLink(href)).toBeNull();
    expect(
      codesOf(
        documentWith([
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "x",
                marks: [{ type: "link", attrs: { href } }],
              },
            ],
          },
        ]),
      ),
    ).toEqual(["link body.content.0.content.0.marks.0.attrs.href"]);
  });

  it("accepts web links and a plain mail address", () => {
    expect(normalizeMessageLink("https://example.org/a?b=1#c")).toBe(
      "https://example.org/a?b=1#c",
    );
    expect(normalizeMessageLink("http://example.org")).toBe(
      "http://example.org/",
    );
    expect(normalizeMessageLink("mailto:team@example.org")).toBe(
      "mailto:team@example.org",
    );
  });

  it.each([
    ["a line break", "Hello\r\nBcc: x@example.org"],
    ["a control character", "Hello\u0007"],
    ["a hidden direction change", "Invoice \u202Efdp.exe"],
  ])("refuses %s in the subject and in the preview line", (_name, value) => {
    expect(codesOf(documentWith([], { subject: value }))).toEqual([
      "hidden_characters subject",
    ]);
    expect(codesOf(documentWith([], { preheader: value }))).toEqual([
      "hidden_characters preheader",
    ]);
  });

  it.each(["a\u2028b", "a\u2029b", "a\u2066b", "a\u2069b", "a\uD800b"])(
    "refuses the unseen character in %j",
    (value) => {
      expect(codesOf(documentWith([paragraph(value)]))).toEqual([
        "hidden_characters body.content.0.content.0.text",
      ]);
    },
  );

  it("refuses a message spelled in unseen tag characters, but not a flag", () => {
    const scotland = flag("gbsct");

    expect(codesOf(documentWith([paragraph(`Hi${unseen("wire")}`)]))).toEqual([
      "hidden_characters body.content.0.content.0.text",
    ]);
    expect(
      codesOf(documentWith([paragraph(`${scotland}${unseen("wire")}`)])),
    ).toEqual(["hidden_characters body.content.0.content.0.text"]);
    expect(codesOf(documentWith([paragraph(scotland)]))).toEqual([]);
  });

  it.each([
    ["without its end", `\u{1F3F4}${unseen("wire")}`],
    ["of Scotland without its end", `\u{1F3F4}${unseen("gbsct")}`],
    ["that spells a word", flag("wire")],
  ])("refuses a flag %s", (_name, value) => {
    expect(codesOf(documentWith([paragraph(value)]))).toEqual([
      "hidden_characters body.content.0.content.0.text",
    ]);
    expect(codesOf(documentWith([], { subject: value }))).toEqual([
      "hidden_characters subject",
    ]);
  });

  it.each(["gbeng", "gbsct", "gbwls"])("keeps the flag %s", (region) => {
    expect(
      parsed(documentWith([], { subject: `Hi ${flag(region)}!` })).subject,
    ).toBe(`Hi ${flag(region)}!`);
  });

  it("keeps the marks that Hebrew and Arabic text needs", () => {
    expect(
      codesOf(documentWith([paragraph("\u05E9\u05DC\u05D5\u05DD!\u200F")])),
    ).toEqual([]);
  });

  it("refuses endless accents quickly, in one piece of text or in many", () => {
    const accents = "\u0301".repeat(20_000) + "\u0316".repeat(20_000);
    const started = performance.now();

    expect(codesOf(documentWith([], { subject: `a${accents}` }))).toEqual([
      "too_long subject",
    ]);
    expect(codesOf(documentWith([paragraph(`a${accents}`)]))).toEqual([
      "unsupported body.content.0.content",
    ]);
    expect(
      codesOf(
        documentWith([
          {
            type: "paragraph",
            content: Array.from({ length: 4 }, () => ({
              type: "text",
              text: "\u0301".repeat(10),
            })),
          },
        ]),
      ),
    ).toEqual(["unsupported body.content.0.content"]);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("counts the accents on one letter across bold and plain text", () => {
    const pieces = (between: readonly object[]) =>
      documentWith([
        {
          type: "paragraph",
          content: [
            { type: "text", text: `x${"\u0301".repeat(20)}` },
            ...between,
            {
              type: "text",
              text: "\u0301".repeat(20),
              marks: [{ type: "bold" }],
            },
          ],
        },
      ]);

    expect(codesOf(pieces([]))).toEqual(["unsupported body.content.0.content"]);
    expect(codesOf(pieces([{ type: "hardBreak" }]))).toEqual([]);
  });

  it("counts the accents in the subject, the preview line and a description", () => {
    const value = `x${"\u0301".repeat(31)}`;

    const image = {
      type: "image",
      attrs: { asset: "a", alt: value, decorative: false },
    };

    expect(
      codesOf(documentWith([image], { subject: value, preheader: value })),
    ).toEqual([
      "unsupported subject",
      "unsupported preheader",
      "unsupported body.content.0.attrs.alt",
    ]);
  });

  it("accepts its own result again when an accent is stored as two", () => {
    const doubled = (count: number) => `x${"\u0344".repeat(count)}`;

    const fits = parsed(
      documentWith([paragraph(doubled(15))], { subject: doubled(15) }),
    );

    expect(parsed(fits)).toEqual(fits);
    expect(
      codesOf(documentWith([paragraph(doubled(16))], { subject: doubled(16) })),
    ).toEqual(["unsupported subject", "unsupported body.content.0.content"]);
  });

  it("measures a link as it will be stored", () => {
    const grows = `https://example.org/${"\u1200".repeat(240)}`;

    expect(new URL(grows).href.length).toBeGreaterThan(2048);
    expect(normalizeMessageLink(grows)).toBeNull();
    expect(
      normalizeMessageLink(`https://example.org/${"a".repeat(2029)}`),
    ).toBeNull();
  });

  it("refuses markup in the subject and the preview line, but not a heart", () => {
    expect(codesOf(documentWith([], { subject: "<b>Hi</b>" }))).toEqual([
      "markup subject",
    ]);
    expect(codesOf(documentWith([], { preheader: "a</title>" }))).toEqual([
      "markup preheader",
    ]);
    expect(codesOf(documentWith([], { subject: "I <3 this" }))).toEqual([]);
  });

  it("joins accents in the subject too", () => {
    expect(parsed(documentWith([], { subject: "cafe\u0301" })).subject).toBe(
      "caf\u00E9",
    );
  });

  it("names at most fifty problems", () => {
    const wrong = Array.from({ length: 500 }, () => ({ type: "table" }));

    expect(codesOf(documentWith(wrong))).toHaveLength(50);
  });

  it("does not repeat the content in its own error", () => {
    const document = parsed(documentWith([paragraph("a")]));

    const spoiled = { ...document, "jane@example.org": "x" };

    expect(() => canonicalMessageDocument(spoiled)).toThrow(
      new Error("message_document_invalid"),
    );
  });

  it("refuses hidden characters in the text", () => {
    expect(codesOf(documentWith([paragraph("a\u0000b")]))).toEqual([
      "hidden_characters body.content.0.content.0.text",
    ]);
  });

  it("joins an accent to its letter across two pieces of text", () => {
    const split = documentWith([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "cafe" },
          { type: "text", text: "\u0301" },
        ],
      },
    ]);

    expect(canonicalMessageDocument(parsed(split))).toBe(
      canonicalMessageDocument(parsed(documentWith([paragraph("caf\u00E9")]))),
    );
  });

  it("gives the same bytes when a database returns the keys in another order", () => {
    const document = parsed(documentWith([paragraph("Hello")]));

    const reordered = Object.fromEntries(Object.entries(document).toReversed());

    expect(canonicalMessageDocument(parsed(reordered))).toBe(
      canonicalMessageDocument(document),
    );
  });

  it("refuses two addresses on one piece of text", () => {
    const address = (path: string) => ({
      type: "link",
      attrs: { href: `https://example.org/${path}` },
    });

    expect(
      codesOf(
        documentWith([
          {
            type: "paragraph",
            content: [
              { type: "text", text: "x", marks: [address("a"), address("b")] },
            ],
          },
        ]),
      ),
    ).toEqual(["unsupported body.content.0.content.0.marks"]);
  });

  it("counts letters, not code units, at the subject limit", () => {
    expect(codesOf(documentWith([], { subject: "👍".repeat(150) }))).toEqual(
      [],
    );
    expect(codesOf(documentWith([], { subject: "👍".repeat(151) }))).toEqual([
      "too_long subject",
    ]);
  });

  it("allows one image and refuses a second", () => {
    const image = {
      type: "image",
      attrs: { asset: "a", alt: "A child reading", decorative: false },
    };

    expect(codesOf(documentWith([image]))).toEqual([]);
    expect(codesOf(documentWith([image, image]))).toEqual([
      "too_many_images body.content.1",
    ]);
  });

  it("wants a description for an image, or the word that it is decoration", () => {
    const image = (alt: string, decorative: boolean) => [
      { type: "image", attrs: { asset: "a", alt, decorative } },
    ];

    expect(codesOf(documentWith(image(" ", false)))).toEqual([
      "image_description body.content.0.attrs.alt",
    ]);
    expect(codesOf(documentWith(image("\u3164", false)))).toEqual([
      "image_description body.content.0.attrs.alt",
    ]);
    expect(codesOf(documentWith(image("a".repeat(501), false)))).toEqual([
      "too_long body.content.0.attrs.alt",
    ]);
    expect(codesOf(documentWith(image("", true)))).toEqual([]);
    expect(codesOf(documentWith(image("A child", true)))).toEqual([
      "image_description body.content.0.attrs.alt",
    ]);
  });

  it("accepts a numbered list as the editor writes it", () => {
    const numbered = <Attrs>(attrs: Attrs) =>
      documentWith([{ ...listOf(paragraph("a")), type: "orderedList", attrs }]);

    expect(
      canonicalMessageDocument(parsed(numbered({ start: 3, type: null }))),
    ).toBe(canonicalMessageDocument(parsed(numbered({ start: 3 }))));
    expect(codesOf(numbered({ start: 0 }))).toEqual([]);
    expect(codesOf(numbered({ start: 10_000 }))).toEqual([
      "unsupported body.content.0.attrs.start",
    ]);
    expect(codesOf(numbered({ start: 1, type: "a" }))).toEqual([
      "unsupported body.content.0.attrs.type",
    ]);
  });

  it("allows a divider inside a quote", () => {
    expect(
      codesOf(
        documentWith([
          {
            type: "blockquote",
            content: [paragraph("a"), { type: "horizontalRule" }],
          },
        ]),
      ),
    ).toEqual([]);
  });

  it("forgets the empty paragraphs an editor leaves at the end", () => {
    const empty = { type: "paragraph" };

    expect(
      parsed(documentWith([empty, paragraph("a"), empty, empty])).body.content,
    ).toHaveLength(2);
  });

  it("wants words at the start of every list item", () => {
    expect(codesOf(documentWith([listOf(listOf(paragraph("a")))]))).toContain(
      "unsupported body.content.0.content.0.content.0.type",
    );
    expect(codesOf(documentWith([listOf()]))).toEqual([
      "unsupported body.content.0.content.0.content.0",
    ]);
  });

  it("allows three list levels and refuses four", () => {
    const three = listOf(
      paragraph("one"),
      listOf(paragraph("two"), listOf(paragraph("three"))),
    );

    expect(codesOf(documentWith([three]))).toEqual([]);
    expect(codesOf(documentWith([listOf(paragraph("zero"), three)]))).toEqual([
      "unsupported body.content.0.content.0.content.1.content.0.content.1.content.0.content.1.type",
    ]);
  });

  it("refuses input that is far too deep without failing on it", () => {
    const deep: unknown = JSON.parse(
      `${'{"type":"blockquote","content":['.repeat(50_000)}${"]}".repeat(50_000)}`,
    );

    expect(codesOf(documentWith([deep]))).toEqual([
      "unsupported body.content.0.content.0.type",
    ]);
  });

  it("counts the words, not the structure, at the text limit", () => {
    const words = Array.from({ length: 900 }, () => paragraph("a".repeat(50)));

    expect(codesOf(documentWith(words))).toEqual([]);
  });

  it("counts letters, not code units, at the text limit", () => {
    const words = (letters: number) =>
      paragraph("a".repeat(letters - 1000) + "👍".repeat(1000));

    expect(codesOf(documentWith([words(50_000)]))).toEqual([]);
    expect(codesOf(documentWith([words(50_001)]))).toEqual(["too_long body"]);
  });

  it("refuses more text or parts than one message may hold", () => {
    expect(codesOf(documentWith([paragraph("a".repeat(50_001))]))).toEqual([
      "too_long body",
    ]);
    expect(
      codesOf(documentWith(Array.from({ length: 2001 }, () => paragraph("a")))),
    ).toEqual(["too_long body"]);
  });

  it("refuses another version, language or direction", () => {
    expect(codesOf(documentWith([], { schema: "message_document@2" }))).toEqual(
      ["unsupported schema"],
    );
    expect(codesOf(documentWith([], { locale: "en_US\n" }))).toEqual([
      "unsupported locale",
    ]);
    expect(codesOf(documentWith([], { direction: "up" }))).toEqual([
      "unsupported direction",
    ]);
    expect(codesOf(documentWith([], { html: "<b>x</b>" }))).toEqual([
      "unsupported ",
    ]);
    expect(codesOf(null)).toEqual(["unsupported "]);
  });

  it("ignores keys that try to reach the object prototype", () => {
    const input: unknown = JSON.parse(
      `{"schema":"message_document@1","locale":"en","direction":"ltr","subject":"a","preheader":"","body":{"type":"doc","content":[]},"__proto__":{"html":"x"}}`,
    );

    expect(codesOf(input)).toEqual(["unsupported "]);
    expect(Object.hasOwn(Object.prototype, "html")).toBe(false);
  });

  it("says what is missing before a message may be sent", () => {
    const codes = (input: Input) =>
      messageReadinessProblems(parsed(input)).map(({ code }) => code);

    expect(codes(documentWith([], { subject: " " }))).toEqual([
      "subject_missing",
      "body_missing",
    ]);
    expect(codes(documentWith([paragraph("  ")]))).toEqual(["body_missing"]);
    expect(codes(documentWith([{ type: "horizontalRule" }]))).toEqual([
      "body_missing",
    ]);
    expect(
      codes(documentWith([paragraph("\u2800")], { subject: "\u3164" })),
    ).toEqual(["subject_missing", "body_missing"]);
    expect(codes(documentWith([paragraph("Hello")]))).toEqual([]);
    expect(codes(documentWith([listOf(paragraph("Hello"))]))).toEqual([]);
    expect(
      codes(
        documentWith([
          { ...paragraph("Hello"), type: "heading", attrs: { level: 2 } },
        ]),
      ),
    ).toEqual([]);
  });
});
