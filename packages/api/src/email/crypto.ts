import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

import { ApiHttpError } from "../shared/http-errors";

const ENCRYPTION_ALGORITHM = "aes-256-gcm";
const KEY_ID_LABEL = "asym:resend-encryption-key-id:v2:";

interface HeldKey {
  id: string;
  key: Buffer;
}

function heldKey(rawSecret: string): HeldKey {
  return {
    id: createHash("sha256")
      .update(KEY_ID_LABEL)
      .update(rawSecret)
      .digest()
      .subarray(0, 12)
      .toString("base64url"),
    key: createHash("sha256").update(rawSecret).digest(),
  };
}

function heldKeys(): HeldKey[] {
  const current = process.env.RESEND_ENCRYPTION_KEY;
  if (!current) {
    throw new ApiHttpError(
      503,
      "RESEND_ENCRYPTION_KEY is required for tenant API key persistence.",
    );
  }
  const keys = [heldKey(current)];
  const previous = process.env.RESEND_ENCRYPTION_KEY_PREVIOUS;
  if (previous && previous !== current) keys.push(heldKey(previous));
  return keys;
}

export function encryptResendApiKey(plainApiKey: string): string {
  const [current] = heldKeys();
  const iv = randomBytes(12);
  const cipher = createCipheriv(ENCRYPTION_ALGORITHM, current!.key, iv);

  const encrypted = Buffer.concat([
    cipher.update(plainApiKey, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return [
    "v2",
    current!.id,
    iv.toString("base64url"),
    authTag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");
}

interface StoredParts {
  keyId: string | null;
  iv: string;
  authTag: string;
  payload: string;
}

function storedParts(encryptedApiKey: string): StoredParts {
  const parts = encryptedApiKey.split(":");
  if (parts[0] === "v1" && parts.length === 4 && parts.every(Boolean)) {
    return {
      keyId: null,
      iv: parts[1]!,
      authTag: parts[2]!,
      payload: parts[3]!,
    };
  }
  if (parts[0] === "v2" && parts.length === 5 && parts.every(Boolean)) {
    return {
      keyId: parts[1]!,
      iv: parts[2]!,
      authTag: parts[3]!,
      payload: parts[4]!,
    };
  }
  throw new ApiHttpError(500, "Stored tenant API key format is invalid.");
}

function decryptWith(key: Buffer, parts: StoredParts): string | null {
  const decipher = createDecipheriv(
    ENCRYPTION_ALGORITHM,
    key,
    Buffer.from(parts.iv, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(parts.authTag, "base64url"));
  try {
    return Buffer.concat([
      decipher.update(Buffer.from(parts.payload, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}

export function decryptResendApiKey(encryptedApiKey: string): string {
  const parts = storedParts(encryptedApiKey);
  const keys = heldKeys();
  const candidates =
    parts.keyId === null
      ? keys
      : keys.filter((held) => held.id === parts.keyId);
  if (candidates.length === 0) {
    throw new ApiHttpError(
      500,
      "Stored tenant API key was encrypted with a key this deployment does not hold.",
    );
  }
  for (const held of candidates) {
    const plain = decryptWith(held.key, parts);
    if (plain !== null) return plain;
  }
  throw new ApiHttpError(500, "Stored tenant API key decryption failed.");
}

export function isUnderCurrentResendKey(encryptedApiKey: string): boolean {
  const [current] = heldKeys();
  const parts = encryptedApiKey.split(":");
  return parts[0] === "v2" && parts.length === 5 && parts[1] === current!.id;
}
