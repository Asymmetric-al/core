import {
  careImageSource,
  custodyImageSource,
} from "@asym/database/media-address";

import DOMPurify from "@asym/lib/html/purify";

const SAFE_HTML_TAGS = [
  "p",
  "div",
  "span",
  "br",
  "hr",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "ins",
  "sub",
  "sup",
  "small",
  "mark",
  "code",
  "pre",
  "ol",
  "ul",
  "li",
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "a",
  "img",
  "figure",
  "figcaption",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "colgroup",
  "col",
];

const SAFE_HTML_ATTR = [
  "href",
  "title",
  "src",
  "alt",
  "width",
  "height",
  "loading",
  "decoding",
  "colspan",
  "rowspan",
  "scope",
  "start",
  "reversed",
  "dir",
  "lang",
];

const SAFE_URI_REGEXP =
  /^(?:(?:https?|mailto|tel):|\/(?![/\\])|[#?]|\.\.?\/(?![/\\])|[a-z0-9][a-z0-9._~-]*(?:\/|[?#]|$))/i;

export interface SanitizeRichTextHtmlOptions {
  imagePolicy?: "default" | "care";
}

export function sanitizeRichTextHtml(
  content: string | null | undefined,
  options?: SanitizeRichTextHtmlOptions,
): string {
  if (!content) {
    return "";
  }

  const careOnly = options?.imagePolicy === "care";

  DOMPurify.addHook("uponSanitizeAttribute", (node, data) => {
    if (data.attrName !== "src" && data.attrName !== "href") {
      return;
    }

    if (node.nodeName.toLowerCase() === "img" && data.attrName === "src") {
      if (careOnly) {
        const allowed = careImageSource(data.attrValue);

        if (!allowed) {
          data.keepAttr = false;

          return;
        }

        data.attrValue = allowed;
      } else {
        data.attrValue = custodyImageSource(data.attrValue) ?? data.attrValue;
      }
    }

    const value = data.attrValue.trim();

    if (!SAFE_URI_REGEXP.test(value) || /^data:/i.test(value)) {
      data.keepAttr = false;
    }
  });

  if (careOnly) {
    DOMPurify.addHook("afterSanitizeAttributes", (node) => {
      if (
        node.nodeName.toLowerCase() === "img" &&
        !careImageSource(node.getAttribute("src"))
      ) {
        node.remove();
      }
    });
  }

  try {
    return DOMPurify.sanitize(content, {
      ALLOWED_TAGS: SAFE_HTML_TAGS,
      ALLOWED_ATTR: SAFE_HTML_ATTR,
      ALLOW_ARIA_ATTR: false,
      ALLOW_DATA_ATTR: false,
      ALLOWED_URI_REGEXP: SAFE_URI_REGEXP,
      ADD_FORBID_CONTENTS: [
        "audio",
        "video",
        "picture",
        "form",
        "textarea",
        "select",
        "button",
      ],
    });
  } finally {
    DOMPurify.removeHook("uponSanitizeAttribute");

    if (careOnly) {
      DOMPurify.removeHook("afterSanitizeAttributes");
    }
  }
}
