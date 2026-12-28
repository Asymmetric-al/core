import {
  getAuthContext,
  hasContextCapability,
  requestScopeOf,
  requireAuth,
} from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import type { ImageUploadDependencies } from "./image";
import { assertUploadSession, readForm, validateImageFile } from "./image";
import { logStagingFailure } from "./staging-failure-log";
import { isEditorImagePurpose } from "../editor-images/key";
import { commandClient } from "../posts/command-client";
import { ApiHttpError, toErrorResponse } from "../shared/http-errors";
import { createRequestSessionClient } from "../shared/request-session-client";
import {
  isAllowedMediaMimeType,
  MEDIA_BUCKET,
} from "../storage/media-constants";
import { finalizeMediaUpload, issueSignedUpload } from "../storage/media-store";

function rejectedUpload(cause: unknown) {
  return { data: null, error: cause };
}

export async function uploadEditorImage(
  request: Request,
  dependencies: ImageUploadDependencies,
) {
  try {
    assertUploadSession(request);
    const ctx = await dependencies.readAuth(request);
    requireAuth(ctx);

    const client = await dependencies.openSession(request, requestScopeOf(ctx));

    const form = await readForm(request);
    const purpose = form.get("purpose");

    if (!isEditorImagePurpose(purpose)) {
      throw new ApiHttpError(
        400,
        "Image purpose must be care-thread or care-note.",
      );
    }

    if (!hasContextCapability(ctx, "care.access") || !ctx.tenantId) {
      throw new ApiHttpError(403, "Forbidden");
    }

    const file = await validateImageFile(form.get("file"));

    if (!isAllowedMediaMimeType(file.type)) {
      throw new ApiHttpError(415, "Unsupported image type.");
    }

    const sessionClient = commandClient(client);

    const { data: assetId, error } = await sessionClient.rpc(
      "start_care_media_upload",
      {
        p_tenant_id: ctx.tenantId,
        p_purpose: purpose,
        p_byte_size: file.size,
        p_mime_type: file.type,
      },
    );

    if (error?.code === "42501") {
      throw new ApiHttpError(403, "Forbidden");
    }

    const parsedAssetId = z.string().safeParse(assetId);

    if (error || !parsedAssetId.success) {
      throw new ApiHttpError(500, "Could not start the image upload.");
    }

    const validAssetId = parsedAssetId.data;
    const signed = await dependencies.issue(ctx, { assetId: validAssetId });

    const staged = await client.storage
      .from(MEDIA_BUCKET)
      .uploadToSignedUrl(signed.stagingPath, signed.token, file, {
        contentType: file.type,
        upsert: false,
      })
      .catch(rejectedUpload);

    if (staged.error || !staged.data) {
      logStagingFailure("care", staged.error, signed);
      throw new ApiHttpError(502, "Could not store the image.");
    }

    await dependencies.finalize(ctx, {
      assetId: validAssetId,
      lane: "care",
      sessionClient,
      signal: request.signal,
    });
    const path = `/api/media/${validAssetId}`;

    return NextResponse.json({ url: path, path }, { status: 201 });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export function adminPOST(request: Request) {
  return uploadEditorImage(request, {
    readAuth: getAuthContext,
    openSession: createRequestSessionClient,
    issue: issueSignedUpload,
    finalize: finalizeMediaUpload,
  });
}
