import { domainToASCII, domainToUnicode } from "node:url";

import {
  isLegacyPlatformHost,
  LEGACY_PLATFORM_SUFFIXES,
} from "@asym/auth/verified-name";
import { parseOperationsNames } from "@asym/env/operations-names";
import { z } from "zod";

export {
  EXPECTED_PROJECT_IDS,
  type ExpectedProjectKey,
} from "./expected-project-ids";

export const NON_PUBLIC_DOMAIN_SUFFIXES: readonly string[] = Object.freeze([
  "localhost",
  "example",
  "invalid",
  "test",
  "local",
  "internal",
  "arpa",
]);

export const RESERVED_DOMAIN_SUFFIXES: readonly string[] = Object.freeze([
  "asymmetric.al",
  "asymmetrical.org",
  "vercel.app",
  "supabase.co",
  ...NON_PUBLIC_DOMAIN_SUFFIXES,
]);

export const PUBLIC_SUFFIX_ONLY_HOSTS: readonly string[] = Object.freeze([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "net.uk",
  "me.uk",
  "com.au",
  "org.au",
  "net.au",
  "edu.au",
  "gov.au",
  "co.nz",
  "org.nz",
  "net.nz",
  "com.br",
  "org.br",
  "net.br",
  "co.jp",
  "or.jp",
  "ne.jp",
  "co.za",
  "org.za",
  "co.in",
  "org.in",
  "net.in",
  "com.sg",
  "org.sg",
  "com.mx",
  "org.mx",
  "co.ke",
  "or.ke",
  "co.th",
  "or.th",
  "com.my",
  "org.my",
  "com.tr",
  "org.tr",
  "com.hk",
  "org.hk",
  "com.tw",
  "org.tw",
  "co.id",
  "or.id",
  "com.ph",
  "org.ph",
  "co.kr",
  "or.kr",
  "com.ng",
  "org.ng",
  "com.cn",
  "org.cn",
  "github.io",
  "pages.dev",
  "netlify.app",
  "herokuapp.com",
  "appspot.com",
  "cloudfront.net",
  "azurewebsites.net",
  "workers.dev",
  "web.app",
  "firebaseapp.com",
  "fly.dev",
  "onrender.com",
]);

const PUBLIC_SUFFIX_ONLY_SET = new Set<string>(PUBLIC_SUFFIX_ONLY_HOSTS);

const LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_TLD_PATTERN = /^\d+$/;
const BLANK_REASON_PATTERN = /^[\p{White_Space}\p{Cf}]*$/u;

export type DomainHostResult =
  | { ok: true; host: string }
  | { ok: false; code: "INVALID_HOST" | "RESERVED_HOST"; message: string };

const stringSchema = z.string();

function hasNonAsciiChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if ((value.codePointAt(i) ?? 0) > 0x7f) {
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
  if (!stringSchema.safeParse(raw).success) {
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

  let normalized = raw.replaceAll(/[A-Z]/g, (c) =>
    String.fromCodePoint((c.codePointAt(0) ?? 0) + 32),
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

  const tld = labels.at(-1) ?? "";

  if (NUMERIC_TLD_PATTERN.test(tld)) {
    return {
      ok: false,
      code: "INVALID_HOST",
      message: "IP addresses and numeric top-level labels are not allowed.",
    };
  }

  return { ok: true, host: normalized };
}

export function matchesSuffix(host: string, suffix: string): boolean {
  return host === suffix || host.endsWith(`.${suffix}`);
}

function operationsHostsFromEnv(
  env: Record<string, string | undefined>,
): string[] {
  const parsed = parseOperationsNames(env.OPERATIONS_NAMES);
  const hosts: string[] = [];

  for (const entry of parsed.names) {
    const bare = entry.replace(/:\d+$/, "");

    if (bare) {
      hosts.push(bare);
    }
  }

  return hosts;
}

export function isReservedDomainHost(
  canonicalHost: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (isLegacyPlatformHost(canonicalHost, env)) {
    return true;
  }

  for (const suffix of LEGACY_PLATFORM_SUFFIXES) {
    if (matchesSuffix(canonicalHost, suffix)) {
      return true;
    }
  }

  if (PUBLIC_SUFFIX_ONLY_SET.has(canonicalHost)) {
    return true;
  }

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

export const MAX_ONBOARDING_HOST_LENGTH = 240;

export function validateDomainHostForOnboarding(
  raw: string,
  env: Record<string, string | undefined> = process.env,
): DomainHostResult {
  const normalized = normalizeDomainHost(raw);

  if (!normalized.ok) {
    return normalized;
  }

  if (normalized.host.length > MAX_ONBOARDING_HOST_LENGTH) {
    return {
      ok: false,
      code: "INVALID_HOST",
      message:
        "Domain names for onboarding must be 240 characters or fewer so the verification TXT host fits DNS limits.",
    };
  }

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

  return joined.replaceAll(/^[ \t]+|[ \t]+$/g, "");
}

export function isBlankDomainReason(value: string): boolean {
  return (
    !stringSchema.safeParse(value).success || BLANK_REASON_PATTERN.test(value)
  );
}

function isApexUnderMultiLabelPublicSuffix(host: string): boolean {
  for (const suffix of PUBLIC_SUFFIX_ONLY_HOSTS) {
    if (host.endsWith(`.${suffix}`)) {
      const prefix = host.slice(0, -(suffix.length + 1));

      if (prefix.length > 0 && !prefix.includes(".")) {
        return true;
      }
    }
  }

  return false;
}

export function expectedPointingRecords(host: string): {
  type: "A" | "CNAME";
  name: string;
  value: string;
}[] {
  const labels = host.split(".");

  if (labels.length <= 2 || isApexUnderMultiLabelPublicSuffix(host)) {
    return [{ type: "A", name: host, value: "76.76.21.21" }];
  }

  return [{ type: "CNAME", name: host, value: "cname.vercel-dns.com" }];
}
