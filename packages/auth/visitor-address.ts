import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import { parseOperationsNames } from "@asym/env/operations-names";

import { FRONT_VISITOR_HEADER } from "./front-stamp";
import { isOperationsAddress } from "./operations-address";

const IPV4_OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`^${IPV4_OCTET}(?:\\.${IPV4_OCTET}){3}$`);
const IPV4_WITH_PORT = /^([\d.]+):\d{1,5}$/;
const BRACKETED = /^\[([^\]]+)\](?::\d{1,5})?$/;
const HEX_GROUP = /^[0-9a-f]{1,4}$/i;

function ipv6Part(part: string, last: boolean): number[] | null {
  if (HEX_GROUP.test(part)) {
    return [Number.parseInt(part, 16)];
  }

  if (!last || !IPV4.test(part)) {
    return null;
  }

  const [a, b, c, d] = part.split(".").map(Number);

  if (
    a === undefined ||
    b === undefined ||
    c === undefined ||
    d === undefined
  ) {
    return null;
  }

  return [(a << 8) | b, (c << 8) | d];
}

function ipv6Half(half: string, endsAddress: boolean): number[] | null {
  if (half === "") {
    return [];
  }

  const parts = half.split(":");
  const groups: number[] = [];

  for (const [index, part] of parts.entries()) {
    const parsed = ipv6Part(part, endsAddress && index === parts.length - 1);

    if (!parsed) {
      return null;
    }

    groups.push(...parsed);
  }

  return groups;
}

function ipv6Groups(text: string): number[] | null {
  const halves = text.split("::");

  if (halves.length > 2) {
    return null;
  }

  const [first, second] = halves;

  if (first === undefined) {
    return null;
  }

  const head = ipv6Half(first, second === undefined);
  const tail = second === undefined ? [] : ipv6Half(second, true);

  if (!head || !tail) {
    return null;
  }

  const missing = 8 - head.length - tail.length;

  if (halves.length === 1 ? missing !== 0 : missing < 1) {
    return null;
  }

  return [...head, ...Array.from({ length: missing }, () => 0), ...tail];
}

function clientKey(entry: string): string | null {
  const trimmed = entry.trim();

  const text =
    BRACKETED.exec(trimmed)?.[1] ??
    IPV4_WITH_PORT.exec(trimmed)?.[1] ??
    trimmed;

  if (IPV4.test(text)) {
    return text;
  }

  const zone = text.indexOf("%");
  const groups = ipv6Groups(zone > 0 ? text.slice(0, zone) : text);

  if (!groups) {
    return null;
  }

  const [mark, high, low] = groups.slice(5);

  if (mark === undefined || high === undefined || low === undefined) {
    return null;
  }

  if (mark === 0xff_ff && groups.slice(0, 5).every((group) => group === 0)) {
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  }

  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`;
}

function behindTheFront(request: Request): boolean {
  if (!isServeUnderPathsEnabled() || appBasePath() === "") {
    return false;
  }

  const { names } = parseOperationsNames(process.env.OPERATIONS_NAMES);

  return !isOperationsAddress(request.headers, names);
}

function rawVisitor(request: Request): string | null {
  const first = behindTheFront(request)
    ? request.headers.get(FRONT_VISITOR_HEADER)
    : request.headers.get("x-forwarded-for")?.split(",")[0];

  return first?.trim() || null;
}

export function signInClientAddress(request: Request): string | null {
  const first = rawVisitor(request);

  return first ? clientKey(first) : null;
}

export function visitorAddress(request: Request): string | null {
  const first = rawVisitor(request);
  const key = first ? clientKey(first) : null;

  if (!first || !key) {
    return null;
  }

  if (!key.endsWith("::/64")) {
    return key;
  }

  const text = BRACKETED.exec(first)?.[1] ?? first;
  const zone = text.indexOf("%");

  return zone > 0 ? text.slice(0, zone) : text;
}
