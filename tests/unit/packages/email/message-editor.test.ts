import { describe, expect, it } from "vitest";

import { messageDocumentSchema } from "../../../../packages/email/message-document";
import { messageBodyFromEditor } from "../../../../packages/email/message-editor";

import type { EmailJsonValue } from "../../../../packages/email/types";

const check = (body: EmailJsonValue) =>
  messageDocumentSchema.safeParse({
    schema: "message_document@1",
    locale: "en",
    direction: "ltr",
    subject: "Re: The clinic",
    preheader: "",
    body: messageBodyFromEditor(body),
  });

const words = (text: string, marks: EmailJsonValue[] = []) => ({
  type: "text",
  text,
  marks,
});

const doc = (...content: EmailJsonValue[]) => ({ type: "doc", content });

describe("the text of the shared editor as a message", () => {
  it("keeps what an email can carry and drops what only the editor needs", () => {
    const checked = check(
      doc(
        {
          type: "heading",
          attrs: { level: 2, textAlign: null },
          content: [words("The clinic")],
        },
        {
          type: "paragraph",
          attrs: { textAlign: null },
          content: [
            words("Open "),
            words("today", [{ type: "bold" }]),
            { type: "hardBreak" },
            words("See more", [
              {
                type: "link",
                attrs: {
                  href: "https://example.org/clinic",
                  target: "_blank",
                  rel: "noopener noreferrer",
                  class: "underline",
                },
              },
            ]),
          ],
        },
        {
          type: "orderedList",
          attrs: { start: 3, type: null },
          content: [
            {
              type: "listItem",
              content: [{ type: "paragraph", content: [words("Third")] }],
            },
          ],
        },
        { type: "paragraph" },
      ),
    );

    expect(checked.data?.body.content).toEqual([
      {
        type: "heading",
        attrs: { level: 2 },
        content: [words("The clinic")],
      },
      {
        type: "paragraph",
        content: [
          words("Open "),
          words("today", [{ type: "bold" }]),
          { type: "hardBreak" },
          words("See more", [
            { type: "link", attrs: { href: "https://example.org/clinic" } },
          ]),
        ],
      },
      {
        type: "orderedList",
        attrs: { start: 3 },
        content: [
          {
            type: "listItem",
            content: [{ type: "paragraph", content: [words("Third")] }],
          },
        ],
      },
    ]);
  });

  it("turns a tab and other unseen characters into a space", () => {
    const checked = check(
      doc({ type: "paragraph", content: [words("One\ttwo\u202Ethree")] }),
    );

    expect(checked.data?.body.content).toEqual([
      { type: "paragraph", content: [words("One two three")] },
    ]);
  });

  it.each([
    ["underline", words("Look", [{ type: "underline" }])],
    ["code", words("Look", [{ type: "code" }])],
    ["a mention", { type: "mention", attrs: { id: "agent-1", label: "Ana" } }],
  ])("leaves %s for the message to refuse", (_, part) => {
    const checked = check(doc({ type: "paragraph", content: [part] }));

    expect(checked.success).toBe(false);
  });

  it.each([
    ["nothing", null],
    ["plain text", "Hello"],
    ["a list", [1, 2]],
    ["parts that are no list", { type: "doc", content: "Hello" }],
  ])("refuses %s in place of a document", (_, body) => {
    expect(check(body).success).toBe(false);
  });

  it("refuses endless nesting without following it", () => {
    let nested: EmailJsonValue = { type: "paragraph" };

    for (let depth = 0; depth < 50_000; depth += 1) {
      nested = { type: "blockquote", content: [nested] };
    }

    expect(check(doc(nested)).success).toBe(false);
  });
});
