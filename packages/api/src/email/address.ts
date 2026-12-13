const LAST_BRACKET_GROUP = /<([^<>]*)>\s*$/;

/**
 * Extracts a normalized (trimmed, lowercased) email address from a raw
 * header-style value like `"Display Name" <user@example.org>` or a bare
 * address: the last bracket group with only white space after it, else the
 * whole value. Returns null unless that is one bare mailbox — a display name
 * may hold another bracket group, and malformed addresses must not silently
 * route email.
 */
export function extractEmailAddress(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();

  const candidate = (LAST_BRACKET_GROUP.exec(trimmed)?.[1] ?? trimmed)
    .trim()
    .toLowerCase();

  return isBareMailbox(candidate) ? candidate : null;
}

const LINK =
  /[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+|[^\s<>"']*\/auth\/link\/[^\s<>"']+/gi;

const ADDRESS =
  /(?:"(?:[^"\\\r\n]|\\.)*"|[^\s<>"(),;:[\]]+)(?:@|%(?:25)?40)(?:\[[^\]\s]*\]|[^\s<>"'(),;:[\]]+)/g;

export function withoutAddress(text: string | null | undefined) {
  return typeof text === "string"
    ? text.replaceAll(LINK, "[link]").replaceAll(ADDRESS, "[address]")
    : null;
}

const NOT_IN_MAILBOX = /[\s\p{Cc}\p{Cf}。<>()[\]\\,;:"]/u;
const DOMAIN_LABEL = /^[A-Za-z0-9-]+$/;

export function isBareMailbox(value: string): boolean {
  if (NOT_IN_MAILBOX.test(value) || value.normalize("NFKC") !== value) {
    return false;
  }

  const parts = value.split("@");

  if (parts.length !== 2) {
    return false;
  }

  const [local, domain] = parts;

  if (!local || !domain) {
    return false;
  }

  const labels = domain.split(".");

  return labels.length > 1 && labels.every((label) => DOMAIN_LABEL.test(label));
}

export function typedMailbox(raw: string): string | null {
  const mailbox = raw.trim().toLowerCase();

  return isBareMailbox(mailbox) ? mailbox : null;
}
