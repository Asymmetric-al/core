import { EmailNode } from "@react-email/editor/core";
import { mergeAttributes } from "@tiptap/core";

import { isText } from "../../lib/guards";

import type { Attrs } from "@tiptap/pm/model";

export const MERGE_TAG_NODE_NAME = "mergeTag";

function normalizeKey(value: string | null): string {
  const key = value?.trim() ?? "";

  return key === "" ? "unknown" : key;
}

function attributeKey(attrs: Attrs | undefined, name: string): string {
  const value: unknown = attrs?.[name];

  return normalizeKey(isText(value) ? value : null);
}

function tokenForKey(key: string): string {
  return `{{${key}}}`;
}

export const MergeTagExtension = EmailNode.create({
  name: MERGE_TAG_NODE_NAME,
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      key: {
        default: "unknown",
        parseHTML: (element) =>
          normalizeKey(element.getAttribute("data-merge-tag")),
        renderHTML: (attributes) => ({
          "data-merge-tag": attributeKey(attributes, "key"),
        }),
      },
      label: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-label"),
        renderHTML: (attributes) => {
          const label: unknown = attributes.label;

          return isText(label) && label !== "" ? { "data-label": label } : {};
        },
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-merge-tag]" }];
  },

  renderHTML({ HTMLAttributes }) {
    const key = attributeKey(HTMLAttributes, "data-merge-tag");

    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        class: "react-email-merge-tag",
        contenteditable: "false",
      }),
      tokenForKey(key),
    ];
  },

  renderText({ node }) {
    return tokenForKey(attributeKey(node.attrs, "key"));
  },

  renderToReactEmail({ node }) {
    return tokenForKey(attributeKey(node.attrs, "key"));
  },
});

export function createMergeTagNode(key: string, label?: string | null) {
  return {
    type: MERGE_TAG_NODE_NAME,
    attrs: {
      key: normalizeKey(key),
      label: label ?? null,
    },
  };
}
