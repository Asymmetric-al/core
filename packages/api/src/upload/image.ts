import {
  getAuthContext,
  requestScopeOf,
  hasContextRoleClass,
  requireAuth,
} from "@asym/auth/context";
import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { MAX_FUNCTION_IMAGE_BYTES } from "@asym/lib/image-utils";
import { NextResponse } from "next/server";

import { commandClient } from "../posts/command-client";
import {
  ApiHttpError,
  ApiResponseContractError,
  toErrorResponse,
} from "../shared/http-errors";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
  type RequestSessionClient,
} from "../shared/request-session-client";
import { MEDIA_BUCKET } from "../storage/media-constants";
import { finalizeMediaUpload, issueSignedUpload } from "../storage/media-store";

/** Cap on the cropped upload the control sends, not the source photo (#2308 OQ1). */
export const MAX_PROFILE_IMAGE_BYTES = MAX_FUNCTION_IMAGE_BYTES;
/**
 * Multipart framing on top of the file: boundary lines, part headers (with the
 * client's filename) and the small `path`/`bucket` fields. A real crop form
 * needs well under 1 KiB; 64 KiB leaves room for long encoded filenames while
 * keeping the buffered body bounded. The file part itself is still capped at
 * exactly MAX_PROFILE_IMAGE_BYTES by validateImageFile.
 */
export const MULTIPART_OVERHEAD_ALLOWANCE_BYTES = 64 * 1024;
/** Most request-body bytes read before the multipart form is parsed. */
export const MAX_UPLOAD_BODY_BYTES =
  MAX_PROFILE_IMAGE_BYTES + MULTIPART_OVERHEAD_ALLOWANCE_BYTES;
const PROFILES_BUCKET = "profiles";
const UPLOAD_FAILED = "Image upload failed.";
export const IMAGE_TOO_LARGE = "Image file must be 4 MB or smaller.";

const EXTENSION_BY_TYPE = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
} as const;

export type ProfileImageType = keyof typeof EXTENSION_BY_TYPE;
export type ProfileImagePurpose = "avatars" | "covers";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

function startsWith(bytes: Uint8Array, expected: number[], offset = 0) {
  return (
    bytes.length >= offset + expected.length &&
    expected.every((byte, index) => bytes[offset + index] === byte)
  );
}

export function isProfileImageType(type: string): type is ProfileImageType {
  return Object.hasOwn(EXTENSION_BY_TYPE, type);
}

export function extensionForImageType(type: ProfileImageType): string {
  return EXTENSION_BY_TYPE[type];
}

/** True when the leading bytes are the file signature of the declared type. */
export function matchesImageSignature(
  bytes: Uint8Array,
  type: ProfileImageType,
): boolean {
  switch (type) {
    case "image/jpeg":
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    case "image/png":
      return startsWith(bytes, PNG_SIGNATURE);
    case "image/gif":
      return (
        startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"))
      );
    case "image/webp":
      return (
        startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)
      );
  }
}

/** The form's `path` names the purpose; it never becomes part of the key. */
export function parseUploadPurpose(
  value: FormDataEntryValue | null,
): ProfileImagePurpose {
  if (value === "avatars" || value === "covers") return value;
  throw new ApiHttpError(400, "Upload path must be avatars or covers.");
}

/** Object key from the caller's auth context only (#2308 OQ4). */
export function buildProfileImageKey(input: {
  purpose: ProfileImagePurpose;
  tenantId: string;
  userId: string;
  type: ProfileImageType;
}): string {
  return `${input.purpose}/${input.tenantId}/${input.userId}/${crypto.randomUUID()}.${extensionForImageType(input.type)}`;
}

function assertProfilesBucket(value: FormDataEntryValue | null) {
  if (value !== null && value !== PROFILES_BUCKET) {
    throw new ApiHttpError(400, "Unsupported storage bucket.");
  }
}

export async function validateImageFile(
  value: FormDataEntryValue | null,
): Promise<File & { type: ProfileImageType }> {
  if (!(value instanceof File)) {
    throw new ApiHttpError(400, "Image file is required.");
  }
  if (!isProfileImageType(value.type)) {
    throw new ApiHttpError(415, "Unsupported image type.");
  }
  if (value.size > MAX_PROFILE_IMAGE_BYTES) {
    throw new ApiHttpError(413, IMAGE_TOO_LARGE);
  }
  const head = new Uint8Array(await value.slice(0, 12).arrayBuffer());
  if (!matchesImageSignature(head, value.type)) {
    throw new ApiHttpError(415, "Image content does not match its type.");
  }
  return value as File & { type: ProfileImageType };
}

