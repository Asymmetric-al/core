import { NextResponse } from "next/server";
import { z } from "zod";

import { normalizesToNothing } from "../../admin/workers/safety-text";
import { provesRollback } from "../../shared/command-outcome";
import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const NO_STORE = { "Cache-Control": "private, no-store" };

const containMediaAssetBodySchema = z
  .object({
    assetId: z.guid().transform((value) => value.toLowerCase()),
    reason: z.string().min(1).max(500),
  })
  .strict();

function parseContainRpcPayload(data: unknown): {
  assetId: string;
  containedAt: string;
} {
  if (!data || typeof data !== "object") {
    throw new ApiHttpError(500, "Failed to contain media asset");
  }

  const record = data as Record<string, unknown>;

  if (
    typeof record.asset_id !== "string" ||
    typeof record.contained_at !== "string"
  ) {
    throw new ApiHttpError(500, "Failed to contain media asset");
  }

  return {
    assetId: record.asset_id.toLowerCase(),
    containedAt: record.contained_at,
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

    const { data, error } = await (
      sessionClient as unknown as {
        rpc: (
          name: "contain_media_asset",
          params: Record<string, unknown>,
        ) => Promise<{
          data: unknown;
          error: { code?: string; message?: string } | null;
        }>;
      }
    ).rpc("contain_media_asset", {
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
