import { getAuthContext } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

import type { Json } from "@asym/database/types";

const deleteMediaAssetBodySchema = z
  .object({
    assetId: z.guid().transform((value) => value.toLowerCase()),
  })
  .strict();

const deleteRpcPayloadSchema = z.object({
  asset_id: z.string(),
  deleted_at: z.string(),
  purge_after: z.string(),
  already_deleted: z.unknown().optional(),
});

interface DeletedMediaAsset {
  assetId: string;
  deletedAt: string;
  purgeAfter: string;
  alreadyDeleted: boolean;
}

function parseDeleteRpcPayload(data: Json): DeletedMediaAsset {
  const parsed = deleteRpcPayloadSchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Failed to delete media asset");
  }

  return {
    assetId: parsed.data.asset_id,
    deletedAt: parsed.data.deleted_at,
    purgeAfter: parsed.data.purge_after,
    alreadyDeleted: Boolean(parsed.data.already_deleted),
  };
}

export function createDeleteMediaPost(readAuth: typeof getAuthContext) {
  return withOperation(
    async ({ auth, request, sessionClient }) => {
      const rawBody = await ensureJsonBody(request);
      const parsed = deleteMediaAssetBodySchema.parse(rawBody);

      const { data, error } = await sessionClient.rpc("delete_media_asset", {
        p_tenant_id: auth.tenantId,
        p_asset_id: parsed.assetId,
      });

      if (error) {
        if (error.code === "P0002") {
          throw new ApiHttpError(404, "Media asset not found");
        }

        if (error.code === "22004" || error.code === "22023") {
          throw new ApiHttpError(400, error.message);
        }

        if (error.code === "42501") {
          throw new ApiHttpError(403, "Forbidden");
        }

        if (error.code === "55006") {
          throw new ApiHttpError(
            409,
            "This media asset is used by a live published page or profile and cannot be deleted.",
          );
        }

        if (error.code === "55P03") {
          throw new ApiHttpError(
            409,
            "This media asset is currently being cleaned up. Please try again in a moment.",
          );
        }

        throw new ApiHttpError(500, "Failed to delete media asset");
      }

      const deleted = parseDeleteRpcPayload(data);

      return NextResponse.json(
        {
          assetId: deleted.assetId,
          status: "deleted",
          deletedAt: deleted.deletedAt,
          purgeAfter: deleted.purgeAfter,
          alreadyDeleted: deleted.alreadyDeleted,
        },
        { status: 200 },
      );
    },
    {
      capability: "web_studio.edit",
      roleClasses: ["staff"],
    },
    { readAuth },
  );
}

export const POST = createDeleteMediaPost(getAuthContext);
