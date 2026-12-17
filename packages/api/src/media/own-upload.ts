import { AsyncLocalStorage } from "node:async_hooks";
import {
  WORKER_RECORD_NOT_SET_UP,
  WORKER_RECORD_NOT_SET_UP_MESSAGE,
} from "@asym/database/worker-record-state";
import { NextResponse } from "next/server";
import { z } from "zod";

import { commandClient, isWorkerRecordNotSetUp } from "../posts/command-client";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";
import {
  MEDIA_ALLOWED_MIME_TYPES,
  MEDIA_MAX_BYTES,
} from "../storage/media-constants";
import { finalizeMediaUpload, issueSignedUpload } from "../storage/media-store";

import type { CommandRefusal } from "../posts/command-client";
import type { Json } from "@asym/database/types";

const defaultUploads = Object.freeze({
  issueSignedUpload,
  finalizeMediaUpload,
});

const uploadScope = new AsyncLocalStorage<typeof defaultUploads>();

export function runWithOwnMediaUploads<T>(
  uploads: typeof defaultUploads,
  run: () => T,
): T {
  return uploadScope.run(uploads, run);
}

function ownMediaUploads() {
  return uploadScope.getStore() ?? defaultUploads;
}

const NOT_STORED = "The image could not be stored.";

const startedAssetSchema = z.object({
  asset_id: z.string(),
});

const startBody = z
  .object({
    byteSize: z.number().int().min(1).max(MEDIA_MAX_BYTES),
    mimeType: z.enum(MEDIA_ALLOWED_MIME_TYPES),
  })
  .strict();

const finalizeBody = z
  .object({
    assetId: z.guid().transform((value) => value.toLowerCase()),
  })
  .strict();

function refused(error: CommandRefusal): never {
  if (isWorkerRecordNotSetUp(error)) {
    throw new ApiHttpError(
      409,
      WORKER_RECORD_NOT_SET_UP_MESSAGE,
      undefined,
      WORKER_RECORD_NOT_SET_UP,
    );
  }

  if (error.code === "22023") {
    throw new ApiHttpError(400, error.message ?? NOT_STORED);
  }

  if (error.code === "42501") {
    throw new ApiHttpError(403, "Forbidden");
  }

  throw new ApiHttpError(500, NOT_STORED);
}

function startedAsset(data: Json | undefined): string {
  const parsed = startedAssetSchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, NOT_STORED);
  }

  return parsed.data.asset_id;
}

export const startPOST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const body = startBody.parse(await ensureJsonBody(request));

    const { data, error } = await commandClient(sessionClient).rpc(
      "start_own_media_upload",
      {
        p_tenant_id: auth.tenantId,
        p_byte_size: body.byteSize,
        p_mime_type: body.mimeType,
      },
    );

    if (error) {
      refused(error);
    }

    const signed = await ownMediaUploads().issueSignedUpload(auth, {
      assetId: startedAsset(data),
    });

    return NextResponse.json(
      { assetId: signed.assetId, signedUrl: signed.signedUrl },
      { status: 201 },
    );
  },
  { roleClasses: ["missionary"] },
);

export const finalizePOST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const { assetId } = finalizeBody.parse(await ensureJsonBody(request));

    const { error } = await commandClient(sessionClient).rpc(
      "admit_own_media_finalize",
      { p_tenant_id: auth.tenantId, p_asset_id: assetId },
    );

    if (error) {
      refused(error);
    }

    const asset = await ownMediaUploads().finalizeMediaUpload(auth, {
      assetId,
      lane: "ministry",
      sessionClient: commandClient(sessionClient),
      signal: request.signal,
    });

    return NextResponse.json({ assetId: asset.id }, { status: 200 });
  },
  { roleClasses: ["missionary"] },
);
