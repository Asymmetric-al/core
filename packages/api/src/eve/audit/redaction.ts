import type {
  EveAuditDebugMetadata,
  EveAuditJsonValue,
  EveAuditRedactedMetadata,
} from "./types";
import { isBoolean, isNumber, isPlainObject, isString } from "../value-guards";

import type { Json } from "@asym/database/types";

const REDACTION_VERSION = "eve-audit-v1" as const;
const REDACTED = "[redacted]";
const MAX_DEPTH = 6;
const MAX_ARRAY_ITEMS = 50;
const MAX_OBJECT_KEYS = 100;
const MAX_STRING_LENGTH = 2000;

const SENSITIVE_KEY_PATTERN =
  /(?:authorization|bearer|cookie|credential|password|secret|token|api.?key|private.?key|service.?role|otp|one.?time|passcode|verification.?code|cvv|cvc|card|routing|bank|account.?number|payment|email|phone|address|donor|customer|first.?name|last.?name|full.?name|raw.?reason|chain.?of.?thought|hidden.?reason|transcript|prompt|response|request.?body)/i;

const AUTHORITATIVE_KEY_PATTERN =
  /^(?:actor|actorId|actor_id|identityMode|identity_mode|initiator|initiatorId|initiator_id|policy|result)$/i;

const SECRET_VALUE_PATTERNS: [RegExp, string][] = [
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

const NUMBER_VALUE_PATTERNS: [RegExp, string][] = [
  [/\+?\d(?:[(). -]*\d){9,14}\b/g, "[redacted-phone]"],
  [/\b(?:\d[ -]*?){13,19}\b/g, "[redacted-payment-number]"],
];

const IDENTIFIER_CANDIDATE_PATTERN =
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

  for (const match of value.matchAll(IDENTIFIER_CANDIDATE_PATTERN)) {
    if (!IDENTIFIER_PATTERN.test(match[0])) {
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
  const redactedLabels = value.replaceAll(
    SENSITIVE_TEXT_SECTION_PATTERN,
    `$1$2 ${REDACTED}`,
  );

  return replaceSensitiveStringValues(redactedLabels);
}

function isAuditArray(
  value: EveAuditJsonValue,
): value is readonly EveAuditJsonValue[] {
  return Array.isArray(value);
}

function redactEveValue(
  value: EveAuditJsonValue,
  depth: number,
  redactMessageBodies: boolean,
  insideMessages: boolean,
): Json {
  if (depth > MAX_DEPTH) {
    return "[depth-limited]";
  }

  if (isString(value)) {
    return sanitizeString(value);
  }

  if (value === null || isNumber(value) || isBoolean(value)) {
    return value;
  }

  if (isAuditArray(value)) {
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) =>
        redactEveValue(item, depth + 1, redactMessageBodies, insideMessages),
      );
  }

  if (value === undefined) {
    return "undefined";
  }

  const entries = Object.entries(value).slice(0, MAX_OBJECT_KEYS);

  const messageObject =
    redactMessageBodies && (insideMessages || Object.hasOwn(value, "role"));

  return Object.fromEntries(
    entries.map(([key, childValue]): [string, Json] => [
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

export function redactEveAuditValue(value: string, depth?: number): string;
export function redactEveAuditValue(
  value: EveAuditJsonValue,
  depth?: number,
): Json;
export function redactEveAuditValue(value: EveAuditJsonValue, depth = 0): Json {
  return redactEveValue(value, depth, false, false);
}

export function redactEveAuditObject(
  value: EveAuditDebugMetadata,
): EveAuditRedactedMetadata {
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, MAX_OBJECT_KEYS)
      .map(([key, childValue]): [string, Json] => [
        key,
        SENSITIVE_KEY_PATTERN.test(key) || AUTHORITATIVE_KEY_PATTERN.test(key)
          ? REDACTED
          : redactEveValue(childValue, 1, false, /^messages$/i.test(key)),
      ]),
  );
}

export function parseBoundedReplayJson(rawJson: string): EveAuditJsonValue {
  const root: unknown = JSON.parse(rawJson);

  interface ArrayFrame {
    kind: "array";
    items: readonly unknown[];
    index: number;
    depth: number;
    out: EveAuditJsonValue[];
  }

  interface ObjectFrame {
    kind: "object";
    entries: readonly [string, unknown][];
    index: number;
    depth: number;
    out: [string, EveAuditJsonValue][];
  }

  const stack: (ArrayFrame | ObjectFrame)[] = [];
  let current: unknown = root;
  let currentDepth = 0;
  let hasResolved = false;
  let resolved: EveAuditJsonValue = null;

  for (;;) {
    if (!hasResolved) {
      if (currentDepth > MAX_DEPTH) {
        resolved = "[depth-limited]";
        hasResolved = true;
      } else if (
        current === null ||
        isString(current) ||
        isNumber(current) ||
        isBoolean(current)
      ) {
        resolved = current;
        hasResolved = true;
      } else if (Array.isArray(current)) {
        stack.push({
          kind: "array",
          items: current.slice(0, MAX_ARRAY_ITEMS),
          index: 0,
          depth: currentDepth,
          out: [],
        });
      } else if (isPlainObject(current)) {
        stack.push({
          kind: "object",
          entries: Object.entries(current).slice(0, MAX_OBJECT_KEYS),
          index: 0,
          depth: currentDepth,
          out: [],
        });
      } else {
        resolved = undefined;
        hasResolved = true;
      }
    }

    if (hasResolved) {
      const parent = stack.at(-1);

      if (!parent) {
        return resolved;
      }

      if (parent.kind === "array") {
        parent.out.push(resolved);
      } else {
        const entry = parent.entries[parent.index - 1];

        if (entry) {
          parent.out.push([entry[0], resolved]);
        }
      }

      hasResolved = false;
    }

    const top = stack.at(-1);

    if (!top) {
      return resolved;
    }

    if (top.kind === "array") {
      if (top.index < top.items.length) {
        current = top.items[top.index];
        top.index += 1;
        currentDepth = top.depth + 1;
      } else {
        stack.pop();
        resolved = top.out;
        hasResolved = true;
      }
    } else if (top.index < top.entries.length) {
      const entry = top.entries[top.index];
      top.index += 1;
      current = entry ? entry[1] : undefined;
      currentDepth = top.depth + 1;
    } else {
      stack.pop();
      resolved = Object.fromEntries(top.out);
      hasResolved = true;
    }
  }
}

/** Redact audit-sensitive fields plus bodies in message-shaped replay JSON. */
export function redactEveReplayValue(value: EveAuditJsonValue): Json {
  return redactEveValue(value, 0, true, false);
}

export function summarizeEveAuditValue(value: EveAuditJsonValue): string {
  const redacted = redactEveAuditValue(value);

  if (isString(redacted)) {
    return redacted;
  }

  return JSON.stringify(redacted);
}

export function getEveAuditRedactionVersion(): typeof REDACTION_VERSION {
  return REDACTION_VERSION;
}