/** Rejects a declared oversize body before any of it is read. */
function assertDeclaredLengthWithinCap(request: Request) {
  const declared = request.headers.get("content-length")?.trim();
  if (
    declared &&
    /^\d+$/.test(declared) &&
    Number(declared) > MAX_UPLOAD_BODY_BYTES
  ) {
    throw new ApiHttpError(413, IMAGE_TOO_LARGE);
  }
}

/**
 * Reads at most MAX_UPLOAD_BODY_BYTES, whatever Content-Length says, and
 * cancels the stream once a chunk pushes the total past the cap.
 */
async function readCappedBody(
  request: Request,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_UPLOAD_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new ApiHttpError(413, IMAGE_TOO_LARGE);
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof ApiHttpError) throw error;
    throw new ApiHttpError(400, "Invalid form data.");
  } finally {
    reader.releaseLock();
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

export async function readForm(request: Request): Promise<FormData> {
  assertDeclaredLengthWithinCap(request);
  const body = await readCappedBody(request);
  try {
    return await new Response(body, {
      headers: { "content-type": request.headers.get("content-type") ?? "" },
    }).formData();
  } catch {
    throw new ApiHttpError(400, "Invalid form data.");
  }
}

export type StorageBucket = ReturnType<RequestSessionClient["storage"]["from"]>;

/** Writes once (`upsert: false`); storage detail stays server-side. */
export async function uploadOnce(
  storage: StorageBucket,
  path: string,
  file: File & { type: ProfileImageType },
) {
  let failed: boolean;
  try {
    const { error } = await storage.upload(path, file, {
      contentType: file.type,
      upsert: false,
    });
    failed = Boolean(error);
  } catch {
    failed = true;
  }
  if (failed) throw new ApiResponseContractError(502, UPLOAD_FAILED);
}

export function assertUploadSession(request: Request): void {
  const { url, key } = getSupabasePublicConfig();
  if (!url || !key) {
    throw new ApiHttpError(503, "Image upload is not configured.");
  }
  if (!requestCarriesSupabaseSession(request)) {
    throw new ApiHttpError(401, "Unauthorized");
  }
}

export async function POST(request: Request) {
  try {
    assertUploadSession(request);
    const ctx = await getAuthContext(request);
    requireAuth(ctx);

    const form = await readForm(request);
    const purpose = parseUploadPurpose(form.get("path"));
    assertProfilesBucket(form.get("bucket"));
    if (purpose === "covers") {
      throw new ApiHttpError(
        403,
        "Cover photos are not supported on this upload endpoint.",
      );
    }
    if (!hasContextRoleClass(ctx, "donor")) {
      throw new ApiHttpError(
        403,
        "Donor access is required to upload an avatar.",
      );
    }
    const file = await validateImageFile(form.get("file"));
    if (file.type === "image/gif") {
      throw new ApiHttpError(415, "Use a JPG, PNG, or WebP image.");
    }

    const client = await createRequestSessionClient(
      request,
      requestScopeOf(ctx),
    );
    const rpcClient = commandClient(client);
    const { data: started, error: startError } = await rpcClient.rpc(
      "start_donor_avatar_upload",
      {
        p_tenant_id: ctx.tenantId,
        p_byte_size: file.size,
        p_mime_type: file.type,
      },
    );
    if (startError) {
      if (startError.code === "22023") {
        throw new ApiHttpError(400, startError.message ?? UPLOAD_FAILED);
      }
      if (startError.code === "42501") {
        throw new ApiHttpError(403, "Forbidden");
      }
      throw new ApiResponseContractError(502, UPLOAD_FAILED);
    }
    const assetId =
      started && typeof started === "object" && "asset_id" in started
        ? (started as { asset_id?: unknown }).asset_id
        : null;
    if (typeof assetId !== "string" || !assetId) {
      throw new ApiResponseContractError(502, UPLOAD_FAILED);
    }

    const signed = await issueSignedUpload(ctx, { assetId });
    const { error: stageError } = await client.storage
      .from(MEDIA_BUCKET)
      .uploadToSignedUrl(signed.stagingPath, signed.token, file, {
        contentType: file.type,
      });
    if (stageError) {
      throw new ApiResponseContractError(502, UPLOAD_FAILED);
    }

    const { error: admitError } = await rpcClient.rpc(
      "admit_donor_avatar_finalize",
      {
        p_tenant_id: ctx.tenantId,
        p_asset_id: assetId,
      },
    );
    if (admitError) {
      if (admitError.code === "42501") {
        throw new ApiHttpError(403, "Forbidden");
      }
      throw new ApiResponseContractError(502, UPLOAD_FAILED);
    }

    const asset = await finalizeMediaUpload(ctx, {
      assetId,
      lane: "donor_avatar",
      sessionClient: rpcClient,
      signal: request.signal,
    });
    const url = `/api/media/${asset.id}`;
    return NextResponse.json(
      { url, path: url, assetId: asset.id },
      { status: 201 },
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}
