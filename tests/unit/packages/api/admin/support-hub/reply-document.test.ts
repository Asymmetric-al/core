import { describe, expect, it } from "vitest";

import {
  composeReply,
  replySubject,
  threadHeaders,
} from "../../../../../../packages/api/src/admin/support-hub/reply-document";
import { SupportReplyRefusalError } from "../../../../../../packages/api/src/admin/support-hub/reply-refusal";
import type { ReplyFacts } from "../../../../../../packages/api/src/admin/support-hub/reply-document";

import type { Json } from "@asym/database/types";

const FACTS: ReplyFacts = {
  agent: { name: "Ana Reyes", title: "Donor care", email: "ana@grace.example" },
  conversation: {
    subject: "My gift",
    name: "Jane Doe",
    email: "jane@home.example",
  },
  subject: "Question about my gift",
  senderName: "Grace Fellowship",
};

const text = (value: string, ...marks: string[]) => ({
  type: "text",
  text: value,
  marks: marks.map((type) => ({ type })),
});

const paragraph = (...content: Json[]) => ({ type: "paragraph", content });
const doc = (...content: Json[]) => ({ type: "doc", content });

const compose = (
  body: Json,
  { facts = {}, withSignature = false }: ComposeOptions = {},
) => composeReply({ body, withSignature, facts: { ...FACTS, ...facts } });

interface ComposeOptions {
  facts?: Partial<ReplyFacts>;
  withSignature?: boolean;
}

const refusalOf = (body: Json, options?: ComposeOptions) => {
  try {
    compose(body, options);
  } catch (error) {
    if (error instanceof SupportReplyRefusalError) {
      return error;
    }

    throw error;
  }

  throw new Error("Nothing was refused");
};

describe("a Support reply as an email", () => {
  it("answers the subject, in the words of the reply, from the organization", () => {
    const { rendered } = compose(doc(paragraph(text("Hello Jane"))));

    expect(rendered.subject).toBe("Re: Question about my gift");
    expect(rendered.content.text).toBe("Hello Jane");
    expect(rendered.text).toContain("Grace Fellowship");
    expect(rendered.html).toContain("Hello Jane");
  });

  it("signs with the agent's name, title and address when asked", () => {
    const body = doc(paragraph(text("Hello")));

    expect(compose(body, { withSignature: true }).rendered.content.text).toBe(
      "Hello\n\nAna Reyes\nDonor care\nana@grace.example",
    );
    expect(compose(body).rendered.content.text).toBe("Hello");
    expect(
      compose(body, {
        withSignature: true,
        facts: { agent: { ...FACTS.agent, title: null } },
      }).rendered.content.text,
    ).toBe("Hello\n\nAna Reyes\nana@grace.example");
  });

  it("signs with no more than the server says about the agent", () => {
    const body = doc(paragraph(text("Hello")));

    const signed = (title: string | null) =>
      compose(body, {
        withSignature: true,
        facts: { agent: { name: null, title, email: null } },
      }).rendered.content;

    expect(signed("Donor care").text).toBe("Hello\n\nDonor care");
    expect(signed(null)).toStrictEqual(compose(body).rendered.content);
    expect(
      refusalOf(doc(paragraph(text("From {{agent.name}}"))), {
        facts: { agent: { name: null, title: null, email: null } },
      }),
    ).toMatchObject({ code: "field_empty" });
  });

  it("fills the fields from what the server knows, in every kind of block", () => {
    const { hasFields, rendered } = compose(
      doc(
        {
          type: "heading",
          attrs: { level: 2 },
          content: [text("{{donor.name}}")],
        },
        paragraph(text("About "), text("{{ conversation.subject }}", "bold")),
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [paragraph(text("{{agent.name}}, {{agent.title}}"))],
            },
          ],
        },
      ),
    );

    expect(hasFields).toBe(true);
    expect(rendered.content.text).toBe(
      "## Jane Doe\n\nAbout My gift\n\n- Ana Reyes, Donor care",
    );
  });

  it("greets the person by the name in their own email while the conversation has none", () => {
    const { rendered } = compose(
      doc(paragraph(text("Dear {{donor.name}}, is {{donor.email}} right?"))),
      {
        facts: {
          conversation: {
            ...FACTS.conversation,
            name: null,
            email: "Jane Q. Doe <Jane@Home.example>",
          },
        },
      },
    );

    expect(rendered.content.text).toBe(
      "Dear Jane Q. Doe, is jane@home.example right?",
    );
  });

  it("asks for the name when the person's email gives none", () => {
    const conversation = { ...FACTS.conversation, name: null };

    expect(
      refusalOf(doc(paragraph(text("Dear {{donor.name}}"))), {
        facts: { conversation },
      }),
    ).toMatchObject({ code: "field_empty" });
  });

  it("never reads a value as a field or as markup", () => {
    const { rendered } = compose(doc(paragraph(text("Hi {{donor.name}}"))), {
      facts: {
        conversation: {
          ...FACTS.conversation,
          name: "{{agent.email}} <b>Jane</b>\u202E",
        },
      },
    });

    expect(rendered.content.text).toBe("Hi {{agent.email}} <b>Jane</b>");
    expect(rendered.html).toContain("&lt;b&gt;Jane&lt;/b&gt;");
  });

  it("leaves braces that are no field, and every brace in a quote, as they are", () => {
    const { hasFields, rendered } = compose(
      doc(paragraph(text("Use }} or { a }")), {
        type: "blockquote",
        content: [paragraph(text("You wrote {{order.id}}"))],
      }),
    );

    expect(hasFields).toBe(false);
    expect(rendered.content.text).toBe(
      "Use }} or { a }\n\n> You wrote {{order.id}}",
    );
  });

  it.each([
    ["field_unknown", paragraph(text("Hi {{donor.nme}}"))],
    ["field_unknown", paragraph(text("Hi {{donor.first-name}}"))],
    ["field_unknown", paragraph(text("Hi {{donor.name | friend}}"))],
    ["field_unknown", paragraph(text(`Hi {{donor.${"x".repeat(9000)}}}`))],
    ["field_empty", paragraph(text("Hi {{donor.name}}"))],
    ["field_split", paragraph(text("Hi {{donor."), text("name}}", "bold"))],
  ])("refuses %s and names the field", (code, block) => {
    const refusal = refusalOf(doc(block), {
      facts: { conversation: { ...FACTS.conversation, name: " " } },
    });

    expect(refusal.code).toBe(code);
    expect(refusal.message).toContain("{{donor.");
    expect(refusal.message.length).toBeLessThan(200);
  });

  it.each([
    "https://grace.example/thanks?for={{donor.email}}",
    "https://grace.example/%7B%7Bdonor.name%7D%7D/thanks",
    "https://grace.example/%7b%7bdonor.nme%7d%7d",
  ])("refuses a field in the address of a link: %s", (href) => {
    const block = paragraph({
      type: "text",
      text: "here",
      marks: [{ type: "link", attrs: { href } }],
    });

    const refusal = refusalOf(doc(block));
    expect(refusal.code).toBe("field_in_link");
    expect(refusal.message).toMatch(/^here: /u);
  });

  it("leaves single braces in the address of a link as they are", () => {
    const href = "https://grace.example/a%7Bb%7D";

    const { rendered } = compose(
      doc(
        paragraph({
          type: "text",
          text: "here",
          marks: [{ type: "link", attrs: { href } }],
        }),
      ),
    );

    expect(rendered.html).toContain(href);
  });

  it("does not mail a field without a dot as it was typed", () => {
    expect(refusalOf(doc(paragraph(text("Dear {{first_name}},")))).code).toBe(
      "field_unknown",
    );
  });

  it.each<[string, Json]>([
    ["body_missing", doc()],
    ["body_missing", doc(paragraph(text("  ")))],
    ["content_unsupported", doc(paragraph(text("Look", "underline")))],
    ["content_unsupported", "Hello"],
    [
      "link_unusable",
      doc(
        paragraph({
          type: "text",
          text: "here",
          marks: [{ type: "link", attrs: { href: "ftp://example.test/file" } }],
        }),
      ),
    ],
    ["content_too_long", doc(paragraph(text("a".repeat(50_001))))],
  ])("refuses %s before anything is sent", (code, body) => {
    expect(refusalOf(body, { withSignature: true })).toMatchObject({ code });
  });
});

