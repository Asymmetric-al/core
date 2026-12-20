import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

import { ApiHttpError } from "../shared/http-errors";

const ENCRYPTION_ALGORITHM = "aes-256-gcm";
const KEY_ID_LABEL = "asym:resend-encryption-key-id:v2:";
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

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

function heldKeys(): [HeldKey, ...HeldKey[]] {
  const current = process.env.RESEND_ENCRYPTION_KEY;

  if (!current) {
    throw new ApiHttpError(
      503,
      "RESEND_ENCRYPTION_KEY is required for tenant API key persistence.",
    );
  }

  const keys: [HeldKey, ...HeldKey[]] = [heldKey(current)];
  const previous = process.env.RESEND_ENCRYPTION_KEY_PREVIOUS;

  if (previous && previous !== current) {
    keys.push(heldKey(previous));
  }

  return keys;
}

export function encryptResendApiKey(plainApiKey: string): string {
  const [current] = heldKeys();
  const iv = randomBytes(IV_BYTES);

  const cipher = createCipheriv(ENCRYPTION_ALGORITHM, current.key, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });

  const encrypted = Buffer.concat([
    cipher.update(plainApiKey, "utf-8"),
    cipher.final(),
  ]);

  const authTag = cipher.getAuthTag();

  return [
    "v2",
    current.id,
    iv.toString("base64url"),
    authTag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");
}

interface StoredParts {
  keyId: string | null;
  iv: Buffer;
  authTag: Buffer;
  payload: Buffer;
}

function formatInvalid(): ApiHttpError {
  return new ApiHttpError(500, "Stored tenant API key format is invalid.");
}

function checkedParts(
  keyId: string | null,
  iv: string,
  authTag: string,
  payload: string,
): StoredParts {
  const parts = {
    keyId,
    iv: Buffer.from(iv, "base64url"),
    authTag: Buffer.from(authTag, "base64url"),
    payload: Buffer.from(payload, "base64url"),
  };

  if (parts.iv.length !== IV_BYTES || parts.authTag.length !== AUTH_TAG_BYTES) {
    throw formatInvalid();
  }

  return parts;
}

function storedParts(encryptedApiKey: string): StoredParts {
  const parts = encryptedApiKey.split(":");

  if (parts.some((part) => !part || /[^A-Za-z0-9_-]/.test(part))) {
    throw formatInvalid();
  }

  const [version, first, second, third, fourth] = parts;

  if (
    version === "v1" &&
    parts.length === 4 &&
    first !== undefined &&
    second !== undefined &&
    third !== undefined
  ) {
    return checkedParts(null, first, second, third);
  }

  if (
    version === "v2" &&
    parts.length === 5 &&
    first !== undefined &&
    second !== undefined &&
    third !== undefined &&
    fourth !== undefined
  ) {
    return checkedParts(first, second, third, fourth);
  }

  throw formatInvalid();
}

function decryptWith(key: Buffer, parts: StoredParts): string | null {
  const decipher = createDecipheriv(ENCRYPTION_ALGORITHM, key, parts.iv, {
    authTagLength: AUTH_TAG_BYTES,
  });

  decipher.setAuthTag(parts.authTag);

  try {
    return Buffer.concat([
      decipher.update(parts.payload),
      decipher.final(),
    ]).toString("utf-8");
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

    if (plain !== null) {
      return plain;
    }
  }

  throw new ApiHttpError(500, "Stored tenant API key decryption failed.");
}

export function isUnderCurrentResendKey(encryptedApiKey: string): boolean {
  const [current] = heldKeys();
  const parts = encryptedApiKey.split(":");

  return parts[0] === "v2" && parts.length === 5 && parts[1] === current.id;
}
