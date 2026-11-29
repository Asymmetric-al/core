import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";

export const VERIFIER_DIGEST_VERSION = 1;

const SECRET_BYTES = 32;
const LINK_SECRET = /^[A-Za-z0-9_-]{43}$/;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERIFIER_SEAL = "asym-protected-link-seal:v1";
const LANDING_SEAL = "asym-protected-landing-seal:v2";

export function isLinkSecret(value: unknown): value is string {
  return (
    typeof value === "string" &&
    LINK_SECRET.test(value) &&
    Buffer.from(value, "base64url").toString("base64url") === value
  );
}

const newSecret = () => randomBytes(SECRET_BYTES).toString("base64url");

export function newLinkSecrets(): { selector: string; verifier: string } {
  return { selector: newSecret(), verifier: newSecret() };
}

export function newLandingId(): string {
  return newSecret();
}

export function verifierDigest(selector: string, verifier: string): Buffer {
  return createHash("sha256")
    .update(
      `asym-protected-link:v${VERIFIER_DIGEST_VERSION}:${selector}:${verifier}`,
    )
    .digest();
}

export function landingDigest(landingId: string): Buffer {
  return createHash("sha256")
    .update(`asym-protected-landing:v1:${landingId}`)
    .digest();
}

function sealKey(secret: string, salt: string, info: string): Buffer {
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(secret, "base64url"),
      Buffer.from(salt, "utf8"),
      Buffer.from(info, "utf8"),
      32,
    ),
  );
}

function seal(plain: string, key: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function open(sealed: Buffer, key: Buffer): string | null {
  if (sealed.length <= IV_BYTES + TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      sealed.subarray(0, IV_BYTES),
    );
    decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([
      decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}

export function sealWithVerifier(
  credential: string,
  selector: string,
  verifier: string,
): Buffer {
  return seal(credential, sealKey(verifier, selector, VERIFIER_SEAL));
}

export function openWithVerifier(
  sealed: Buffer,
  selector: string,
  verifier: string,
): string | null {
  if (!isLinkSecret(verifier)) return null;
  return open(sealed, sealKey(verifier, selector, VERIFIER_SEAL));
}

export function sealWithLanding(credential: string, landingId: string): Buffer {
  return seal(credential, sealKey(landingId, "landing", LANDING_SEAL));
}

export function openWithLanding(
  sealed: Buffer,
  landingId: string,
): string | null {
  if (!isLinkSecret(landingId)) return null;
  return open(sealed, sealKey(landingId, "landing", LANDING_SEAL));
}
