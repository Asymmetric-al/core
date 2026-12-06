const REDACTION_VERSION = "eve-audit-v1" as const;
const REDACTED = "[redacted]";
const MAX_DEPTH = 6;
const MAX_ARRAY_ITEMS = 50;
const MAX_OBJECT_KEYS = 100;
const MAX_STRING_LENGTH = 2_000;

const SENSITIVE_KEY_PATTERN =
  /(?:authorization|bearer|cookie|credential|password|secret|token|api.?key|private.?key|service.?role|otp|one.?time|passcode|verification.?code|cvv|cvc|card|routing|bank|account.?number|payment|email|phone|address|donor|customer|first.?name|last.?name|full.?name|raw.?reason|chain.?of.?thought|hidden.?reason|transcript|prompt|response|request.?body)/i;
const AUTHORITATIVE_KEY_PATTERN =
  /^(?:actor|actorId|actor_id|identityMode|identity_mode|initiator|initiatorId|initiator_id|policy|result)$/i;

const SECRET_VALUE_PATTERNS: Array<[RegExp, string]> = [
  [
    /\b(password|secret|token|api.?key|private.?key|cookie|authorization)\s*[:=]\s*[^\s,;]+/gi,
    "$1: [redacted]",
  ],
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]"],
  [/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]+\b/g, "[redacted-key]"],
  [/\bgh[oprsu]_[A-Za-z0-9_]{20,}\b/g, "[redacted-token]"],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted-jwt]"],
  [
    /\b(?:otp|one[- ]?time(?: password| code)?|passcode|verification code)\s*[:=#-]?\s*\d{4,8}\b/gi,
    "[redacted-one-time-code]",
  ],
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]"],
];
const NUMBER_VALUE_PATTERNS: Array<[RegExp, string]> = [
  [/\+?\d(?:[(). -]*\d){9,14}\b/g, "[redacted-phone]"],
  [/\b(?:\d[ -]*?){13,19}\b/g, "[redacted-payment-number]"],
];
const IDENTIFIER_SHAPE_PATTERN =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const IDENTIFIER_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SENSITIVE_TEXT_SECTION_PATTERN =
  /(^|\r?\n)([ \t]*(?:prompt|response|transcript|request[ _-]?body|chain[ _-]?of[ _-]?thought|hidden[ _-]?reason|system|user|assistant|tool)[ \t]*[:=])[ \t]*[\s\S]*?(?=\r?\n[ \t]*(?:prompt|response|transcript|request[ _-]?body|chain[ _-]?of[ _-]?thought|hidden[ _-]?reason|system|user|assistant|tool)[ \t]*[:=]|$)/gi;

function replaceNumbers(value: string): string {
  let sanitized = value;
  for (const [pattern, replacement] of NUMBER_VALUE_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement);
  }

  return sanitized;
}

function replaceNumbersOutsideIdentifiers(value: string): string {
  let sanitized = "";
  let from = 0;
  for (const match of value.matchAll(IDENTIFIER_SHAPE_PATTERN)) {
    if (!IDENTIFIER_PATTERN.test(match[0])) {
      if (replaceNumbers(match[0]) === match[0]) continue;
      sanitized += replaceNumbers(
        value.slice(from, match.index + match[0].length),
      );
      from = match.index + match[0].length;
      continue;
    }
    sanitized += replaceNumbers(value.slice(from, match.index)) + match[0];
    from = match.index + match[0].length;
  }

  return sanitized + replaceNumbers(value.slice(from));
}

function replaceSensitiveStringValues(value: string): string {
  let sanitized = value;
  for (const [pattern, replacement] of SECRET_VALUE_PATTERNS) {
    sanitized = sanitized.replace(pattern, replacement);
  }

  return replaceNumbersOutsideIdentifiers(sanitized);
}

function sanitizeString(value: string): string {
  const sanitized = replaceSensitiveStringValues(value);

  if (sanitized.length > MAX_STRING_LENGTH) {
    return `${sanitized.slice(0, MAX_STRING_LENGTH)}…[truncated]`;
  }

  return sanitized;
}

/** Redact a bounded artifact body without applying audit-summary truncation. */
export function redactEveArtifactText(value: string): string {
  const redactedLabels = value.replace(
    SENSITIVE_TEXT_SECTION_PATTERN,
    `$1$2 ${REDACTED}`,
  );
  return replaceSensitiveStringValues(redactedLabels);
}

function redactEveValue(
  value: unknown,
  depth: number,
  redactMessageBodies: boolean,
  insideMessages: boolean,
): unknown {
  if (depth > MAX_DEPTH) {
    return "[depth-limited]";
  }

  if (typeof value === "string") {
    return sanitizeString(value);
  }

  if (
    value === null ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) =>
        redactEveValue(item, depth + 1, redactMessageBodies, insideMessages),
      );
  }

  if (typeof value !== "object") {
    return String(value);
  }

  const entries = Object.entries(value as Record<string, unknown>).slice(
    0,
    MAX_OBJECT_KEYS,
  );
  const messageObject =
    redactMessageBodies &&
    (insideMessages || Object.prototype.hasOwnProperty.call(value, "role"));

  return Object.fromEntries(
    entries.map(([key, childValue]) => [
      key,
      SENSITIVE_KEY_PATTERN.test(key) ||
      AUTHORITATIVE_KEY_PATTERN.test(key) ||
      (messageObject && /^content$/i.test(key))
        ? REDACTED
        : redactEveValue(
            childValue,
            depth + 1,
            redactMessageBodies,
            /^messages$/i.test(key),
          ),
    ]),
  );
}

export function redactEveAuditValue(value: unknown, depth = 0): unknown {
  return redactEveValue(value, depth, false, false);
}

/** Redact audit-sensitive fields plus bodies in message-shaped replay JSON. */
export function redactEveReplayValue(value: unknown): unknown {
  return redactEveValue(value, 0, true, false);
}

export function summarizeEveAuditValue(value: unknown): string {
  const redacted = redactEveAuditValue(value);
  if (typeof redacted === "string") {
    return redacted;
  }

  return JSON.stringify(redacted);
}

export function getEveAuditRedactionVersion(): typeof REDACTION_VERSION {
  return REDACTION_VERSION;
}
