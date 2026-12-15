import { z } from "zod";

interface TiptapNode {
  type?: string;
  content?: TiptapNode[];
  text?: string;
  attrs?: { label?: string; id?: string };
}

const optionalText = z.string().optional().catch(undefined);

const tiptapNode: z.ZodType<TiptapNode> = z.lazy(() =>
  z.looseObject({
    type: optionalText,
    text: optionalText,
    attrs: z
      .looseObject({ label: optionalText, id: optionalText })
      .optional()
      .catch(undefined),
    content: z
      .array(z.unknown())
      .transform((items) =>
        items.flatMap((item) => {
          const node = tiptapNode.safeParse(item);

          return node.success ? [node.data] : [];
        }),
      )
      .optional()
      .catch(undefined),
  }),
);

const MEANINGFUL_LEAF_TYPES = new Set(["horizontalRule", "image", "mention"]);

function hasNonEmptyAttr(node: TiptapNode, attr: "label" | "id"): boolean {
  const value = node.attrs?.[attr];

  return value !== undefined && value.trim().length > 0;
}

function hasMeaningfulNode(node: TiptapNode): boolean {
  if (node.text !== undefined && node.text.trim().length > 0) {
    return true;
  }

  if (node.type === "mention") {
    return hasNonEmptyAttr(node, "label") || hasNonEmptyAttr(node, "id");
  }

  if (node.type && MEANINGFUL_LEAF_TYPES.has(node.type)) {
    return true;
  }

  return (node.content ?? []).some(hasMeaningfulNode);
}

export function isRichTextPayloadDirty(rawJson: string): boolean {
  if (!rawJson) {
    return false;
  }

  try {
    const parsed = tiptapNode.safeParse(JSON.parse(rawJson));

    return parsed.success && hasMeaningfulNode(parsed.data);
  } catch {
    return rawJson.trim().length > 0;
  }
}
