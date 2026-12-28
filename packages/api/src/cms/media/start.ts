import { getAuthContext } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import { ApiHttpError, readJsonBodyOrNull } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { issueSignedUpload, probeCmsUpload } from "../../storage/media-store";
import { declaration } from "./receipt";
import { readCmsUploads } from "./reads";

const requestSchema = declaration
  .extend({
    operationId: z.guid().transform((value) => value.toLowerCase()),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

const previousRequest = declaration.omit({ details: true }).strict();

const resultSchema = z.union([
  z.object({ outcome: z.literal("limit") }),
  declaration.extend({
    assetId: z.guid(),
    operationId: z.guid(),
    outcome: z.enum(["created", "replay", "closed", "conflict"]),
  }),
]);

export function createStartMediaPost(
  readAuth: typeof getAuthContext,
  sign: typeof issueSignedUpload,
) {
  return withOperation(
    async ({ auth, request, sessionClient }) => {
      const body = await readJsonBodyOrNull(request);
      const validated = requestSchema.safeParse(body);

      if (!validated.success) {
        if (previousRequest.safeParse(body).success) {
          throw new ApiHttpError(
            409,
            "This page is out of date. Reload it, then choose the image again.",
          );
        }

        throw new ApiHttpError(400, "Check the image and its details.");
      }

      const parsed = validated.data;

      const { data, error } = await sessionClient.rpc(
        "start_cms_media_upload",
        {
          p_tenant_id: auth.tenantId,
          p_operation_id: parsed.operationId,
          p_byte_size: parsed.byteSize,
          p_mime_type: parsed.mimeType,
          p_sha256: parsed.sha256,
          p_details: parsed.details,
        },
      );

      if (error) {
        if (error.code === "22023" || error.code === "23514") {
          throw new ApiHttpError(400, "Check the image and its details.");
        }

        throw new ApiHttpError(
          error.code === "42501" ? 403 : 503,
          "We couldn’t confirm the upload.",
        );
      }

      const result = resultSchema.safeParse(data);

      if (!result.success) {
        throw new ApiHttpError(503, "We couldn’t confirm the upload.");
      }

      const started = result.data;

      if (started.outcome === "limit") {
        throw new ApiHttpError(
          409,
          "Finish or stop an earlier upload before starting another.",
        );
      }

      const { assetId, operationId } = started;

      if (started.outcome === "conflict") {
        return NextResponse.json(
          {
            error: "The file or its details have changed.",
            original: declaration.parse(started),
            requested: declaration.parse(parsed),
          },
          { status: 409 },
        );
      }

      if (operationId !== parsed.operationId || started.outcome === "closed") {
        throw new ApiHttpError(409, "Check the upload before continuing.");
      }

      if (
        started.outcome === "replay" &&
        (await probeCmsUpload(auth, assetId)) !== "waiting"
      ) {
        throw new ApiHttpError(
          409,
          "Check the upload before sending the image again.",
        );
      }

      const signed = await sign(auth, { assetId });

      const [current] = await readCmsUploads(sessionClient, auth.tenantId, {
        assetId,
        operationId,
      });

      if (
        current?.status !== "uploading" ||
        current.assetId !== signed.assetId ||
        current.operationId !== operationId
      ) {
        throw new ApiHttpError(409, "Check the upload before continuing.");
      }

      return NextResponse.json(
        {
          ...signed,
          status: "uploading",
          declaredByteSize: started.byteSize,
          declaredMimeType: started.mimeType,
        },
        { status: 201, headers: { "Cache-Control": "private, no-store" } },
      );
    },
    { capability: "web_studio.edit", roleClasses: ["staff"] },
    { readAuth },
  );
}

export const POST = createStartMediaPost(getAuthContext, issueSignedUpload);
