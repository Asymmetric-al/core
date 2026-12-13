import { custodyImagePath } from "@asym/database/media-address";

import DOMPurify from "@asym/lib/html/purify";

const ALLOWED_POST_LINK_PROTOCOLS = new Set(["http:", "https:"]);

const PLAIN_MAILTO =
  /^mailto:([A-Za-z0-9._+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)$/i;

function tryParseLinkHref(value: string): URL | null {
  if (value !== value.trim() || /\s/.test(value)) {
    return null;
  }

  try {
    return new URL(value);
  } catch {
    if (value.includes(".") && !value.includes("://")) {
      try {
        return new URL(`https://${value}`);
      } catch {
        return null;
      }
    }

    return null;
  }
}

export function normalizePostLinkHref(value: string): string | null {
  if (!value) {
    return null;
  }

  const mail = PLAIN_MAILTO.exec(value);

  if (mail) {
    return `mailto:${mail[1]}`;
  }

  if (/^mailto:/i.test(value)) {
    return null;
  }

  const parsed = tryParseLinkHref(value);

  if (!parsed) {
    return null;
  }

  if (!ALLOWED_POST_LINK_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
    return null;
  }

  return parsed.toString();
}

export function isAllowedPostLinkHref(value: string): boolean {
  return normalizePostLinkHref(value) !== null;
}

type RichTextRecord = Record<string, unknown>;

function isRichTextRecord<T>(value: T): value is T & RichTextRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRichTextList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function sanitizeLinkMark(mark: RichTextRecord): RichTextRecord | null {
  if (mark.type !== "link") {
    return mark;
  }

  const attrs = isRichTextRecord(mark.attrs) ? mark.attrs : null;
  const href = typeof attrs?.href === "string" ? attrs.href : null;
  let sanitizedHref: string | null = null;

  if (href) {
    try {
      sanitizedHref = isAllowedPostLinkHref(href) ? href : null;
      new URL(href);
    } catch {
      sanitizedHref = normalizePostLinkHref(href);
    }
  }

  if (!sanitizedHref) {
    return null;
  }

  return {
    ...mark,
    attrs: {
      ...(attrs ?? {}),
      href: sanitizedHref,
    },
  };
}

function sanitizeRichTextNode(node: RichTextRecord): RichTextRecord {
  const sanitizedNode: RichTextRecord = { ...node };

  if (isRichTextList(node.marks)) {
    const sanitizedMarks = node.marks.flatMap((mark) => {
      if (!isRichTextRecord(mark)) {
        return mark === null ? [] : [mark];
      }

      const sanitizedMark = sanitizeLinkMark(mark);

      return sanitizedMark === null ? [] : [sanitizedMark];
    });

    if (sanitizedMarks.length > 0) {
      sanitizedNode.marks = sanitizedMarks;
    } else {
      delete sanitizedNode.marks;
    }
  }

  if (isRichTextList(node.content)) {
    sanitizedNode.content = node.content.map((child) =>
      isRichTextRecord(child) ? sanitizeRichTextNode(child) : child,
    );
  }

  return sanitizedNode;
}

export function mapPostImages<T>(
  node: T,
  source: (path: string) => string,
): T | RichTextRecord {
  if (!isRichTextRecord(node) || !isRichTextList(node.content)) {
    return node;
  }

  return {
    ...node,
    content: node.content.flatMap((child) => {
      if (!isRichTextRecord(child)) {
        return [child];
      }

      if (child.type !== "image") {
        return [mapPostImages(child, source)];
      }

      const attrs = isRichTextRecord(child.attrs) ? child.attrs : {};
      const path = custodyImagePath(attrs.src);

      return path ? [{ ...child, attrs: { ...attrs, src: source(path) } }] : [];
    }),
  };
}

function parsedDoc(content: string): RichTextRecord | null {
  try {
    const parsed: unknown = JSON.parse(content);

    return isRichTextRecord(parsed) && parsed.type === "doc" ? parsed : null;
  } catch {
    return null;
  }
}

const canonicalPath = (path: string) => path;

export function normalizeStoredPostContent(content: string): string {
  const doc = parsedDoc(content);

  return doc
    ? JSON.stringify(mapPostImages(sanitizeRichTextNode(doc), canonicalPath))
    : legacyPostHtml(content);
}

const legacyPostTags = [
  "p",
  "div",
  "span",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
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
];

function legacyPostInput(content: string): string | DocumentFragment {
  if (!/<[a-z][^\s/<>]*<[a-z]/i.test(content)) {
    return content;
  }

  const inert = DOMPurify.sanitize("", { RETURN_DOM_FRAGMENT: true });
  const template = inert.ownerDocument.createElement("template");
  template.innerHTML = content;

  for (const element of template.content.querySelectorAll("*")) {
    const names = element.localName.split("<");
    const text = element.firstChild;

    if (names.length < 2 || !names.every(Boolean) || text?.nodeType !== 3) {
      continue;
    }

    const tail = text.nodeValue ?? "";
    const suffix = /[a-z][^<>"']*(?:(?:"[^"]*"|'[^']*')[^<>"']*)*>/iy;
    let matched = true;

    for (let i = 1; i < names.length; i++) {
      if (!suffix.test(tail)) {
        matched = false;
        break;
      }
    }

    if (matched) {
      text.nodeValue = tail.slice(suffix.lastIndex);
    }
  }

  return template.content;
}

function parseLegacyPost(content: string) {
  const fragment = DOMPurify.sanitize(legacyPostInput(content), {
    ALLOWED_TAGS: legacyPostTags,
    ALLOWED_ATTR: ["href"],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
    ADD_FORBID_CONTENTS: ["audio", "video", "picture"],
    FORCE_BODY: true,
    RETURN_DOM_FRAGMENT: true,
  });

  const body = fragment.ownerDocument.createElement("div");
  body.append(fragment);

  for (const element of body.querySelectorAll("[href]")) {
    const href = element.getAttribute("href");

    if (href === null) {
      throw new Error("A legacy post element selected by its href has none.");
    }

    if (
      element.localName !== "a" ||
      !/^(?:https?:|mailto:)/i.test(href) ||
      !isAllowedPostLinkHref(href)
    ) {
      element.removeAttribute("href");
    }
  }

  return body;
}

export function legacyPostText(content: string): string {
  return parseLegacyPost(content).textContent;
}

function legacyPostHtml(content: string): string {
  const body = parseLegacyPost(content);
  let html = body.innerHTML;

  if (html !== content && parseLegacyPost(html).innerHTML !== html) {
    body.replaceChildren(body.textContent);
    html = body.innerHTML;
  }

  return parsedDoc(html) ? html.replace("{", "&#123;") : html;
}

export function withholdPostImages(
  content: string,
  source = canonicalPath,
): string {
  const doc = parsedDoc(content);

  return doc
    ? JSON.stringify(mapPostImages(doc, source))
    : legacyPostHtml(content);
}
