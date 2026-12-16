import { describe, expect, it } from "vitest";

import { plainUpdateParagraphs } from "../../../../../packages/api/src/cms/public/frames";

describe("public text of a stored update", () => {
  it("keeps authored children of a document with an unrelated null text field", () => {
    const content = JSON.stringify({
      type: "doc",
      text: null,
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "The well is open.",
              marks: [{ type: "link", attrs: { href: "https://hidden.test" } }],
            },
          ],
        },
      ],
    });

    expect(plainUpdateParagraphs(content)).toEqual(["The well is open."]);
  });

  it("reads each node by its kind and omits malformed leaves and metadata", () => {
    const content = JSON.stringify({
      type: "doc",
      content: [
        {
          type: "paragraph",
          text: false,
          content: [
            { type: "text", text: "First", content: 4 },
            { type: "text", text: null },
            { type: "image", attrs: { src: "https://hidden.test" } },
          ],
        },
        { type: null, content: [{ type: "text", text: "Second" }] },
      ],
    });

    expect(plainUpdateParagraphs(content)).toEqual(["First", "Second"]);
    expect(plainUpdateParagraphs('{"type":"doc","content":"hidden"}')).toEqual(
      [],
    );
    expect(plainUpdateParagraphs("<p>Still markup</p>")).toEqual([
      "Still markup",
    ]);
  });
});
