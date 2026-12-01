import { getSupabasePublicConfig } from "./supabase/config";

import type { GetAllCookies } from "@supabase/ssr";

export const SESSION_CACHE_CONTROL =
  "private, no-cache, no-store, must-revalidate, max-age=0";

export const SESSION_CACHE_HEADERS: Readonly<Record<string, string>> = {
  "Cache-Control": SESSION_CACHE_CONTROL,
  Expires: "0",
  Pragma: "no-cache",
};

const HOST_PREFIX = "__Host-";
const SIGNAL = "asym-session";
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
  get(name: string): string | null;
}

function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

function hostnameOf(host: string): string {
  const lower = asciiLower(host.trim());
  if (lower.startsWith("[")) {
    const end = lower.indexOf("]");
    return end < 0 ? lower : lower.slice(0, end + 1);
  }
  const colon = lower.indexOf(":");
  return colon < 0 ? lower : lower.slice(0, colon);
}

export function isLoopbackHost(host: string): boolean {
  const name = hostnameOf(host);
  return (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name === "127.0.0.1" ||
    name === "[::1]"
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
  if (!ref) return null;
  const env =
    options.env ?? (typeof process === "undefined" ? {} : process.env);
  const secure =
    Boolean(env.VERCEL_ENV) ||
    asciiLower(origin.protocol) === "https:" ||
    !isLoopbackHost(origin.host);
  const prefix = secure ? HOST_PREFIX : "";
  const name = `${prefix}sb-${ref}-auth-token`;
  return {
    secure,
    name,
    verifierName: `${name}-code-verifier`,
    signalName: `${prefix}${SIGNAL}`,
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

export function browserSessionCookiePolicy(): SessionCookiePolicy | null {
  const place = (
    globalThis as { location?: { protocol: string; host: string } }
  ).location;
  if (!place) return null;
  return sessionCookiePolicy(
    { protocol: place.protocol, host: place.host },
    { env: {} },
  );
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
  if (name === policy.name) return true;
  if (!name.startsWith(`${policy.name}.`)) return false;
  return /^\d+$/.test(name.slice(policy.name.length + 1));
}

function isLegacyName(policy: SessionCookiePolicy, name: string): boolean {
  if (!policy.secure) return false;
  const base = policy.name.slice(HOST_PREFIX.length);
  if (name === `${base}-code-verifier`) return true;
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
  if (isSessionCookieName(policy, name) || name === policy.verifierName)
    return cleared(name, attributes(policy, true));
  if (name === policy.signalName)
    return cleared(name, attributes(policy, false));
  if (isLegacyName(policy, name))
    return cleared(name, attributes(policy, true));
  return null;
}

export function sessionCookieClears(
  policy: SessionCookiePolicy,
  cookies: Iterable<string | { name: string }>,
): SessionCookieWrite[] {
  const clears: SessionCookieWrite[] = [];
  const seen = new Set<string>();
  for (const entry of cookies) {
    const name = typeof entry === "string" ? entry : entry.name;
    if (seen.has(name)) continue;
    seen.add(name);
    const clear = clearOf(policy, name);
    if (clear) clears.push(clear);
  }
  return clears;
}

function decodeBase64Url(value: string): string {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function sessionSubject(
  policy: SessionCookiePolicy,
  jar: Map<string, string>,
): string | null | undefined {
  let raw = jar.get(policy.name);
  if (raw === undefined) {
    const chunks: string[] = [];
    for (let index = 0; jar.has(`${policy.name}.${index}`); index += 1)
      chunks.push(jar.get(`${policy.name}.${index}`) ?? "");
    raw = chunks.join("");
  }
  if (!raw) return undefined;
  try {
    const json = raw.startsWith("base64-")
      ? decodeBase64Url(raw.slice("base64-".length))
      : raw;
    const token = (JSON.parse(json) as { access_token?: unknown } | null)
      ?.access_token;
    if (typeof token !== "string") return null;
    const claims = JSON.parse(decodeBase64Url(token.split(".")[1] ?? "")) as {
      sub?: unknown;
    } | null;
    return typeof claims?.sub === "string" && claims.sub ? claims.sub : null;
  } catch {
    return null;
  }
}

const ROUND = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const rotate = (word: number, by: number) =>
  (word >>> by) | (word << (32 - by));

function sha256(message: Uint8Array): Uint8Array {
  const state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ]);
  const padded = new Uint8Array(((message.length + 72) >> 6) << 6);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(message.length / 0x20000000));
  view.setUint32(padded.length - 4, (message.length * 8) >>> 0);
  const words = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let index = 0; index < 16; index += 1)
      words[index] = view.getUint32(offset + index * 4);
    for (let index = 16; index < 64; index += 1) {
      const early = words[index - 15]!;
      const late = words[index - 2]!;
      const s0 = rotate(early, 7) ^ rotate(early, 18) ^ (early >>> 3);
      const s1 = rotate(late, 17) ^ rotate(late, 19) ^ (late >>> 10);
      words[index] = words[index - 16]! + s0 + words[index - 7]! + s1;
    }
    let [a, b, c, d, e, f, g, h] = state as unknown as number[];
    for (let index = 0; index < 64; index += 1) {
      const t1 =
        (h! +
          (rotate(e!, 6) ^ rotate(e!, 11) ^ rotate(e!, 25)) +
          ((e! & f!) ^ (~e! & g!)) +
          ROUND[index]! +
          words[index]!) |
        0;
      const t2 =
        ((rotate(a!, 2) ^ rotate(a!, 13) ^ rotate(a!, 22)) +
          ((a! & b!) ^ (a! & c!) ^ (b! & c!))) |
        0;
      h = g;
      g = f;
      f = e;
      e = (d! + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    state[0] = state[0]! + a!;
    state[1] = state[1]! + b!;
    state[2] = state[2]! + c!;
    state[3] = state[3]! + d!;
    state[4] = state[4]! + e!;
    state[5] = state[5]! + f!;
    state[6] = state[6]! + g!;
    state[7] = state[7]! + h!;
  }
  const digest = new Uint8Array(32);
  const out = new DataView(digest.buffer);
  state.forEach((word, index) => out.setUint32(index * 4, word));
  return digest;
}

export function sessionSignalOf(userId: string): string {
  const digest = sha256(new TextEncoder().encode(`${SIGNAL_SALT}${userId}`));
  return btoa(String.fromCharCode(...digest))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
    .slice(0, 22);
}

function companions(
  policy: SessionCookiePolicy,
  current: ReadonlyArray<{ name: string; value?: string }>,
  writes: SessionCookieWrite[],
): SessionCookieWrite[] {
  const jar = new Map<string, string>();
  for (const cookie of current)
    if (typeof cookie.value === "string") jar.set(cookie.name, cookie.value);
  const written = new Set<string>();
  for (const write of writes) {
    written.add(write.name);
    if (write.value === "" || write.options.maxAge === 0)
      jar.delete(write.name);
    else jar.set(write.name, write.value);
  }
  const more: SessionCookieWrite[] = [];
  const subject = sessionSubject(policy, jar);
  const present = jar.get(policy.signalName);
  if (typeof subject === "string") {
    const signal = sessionSignalOf(subject);
    if (present !== signal)
      more.push({
        name: policy.signalName,
        value: signal,
        options: { ...attributes(policy, false), maxAge: LIFETIME_SECONDS },
      });
  } else if (subject === undefined && present !== undefined) {
    more.push(cleared(policy.signalName, attributes(policy, false)));
  }
  for (const name of jar.keys())
    if (!written.has(name) && isLegacyName(policy, name))
      more.push(cleared(name, attributes(policy, true)));
  return more;
}

function normalized(
  policy: SessionCookiePolicy,
  cookie: LibraryCookie,
): SessionCookieWrite {
  const options = attributes(policy, true);
  if (typeof cookie.options?.maxAge === "number")
    options.maxAge = cookie.options.maxAge;
  if (cookie.options?.expires instanceof Date)
    options.expires = cookie.options.expires;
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
    writes.push(...companions(policy, (await store.getAll()) ?? [], writes));
    if (writes.length === 0) return;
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
