import { FRONT_VISITOR_HEADER } from "@asym/auth/front-stamp";
import {
  isOperationsAddress,
  operationsNamesFromEnv,
} from "@asym/auth/operator-area";
import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import { SESSION_CACHE_CONTROL } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";

export const SIGN_IN_PASSWORD_MAX_LENGTH = 1024;
export const SIGN_IN_EMAIL_MAX_LENGTH = 320;

export function signInAccountKey(address: string): string {
  return address.trim().toLowerCase();
}

const IPV4_OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`^${IPV4_OCTET}(?:\\.${IPV4_OCTET}){3}$`);
const IPV4_WITH_PORT = /^([\d.]+):\d{1,5}$/;
const BRACKETED = /^\[([^\]]+)\](?::\d{1,5})?$/;
const HEX_GROUP = /^[0-9a-f]{1,4}$/i;

function ipv6Part(part: string, last: boolean): number[] | null {
  if (HEX_GROUP.test(part)) return [Number.parseInt(part, 16)];
  if (!last || !IPV4.test(part)) return null;
  const [a, b, c, d] = part.split(".").map(Number) as [
    number,
    number,
    number,
    number,
  ];
  return [(a << 8) | b, (c << 8) | d];
}

function ipv6Half(half: string, endsAddress: boolean): number[] | null {
  if (half === "") return [];
  const parts = half.split(":");
  const groups: number[] = [];
  for (const [index, part] of parts.entries()) {
    const parsed = ipv6Part(part, endsAddress && index === parts.length - 1);
    if (!parsed) return null;
    groups.push(...parsed);
  }
  return groups;
}

function ipv6Groups(text: string): number[] | null {
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = ipv6Half(halves[0]!, halves.length === 1);
  const tail = halves.length === 2 ? ipv6Half(halves[1]!, true) : [];
  if (!head || !tail) return null;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  return [...head, ...Array<number>(missing).fill(0), ...tail];
}

function clientKey(entry: string): string | null {
  let text = entry.trim();
  const bracketed = BRACKETED.exec(text)?.[1];
  if (bracketed !== undefined) text = bracketed;
  else text = IPV4_WITH_PORT.exec(text)?.[1] ?? text;
  if (IPV4.test(text)) return text;
  const zone = text.indexOf("%");
  const groups = ipv6Groups(zone > 0 ? text.slice(0, zone) : text);
  if (!groups) return null;
  const [, , , , , mark, high, low] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (mark === 0xffff && groups.slice(0, 5).every((group) => group === 0))
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`;
}

function behindTheFront(request: Request): boolean {
  return (
    isServeUnderPathsEnabled() &&
    appBasePath() !== "" &&
    !isOperationsAddress(request.headers, operationsNamesFromEnv(process.env))
  );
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
  if (!first || !key) return null;
  if (!key.endsWith("::/64")) return key;
  const text = BRACKETED.exec(first)?.[1] ?? first;
  const zone = text.indexOf("%");
  return zone > 0 ? text.slice(0, zone) : text;
}

export function noStoreJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": SESSION_CACHE_CONTROL },
  });
}

export function providerUnavailable(error: {
  status?: number;
  name?: string;
}): boolean {
  return (
    error.name === "AuthRetryableFetchError" ||
    error.status === undefined ||
    error.status === 0 ||
    error.status === 429 ||
    error.status >= 500
  );
}

export function readPassword(value: unknown): string | null {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= SIGN_IN_PASSWORD_MAX_LENGTH
    ? value
    : null;
}

export function readEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim();
  return email && email.length <= SIGN_IN_EMAIL_MAX_LENGTH ? email : null;
}
