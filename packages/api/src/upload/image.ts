import {
  getAuthContext,
  requestScopeOf,
  hasContextRoleClass,
  requireAuth,
} from "@asym/auth/context";
import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  extensionForImageType,
  IMAGE_TOO_LARGE,
  isProfileImageType,
  matchesImageSignature,
  MAX_PROFILE_IMAGE_BYTES,
  readForm,
} from "./image-format";
import type { ProfileImageType } from "./image-format";
import { commandClient } from "../posts/command-client";
import {
  ApiHttpError,
  ApiResponseContractError,
  toErrorResponse,
} from "../shared/http-errors";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../shared/request-session-client";
import type { RequestSessionClient } from "../shared/request-session-client";
import { MEDIA_BUCKET } from "../storage/media-constants";
import { finalizeMediaUpload, issueSignedUpload } from "../storage/media-store";

export {
  extensionForImageType,
  IMAGE_TOO_LARGE,
  isProfileImageType,
  matchesImageSignature,
  MAX_PROFILE_IMAGE_BYTES,
  MAX_UPLOAD_BODY_BYTES,
  MULTIPART_OVERHEAD_ALLOWANCE_BYTES,
  readForm,
  type ProfileImageType,
} from "./image-format";

const PROFILES_BUCKET = "profiles";
const UPLOAD_FAILED = "Image upload failed.";

export type ProfileImagePurpose = "avatars" | "covers";

/** The form's `path` names the purpose; it never becomes part of the key. */
export function parseUploadPurpose(
  value: FormDataEntryValue | null,
): ProfileImagePurpose {
  if (value === "avatars" || value === "covers") {
    return value;
  }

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

const donorAvatarUploadResultSchema = z.object({
  asset_id: z.string().min(1),
});

function isTypedProfileImageFile(
  file: File,
): file is File & { type: ProfileImageType } {
  return isProfileImageType(file.type);
}

export async function validateImageFile(
  value: FormDataEntryValue | null,
): Promise<File & { type: ProfileImageType }> {
  if (!(value instanceof File)) {
    throw new ApiHttpError(400, "Image file is required.");
  }

  if (!isTypedProfileImageFile(value)) {
    throw new ApiHttpError(415, "Unsupported image type.");
  }

  if (value.size > MAX_PROFILE_IMAGE_BYTES) {
    throw new ApiHttpError(413, IMAGE_TOO_LARGE);
  }

  const head = new Uint8Array(await value.slice(0, 12).arrayBuffer());

  if (!matchesImageSignature(head, value.type)) {
    throw new ApiHttpError(415, "Image content does not match its type.");
  }

  return value;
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

  if (failed) {
    throw new ApiResponseContractError(502, UPLOAD_FAILED);
  }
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

export interface ImageUploadDependencies {
  readAuth: typeof getAuthContext;
  openSession: typeof createRequestSessionClient;
  issue: (
    ...args: Parameters<typeof issueSignedUpload>
  ) => Promise<
    Pick<Awaited<ReturnType<typeof issueSignedUpload>>, "stagingPath" | "token">
  >;
  finalize: (
    ...args: Parameters<typeof finalizeMediaUpload>
  ) => Promise<Pick<Awaited<ReturnType<typeof finalizeMediaUpload>>, "id">>;
}

export async function uploadImage(
  request: Request,
  dependencies: ImageUploadDependencies,
) {
  try {
    assertUploadSession(request);
    const ctx = await dependencies.readAuth(request);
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

    const client = await dependencies.openSession(request, requestScopeOf(ctx));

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

    const parsedStart = donorAvatarUploadResultSchema.safeParse(started);

    if (!parsedStart.success) {
      throw new ApiResponseContractError(502, UPLOAD_FAILED);
    }

    const assetId = parsedStart.data.asset_id;

    const signed = await dependencies.issue(ctx, { assetId });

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

    const asset = await dependencies.finalize(ctx, {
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

export function POST(request: Request) {
  return uploadImage(request, {
    readAuth: getAuthContext,
    openSession: createRequestSessionClient,
    issue: issueSignedUpload,
    finalize: finalizeMediaUpload,
  });
}
