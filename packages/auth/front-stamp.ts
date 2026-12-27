import { canonicalOrigin } from "@asym/env/front-origin";

export const FRONT_STAMP_HEADER = "x-asym-front-stamp";
export const FRONT_ORIGIN_HEADER = "x-asym-front-origin";
export const FRONT_VISITOR_HEADER = "x-asym-front-visitor";

export const SIGNED_STAMP_VERSION = "v2";
const VISITORLESS_STAMP_VERSION = "v1";

export const VERIFIED_STAMP_VERSIONS: readonly string[] = Object.freeze([
  VISITORLESS_STAMP_VERSION,
  SIGNED_STAMP_VERSION,
]);

const MIN_STAMP_KEY_BYTES = 32;
const MAX_AGE_SECONDS = 60;
const MAX_CLOCK_SKEW_SECONDS = 5;
const encoder = new TextEncoder();

export interface VerifyStampKeys {
  key: string | undefined;
  previousKey?: string | undefined;
}

export function encodeSignature(bytes: ArrayBuffer): string {
  let binary = "";

  for (const byte of new Uint8Array(bytes)) {
    binary += String.fromCodePoint(byte);
  }

  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/, "");
}

export function decodeSignature(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(text)) {
    return null;
  }

  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));

  for (let index = 0; index < binary.length; index += 1) {
    const code = binary.codePointAt(index);

    if (code !== undefined) {
      bytes[index] = code;
    }
  }

  return bytes;
}

export function hasValidStampKey(value: string | undefined): value is string {
  return (
    typeof value === "string" &&
    encoder.encode(value).byteLength >= MIN_STAMP_KEY_BYTES
  );
}

function hmacKey(secret: string) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function stampPayload(
  version: string,
  origin: string,
  prefix: string,
  issuedAt: number,
  visitor: string,
): Uint8Array<ArrayBuffer> {
  return encoder.encode(
    version === VISITORLESS_STAMP_VERSION
      ? `${version}\n${origin}\n${prefix}\n${issuedAt}`
      : `${version}\n${origin}\n${prefix}\n${issuedAt}\n${visitor}`,
  );
}

export async function signFrontStamp(
  origin: string,
  prefix: string,
  key: string,
  now: number = Date.now(),
  visitor = "",
): Promise<string> {
  const canonical = canonicalOrigin(origin);

  if (!canonical) {
    throw new Error("Front stamp requires a canonical http(s) origin.");
  }

  if (!prefix || !prefix.startsWith("/")) {
    throw new Error("Front stamp requires a dashboard prefix.");
  }

  if (!hasValidStampKey(key)) {
    throw new Error("Front stamp key must be at least 32 UTF-8 bytes.");
  }

  if (/[\r\n]/.test(visitor)) {
    throw new Error("Front stamp visitor must be one header value.");
  }

  const issuedAt = Math.floor(now / 1000);

  const signature = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(key),
    stampPayload(SIGNED_STAMP_VERSION, canonical, prefix, issuedAt, visitor),
  );

  return `${SIGNED_STAMP_VERSION}.${issuedAt}.${encodeSignature(signature)}`;
}

export async function verifyFrontStamp(
  origin: string | null,
  prefix: string,
  stamp: string | null,
  keys: VerifyStampKeys,
  now: number = Date.now(),
  visitor: string | null = null,
): Promise<boolean> {
  const canonical = canonicalOrigin(origin);

  if (!canonical || !prefix || !stamp) {
    return false;
  }

  if (!hasValidStampKey(keys.key)) {
    return false;
  }

  const parts = stamp.split(".");
  const version = parts[0] ?? "";

  if (parts.length !== 3) {
    return false;
  }

  if (!VERIFIED_STAMP_VERSIONS.includes(version)) {
    return false;
  }

  if (version === VISITORLESS_STAMP_VERSION && visitor) {
    return false;
  }

  const [, issued = "", signature = ""] = parts;

  if (!/^\d{1,12}$/.test(issued)) {
    return false;
  }

  const issuedAt = Number(issued);
  const age = Math.floor(now / 1000) - issuedAt;

  if (age < -MAX_CLOCK_SKEW_SECONDS || age > MAX_AGE_SECONDS) {
    return false;
  }

  const bytes = decodeSignature(signature);

  if (!bytes) {
    return false;
  }

  const payload = stampPayload(
    version,
    canonical,
    prefix,
    issuedAt,
    visitor ?? "",
  );

  if (
    await crypto.subtle.verify("HMAC", await hmacKey(keys.key), bytes, payload)
  ) {
    return true;
  }

  if (hasValidStampKey(keys.previousKey)) {
    return await crypto.subtle.verify(
      "HMAC",
      await hmacKey(keys.previousKey),
      bytes,
      payload,
    );
  }

  return false;
}

export async function verifiedStampedOriginForRequest(
  request: Request,
  prefix: string,
  keys: VerifyStampKeys,
  now: number = Date.now(),
): Promise<string | null> {
  const origin = request.headers.get(FRONT_ORIGIN_HEADER);

  const stamped = await verifyFrontStamp(
    origin,
    prefix,
    request.headers.get(FRONT_STAMP_HEADER),
    keys,
    now,
    request.headers.get(FRONT_VISITOR_HEADER),
  );

  if (!stamped || !origin) {
    return null;
  }

  const stampedUrl = new URL(origin);

  if (stampedUrl.protocol !== new URL(request.url).protocol) {
    return null;
  }

  const forwarded = request.headers.get("x-forwarded-host");

  if (forwarded === null) {
    return origin;
  }

  const forwardedHost = forwarded.trim().toLowerCase();
  const ownHost = request.headers.get("host")?.trim().toLowerCase() ?? "";

  if (forwardedHost === stampedUrl.host) {
    return origin;
  }

  if (ownHost !== "" && forwardedHost === ownHost) {
    return origin;
  }

  return null;
}
