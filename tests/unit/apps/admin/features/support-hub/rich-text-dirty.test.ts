import { describe, expect, it } from "vitest";

import { isRichTextPayloadDirty } from "../../../../../../apps/admin/features/support-hub/lib/rich-text-dirty";

describe("isRichTextPayloadDirty", () => {
  it("ignores empty paragraphs and whitespace-only text", () => {
    expect(
      isRichTextPayloadDirty(
        JSON.stringify({
          type: "doc",
          content: [
            { type: "paragraph" },
            { type: "paragraph", content: [{ type: "text", text: "   " }] },
          ],
        }),
      ),
    ).toBe(false);
  });

  it("detects meaningful text and non-text leaf nodes", () => {
    expect(
      isRichTextPayloadDirty(
        JSON.stringify({
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Hi" }] },
          ],
        }),
      ),
    ).toBe(true);
    expect(
      isRichTextPayloadDirty(
        JSON.stringify({
          type: "doc",
          content: [{ type: "image", attrs: { src: "blob://receipt" } }],
        }),
      ),
    ).toBe(true);
  });

  it("counts a mention only when it names someone", () => {
    const withMention = (attrs: {
      label?: string | number;
      id?: string | null;
    }) =>
      JSON.stringify({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "mention", attrs }] }],
      });

    expect(isRichTextPayloadDirty(withMention({ label: " ", id: "" }))).toBe(
      false,
    );
    expect(isRichTextPayloadDirty(withMention({ label: 4, id: null }))).toBe(
      false,
    );
    expect(isRichTextPayloadDirty(withMention({ id: "agent-1" }))).toBe(true);
    expect(isRichTextPayloadDirty(withMention({ label: "Ana" }))).toBe(true);
  });

  it("skips nodes that are not editor nodes and keeps plain text dirty", () => {
    expect(
      isRichTextPayloadDirty(
        JSON.stringify({
          type: "doc",
          content: [null, 7, { type: "paragraph", text: 42 }, ["Hi"]],
        }),
      ),
    ).toBe(false);
    expect(isRichTextPayloadDirty("null")).toBe(false);
    expect(isRichTextPayloadDirty("")).toBe(false);
    expect(isRichTextPayloadDirty("Plain draft")).toBe(true);
    expect(isRichTextPayloadDirty("   ")).toBe(false);
  });
});
