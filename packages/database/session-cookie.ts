import { z } from "zod";

import { getSupabasePublicConfig } from "./supabase/config";

import type { GetAllCookies } from "@supabase/ssr";

export const SESSION_CACHE_CONTROL =
  "private, no-cache, no-store, must-revalidate, max-age=0";

export const SESSION_CACHE_HEADERS = {
  "Cache-Control": SESSION_CACHE_CONTROL,
  Expires: "0",
  Pragma: "no-cache",
} as const satisfies Readonly<Record<string, string>>;

const HOST_PREFIX = "__Host-";
const SIGNAL = "asym-session";
const OWN_ADDRESS_SIGNAL = "session-mark";
const OWN_ADDRESS_MARK = /^(?:__Host-)?session-mark(?:-end|-out)?$/;
const SIGNAL_SALT = "asym-session-signal:";
const LIFETIME_SECONDS = 400 * 24 * 60 * 60;

export interface SessionCookieOrigin {
  readonly protocol: string;
  readonly host: string;
}

export interface SessionCookiePolicy {
  readonly secure: boolean;
  readonly name: string;
  readonly verifierName: string;
  readonly signalName: string;
}

export type SessionCookieAttributes = {
  path: "/";
  sameSite: "lax";
  httpOnly: boolean;
  secure: boolean;
  maxAge?: number;
  expires?: Date;
};

export interface SessionCookieWrite {
  name: string;
  value: string;
  options: SessionCookieAttributes;
}

export interface SessionCookieStore {
  getAll: GetAllCookies;
  setAll?: (
    cookies: SessionCookieWrite[],
    headers: Record<string, string>,
  ) => void | Promise<void>;
}

interface LibraryCookie {
  name: string;
  value: string;
  options?: { maxAge?: number; expires?: Date };
}

interface PolicyOptions {
  url?: string | null;
  env?: Record<string, string | undefined>;
}

interface HeaderReader {
  get: (name: string) => string | null;
}

function asciiLower(text: string): string {
  return text.replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase());
}

function asciiTrim(text: string): string {
  return text.replaceAll(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, "");
}

function hostnameOf(host: string): string {
  const lower = asciiLower(asciiTrim(host));

  if (lower.startsWith("[")) {
    const end = lower.indexOf("]");

    return end === -1 ? lower : lower.slice(0, end + 1);
  }

  const colon = lower.indexOf(":");

  return colon === -1 ? lower : lower.slice(0, colon);
}

export function isLoopbackHost(host: string): boolean {
  const name = hostnameOf(host);

  return (
    /^(?:[a-z0-9-]+\.)*localhost$/.test(name) ||
    name === "127.0.0.1" ||
    name === "[::1]"
  );
}

function isOwnDonorAddress(host: string, zone: string | undefined): boolean {
  const parent = hostnameOf(zone ?? "");

  return (
    parent !== "" && hostnameOf(host).replace(/\.$/, "").endsWith(`.${parent}`)
  );
}

function projectRef(url: string): string | null {
  try {
    return new URL(url).hostname.split(".")[0] || null;
  } catch {
    return null;
  }
}

export function sessionCookiePolicy(
  origin: SessionCookieOrigin,
  options: PolicyOptions = {},
): SessionCookiePolicy | null {
  const url =
    options.url === undefined ? getSupabasePublicConfig().url : options.url;

  const ref = url ? projectRef(url) : null;

  if (!ref) {
    return null;
  }

  const env =
    options.env ?? (typeof process === "undefined" ? {} : process.env);

  const secure =
    Boolean(env.VERCEL_ENV) ||
    asciiLower(origin.protocol) === "https:" ||
    !isLoopbackHost(origin.host);

  const prefix = secure ? HOST_PREFIX : "";
  const name = `${prefix}sb-${ref}-auth-token`;

  const signal = isOwnDonorAddress(origin.host, env.DONOR_ACCOUNT_ZONE)
    ? OWN_ADDRESS_SIGNAL
    : SIGNAL;

  return {
    secure,
    name,
    verifierName: `${name}-code-verifier`,
    signalName: `${prefix}${signal}`,
  };
}

export function sessionCookiePolicyForHeaders(
  headers: HeaderReader,
  fallback: URL | null = null,
  options: PolicyOptions = {},
): SessionCookiePolicy | null {
  const forwarded = headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const protocol = forwarded ? `${forwarded}:` : (fallback?.protocol ?? "");
  const host = headers.get("host") ?? fallback?.host ?? "";

  return sessionCookiePolicy({ protocol, host }, options);
}

