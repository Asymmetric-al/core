import { isPolicyReportMediaType } from "@asym/auth/policy-report";
import { mutationMediaType } from "@asym/auth/request-headers";

export const POLICY_REPORT_MAX_BYTES = 64 * 1024;

const MAX_PAIRS = 5;
const MAX_ORIGIN_LENGTH = 100;

type PolicyReportApp = "admin" | "donor" | "missionary";

const DIRECTIVES = new Set([
  "default-src",
  "script-src",
  "script-src-elem",
  "script-src-attr",
  "style-src",
  "style-src-elem",
  "style-src-attr",
  "img-src",
  "font-src",
  "connect-src",
  "media-src",
  "object-src",
  "frame-src",
  "child-src",
  "worker-src",
  "manifest-src",
  "fenced-frame-src",
  "base-uri",
  "form-action",
  "frame-ancestors",
  "sandbox",
  "require-trusted-types-for",
  "trusted-types",
  "webrtc",
]);

const KEYWORDS = new Set([
  "inline",
  "eval",
  "wasm-eval",
  "trusted-types-policy",
  "trusted-types-sink",
  "self",
]);

const BARE_SCHEMES = new Set(["data", "blob", "filesystem", "about"]);
const SCHEME = /^[a-z][a-z0-9+.-]{0,30}:$/;
const ORIGIN_SCHEMES = new Set(["http:", "https:", "ws:", "wss:"]);

type Violation = { directive: string; blocked: string };

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue | undefined };

type JsonRecord = { [key: string]: JsonValue | undefined };

function isJsonValue(value: unknown): value is JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }

  if (Array.isArray(value)) {
    return value.every(isJsonValue);
  }

  if (typeof value === "object") {
    return Object.values(value).every(isJsonValue);
  }

  return false;
}

function isJsonRecord(value: JsonValue | undefined): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function answer(status: number): Response {
  return new Response(null, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

async function readBounded(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");

  if (!(declared <= POLICY_REPORT_MAX_BYTES)) {
    return null;
  }

  if (!request.body) {
    return "";
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    size += value.byteLength;

    if (size > POLICY_REPORT_MAX_BYTES) {
      await reader.cancel().catch(() => undefined);

      return null;
    }

    chunks.push(value);
  }

  const bytes = new Uint8Array(size);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return new TextDecoder().decode(bytes);
}

function directiveName(
  effective: JsonValue | undefined,
  violated: JsonValue | undefined,
): string {
  let named = "";

  if (isString(effective) && effective !== "") {
    named = effective;
  } else if (isString(violated)) {
    named = violated.trim().split(/\s+/, 1)[0] ?? "";
  }

  const lower = named.toLowerCase();

  return DIRECTIVES.has(lower) ? lower : "other";
}

function blockedSource(value: JsonValue | undefined): string {
  if (!isString(value) || value.trim() === "") {
    return "unknown";
  }

  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();

  if (KEYWORDS.has(lower)) {
    return lower;
  }

  if (BARE_SCHEMES.has(lower)) {
    return `${lower}:`;
  }

  let url: URL;

  try {
    url = new URL(trimmed);
  } catch {
    return "other";
  }

  if (ORIGIN_SCHEMES.has(url.protocol)) {
    return url.origin.length <= MAX_ORIGIN_LENGTH ? url.origin : "other";
  }

  return SCHEME.test(url.protocol) ? url.protocol : "other";
}

function readViolations(type: string, parsed: JsonValue): Violation[] | null {
  if (type === "application/csp-report") {
    if (!isJsonRecord(parsed)) {
      return null;
    }

    const body = parsed["csp-report"];

    if (!isJsonRecord(body)) {
      return null;
    }

    return [
      {
        directive: directiveName(
          body["effective-directive"],
          body["violated-directive"],
        ),
        blocked: blockedSource(body["blocked-uri"]),
      },
    ];
  }

  if (!Array.isArray(parsed)) {
    return null;
  }

  return parsed.flatMap((entry) => {
    if (!isJsonRecord(entry) || entry.type !== "csp-violation") {
      return [];
    }

    const { body } = entry;

    if (!isJsonRecord(body)) {
      return [];
    }

    return [
      {
        directive: directiveName(body.effectiveDirective, null),
        blocked: blockedSource(body.blockedURL),
      },
    ];
  });
}

function reportLine(app: PolicyReportApp, violations: Violation[]): string {
  const pairs = [
    ...new Set(
      violations.map(
        (violation) => `${violation.directive} ${violation.blocked}`,
      ),
    ),
  ];

  const shown = pairs.slice(0, MAX_PAIRS).join(", ");
  const more = pairs.length - MAX_PAIRS;

  return `[csp-report] ${app} ${shown}${more > 0 ? ` (+${more} more)` : ""}`;
}

export function createPolicyReportHandler(app: PolicyReportApp) {
  return async function POST(request: Request): Promise<Response> {
    const type = mutationMediaType(request);

    if (!isPolicyReportMediaType(type)) {
      return answer(415);
    }

    let text: string | null;

    try {
      text = await readBounded(request);
    } catch {
      return answer(400);
    }

    if (text === null) {
      return answer(413);
    }

    let parsed: JsonValue;

    try {
      const raw: unknown = JSON.parse(text);

      if (!isJsonValue(raw)) {
        return answer(400);
      }

      parsed = raw;
    } catch {
      return answer(400);
    }

    const violations = readViolations(type, parsed);

    if (violations === null) {
      return answer(400);
    }

    if (violations.length > 0) {
      console.warn(reportLine(app, violations));
    }

    return answer(204);
  };
}
