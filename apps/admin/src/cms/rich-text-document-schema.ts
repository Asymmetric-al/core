import { defaultRichTextValue } from "@payloadcms/richtext-lexical";

import { isJsonBodyArray, isJsonBodyRecord } from "../../lib/value-guards";

import type { JsonBodyValue } from "../../lib/value-guards";
import type { FieldHook, RichTextField, TypeWithID } from "payload";

type EditorValue =
  | JsonBodyValue
  | { root: Pick<typeof defaultRichTextValue.root, "children"> };

export function richTextForEditor(value: EditorValue) {
  if (!isJsonBodyRecord(value) || !isJsonBodyRecord(value.root)) {
    return value;
  }

  const { root } = value;

  if (
    root.type !== "root" ||
    !isJsonBodyArray(root.children) ||
    root.children.length > 0
  ) {
    return value;
  }

  return {
    ...value,
    root: {
      ...root,
      children: structuredClone(defaultRichTextValue.root.children),
    },
  };
}

export const prepareDraftEditor: FieldHook<TypeWithID, EditorValue> = ({
  draft,
  findMany,
  req,
  value,
}) =>
  draft && !findMany && req.payloadAPI === "local" && req.server
    ? richTextForEditor(value)
    : value;

/**
 * Core stores custom and legacy Lexical nodes as open document payloads.
 * Keep generated types and MCP write validation aligned with the owned
 * CmsRichTextDocument envelope without restricting documents to today's toolbar.
 */
export const coreRichTextDocumentSchema: NonNullable<
  RichTextField["jsonSchema"]
>[number] = ({ jsonSchema }) => ({
  description: jsonSchema.description,
  type: "object",
  additionalProperties: true,
  required: ["root"],
  properties: {
    root: {
      type: "object",
      additionalProperties: true,
      required: [
        "type",
        "children",
        "direction",
        "format",
        "indent",
        "version",
      ],
      properties: {
        type: { type: "string" },
        children: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: true,
            required: ["type", "version"],
            properties: {
              type: {},
              version: { type: "number" },
            },
          },
        },
        direction: { enum: ["ltr", "rtl", null] },
        format: {
          enum: ["left", "start", "center", "right", "end", "justify", ""],
        },
        indent: { type: "number" },
        version: { type: "number" },
      },
    },
  },
});
