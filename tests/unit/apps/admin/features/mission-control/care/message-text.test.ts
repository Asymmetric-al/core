// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { messageText } from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/message-text";

const fromHtml = (html: string) => messageText({ text: " \n", html });

describe("the text of a conversation from Support", () => {
  it.each([
    [
      "paragraphs, line breaks and spaces",
      "<p>I  can\n not go on.</p><p>Please<br>call me</p>",
      "I can not go on.\n\nPlease\ncall me",
    ],
    [
      "the lines of a mail program",
      "<div>One</div><div>Two</div><div><br></div><div>Three</div>",
      "One\n\nTwo\n\nThree",
    ],
    [
      "a list and a table",
      "<ul><li>One</li><li>Two</li></ul><table><tr><td>A</td><td>B</td></tr></table>",
      "- One\n- Two\n\nA B",
    ],
    [
      "where a link goes, when its words do not say",
      '<a href="https://x.test/a">here</a> or <a href="mailto:me@x.test">me@x.test</a>',
      "here (https://x.test/a) or me@x.test",
    ],
    [
      "where a link goes, when its words only contain that address",
      '<a href="https://x.test">https://bank.test/?next=https://x.test</a>',
      "https://bank.test/?next=https://x.test (https://x.test)",
    ],
    [
      "an address once, when it is all a link says",
      '<a href="https://x.test/a">\n https://x.test/a </a>',
      "https://x.test/a",
    ],
    [
      "the lines of text that was laid out by hand",
      "<p>Before</p><pre>One\nTwo  words\n\n<b>Three\nFour</b></pre><p>Af\nter</p>",
      "Before\n\nOne\nTwo words\n\nThree\nFour\n\nAf ter",
    ],
    [
      "nothing that runs or only styles",
      "<style>p{color:red}</style><script>alert(1)</script><p onclick='x()'>Hi &amp; bye<img src=x onerror=alert(1)></p>",
      "Hi & bye",
    ],
    ["marks that look like code as words", "&lt;script&gt;x", "<script>x"],
    ["nothing of an empty message", "<p>&nbsp;</p>", ""],
  ])("keeps %s", (_, html, text) => {
    expect(fromHtml(html)).toBe(text);
  });

  it("reads a message of very many pieces", () => {
    const pieces = 200_000;

    expect(fromHtml("a<br>".repeat(pieces)).split("\n")).toHaveLength(pieces);
  });

  it("prefers the plain text the sender wrote", () => {
    expect(messageText({ text: "Plain\n\n", html: "<p>Styled</p>" })).toBe(
      "Plain",
    );
    expect(messageText({ text: "", html: null })).toBe("");
  });
});
