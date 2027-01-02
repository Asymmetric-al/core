import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  REASON_MAX,
  WORKERS_CAPABILITY,
  assignmentIdOf,
  isBlank,
  readBody,
  readWorkerRows,
  realPhotoBodySchema,
  realPhotoResultSchema,
  refusal,
  rpcClient,
  sameId,
  withWorkersWrite,
  workerError,
  workersFailure,
  workersOutcomeUnknown,
} from "./contract";
import type { RealPhotoChange, WorkerErrorCode } from "./envelopes";
import { commandClient } from "../../posts/command-client";
import { ApiHttpError, reportOperationFailure } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import type { OperationContext } from "../../shared/with-operation";
import { MEDIA_BUCKET } from "../../storage/media-constants";
import {
  finalizeMediaUpload,
  issueSignedUpload,
} from "../../storage/media-store";
import { readForm, validateImageFile } from "../../upload/image-format";
import type { ImageUploadDependencies } from "../../upload/image";
import {
  logStagingFailure,
  rejectedUpload,
} from "../../upload/staging-failure-log";

const OPERATION = "realPhoto";
const WRITE = { capability: WORKERS_CAPABILITY } as const;

type UploadDependencies = Pick<ImageUploadDependencies, "issue" | "finalize">;

type Caller = Pick<OperationContext, "auth" | "sessionClient" | "requestId">;

const FILE_REFUSALS = new Map<number, WorkerErrorCode>([
  [400, "PHOTO_REQUIRED"],
  [413, "PHOTO_TOO_LARGE"],
  [415, "PHOTO_TYPE"],
]);

function fileRefusal(error: ApiHttpError): NextResponse {
  const code = FILE_REFUSALS.get(error.status);

  if (!code) {
    throw error;
  }

  return workerError(code);
}

async function readPhotoForm(request: Request) {
  let form: FormData;

  try {
    form = await readForm(request);
  } catch (error) {
    if (!(error instanceof ApiHttpError)) {
      throw error;
    }

    return error.status === 400
      ? workerError("INVALID_INPUT")
      : fileRefusal(error);
  }

  const reason = z.string().max(REASON_MAX).safeParse(form.get("reason"));

  if (!reason.success) {
    return workerError("INVALID_INPUT");
  }

  if (isBlank(reason.data)) {
    return workerError("REASON_REQUIRED");
  }

  try {
    const file = await validateImageFile(form.get("file"));

    return file.type === "image/gif"
      ? workerError("PHOTO_TYPE")
      : { file, reason: reason.data };
  } catch (error) {
    if (!(error instanceof ApiHttpError)) {
      throw error;
    }

    return fileRefusal(error);
  }
}

async function partyOf(
  { sessionClient, requestId }: Caller,
  assignmentId: string,
) {
  const read = await readWorkerRows(rpcClient(sessionClient), assignmentId);

  if (!read.ok) {
    return read.error
      ? await refusal(OPERATION, read.error, requestId)
      : await workersFailure(OPERATION, null, requestId);
  }

  const [row] = read.rows;

  return row && read.rows.length === 1
    ? row.party_id
    : workerError("NOT_FOUND");
}

async function setPhoto(
  { auth, sessionClient, requestId }: Caller,
  partyId: string,
  assetId: string | null,
  reason: string,
): Promise<NextResponse> {
  const { data, error } = await rpcClient(sessionClient).rpc(
    "set_worker_real_photo",
    rpcArgs("set_worker_real_photo", {
      p_tenant_id: auth.tenantId,
      p_party_id: partyId,
      p_asset_id: assetId,
      p_reason: reason,
    }),
  );

  if (error) {
    return await refusal(OPERATION, error, requestId);
  }

  const parsed = realPhotoResultSchema.safeParse(data);

  if (
    !parsed.success ||
    !sameId(parsed.data.tenant_id, auth.tenantId) ||
    !sameId(parsed.data.party_id, partyId) ||
    parsed.data.has_real_photo !== (assetId !== null)
  ) {
    return await workersOutcomeUnknown(OPERATION, null, requestId);
  }

  return NextResponse.json({
    hasRealPhoto: parsed.data.has_real_photo,
    changed: parsed.data.changed,
  } satisfies RealPhotoChange);
}

async function storePhoto(
  { issue, finalize }: UploadDependencies,
  { auth, sessionClient, requestId }: Caller,
  assetId: string,
  file: File,
  signal: AbortSignal,
): Promise<NextResponse | null> {
  try {
    const signed = await issue(auth, { assetId });

    const staged = await sessionClient.storage
      .from(MEDIA_BUCKET)
      .uploadToSignedUrl(signed.stagingPath, signed.token, file, {
        contentType: file.type,
        upsert: false,
      })
      .catch(rejectedUpload);

    if (staged.error) {
      logStagingFailure("restricted_identity", staged.error);

      return workerError("PHOTO_NOT_STORED");
    }

    await finalize(auth, {
      assetId,
      lane: "restricted_identity",
      sessionClient: commandClient(sessionClient),
      signal,
    });

    return null;
  } catch (error) {
    if (
      error instanceof ApiHttpError &&
      (error.status === 413 || error.status === 415 || error.status === 422)
    ) {
      return workerError(
        error.status === 413 ? "PHOTO_TOO_LARGE" : "PHOTO_TYPE",
      );
    }

    await reportOperationFailure(
      `admin.workers.${OPERATION}`,
      error,
      requestId,
      503,
    );

    return workerError("PHOTO_NOT_STORED");
  }
}

export function createRealPhotoPost(dependencies: UploadDependencies) {
  return withWorkersWrite(
    withOperation(async (caller, context) => {
      const assignmentId = await assignmentIdOf(context);

      if (!assignmentId) {
        return workerError("NOT_FOUND");
      }

      const form = await readPhotoForm(caller.request);

      if (form instanceof NextResponse) {
        return form;
      }

      const partyId = await partyOf(caller, assignmentId);

      if (partyId instanceof NextResponse) {
        return partyId;
      }

      const { file, reason } = form;

      const { data: assetId, error } = await rpcClient(
        caller.sessionClient,
      ).rpc("start_worker_real_photo_upload", {
        p_tenant_id: caller.auth.tenantId,
        p_party_id: partyId,
        p_byte_size: file.size,
        p_mime_type: file.type,
      });

      if (error) {
        return await refusal(OPERATION, error, caller.requestId);
      }

      const started = z.guid().safeParse(assetId);

      if (!started.success) {
        return await workersFailure(OPERATION, null, caller.requestId);
      }

      return (
        (await storePhoto(
          dependencies,
          caller,
          started.data,
          file,
          caller.request.signal,
        )) ?? (await setPhoto(caller, partyId, started.data, reason))
      );
    }, WRITE),
  );
}

export const POST = createRealPhotoPost({
  issue: issueSignedUpload,
  finalize: finalizeMediaUpload,
});

export const DELETE = withWorkersWrite(
  withOperation(async (caller, context) => {
    const assignmentId = await assignmentIdOf(context);

    if (!assignmentId) {
      return workerError("NOT_FOUND");
    }

    const body = await readBody(caller.request, realPhotoBodySchema);

    if (!body.ok) {
      return body.response;
    }

    if (isBlank(body.data.reason)) {
      return workerError("REASON_REQUIRED");
    }

    const partyId = await partyOf(caller, assignmentId);

    return partyId instanceof NextResponse
      ? partyId
      : await setPhoto(caller, partyId, null, body.data.reason);
  }, WRITE),
);
