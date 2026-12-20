import { z } from "zod";

import { applyMergeVariables } from "../../../lib/merge-variables";
import type { MergeVariableContext } from "../../../lib/merge-variables";

import type {
  SupportAttachmentDraft,
  SupportReplyPayload,
} from "../../../models/editor-payload";
import type { SupportAssignee } from "../../../types";

interface SerializeArgs {
  /** Tiptap document JSON serialized as a string (whatever EditorRoot.onChange emits). */
  rawJson: string;
  attachments: SupportAttachmentDraft[];
  /** When set, append the agent's signature to text/html (never to the JSON doc). */
  signatureAgent: SupportAssignee | null;
  appendSignature: boolean;
  /**
   * Second merge-variable pass at serialize time. Canned responses and
   * macros substitute when they insert, but a token still in the editor
   * text (for example one typed by hand) would otherwise reach the donor as
   * a literal `{{donor.name}}`. Values are inserted into `html` unescaped.
   */
  mergeContext?: MergeVariableContext;
}

const optionalText = z.string().optional().catch(undefined);

const tiptapMark = z.looseObject({
  type: optionalText,
  attrs: z.looseObject({ href: optionalText }).optional().catch(undefined),
});

const tiptapNode: z.ZodType<TiptapNode> = z.lazy(() =>
  z.looseObject({
    type: optionalText,
    text: optionalText,
    marks: z.array(tiptapMark).optional().catch(undefined),
    attrs: z
      .looseObject({
        label: optionalText,
        id: optionalText,
        level: z.number().optional().catch(undefined),
      })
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

type SignatureLine = { text: string; html: string };

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function buildSignatureLine(agent: SupportAssignee): SignatureLine {
  const lines = [agent.name];

  if (agent.title) {
    lines.push(agent.title);
  }

  lines.push(agent.email);

  return {
    text: lines.join("\n"),
    html: lines.map((line) => escapeHtml(line)).join("<br/>"),
  };
}

function parseDocument(raw: string): TiptapNode {
  if (!raw) {
    return { type: "doc", content: [] };
  }

  try {
    const parsed = tiptapNode.safeParse(JSON.parse(raw));

    if (parsed.success) {
      return parsed.data;
    }
  } catch {
    // Fall through — treat as plain text.
  }

  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: raw }] }],
  };
}

function nodeToText(node: TiptapNode): string {
  if (node.type === "text") {
    return node.text ?? "";
  }

  if (node.type === "hardBreak") {
    return "\n";
  }

  if (node.type === "mention") {
    const label = node.attrs?.label ?? "";
    const id = node.attrs?.id ?? "";
    const display = label.length > 0 ? label : id;

    return display.length > 0 ? `@${display}` : "";
  }

  const children = (node.content ?? []).map(nodeToText);

  switch (node.type ?? "") {
    case "paragraph":
    case "heading": {
      return `${children.join("")}\n\n`;
    }

    case "bulletList":
    case "orderedList": {
      return children.join("");
    }

    case "listItem": {
      return `- ${children.join("").trim()}\n`;
    }

    case "blockquote": {
      return children
        .join("")
        .split("\n")
        .map((line) => (line ? `> ${line}` : line))
        .join("\n");
    }

    default: {
      return children.join("");
    }
  }
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replaceAll('"', "&quot;");
}

function wrapMarks(text: string, marks: TiptapMark[]): string {
  let result = text;

  for (const mark of marks) {
    switch (mark.type ?? "") {
      case "bold": {
        result = `<strong>${result}</strong>`;
        break;
      }

      case "italic": {
        result = `<em>${result}</em>`;
        break;
      }

      case "underline": {
        result = `<u>${result}</u>`;
        break;
      }

      case "code": {
        result = `<code>${result}</code>`;
        break;
      }

      case "link": {
        const href = mark.attrs?.href ?? "#";
        result = `<a href="${escapeAttr(href)}">${result}</a>`;
        break;
      }

      default: {
        break;
      }
    }
  }

  return result;
}

function nodeToHtml(node: TiptapNode): string {
  if (node.type === "text") {
    return wrapMarks(escapeHtml(node.text ?? ""), node.marks ?? []);
  }

  if (node.type === "hardBreak") {
    return "<br/>";
  }

  if (node.type === "mention") {
    const label = node.attrs?.label ?? "";
    const id = node.attrs?.id ?? "";
    const display = label.length > 0 ? label : id;

    if (display.length === 0) {
      return "";
    }

    return `<span class="support-mention" data-mention-id="${escapeAttr(id)}">@${escapeHtml(display)}</span>`;
  }

  const children = (node.content ?? []).map(nodeToHtml).join("");

  switch (node.type ?? "") {
    case "doc": {
      return children;
    }

    case "paragraph": {
      return `<p>${children || "&nbsp;"}</p>`;
    }

    case "heading": {
      const level = node.attrs?.level ?? 1;

      return `<h${level}>${children}</h${level}>`;
    }

    case "bulletList": {
      return `<ul>${children}</ul>`;
    }

    case "orderedList": {
      return `<ol>${children}</ol>`;
    }

    case "listItem": {
      return `<li>${children}</li>`;
    }

    case "blockquote": {
      return `<blockquote>${children}</blockquote>`;
    }

    default: {
      return children;
    }
  }
}

export function serializeReplyPayload({
  rawJson,
  attachments,
  signatureAgent,
  appendSignature,
  mergeContext,
}: SerializeArgs): SupportReplyPayload {
  const json = parseDocument(rawJson);
  const text = nodeToText(json).trim();
  const html = nodeToHtml(json).trim();

  const signatureLine =
    appendSignature && signatureAgent
      ? buildSignatureLine(signatureAgent)
      : null;

  let finalText = text;

  if (signatureLine) {
    finalText =
      text.length > 0
        ? `${text}\n\n--\n${signatureLine.text}`
        : signatureLine.text;
  }

  const finalHtml = signatureLine
    ? `${html}\n<p class="support-signature">--<br/>${signatureLine.html}</p>`
    : html;

  // Defensive second pass — see `mergeContext` JSDoc for rationale. Cheap when
  // there is nothing to substitute.
  const mergedText = mergeContext
    ? applyMergeVariables(finalText, mergeContext)
    : finalText;

  const mergedHtml = mergeContext
    ? applyMergeVariables(finalHtml, mergeContext)
    : finalHtml;

  return {
    json,
    html: mergedHtml,
    text: mergedText,
    attachments,
  };
}

type TiptapMark = {
  type?: string;
  attrs?: { href?: string };
};

type TiptapNode = {
  type?: string;
  content?: TiptapNode[];
  text?: string;
  marks?: TiptapMark[];
  attrs?: { label?: string; id?: string; level?: number };
};