export function sessionCookiePolicyForRequest(
  request: { url: string; headers: HeaderReader },
  options: PolicyOptions = {},
): SessionCookiePolicy | null {
  let address: URL | null = null;

  try {
    address = new URL(request.url);
  } catch {
    address = null;
  }

  return sessionCookiePolicyForHeaders(request.headers, address, options);
}

export const isOwnAddressMark = ({ name }: { name: string }): boolean =>
  OWN_ADDRESS_MARK.test(name);

export function browserSessionCookiePolicy(
  cookies: readonly { name: string }[] = [],
): SessionCookiePolicy | null {
  const browser: typeof globalThis & {
    location?: { protocol: string; host: string };
  } = globalThis;

  const place = browser.location;

  if (place === undefined || place === null) {
    return null;
  }

  const policy = sessionCookiePolicy(
    { protocol: place.protocol, host: place.host },
    { env: {} },
  );

  if (policy === null) {
    return null;
  }

  return cookies.some(isOwnAddressMark)
    ? {
        ...policy,
        signalName: policy.signalName.replace(SIGNAL, OWN_ADDRESS_SIGNAL),
      }
    : policy;
}

function attributes(
  policy: SessionCookiePolicy,
  httpOnly: boolean,
): SessionCookieAttributes {
  return { path: "/", sameSite: "lax", httpOnly, secure: policy.secure };
}

export function sessionCookieOptions(policy: SessionCookiePolicy) {
  return { name: policy.name, ...attributes(policy, true) };
}

export function isSessionCookieName(
  policy: SessionCookiePolicy,
  name: string,
): boolean {
  if (name === policy.name) {
    return true;
  }

  if (!name.startsWith(`${policy.name}.`)) {
    return false;
  }

  return /^\d+$/.test(name.slice(policy.name.length + 1));
}

export function preReleaseSessionPolicy(
  policy: SessionCookiePolicy,
): SessionCookiePolicy | null {
  if (!policy.secure) {
    return null;
  }

  const name = policy.name.slice(HOST_PREFIX.length);

  return { ...policy, name, verifierName: `${name}-code-verifier` };
}

function isLegacyName(policy: SessionCookiePolicy, name: string): boolean {
  if (!policy.secure) {
    return false;
  }

  const base = policy.name.slice(HOST_PREFIX.length);

  if (name === `${base}-code-verifier`) {
    return true;
  }

  return isSessionCookieName({ ...policy, name: base }, name);
}

function cleared(
  name: string,
  options: SessionCookieAttributes,
): SessionCookieWrite {
  return { name, value: "", options: { ...options, maxAge: 0 } };
}

function clearOf(
  policy: SessionCookiePolicy,
  name: string,
): SessionCookieWrite | null {
  if (isSessionCookieName(policy, name) || name === policy.verifierName) {
    return cleared(name, attributes(policy, true));
  }

  if (name === policy.signalName) {
    return cleared(name, attributes(policy, false));
  }

  if (isLegacyName(policy, name)) {
    return cleared(name, attributes(policy, true));
  }

  return null;
}

function isCookieName(entry: string | { name: string }): entry is string {
  return typeof entry === "string";
}

export function sessionCookieClears(
  policy: SessionCookiePolicy,
  cookies: Iterable<string | { name: string }>,
): SessionCookieWrite[] {
  const clears: SessionCookieWrite[] = [];
  const seen = new Set<string>();

  for (const entry of cookies) {
    const name = isCookieName(entry) ? entry : entry.name;

    if (seen.has(name)) {
      continue;
    }

    seen.add(name);
    const clear = clearOf(policy, name);

    if (clear) {
      clears.push(clear);
    }
  }

  return clears;
}

function decodeBase64Url(value: string): string {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);

  const bytes = Uint8Array.from(
    atob(padded),
    (char) => char.codePointAt(0) ?? 0,
  );

  return new TextDecoder().decode(bytes);
}

const sessionTokenSchema = z.object({ access_token: z.string() });

const sessionClaimsSchema = z.object({ session_id: z.string().min(1) });

