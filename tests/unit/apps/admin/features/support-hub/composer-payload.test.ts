import { describe, expect, it } from "vitest";

import {
  buildSignatureLine,
  serializeReplyPayload,
} from "../../../../../../apps/admin/features/support-hub/components/detail/composer/serialize-payload";
import { supportReplyPayloadSchema } from "../../../../../../apps/admin/features/support-hub/models/editor-payload";
import type { SupportAssignee } from "../../../../../../apps/admin/features/support-hub/types";

const AGENT: SupportAssignee = {
  id: "agent-emily-thompson",
  name: "Emily Thompson",
  email: "admin@givehope.org",
  avatarUrl: null,
  title: "Director of Operations",
};

function makeJsonDoc(text: string): string {
  return JSON.stringify({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });
}

describe("serializeReplyPayload", () => {
  it("turns a simple Tiptap paragraph into html + text + json", () => {
    const payload = serializeReplyPayload({
      rawJson: makeJsonDoc("Thanks for the gift!"),
      attachments: [],
      signatureAgent: null,
      appendSignature: false,
    });

    expect(payload.text).toBe("Thanks for the gift!");
    expect(payload.html).toContain("<p>Thanks for the gift!</p>");
    expect(payload.json).toMatchObject({ type: "doc" });

    const parsed = supportReplyPayloadSchema.parse(payload);
    expect(parsed.text).toBe("Thanks for the gift!");
  });

  it("appends the signature to text and html only, never to the JSON doc", () => {
    const payload = serializeReplyPayload({
      rawJson: makeJsonDoc("Receipt is on its way."),
      attachments: [],
      signatureAgent: AGENT,
      appendSignature: true,
    });

    expect(payload.text).toContain("Emily Thompson");
    expect(payload.text).toContain("admin@givehope.org");
    expect(payload.html).toContain("support-signature");

    expect(JSON.stringify(payload.json)).not.toContain("Emily Thompson");
  });

  it("renders headings, lists, quotes, marks and mentions and keeps every node field in the JSON", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 2, textAlign: "left" },
          content: [{ type: "text", text: "Update" }],
        },
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Hi ", marks: [{ type: "bold" }] },
            {
              type: "text",
              text: "site",
              marks: [
                { type: "link", attrs: { href: 'https://a.org/?x=1&y="2"' } },
              ],
            },
            { type: "hardBreak" },
            { type: "mention", attrs: { id: "agent-1", label: "Sam" } },
            { type: "mention", attrs: { id: "agent-2" } },
          ],
        },
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "One" }] },
              ],
            },
          ],
        },
        {
          type: "blockquote",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Quoted" }] },
          ],
        },
      ],
    };

    const payload = serializeReplyPayload({
      rawJson: JSON.stringify(doc),
      attachments: [],
      signatureAgent: null,
      appendSignature: false,
    });

    expect(payload.text).toBe(
      "Update\n\nHi site\n@Sam@agent-2\n\n- One\n> Quoted",
    );
    expect(payload.html).toBe(
      '<h2>Update</h2><p><strong>Hi </strong><a href="https://a.org/?x=1&amp;y=&quot;2&quot;">site</a><br/><span class="support-mention" data-mention-id="agent-1">@Sam</span><span class="support-mention" data-mention-id="agent-2">@agent-2</span></p><ul><li><p>One</p></li></ul><blockquote><p>Quoted</p></blockquote>',
    );
    expect(payload.json).toEqual(doc);
  });

  it("sends text that is not editor JSON as one paragraph, and nothing as an empty document", () => {
    const typed = serializeReplyPayload({
      rawJson: "Plain <note>",
      attachments: [],
      signatureAgent: AGENT,
      appendSignature: true,
    });

    expect(typed.text).toBe(
      "Plain <note>\n\n--\nEmily Thompson\nDirector of Operations\nadmin@givehope.org",
    );
    expect(typed.html).toContain("<p>Plain &lt;note&gt;</p>");

    const empty = serializeReplyPayload({
      rawJson: "",
      attachments: [],
      signatureAgent: AGENT,
      appendSignature: true,
    });

    expect(empty.json).toEqual({ type: "doc", content: [] });
    expect(empty.text).toBe(
      "Emily Thompson\nDirector of Operations\nadmin@givehope.org",
    );
  });

  it("passes attachments through unchanged", () => {
    const payload = serializeReplyPayload({
      rawJson: makeJsonDoc("See attached."),
      attachments: [
        {
          filename: "receipt.pdf",
          contentType: "application/pdf",
          sizeBytes: 1024,
          blobRef: "local:receipt.pdf",
        },
      ],
      signatureAgent: null,
      appendSignature: false,
    });

    expect(payload.attachments).toHaveLength(1);
    expect(payload.attachments[0]?.filename).toBe("receipt.pdf");
  });

  it("escapes html so user-typed angle brackets cannot inject markup", () => {
    const payload = serializeReplyPayload({
      rawJson: makeJsonDoc("<script>alert('x')</script>"),
      attachments: [],
      signatureAgent: null,
      appendSignature: false,
    });

    expect(payload.html).not.toContain("<script>");
    expect(payload.html).toContain("&lt;script&gt;");
  });
});

describe("buildSignatureLine", () => {
  it("includes the agent name, title, and email when present", () => {
    const sig = buildSignatureLine(AGENT);
    expect(sig.text).toContain("Emily Thompson");
    expect(sig.text).toContain("Director of Operations");
    expect(sig.text).toContain("admin@givehope.org");
    expect(sig.html).toContain("Emily Thompson");
    expect(sig.html).toContain("<br/>");
  });

  it("omits the title line when the agent has no title", () => {
    const sig = buildSignatureLine({ ...AGENT, title: null });
    expect(sig.text).not.toContain("Director of Operations");
    expect(sig.text).toContain("Emily Thompson");
  });
});
