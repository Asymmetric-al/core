import type { JSONContent } from "@tiptap/react";

import { isObjectValue } from "../../../lib/guards";

export {
  isAllowedPostLinkHref,
  isAllowedPostLinkHref as isValidUrl,
  normalizePostLinkHref,
  normalizePostLinkHref as getUrlFromString,
} from "@asym/lib/posts/link-policy";

function isTipTapDocument(value: unknown): value is JSONContent {
  return isObjectValue(value) && "type" in value && value.type === "doc";
}

function parseTipTapDocument(value: string): JSONContent | null {
  try {
    const parsed: unknown = JSON.parse(value);

    return isTipTapDocument(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Check whether a stored string is TipTap JSON or legacy plain text / HTML.
 */
export function isRichText(value: string): boolean {
  if (!value) {
    return false;
  }

  return parseTipTapDocument(value) !== null;
}

/**
 * Parse a stored string into TipTap-compatible content.
 * Handles JSON (new), HTML, and plain text (legacy).
 */
export function parseContent(value: string): JSONContent | string {
  if (!value) {
    return "";
  }

  return parseTipTapDocument(value) ?? value;
}

function extractTextFromNode(node: JSONContent): string {
  if (node.type === "text") {
    return node.text ?? "";
  }

  if (!node.content) {
    return "";
  }

  return node.content.map(extractTextFromNode).join("");
}

/**
 * Extract plain text from a stored rich-text string.
 * Useful for search indexing, previews, or truncation.
 */
export function extractPlainText(value: string): string {
  if (!value) {
    return "";
  }

  const doc = parseTipTapDocument(value);

  if (doc === null) {
    return value.replaceAll(/<[^>]*>?/gm, "").trim();
  }

  return extractTextFromNode(doc);
}

function docHasImage(node: JSONContent): boolean {
  if (node.type === "image") {
    return true;
  }

  if (!node.content) {
    return false;
  }

  return node.content.some(docHasImage);
}

/**
 * True when there is no meaningful text and no embedded images.
 * Supports TipTap JSON, legacy HTML, and plain text.
 */
export function isPostContentEmpty(value: string): boolean {
  if (!value || !value.trim()) {
    return true;
  }

  const doc = parseTipTapDocument(value);

  if (doc !== null) {
    return extractTextFromNode(doc).trim().length === 0 && !docHasImage(doc);
  }

  const plain = value.replaceAll(/<[^>]*>?/gm, "").trim();

  const hasImg =
    value.includes("<img") ||
    value.toLowerCase().includes("data:image") ||
    value.includes('"type":"image"');

  return plain.length === 0 && !hasImg;
}
