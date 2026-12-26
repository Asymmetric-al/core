import { createHash, randomBytes } from "node:crypto";

const PREFIXES = {
  code: "asymc_",
  access: "asyma_",
  refresh: "asymr_",
} as const;

const BODY = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

export type SecretKind = keyof typeof PREFIXES;

function digestOf(value: string): Buffer {
  return createHash("sha256").update(value, "utf-8").digest();
}

export interface MadeSecret {
  value: string;
  digest: Buffer;
}

export function makeSecret(kind: SecretKind): MadeSecret {
  const value = `${PREFIXES[kind]}${randomBytes(32).toString("base64url")}`;

  return { value, digest: digestOf(value) };
}

export function secretDigest(kind: SecretKind, value: string): Buffer | null {
  const prefix = PREFIXES[kind];

  return value.startsWith(prefix) && BODY.test(value.slice(prefix.length))
    ? digestOf(value)
    : null;
}
