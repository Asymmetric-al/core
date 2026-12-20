import { describe, expect, it } from "vitest";

import { richTextForEditor } from "../../../../apps/admin/src/cms/rich-text-document-schema";

describe("Web Studio empty editor state", () => {
  it("provides an independent empty paragraph while keeping metadata", () => {
    const value = {
      locale: "en",
      root: {
        type: "root",
        children: [],
        direction: "rtl",
        format: "",
        indent: 0,
        version: 1,
        vendorData: true,
      },
    };

    const initial = richTextForEditor(value);
    expect(initial).toMatchObject({
      ...value,
      root: { ...value.root, children: [{ type: "paragraph" }] },
    });
    expect(initial).not.toBe(richTextForEditor(value));
    expect(value.root.children).toHaveLength(0);
  });

  it.each([
    null,
    undefined,
    {},
    { root: { children: [] } },
    { root: { type: "root", children: [{ type: "legacy", version: 1 }] } },
    { root: { type: "custom", children: [] } },
  ])("leaves missing or populated bodies untouched (%j)", (value) => {
    expect(richTextForEditor(value)).toBe(value);
  });
});
