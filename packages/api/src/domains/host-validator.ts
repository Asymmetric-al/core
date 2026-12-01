import { domainToASCII, domainToUnicode } from "node:url";

import { parseOperationsNames } from "@asym/env/operations-names";

export const EXPECTED_PROJECT_IDS = Object.freeze({
  admin: "prj_SB9DucsrJOT0wF1v43SWMFsSNdn8",
  donor: "prj_dZG3XkklLVZyqm85FW5Vvv7ph3kL",
  missionary: "prj_6tXSJKsdv2JpK70GKkg9HIg5hiYN",
} as const);

export type ExpectedProjectKey = keyof typeof EXPECTED_PROJECT_IDS;

export const RESERVED_DOMAIN_SUFFIXES: readonly string[] = Object.freeze([
  "asymmetric.al",
  "asymmetrical.org",
  "vercel.app",
  "supabase.co",
  "localhost",
  "example",
  "invalid",
  "test",
  "local",
  "internal",
  "arpa",
]);

const LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_TLD_PATTERN = /^\d+$/;
const BLANK_REASON_PATTERN = /^[\p{White_Space}\p{Cf}]*$/u;

export type DomainHostResult =
  | { ok: true; host: string }
  | { ok: false; code: "INVALID_HOST" | "RESERVED_HOST"; message: string };

function hasNonAsciiChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) {
      return true;
    }
  }
  return false;
}

function isValidALabel(label: string): boolean {
  if (!label.startsWith("xn--")) {
    return true;
  }
  if (label.length <= 4) {
    return false;
  }
  const unicode = domainToUnicode(label);
  if (!unicode || unicode === label || !hasNonAsciiChar(unicode)) {
    return false;
  }
  return domainToASCII(unicode) === label;
}

export function normalizeDomainHost(raw: string): DomainHostResult {
  if (typeof raw !== "string") {
    return {
      ok: false,
      code: "INVALID_HOST",
      message: "Enter a valid domain name.",
    };
  }
  if (raw.length === 0 || /[^A-Za-z0-9.-]/.test(raw)) {
    return {
      ok: false,
      code: "INVALID_HOST",
      message:
        "Use a bare ASCII domain name with letters, digits, hyphens, and dots only.",
    };
  }
  let normalized = raw.replace(/[A-Z]/g, (c) =>
    String.fromCharCode(c.charCodeAt(0) + 32),
  );
  if (normalized.endsWith(".")) {
    normalized = normalized.slice(0, -1);
  }
  if (
    normalized.length === 0 ||
    normalized.length > 253 ||
    normalized.startsWith(".") ||
    normalized.endsWith(".") ||
    normalized.includes("..")
  ) {
    return {
      ok: false,
      code: "INVALID_HOST",
      message: "Enter a valid domain name up to 253 characters.",
    };
  }
  const labels = normalized.split(".");
  if (labels.length < 2) {
    return {
      ok: false,
      code: "INVALID_HOST",
      message: "Enter a full domain name with at least two labels.",
    };
  }
  for (const label of labels) {
    if (!LABEL_PATTERN.test(label) || !isValidALabel(label)) {
      return {
        ok: false,
        code: "INVALID_HOST",
        message:
          "Each domain label must use 1-63 letters, digits, or inner hyphens and valid IDNA A-labels.",
      };
    }
  }
  const tld = labels[labels.length - 1] ?? "";
  if (NUMERIC_TLD_PATTERN.test(tld)) {
    return {
      ok: false,
      code: "INVALID_HOST",
      message: "IP addresses and numeric top-level labels are not allowed.",
    };
  }
  return { ok: true, host: normalized };
}

function matchesSuffix(host: string, suffix: string): boolean {
  return host === suffix || host.endsWith(`.${suffix}`);
}

function operationsHostsFromEnv(
  env: Record<string, string | undefined>,
): string[] {
  const parsed = parseOperationsNames(env.OPERATIONS_NAMES);
  const hosts: string[] = [];
  for (const entry of parsed.names) {
    const bare = entry.replace(/:\d+$/, "");
    if (bare) hosts.push(bare);
  }
  return hosts;
}

export function isReservedDomainHost(
  canonicalHost: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  for (const suffix of RESERVED_DOMAIN_SUFFIXES) {
    if (matchesSuffix(canonicalHost, suffix)) {
      return true;
    }
  }
  for (const opsHost of operationsHostsFromEnv(env)) {
    if (matchesSuffix(canonicalHost, opsHost)) {
      return true;
    }
  }
  return false;
}

export function validateDomainHostForOnboarding(
  raw: string,
  env: Record<string, string | undefined> = process.env,
): DomainHostResult {
  const normalized = normalizeDomainHost(raw);
  if (!normalized.ok) return normalized;
  if (isReservedDomainHost(normalized.host, env)) {
    return {
      ok: false,
      code: "RESERVED_HOST",
      message:
        "This domain is reserved and cannot be claimed by an organization.",
    };
  }
  return normalized;
}

export function joinDnsTxtChunks(chunks: readonly string[]): string {
  const joined = chunks.join("");
  return joined.replace(/^[ \t]+|[ \t]+$/g, "");
}

export function isBlankDomainReason(value: string): boolean {
  return typeof value !== "string" || BLANK_REASON_PATTERN.test(value);
}

export function expectedPointingRecords(host: string): Array<{
  type: "A" | "CNAME";
  name: string;
  value: string;
}> {
  const labels = host.split(".");
  if (labels.length <= 2) {
    return [{ type: "A", name: "@", value: "76.76.21.21" }];
  }
  const sub = labels.slice(0, -2).join(".");
  return [{ type: "CNAME", name: sub, value: "cname.vercel-dns.com" }];
}
