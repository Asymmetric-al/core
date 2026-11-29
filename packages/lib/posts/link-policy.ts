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
  if (!value) return null;

  const mail = PLAIN_MAILTO.exec(value);
  if (mail) return `mailto:${mail[1]}`;
  if (/^mailto:/i.test(value)) return null;

  const parsed = tryParseLinkHref(value);
  if (!parsed) return null;

  if (!ALLOWED_POST_LINK_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
    return null;
  }

  return parsed.toString();
}

export function isAllowedPostLinkHref(value: string): boolean {
  return normalizePostLinkHref(value) !== null;
}

type RichTextRecord = Record<string, unknown>;

function isRichTextRecord(value: unknown): value is RichTextRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sanitizeLinkMark(mark: unknown): unknown | null {
  if (!isRichTextRecord(mark) || mark.type !== "link") {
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

function sanitizeRichTextNode(node: unknown): unknown {
  if (!isRichTextRecord(node)) {
    return node;
  }

  const sanitizedNode: RichTextRecord = { ...node };

  if (Array.isArray(node.marks)) {
    const sanitizedMarks = node.marks.flatMap((mark) => {
      const sanitizedMark = sanitizeLinkMark(mark);
      return sanitizedMark === null ? [] : [sanitizedMark];
    });

    if (sanitizedMarks.length > 0) {
      sanitizedNode.marks = sanitizedMarks;
    } else {
      delete sanitizedNode.marks;
    }
  }

  if (Array.isArray(node.content)) {
    sanitizedNode.content = node.content.map((child) =>
      sanitizeRichTextNode(child),
    );
  }

  return sanitizedNode;
}

export function normalizeStoredPostContent(content: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return content;
  }
  return isRichTextRecord(parsed) && parsed.type === "doc"
    ? JSON.stringify(sanitizeRichTextNode(parsed))
    : content;
}
