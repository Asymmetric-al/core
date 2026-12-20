import { ownApiFetch } from "@asym/database/own-api";
import { clientEnv } from "@asym/env";

export interface CloudinaryUploadResponse {
  public_id: string;
  version: number;
  signature: string;
  width: number;
  height: number;
  format: string;
  resource_type: string;
  created_at: string;
  bytes: number;
  type: string;
  url: string;
  secure_url: string;
  folder?: string;
  context?: unknown;
}

interface CloudinarySignaturePayload {
  signature: string;
  timestamp: string | number;
  apiKey: string;
  cloudName: string;
  folder?: string;
  context?: string;
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isNumber(value: unknown): value is number {
  return typeof value === "number";
}

function isSignatureErrorCandidate(
  value: unknown,
): value is { error?: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCloudinaryErrorCandidate(
  value: unknown,
): value is { error?: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErrorMessageCandidate(
  value: unknown,
): value is { message?: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSignatureErrorPayload(value: unknown): value is { error?: string } {
  return (
    isSignatureErrorCandidate(value) &&
    (value.error === undefined || isString(value.error))
  );
}

function isCloudinaryErrorPayload(
  value: unknown,
): value is { error?: { message?: string } } {
  return (
    isCloudinaryErrorCandidate(value) &&
    (value.error === undefined ||
      (isErrorMessageCandidate(value.error) &&
        (value.error.message === undefined || isString(value.error.message))))
  );
}

function isSignatureCandidate(value: unknown): value is {
  signature?: unknown;
  timestamp?: unknown;
  apiKey?: unknown;
  cloudName?: unknown;
  folder?: unknown;
  context?: unknown;
} {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSignaturePayload(
  value: unknown,
): value is CloudinarySignaturePayload {
  return (
    isSignatureCandidate(value) &&
    isString(value.signature) &&
    (isString(value.timestamp) || isNumber(value.timestamp)) &&
    isString(value.apiKey) &&
    isString(value.cloudName) &&
    (value.folder === undefined || isString(value.folder)) &&
    (value.context === undefined || isString(value.context))
  );
}

function isCloudinaryUploadCandidate(value: unknown): value is {
  public_id?: unknown;
  version?: unknown;
  signature?: unknown;
  width?: unknown;
  height?: unknown;
  format?: unknown;
  resource_type?: unknown;
  created_at?: unknown;
  bytes?: unknown;
  type?: unknown;
  url?: unknown;
  secure_url?: unknown;
  folder?: unknown;
  context?: unknown;
} {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCloudinaryUploadResponse(
  value: unknown,
): value is CloudinaryUploadResponse {
  return (
    isCloudinaryUploadCandidate(value) &&
    isString(value.public_id) &&
    isNumber(value.version) &&
    isString(value.signature) &&
    isNumber(value.width) &&
    isNumber(value.height) &&
    isString(value.format) &&
    isString(value.resource_type) &&
    isString(value.created_at) &&
    isNumber(value.bytes) &&
    isString(value.type) &&
    isString(value.url) &&
    isString(value.secure_url) &&
    (value.folder === undefined || isString(value.folder))
  );
}

/**
 * Uploads a file directly to Cloudinary using a signed request.
 * The signature is requested from the current app's
 * `/api/upload/cloudinary/signature` route so the API secret stays server-side.
 * No app currently serves that route (it was deleted in 217777eda), so this
 * call fails whenever `NEXT_PUBLIC_CLOUDINARY_ENABLED` is on.
 */
export async function uploadToCloudinary(
  file: Blob | File,
  options: { folder?: string; purpose?: string } = {},
): Promise<CloudinaryUploadResponse> {
  const signatureResponse = await ownApiFetch(
    "/api/upload/cloudinary/signature",
    {
      method: "POST",
      body: JSON.stringify(options),
      headers: {
        "Content-Type": "application/json",
      },
    },
  );

  if (!signatureResponse.ok) {
    const errorBody: unknown = await signatureResponse.json();

    throw new Error(
      (isSignatureErrorPayload(errorBody) ? errorBody.error : undefined) ||
        "Failed to get Cloudinary signature",
    );
  }

  const rawSignature: unknown = await signatureResponse.json();

  if (!isSignaturePayload(rawSignature)) {
    throw new Error("Invalid Cloudinary signature response");
  }

  const { signature, timestamp, apiKey, cloudName, folder, context } =
    rawSignature;

  const formData = new FormData();
  formData.append("file", file);
  formData.append("api_key", apiKey);
  formData.append("timestamp", String(timestamp));
  formData.append("signature", signature);

  if (folder) {
    formData.append("folder", folder);
  }

  if (context) {
    formData.append("context", context);
  }

  const uploadResponse = await fetch(
    `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
    {
      method: "POST",
      body: formData,
    },
  );

  if (!uploadResponse.ok) {
    const errorBody: unknown = await uploadResponse.json();

    throw new Error(
      (isCloudinaryErrorPayload(errorBody)
        ? errorBody.error?.message
        : undefined) || "Cloudinary upload failed",
    );
  }

  const uploaded: unknown = await uploadResponse.json();

  if (!isCloudinaryUploadResponse(uploaded)) {
    throw new Error("Invalid Cloudinary upload response");
  }

  return uploaded;
}

export const isCloudinaryEnabled = clientEnv.NEXT_PUBLIC_CLOUDINARY_ENABLED;