describe("the subject of a reply", () => {
  it.each([
    ["My gift", "Re: My gift"],
    ["RE: My gift", "RE: My gift"],
    ["  My\tgift \u202E ", "Re: My gift"],
    ["Offer <b>now</b>", "Re: Offer b>now/b>"],
    ["", "Re: your message"],
    [null, "Re: your message"],
  ])("answers %j with %j", (subject, answer) => {
    expect(replySubject(subject)).toBe(answer);
  });

  it("fits any subject a sender can write", () => {
    const { rendered } = compose(doc(paragraph(text("Hello"))), {
      facts: { subject: `${"🎁".repeat(400)}a${"\u0301".repeat(99)}` },
    });

    expect(rendered.subject.length).toBeGreaterThan(145);
    expect(rendered.subject).toMatch(/^Re: (?:🎁)+$/u);

    const accents = compose(doc(paragraph(text("Hello"))), {
      facts: { subject: `a${"\u0316".repeat(99)}` },
    });

    expect(accents.rendered.subject.startsWith("Re: a")).toBe(true);
  });
});

describe("the thread of a reply", () => {
  it("names the answered message and the ones before it", () => {
    expect(threadHeaders("<b@home.example>", ["<a@home.example>"])).toEqual({
      "In-Reply-To": "<b@home.example>",
      References: "<a@home.example> <b@home.example>",
    });
  });

  it("names a message once, and drops what is no message id", () => {
    expect(
      threadHeaders("<b@home.example>", [
        "<b@home.example>",
        "a@home.example",
        "<x y@home.example>",
        "<é@home.example>",
        "<c@home.example>\r\nBcc: d@home.example",
      ]),
    ).toEqual({
      "In-Reply-To": "<b@home.example>",
      References: "<b@home.example>",
    });
  });

  it("sends none when the answered message has no id of its own", () => {
    expect(threadHeaders(null, ["<a@home.example>"])).toBeUndefined();
    expect(threadHeaders("no id", ["<a@home.example>"])).toBeUndefined();
  });

  it("keeps the first and the newest of a long thread within one line", () => {
    const ids = Array.from({ length: 80 }, (_, at) => `<${at}@home.example>`);
    const references = threadHeaders("<last@home.example>", ids)?.References;

    expect(references?.startsWith("<0@home.example> ")).toBe(true);
    expect(references?.endsWith(" <79@home.example> <last@home.example>")).toBe(
      true,
    );
    expect(references?.length).toBeLessThanOrEqual(900);
  });
});
