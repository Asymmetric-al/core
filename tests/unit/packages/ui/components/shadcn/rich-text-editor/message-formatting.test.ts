// @vitest-environment jsdom
import { Editor } from "@tiptap/react";
import { describe, expect, it, onTestFinished } from "vitest";

import { createDefaultExtensions } from "../../../../../../../packages/ui/components/shadcn/rich-text-editor/extensions";

const PASTED =
  '<p><u>Under</u> <s>struck</s> <code>code</code> <strong>bold</strong></p><pre>block</pre><img src="https://example.org/a.png" alt="A" />';

function open(formatting?: "all" | "message") {
  const editor = new Editor({
    extensions: createDefaultExtensions({ formatting }),
    content: PASTED,
  });

  onTestFinished(() => {
    editor.destroy();
  });

  return editor;
}

describe("the formatting the editor offers", () => {
  it("keeps only what a message can carry, and every word of the rest", () => {
    const editor = open("message");

    expect(editor.getHTML()).not.toMatch(/<(u|s|code|pre|img)\b/u);
    expect(editor.getText()).toContain("Under struck code bold");
    expect(editor.getText()).toContain("block");
    expect(editor.getHTML()).toContain("<strong>bold</strong>");
  });

  it("offers everything elsewhere", () => {
    const html = open().getHTML();

    for (const tag of ["u", "s", "code", "pre", "img"]) {
      expect(html).toMatch(new RegExp(`<${tag}\\b`, "u"));
    }
  });
});
