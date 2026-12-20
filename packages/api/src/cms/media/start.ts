import { getAuthContext } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import {
  MEDIA_ALLOWED_MIME_TYPES,
  MEDIA_MAX_BYTES,
} from "../../storage/media-constants";
import { issueSignedUpload } from "../../storage/media-store";

import type { Json } from "@asym/database/types";

const startMediaUploadBodySchema = z
  .object({
    byteSize: z.number().int().min(1).max(MEDIA_MAX_BYTES),
    mimeType: z.enum(MEDIA_ALLOWED_MIME_TYPES),
  })
  .strict();

const startRpcPayloadSchema = z.object({
  asset_id: z.string(),
  declared_byte_size: z.union([z.number(), z.string()]).optional(),
  declared_mime_type: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

interface StartedMediaUpload {
  assetId: string;
  declaredByteSize: number;
  declaredMimeType: string;
}

function parseStartRpcPayload(data: Json): StartedMediaUpload {
  const parsed = startRpcPayloadSchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Failed to start media upload");
  }

  return {
    assetId: parsed.data.asset_id,
    declaredByteSize: Number(parsed.data.declared_byte_size),
    declaredMimeType: String(parsed.data.declared_mime_type),
  };
}

export function createStartMediaPost(
  readAuth: typeof getAuthContext,
  sign: typeof issueSignedUpload,
) {
  return withOperation(
    async ({ auth, request, sessionClient }) => {
      const rawBody = await ensureJsonBody(request);
      const parsed = startMediaUploadBodySchema.parse(rawBody);

      const { data, error } = await sessionClient.rpc("start_media_upload", {
        p_tenant_id: auth.tenantId,
        p_byte_size: parsed.byteSize,
        p_mime_type: parsed.mimeType,
      });

      if (error) {
        if (error.code === "22023" || error.code === "22004") {
          throw new ApiHttpError(400, error.message);
        }

        if (error.code === "42501") {
          throw new ApiHttpError(403, "Forbidden");
        }

        throw new ApiHttpError(500, "Failed to start media upload");
      }

      const started = parseStartRpcPayload(data);

      const signed = await sign(auth, {
        assetId: started.assetId,
      });

      return NextResponse.json(
        {
          assetId: signed.assetId,
          stagingPath: signed.stagingPath,
          token: signed.token,
          signedUrl: signed.signedUrl,
          status: "uploading",
          declaredByteSize: started.declaredByteSize,
          declaredMimeType: started.declaredMimeType,
        },
        { status: 201 },
      );
    },
    {
      capability: "web_studio.edit",
      roleClasses: ["staff"],
    },
    { readAuth },
  );
}

export const POST = createStartMediaPost(getAuthContext, issueSignedUpload);
