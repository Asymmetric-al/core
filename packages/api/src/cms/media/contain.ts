import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { NextResponse } from "next/server";
import { z } from "zod";

import { normalizesToNothing } from "../../admin/workers/safety-text";
import { provesRollback } from "../../shared/command-outcome";
import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

import type { Json } from "@asym/database/types";

const NO_STORE = { "Cache-Control": "private, no-store" };

const containMediaAssetBodySchema = z
  .object({
    assetId: z.guid().transform((value) => value.toLowerCase()),
    reason: z.string().min(1).max(budgetLimit("picture.reasonCharacters")),
  })
  .strict();

const containRpcPayloadSchema = z.object({
  asset_id: z.string(),
  contained_at: z.string(),
});

interface ContainedMediaAsset {
  assetId: string;
  containedAt: string;
}

function parseContainRpcPayload(data: Json): ContainedMediaAsset {
  const parsed = containRpcPayloadSchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Failed to contain media asset");
  }

  return {
    assetId: parsed.data.asset_id.toLowerCase(),
    containedAt: parsed.data.contained_at,
  };
}

export const POST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const rawBody = await ensureJsonBody(request);
    const parsed = containMediaAssetBodySchema.parse(rawBody);

    if (normalizesToNothing(parsed.reason)) {
      throw new ApiHttpError(
        400,
        "A reason is required to contain a media asset.",
      );
    }

    const { data, error } = await sessionClient.rpc("contain_media_asset", {
      p_tenant_id: auth.tenantId,
      p_asset_id: parsed.assetId,
      p_reason: parsed.reason,
    });

    if (error) {
      if (error.code === "P0002") {
        throw new ApiHttpError(404, "Media asset not found");
      }

      if (error.code === "22004" || error.code === "22023") {
        throw new ApiHttpError(400, error.message || "Invalid request");
      }

      if (error.code === "42501") {
        throw new ApiHttpError(403, "Forbidden");
      }

      if (!provesRollback(error.code)) {
        throw new ApiHttpError(
          503,
          "Containment could not be confirmed; retry safely.",
        );
      }

      throw new ApiHttpError(500, "Failed to contain media asset");
    }

    const contained = parseContainRpcPayload(data);

    return NextResponse.json(
      {
        assetId: contained.assetId,
        status: "contained",
        containedAt: contained.containedAt,
      },
      { status: 200, headers: NO_STORE },
    );
  },
  {
    capability: "web_studio.publish",
    roleClasses: ["staff"],
  },
);
