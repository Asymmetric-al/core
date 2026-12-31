import { parseOperationsNames } from "@asym/env/operations-names";

export const CORE_SUFFIXES = ["asymmetric.al", "asymmetrical.org"] as const;

const PRINTABLE_ASCII = /^[\u0021-\u007E]+$/;
const HOST_NAME = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/;
const IPV6_TEXT = /^[0-9a-f:.]*:[0-9a-f:.]*$/;

function trimSpaceAndTab(value: string): string {
  return value.replaceAll(/^[ \t]+|[ \t]+$/g, "");
}

function asciiLower(value: string): string {
  return value.replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase());
}

export function coreHostText(raw: string): string {
  const trimmed = trimSpaceAndTab(raw);

  if (!trimmed || !PRINTABLE_ASCII.test(trimmed) || trimmed.includes("@")) {
    return "";
  }

  const lower = asciiLower(trimmed);

  if (lower.startsWith("[")) {
    const end = lower.indexOf("]");

    if (end <= 1) {
      return "";
    }

    const rest = lower.slice(end + 1);

    if (rest.length > 0 && !/^:\d{1,5}$/.test(rest)) {
      return "";
    }

    const address = lower.slice(1, end);

    return IPV6_TEXT.test(address) ? address : "";
  }

  let host = lower;
  const first = lower.indexOf(":");

  if (first !== -1 && first === lower.lastIndexOf(":")) {
    if (!/:\d{1,5}$/.test(lower)) {
      return "";
    }

    host = lower.slice(0, first);
  }

  if (host.endsWith(".")) {
    host = host.slice(0, -1);
  }

  return HOST_NAME.test(host) || IPV6_TEXT.test(host) ? host : "";
}

function ipv4Octets(host: string): number[] | null {
  const parts = host.split(".");

  if (parts.length !== 4) {
    return null;
  }

  const octets: number[] = [];

  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) {
      return null;
    }

    const value = Number(part);

    if (value > 255) {
      return null;
    }

    octets.push(value);
  }

  return octets;
}

function isIpv6Loopback(host: string): boolean {
  if (!host.includes(":")) {
    return false;
  }

  const halves = host.split("::");

  if (halves.length > 2) {
    return false;
  }

  const side = (text: string): number[] | null => {
    if (text === "") {
      return [];
    }

    const values: number[] = [];

    for (const group of text.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) {
        return null;
      }

      values.push(Number.parseInt(group, 16));
    }

    return values;
  };

  const [leftText, rightText] = halves;

  if (leftText === undefined) {
    return false;
  }

  const left = side(leftText);

  if (!left) {
    return false;
  }

  let full: number[];

  if (rightText === undefined) {
    if (left.length !== 8) {
      return false;
    }

    full = left;
  } else {
    const right = side(rightText);

    if (!right) {
      return false;
    }

    const missing = 8 - (left.length + right.length);

    if (missing < 1) {
      return false;
    }

    full = [...left, ...Array.from({ length: missing }, () => 0), ...right];
  }

  return full.slice(0, 7).every((group) => group === 0) && full[7] === 1;
}

export function isCoreDevelopmentHost(host: string): boolean {
  if (host === "localhost") {
    return true;
  }

  const ipv4 = ipv4Octets(host);

  if (ipv4) {
    return ipv4[0] === 127 || ipv4.every((octet) => octet === 0);
  }

  return isIpv6Loopback(host);
}

export interface DonorAccountZone {
  readonly host: string;
  readonly port: string | null;
}

export function donorAccountZone(
  env: Record<string, string | undefined> = process.env,
): DonorAccountZone | null {
  const raw = trimSpaceAndTab(env.DONOR_ACCOUNT_ZONE ?? "");
  const host = coreHostText(raw);
  const port = /:(\d{1,5})$/.exec(raw)?.[1] ?? null;

  if (host.endsWith(".localhost")) {
    return { host, port };
  }

  return port === null &&
    CORE_SUFFIXES.some((suffix) => host.endsWith(`.${suffix}`))
    ? { host, port }
    : null;
}

function configuredHost(raw: string | undefined): string {
  if (!raw) {
    return "";
  }

  const withoutScheme = trimSpaceAndTab(raw).replace(/^https?:\/\//i, "");

  return coreHostText(withoutScheme.split("/")[0] ?? "");
}

export function isUnswitchedDonorAddress(
  rawHost: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const host = coreHostText(rawHost);

  if (
    donorAccountZone(env) ||
    !CORE_SUFFIXES.some(
      (suffix) =>
        host.endsWith(`.${suffix}`) &&
        host.slice(0, -(suffix.length + 1)).includes("."),
    )
  ) {
    return false;
  }

  return ![
    configuredHost(env.NEXT_PUBLIC_DONOR_URL),
    configuredHost(env.DONOR_APP_URL),
    configuredHost(env.VERCEL_PROJECT_PRODUCTION_URL),
    ...parseOperationsNames(env.OPERATIONS_NAMES).names.map(coreHostText),
  ].includes(host);
}

export function isCoreName(
  rawHost: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const host = coreHostText(rawHost);

  if (!host) {
    return false;
  }

  if (isCoreDevelopmentHost(host)) {
    return true;
  }

  for (const suffix of CORE_SUFFIXES) {
    if (host === suffix || host.endsWith(`.${suffix}`)) {
      return true;
    }
  }

  const zone = donorAccountZone(env);

  if (zone && host.endsWith(`.${zone.host}`)) {
    return true;
  }

  for (const entry of parseOperationsNames(env.OPERATIONS_NAMES).names) {
    if (coreHostText(entry) === host) {
      return true;
    }
  }

  for (const candidate of [
    env.VERCEL_URL,
    env.VERCEL_BRANCH_URL,
    env.VERCEL_PROJECT_PRODUCTION_URL,
  ]) {
    const exact = configuredHost(candidate);

    if (exact && exact === host) {
      return true;
    }
  }

  return false;
}