function accessTokenOf(
  policy: SessionCookiePolicy,
  jar: Map<string, string>,
): string | null | undefined {
  let raw = jar.get(policy.name);

  if (raw === undefined) {
    const chunks: string[] = [];

    for (let index = 0; jar.has(`${policy.name}.${index}`); index += 1) {
      chunks.push(jar.get(`${policy.name}.${index}`) ?? "");
    }

    raw = chunks.join("");
  }

  if (!raw) {
    return undefined;
  }

  try {
    const json = raw.startsWith("base64-")
      ? decodeBase64Url(raw.slice("base64-".length))
      : raw;

    const session = sessionTokenSchema.safeParse(JSON.parse(json));

    return session.success ? session.data.access_token : null;
  } catch {
    return null;
  }
}

function sessionIdOf(
  policy: SessionCookiePolicy,
  jar: Map<string, string>,
): string | null | undefined {
  const token = accessTokenOf(policy, jar);

  if (token === null || token === undefined) {
    return token;
  }

  try {
    const claims = sessionClaimsSchema.safeParse(
      JSON.parse(decodeBase64Url(token.split(".")[1] ?? "")),
    );

    return claims.success ? claims.data.session_id : null;
  } catch {
    return null;
  }
}

async function sessionSignalFor(sessionId: string): Promise<string> {
  const digest = new Uint8Array(
    await globalThis.crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${SIGNAL_SALT}${sessionId}`),
    ),
  );

  return btoa(String.fromCodePoint(...digest))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/, "")
    .slice(0, 22);
}

function jarOf(
  cookies: readonly { name: string; value?: string }[],
): Map<string, string> {
  const jar = new Map<string, string>();

  for (const cookie of cookies) {
    if (cookie.value !== undefined) {
      jar.set(cookie.name, cookie.value);
    }
  }

  return jar;
}

export function accessTokenOfCookies(
  policy: SessionCookiePolicy,
  cookies: readonly { name: string; value?: string }[],
): string | null {
  return accessTokenOf(policy, jarOf(cookies)) ?? null;
}

export async function sessionSignalOfCookies(
  policy: SessionCookiePolicy,
  cookies: readonly { name: string; value?: string }[],
): Promise<string | null> {
  const sessionId = sessionIdOf(policy, jarOf(cookies));

  return sessionId === null || sessionId === undefined
    ? null
    : await sessionSignalFor(sessionId);
}

async function companions(
  policy: SessionCookiePolicy,
  current: readonly { name: string; value?: string }[],
  writes: SessionCookieWrite[],
): Promise<SessionCookieWrite[]> {
  const jar = jarOf(current);
  const written = new Set<string>();

  for (const write of writes) {
    written.add(write.name);

    if (write.value === "" || write.options.maxAge === 0) {
      jar.delete(write.name);
    } else {
      jar.set(write.name, write.value);
    }
  }

  const more: SessionCookieWrite[] = [];
  const sessionId = sessionIdOf(policy, jar);
  const present = jar.get(policy.signalName);

  if (sessionId !== null && sessionId !== undefined) {
    const signal = await sessionSignalFor(sessionId);

    if (present !== signal) {
      more.push({
        name: policy.signalName,
        value: signal,
        options: { ...attributes(policy, false), maxAge: LIFETIME_SECONDS },
      });
    }
  } else if (sessionId === undefined && present !== undefined) {
    more.push(cleared(policy.signalName, attributes(policy, false)));
  }

  for (const name of jar.keys()) {
    if (!written.has(name) && isLegacyName(policy, name)) {
      more.push(cleared(name, attributes(policy, true)));
    }
  }

  return more;
}

function normalized(
  policy: SessionCookiePolicy,
  cookie: LibraryCookie,
): SessionCookieWrite {
  const options = attributes(policy, true);

  if (cookie.options?.maxAge !== undefined) {
    options.maxAge = cookie.options.maxAge;
  }

  if (cookie.options?.expires instanceof Date) {
    options.expires = cookie.options.expires;
  }

  return { name: cookie.name, value: cookie.value, options };
}

export function sessionCookieClient(
  policy: SessionCookiePolicy,
  store: SessionCookieStore,
) {
  const setAll = async (
    cookies: LibraryCookie[],
    headers: Record<string, string> = {},
  ): Promise<void> => {
    const writes = cookies.map((cookie) => normalized(policy, cookie));
    writes.push(
      ...(await companions(policy, (await store.getAll()) ?? [], writes)),
    );

    if (writes.length === 0) {
      return;
    }

    await store.setAll?.(writes, { ...headers, ...SESSION_CACHE_HEADERS });
  };

  return {
    options: {
      cookieOptions: sessionCookieOptions(policy),
      cookies: { getAll: store.getAll, setAll },
    },
    settle: () => setAll([], {}),
  };
}
