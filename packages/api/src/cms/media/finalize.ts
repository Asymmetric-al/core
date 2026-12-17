import { getAuthContext } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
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

      const asset = await finalize(auth, {
        assetId: parsed.assetId,
        lane: "cms",
        signal: request.signal,
      });

      return NextResponse.json({ asset }, { status: 200 });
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
