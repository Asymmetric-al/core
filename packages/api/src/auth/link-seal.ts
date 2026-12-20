import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";

export const VERIFIER_DIGEST_VERSION = 1;

export const CORE_LINK_GENERATION = 0;

const SECRET_BYTES = 32;
const LINK_SECRET = /^[A-Za-z0-9_-]{43}$/;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERIFIER_SEAL = "asym-protected-link-seal:v1";
const LANDING_SEAL = "asym-protected-landing-seal:v2";
const LINK_CONTEXT = "asym-protected-link-context:v1";

export interface LinkContext {
  tenantId: string;
  nameGeneration: number;
  surface: string;
  kind: string;
  selector: string;
}

function associatedData(context: LinkContext): Buffer {
  return Buffer.from(
    JSON.stringify([
      LINK_CONTEXT,
      context.tenantId,
      context.nameGeneration,
      context.surface,
      context.kind,
      context.selector,
    ]),
    "utf-8",
  );
}

export interface LinkSecrets {
  selector: string;
  verifier: string;
}

function isValidLinkSecretText(value: string): boolean {
  return (
    LINK_SECRET.test(value) &&
    Buffer.from(value, "base64url").toString("base64url") === value
  );
}

export function isLinkSecret(value: unknown): value is string {
  return typeof value === "string" && isValidLinkSecretText(value);
}

const newSecret = () => randomBytes(SECRET_BYTES).toString("base64url");

export function newLinkSecrets(): LinkSecrets {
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
      Buffer.from(salt, "utf-8"),
      Buffer.from(info, "utf-8"),
      32,
    ),
  );
}

function seal(plain: string, key: Buffer, context: LinkContext): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(associatedData(context));
  const body = Buffer.concat([cipher.update(plain, "utf-8"), cipher.final()]);

  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

function open(
  sealed: Buffer,
  key: Buffer,
  context: LinkContext,
): string | null {
  if (sealed.length <= IV_BYTES + TAG_BYTES) {
    return null;
  }

  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      sealed.subarray(0, IV_BYTES),
    );

    decipher.setAAD(associatedData(context));
    decipher.setAuthTag(sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));

    return Buffer.concat([
      decipher.update(sealed.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final(),
    ]).toString("utf-8");
  } catch {
    return null;
  }
}

export function sealWithVerifier(
  credential: string,
  verifier: string,
  context: LinkContext,
): Buffer {
  return seal(
    credential,
    sealKey(verifier, context.selector, VERIFIER_SEAL),
    context,
  );
}

export function openWithVerifier(
  sealed: Buffer,
  verifier: string,
  context: LinkContext,
): string | null {
  if (!isValidLinkSecretText(verifier)) {
    return null;
  }

  return open(
    sealed,
    sealKey(verifier, context.selector, VERIFIER_SEAL),
    context,
  );
}

export function sealWithLanding(
  credential: string,
  landingId: string,
  context: LinkContext,
): Buffer {
  return seal(credential, sealKey(landingId, "landing", LANDING_SEAL), context);
}

export function openWithLanding(
  sealed: Buffer,
  landingId: string,
  context: LinkContext,
): string | null {
  if (!isValidLinkSecretText(landingId)) {
    return null;
  }

  return open(sealed, sealKey(landingId, "landing", LANDING_SEAL), context);
}
