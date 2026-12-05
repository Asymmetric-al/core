/**
 * Extracts a normalized (trimmed, lowercased) email address from a raw
 * header-style value like `"Display Name" <user@example.org>` or a bare
 * address. Returns null unless the candidate has exactly one `@` with a
 * non-empty local part and domain — malformed addresses must not silently
 * route email.
 */
export function extractEmailAddress(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0) {
    return null;
  }

  const bracketMatch = trimmed.match(/<([^>]+)>/);
  const candidate = bracketMatch?.[1] ?? trimmed;
  const parts = candidate.split("@");

  if (parts.length !== 2) {
    return null;
  }

  const [localPart, domainPart] = parts;
  if (!localPart || !domainPart) {
    return null;
  }

  return `${localPart}@${domainPart}`;
}

const LINK =
  /[a-z][a-z0-9+.-]*:\/\/[^\s<>"']+|[^\s<>"']*\/auth\/link\/[^\s<>"']+/gi;

const ADDRESS =
  /(?:"(?:[^"\\\r\n]|\\.)*"|[^\s<>"(),;:[\]]+)(?:@|%(?:25)?40)(?:\[[^\]\s]*\]|[^\s<>"'(),;:[\]]+)/g;

export function withoutAddress(text: string | null | undefined) {
  return typeof text === "string"
    ? text.replace(LINK, "[link]").replace(ADDRESS, "[address]")
    : null;
}

const NOT_IN_MAILBOX = /[\s\p{Cc}<>()[\]\\,;:"]/u;

export function isBareMailbox(value: string): boolean {
  if (NOT_IN_MAILBOX.test(value) || value.normalize("NFKC") !== value)
    return false;
  const parts = value.split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (!local || !domain) return false;
  const labels = domain.split(".");
  return labels.length > 1 && labels.every((label) => label.length > 0);
}

export function typedMailbox(raw: string): string | null {
  const mailbox = raw.trim().toLowerCase();
  return isBareMailbox(mailbox) ? mailbox : null;
}
