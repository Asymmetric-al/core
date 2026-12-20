import { custodyImagePath } from "@asym/database/media-address";
import type { Json, JsonObject } from "@asym/database/types";
import { legacyPostText } from "@asym/lib/posts/link-policy";
import { z } from "zod";

export { normalizeStoredPostContent } from "@asym/lib/posts/link-policy";

function isRichTextRecord(value: Json | undefined): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isString(value: Json | undefined): value is string {
  return typeof value === "string";
}

function nodeHasContent(node: Json | undefined): boolean {
  if (!isRichTextRecord(node)) {
    return false;
  }

  if (node.type === "image") {
    return (
      isRichTextRecord(node.attrs) && custodyImagePath(node.attrs.src) !== null
    );
  }

  if (isString(node.text) && node.text.trim().length > 0) {
    return true;
  }

  return Array.isArray(node.content) && node.content.some(nodeHasContent);
}

/**
 * Whether stored post content says anything: some non-blank text or an
 * image. Mirrors the composer's own check so the server never stores an
 * empty update a client let through.
 */
export function postContentHasSubstance(content: string): boolean {
  if (!content.trim()) {
    return false;
  }

  try {
    const parsed = z.json().safeParse(JSON.parse(content));

    if (
      parsed.success &&
      isRichTextRecord(parsed.data) &&
      parsed.data.type === "doc"
    ) {
      return nodeHasContent(parsed.data);
    }
  } catch {
    // Legacy HTML or plain text.
  }

  return legacyPostText(content).trim() !== "";
}
