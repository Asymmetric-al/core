import { NextResponse } from "next/server";

import { hasValidStampKey } from "./front-stamp";
import type { VerifyStampKeys } from "./front-stamp";
import { isText } from "./guards";

export const DOMAIN_PROBE_PATH = "/_asym/domain-probe";
export const DOMAIN_PROBE_HEADER = "x-asym-domain-probe";
export const DOMAIN_PROBE_DIGEST_HEADER = "x-asym-domain-probe-digest";

export type DomainProbeTarget = "front";

const PROBE_VERSION = "v1";
const REQ_DOMAIN = "domain-probe-req:v1";
const RES_DOMAIN = "domain-probe-res:v1";
const MAX_AGE_SECONDS = 60;
const MAX_CLOCK_SKEW_SECONDS = 5;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const encoder = new TextEncoder();

export interface SignedDomainProbe {
  header: string;
  nonce: string;
  issuedAt: number;
  expectedDigest: string;
}

export type VerifiedDomainProbe =
  | {
      ok: true;
      digest: string;
      generation: number;
      issuedAt: number;
      nonce: string;
    }
  | { ok: false };

function toBase64Url(bytes: ArrayBuffer): string {
  let binary = "";

  for (const byte of new Uint8Array(bytes)) {
    binary += String.fromCodePoint(byte);
  }

  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/[=]+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | null {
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

function hmacKey(secret: string) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function normalizeHost(raw: string | null | undefined): string | null {
  if (!isText(raw)) {
    return null;
  }

  const trimmed = raw.replaceAll(/^[ \t]+|[ \t]+$/g, "");

  if (!trimmed || /[\s\r\n]/.test(trimmed)) {
    return null;
  }

  return trimmed.replaceAll(/[A-Z]/g, (c) => c.toLowerCase());
}

function randomNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let hex = "";

  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }

  return hex;
}

function buildPayload(
  domain: string,
  issuedAt: number,
  target: DomainProbeTarget,
  host: string,
  generation: number,
  nonce: string,
): Uint8Array<ArrayBuffer> {
  return encoder.encode(
    `${domain}\n${issuedAt}\n${target}\n${host}\n${generation}\n${nonce}`,
  );
}

export async function signDomainProbe(input: {
  host: string;
  target: DomainProbeTarget;
  generation: number;
  key: string;
  nonce?: string;
  now?: number;
}): Promise<SignedDomainProbe> {
  const host = normalizeHost(input.host);

  if (!host) {
    throw new Error("Domain probe requires a host.");
  }

  if (!Number.isSafeInteger(input.generation) || input.generation <= 0) {
    throw new Error("Domain probe requires a positive generation.");
  }

  if (!hasValidStampKey(input.key)) {
    throw new Error("Domain probe key must be at least 32 UTF-8 bytes.");
  }

  const nonce = input.nonce ?? randomNonce();

  if (!NONCE_PATTERN.test(nonce)) {
    throw new Error("Domain probe nonce is invalid.");
  }

  const issuedAt = Math.floor((input.now ?? Date.now()) / 1000);
  const key = await hmacKey(input.key);

  const reqSig = await crypto.subtle.sign(
    "HMAC",
    key,
    buildPayload(
      REQ_DOMAIN,
      issuedAt,
      input.target,
      host,
      input.generation,
      nonce,
    ),
  );

  const resSig = await crypto.subtle.sign(
    "HMAC",
    key,
    buildPayload(
      RES_DOMAIN,
      issuedAt,
      input.target,
      host,
      input.generation,
      nonce,
    ),
  );

  return {
    header: `${PROBE_VERSION}.${issuedAt}.${input.target}.${input.generation}.${nonce}.${toBase64Url(reqSig)}`,
    nonce,
    issuedAt,
    expectedDigest: toBase64Url(resSig),
  };
}

export async function verifyDomainProbe(input: {
  host: string | null | undefined;
  target: DomainProbeTarget;
  header: string | null;
  keys: VerifyStampKeys;
  now?: number;
}): Promise<VerifiedDomainProbe> {
  const host = normalizeHost(input.host);

  if (!host || !input.header) {
    return { ok: false };
  }

  if (!hasValidStampKey(input.keys.key)) {
    return { ok: false };
  }

  const parts = input.header.split(".");

  if (parts.length !== 6) {
    return { ok: false };
  }

  const [
    version = "",
    issuedStr = "",
    headerTarget = "",
    genStr = "",
    nonce = "",
    sig = "",
  ] = parts;

  if (version !== PROBE_VERSION) {
    return { ok: false };
  }

  if (headerTarget !== input.target) {
    return { ok: false };
  }

  if (!/^\d{1,12}$/.test(issuedStr) || !/^\d{1,18}$/.test(genStr)) {
    return { ok: false };
  }

  if (!NONCE_PATTERN.test(nonce)) {
    return { ok: false };
  }

  const issuedAt = Number(issuedStr);
  const generation = Number(genStr);

  if (!Number.isSafeInteger(generation) || generation <= 0) {
    return { ok: false };
  }

  const age = Math.floor((input.now ?? Date.now()) / 1000) - issuedAt;

  if (age < -MAX_CLOCK_SKEW_SECONDS || age > MAX_AGE_SECONDS) {
    return { ok: false };
  }

  const sigBytes = fromBase64Url(sig);

  if (!sigBytes) {
    return { ok: false };
  }

  const reqPayload = buildPayload(
    REQ_DOMAIN,
    issuedAt,
    input.target,
    host,
    generation,
    nonce,
  );

  const candidates = [input.keys.key];

  if (hasValidStampKey(input.keys.previousKey)) {
    candidates.push(input.keys.previousKey);
  }

  for (const candidate of candidates) {
    const key = await hmacKey(candidate);
    const valid = await crypto.subtle.verify("HMAC", key, sigBytes, reqPayload);

    if (valid) {
      const resSig = await crypto.subtle.sign(
        "HMAC",
        key,
        buildPayload(
          RES_DOMAIN,
          issuedAt,
          input.target,
          host,
          generation,
          nonce,
        ),
      );

      return {
        ok: true,
        digest: toBase64Url(resSig),
        generation,
        issuedAt,
        nonce,
      };
    }
  }

  return { ok: false };
}

export async function answerDomainProbe(input: {
  method: string;
  host: string | null | undefined;
  target: DomainProbeTarget;
  header: string | null;
  keys: VerifyStampKeys;
  now?: number;
}): Promise<NextResponse> {
  if (input.method !== "GET") {
    return new NextResponse(null, {
      status: 404,
      headers: { "cache-control": "no-store" },
    });
  }

  const verified = await verifyDomainProbe({
    host: input.host,
    target: input.target,
    header: input.header,
    keys: input.keys,
    now: input.now,
  });

  if (!verified.ok) {
    return new NextResponse(null, {
      status: 404,
      headers: { "cache-control": "no-store" },
    });
  }

  return NextResponse.json(
    { digest: verified.digest },
    {
      status: 200,
      headers: {
        "cache-control": "no-store",
        [DOMAIN_PROBE_DIGEST_HEADER]: verified.digest,
      },
    },
  );
}
