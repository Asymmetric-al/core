import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { pictureUse } from "./picture-use";
import type { PictureAnswer, PictureUse } from "./picture-use";
import { z } from "zod";

import { ApiHttpError } from "../../shared/http-errors";
import { uploadReceipt } from "./receipt";

import type { RequestSessionClient } from "../../shared/request-session-client";

export async function readCmsUploads(
  client: RequestSessionClient,
  tenantId: string,
  filter: { operationId?: string | null; assetId?: string },
) {
  const { data, error } = await client.rpc("cms_media_uploads", {
    p_tenant_id: tenantId,
    p_operation_id: filter.operationId ?? null,
    p_asset_id: filter.assetId ?? null,
  });

  if (error) {
    throw new ApiHttpError(
      error.code === "42501" ? 403 : 503,
      "We can’t check your uploads right now.",
    );
  }

  const receipts = z
    .array(uploadReceipt)
    .max(budgetLimit("picture.statusRows"))
    .safeParse(data);

  if (!receipts.success) {
    throw new ApiHttpError(503, "We can’t check your uploads right now.");
  }

  return receipts.data;
}

export async function readPictureUses(
  client: RequestSessionClient,
  tenantId: string,
  siteId: string | null,
  assets: string[],
) {
  const batchSize = budgetLimit("picture.lookupRows");

  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new ApiHttpError(503, "We couldn’t check these pictures. Try again.");
  }

  const answers: PictureUse[] = [];

  for (let start = 0; start < assets.length; start += batchSize) {
    const { data, error } = await client.rpc("read_cms_picture_uses", {
      p_tenant_id: tenantId,
      p_site_id: siteId,
      p_asset_ids: assets.slice(start, start + batchSize),
    });

    if (error) {
      throw new ApiHttpError(
        error.code === "42501" ? 404 : 503,
        "We couldn’t check these pictures. Try again.",
      );
    }

    answers.push(...z.array(pictureUse).parse(data));
  }

  return answers;
}

export async function recordPictureUse(
  client: RequestSessionClient,
  tenantId: string,
  answer: PictureAnswer,
) {
  const { data, error } = await client.rpc("record_cms_picture_use", {
    p_tenant_id: tenantId,
    p_site_id: answer.siteId,
    p_asset_id: answer.assetId,
    p_expected_revision: answer.revision,
    p_action: answer.action,
    p_reason: answer.action === "withdraw" ? answer.reason : null,
    p_last_day: answer.action === "withdraw" ? null : answer.lastDay,
    p_source: answer.action === "withdraw" ? null : answer.source,
    p_safety: answer.action === "withdraw" ? null : answer.safety,
  });

  if (error) {
    if (error.hint === "picture_changed") {
      throw new ApiHttpError(
        409,
        "The answers changed. Review the latest answers before trying again.",
      );
    }

    throw new ApiHttpError(
      error.code === "42501" ? 404 : 503,
      "We couldn’t save these answers. Try again.",
    );
  }

  return pictureUse.parse(data);
}
