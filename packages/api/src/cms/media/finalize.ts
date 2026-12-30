import { getAuthContext } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { PictureProgressError } from "../../storage/picture-preparation";
import { finalizeMediaUpload } from "../../storage/media-store";

const finalizeMediaUploadBodySchema = z
  .object({
    assetId: z.guid().transform((value) => value.toLowerCase()),
  })
  .strict();

export function createFinalizeMediaPost(
  readAuth: typeof getAuthContext,
  finalize: typeof finalizeMediaUpload,
) {
  return withOperation(
    async ({ auth, request }) => {
      const rawBody = await ensureJsonBody(request);
      const parsed = finalizeMediaUploadBodySchema.parse(rawBody);

      const headers = { "Cache-Control": "private, no-store" };

      try {
        const asset = await finalize(auth, {
          assetId: parsed.assetId,
          lane: "cms",
          signal: request.signal,
        });

        return NextResponse.json(
          {
            asset: {
              id: asset.id,
              status: asset.status,
              since: asset.preparationStartedAt ?? null,
              reason: null,
              next: "library",
            },
          },
          { headers },
        );
      } catch (error) {
        if (error instanceof PictureProgressError) {
          return NextResponse.json(
            { asset: error.progress },
            { status: error.status, headers },
          );
        }

        throw error;
      }
    },
    {
      capability: "web_studio.edit",
      roleClasses: ["staff"],
    },
    { readAuth },
  );
}

export const POST = createFinalizeMediaPost(
  getAuthContext,
  finalizeMediaUpload,
);
