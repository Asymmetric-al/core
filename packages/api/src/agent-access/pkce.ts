import { createHash } from "node:crypto";

const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

export function isChallenge(value: string): boolean {
  return CHALLENGE.test(value);
}

export function s256Challenge(verifier: string): string | null {
  return VERIFIER.test(verifier)
    ? createHash("sha256").update(verifier, "ascii").digest("base64url")
    : null;
}
