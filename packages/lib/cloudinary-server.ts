import crypto from "node:crypto";

import { clientEnv, serverEnv } from "@asym/env";

export interface CloudinarySignature {
  signature: string;
  timestamp: number;
  apiKey: string;
  cloudName: string;
  signatureAlgorithm: "sha256";
}

type CloudinarySignatureParam = string | number | boolean | null | undefined;

const UNSIGNED_UPLOAD_KEYS = new Set([
  "file",
  "resource_type",
  "api_key",
  "signature",
  "signature_algorithm",
]);

/**
 * Generates a SHA-256 signature for Cloudinary signed uploads.
 * Follows Cloudinary's alphabetical sorting requirement.
 *
 * Cloudinary accepts SHA-1 and SHA-256 hex digests. `signature_algorithm`
 * configures backend SDK signing; it is not an upload form field
 * (https://cloudinary.com/documentation/authentication_signatures).
 */
export function generateCloudinarySignature(
  params: Record<string, CloudinarySignatureParam>,
): CloudinarySignature {
  const cloudName = clientEnv.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME;
  const apiKey = clientEnv.NEXT_PUBLIC_CLOUDINARY_API_KEY;
  const apiSecret = serverEnv.CLOUDINARY_API_SECRET;

  if (!cloudName || !apiKey || !apiSecret) {
    throw new Error("Cloudinary configuration is missing or incomplete");
  }

  const timestamp = Math.round(Date.now() / 1000);

  const entries: [string, CloudinarySignatureParam][] = Object.entries(
    params,
  ).filter(([key]) => key !== "timestamp");

  entries.push(["timestamp", timestamp]);

  const sortedEntries = entries.sort(([left], [right]) => {
    if (left < right) {
      return -1;
    }

    if (left > right) {
      return 1;
    }

    return 0;
  });

  // Signature string: "key1=value1&key2=value2...apiSecret", skipping
  // UNSIGNED_UPLOAD_KEYS and null/undefined/empty values.
  const signatureString =
    sortedEntries
      .flatMap(([key, value]) =>
        !UNSIGNED_UPLOAD_KEYS.has(key) &&
        value !== undefined &&
        value !== null &&
        value !== ""
          ? [`${key}=${String(value)}`]
          : [],
      )
      .join("&") + apiSecret;

  // Cloudinary validates SHA-1 and SHA-256 digests interchangeably
  // (https://cloudinary.com/documentation/authentication_signatures); use the
  // collision-resistant one.
  const signature = crypto
    .createHash("sha256")
    .update(signatureString)
    .digest("hex");

  return {
    signature,
    timestamp,
    apiKey,
    cloudName,
    signatureAlgorithm: "sha256",
  };
}

export const isCloudinaryEnabled = clientEnv.NEXT_PUBLIC_CLOUDINARY_ENABLED;
