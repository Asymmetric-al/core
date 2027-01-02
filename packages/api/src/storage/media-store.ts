import "server-only";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { createHash } from "node:crypto";

import {
  AssignmentReaderError,
  createRpcAssignmentReader,
} from "@asym/auth/principal";
import { getAdminClient } from "@asym/database/supabase/admin";
import { rpcArgs } from "@asym/database/types";
import type { Database, Json, JsonObject } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  picturePreparation,
  PictureProgressError,
} from "./picture-preparation";
import { imageHeaderType } from "./image-container";
import { createImageTransforms } from "./image-transforms";
import {
  buildMediaMasterKey,
  buildMediaStagingKey,
  buildMediaVariantKey,
  isAllowedMediaMimeType,
  isMediaVariantName,
  MEDIA_ALLOWED_MIME_TYPES,
  MEDIA_BUCKET,
  MEDIA_MAX_BYTES,
  MEDIA_MAX_CONCURRENT_TRANSFORMS,
  MEDIA_MAX_VARIANT_BYTES,
  MEDIA_STATUSES,
  MEDIA_VARIANT_DESCENDING_ORDER,
  MEDIA_VARIANT_WIDTHS,
  selectBoundedVariantWidths,
} from "./media-constants";
import type {
  MediaMimeType,
  MediaStatus,
  MediaVariantName,
} from "./media-constants";
import { ApiHttpError } from "../shared/api-http-error";
import { isRequestSessionClient } from "../shared/request-session-client";

import type {
  PrivateFileCleanup,
  PrivateFileRequest,
  UploadedFile,
} from "./private-file-store";
import type { OpenedFile } from "../files/download";
import { fileKindRule } from "../files/kinds";
import type { FileKind } from "../files/kinds";
import { requireFileUploadsOpen } from "../files/uploads-open";
import type { CommandClient } from "../posts/command-client";
import type { RequestSessionClient } from "../shared/request-session-client";
import type { AuthenticatedContext } from "@asym/auth/context";

let activeMediaTransforms = 0;

const mediaTransformWaiters: {
  grant: () => void;
  cancelled: boolean;
}[] = [];

function createCancelledTransformError(): ApiHttpError {
  return new ApiHttpError(499, "Media finalization cancelled");
}

function releaseMediaTransformSlot(): void {
  while (mediaTransformWaiters.length > 0) {
    const next = mediaTransformWaiters.shift();

    if (next && !next.cancelled) {
      next.grant();

      return;
    }
  }

  activeMediaTransforms -= 1;
}

async function withMediaTransformSlot<T>(
  fn: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    throw createCancelledTransformError();
  }

  if (activeMediaTransforms >= MEDIA_MAX_CONCURRENT_TRANSFORMS) {
    await new Promise<void>((resolve, reject) => {
      const waiter = {
        cancelled: false,
        grant: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
      };

      const onAbort = () => {
        if (waiter.cancelled) {
          return;
        }

        waiter.cancelled = true;
        const idx = mediaTransformWaiters.indexOf(waiter);

        if (idx !== -1) {
          mediaTransformWaiters.splice(idx, 1);
        }

        reject(createCancelledTransformError());
      };

      mediaTransformWaiters.push(waiter);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  } else {
    activeMediaTransforms += 1;
  }

  try {
    if (signal?.aborted) {
      throw createCancelledTransformError();
    }

    return await fn();
  } finally {
    releaseMediaTransformSlot();
  }
}

function createBoundedMediaStream(
  upstream: ReadableStream<unknown>,
  maxBytes: number,
  overflow = new ApiHttpError(
    502,
    "Media variant exceeded maximum byte ceiling",
  ),
): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<unknown> | null = null;
  let totalBytes = 0;

  return new ReadableStream<Uint8Array>({
    start() {
      reader = upstream.getReader();
    },
    async pull(controller) {
      const current = reader;

      if (!current) {
        controller.close();

        return;
      }

      try {
        const { done, value } = await current.read();

        if (reader !== current) {
          return;
        }

        if (done) {
          reader = null;
          current.releaseLock();
          controller.close();

          return;
        }

        if (!(value instanceof Uint8Array)) {
          throw new ApiHttpError(502, "Failed to read media variant");
        }

        totalBytes += value.byteLength;

        if (totalBytes > maxBytes) {
          reader = null;
          await current
            .cancel("Media variant exceeded maximum byte ceiling")
            .catch(() => undefined);
          current.releaseLock();
          controller.error(overflow);

          return;
        }

        controller.enqueue(value);
      } catch (error) {
        if (reader !== current) {
          return;
        }

        reader = null;
        await current.cancel(error).catch(() => undefined);
        current.releaseLock();
        controller.error(error);
      }
    },
    async cancel(reason) {
      const current = reader;
      reader = null;

      if (!current) {
        return;
      }

      await current.cancel(reason).catch(() => undefined);
      current.releaseLock();
    },
  });
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FORMAT_TO_MIME = new Map<string, MediaMimeType>([
  ["jpeg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
]);

type ImageTransforms = ReturnType<typeof createImageTransforms>;

const admittedAuthSchema = z.object({
  isAuthenticated: z.literal(true),
  tenantId: z.string().min(1),
});

const uuidStringSchema = z.string().regex(UUID_RE);

const countNumberSchema = z.union([
  z.number(),
  z.string().regex(/^\d+$/).transform(Number),
]);

const numericOrStringSchema = z.union([z.string(), z.number()]);

const numericCountSchema = z.union([z.number(), z.string()]).transform(Number);

const jsonObjectSchema: z.ZodType<JsonObject> = z.record(
  z.string(),
  z.json().optional(),
);

const storedVariantJsonSchema = z.object({
  key: z.string(),
  width: z.number(),
  height: z.number(),
  byte_size: z.number(),
  mime_type: z.enum(MEDIA_ALLOWED_MIME_TYPES),
});

const partialStoredVariantDigestSchema = z.object({
  key: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  byte_size: z.number().optional(),
  mime_type: z.enum(MEDIA_ALLOWED_MIME_TYPES).optional(),
  sha256: z.string().optional(),
});

const mediaAssetRowSchema = z.object({
  id: uuidStringSchema,
  tenant_id: z.string(),
  status: z.enum(MEDIA_STATUSES),
  declared_byte_size: countNumberSchema,
  declared_mime_type: z.string(),
  mime_type: z.string().nullable(),
  content_hash: z.string().nullable(),
  master_key: z.string().nullable(),
  variants: jsonObjectSchema.nullable(),
  byte_size: countNumberSchema.nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  created_by: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  deleted_at: z.string().nullable(),
  purge_after: z.string().nullable(),
  care_purpose: z.string().nullable().optional(),
  restricted_identity_photo: z.boolean().optional(),
});

const storageErrorSchema = z.object({
  statusCode: numericOrStringSchema.optional(),
  status: numericOrStringSchema.optional(),
  message: z.string().optional(),
  originalError: z
    .object({
      status: numericOrStringSchema.optional(),
    })
    .nullable()
    .optional(),
});

const existsErrorStatusSchema = z.object({
  status: z.number().optional().catch(undefined),
  statusCode: z.number().optional().catch(undefined),
  originalError: z
    .object({
      status: z.number().optional(),
    })
    .nullable()
    .optional()
    .catch(undefined),
});

const prepareUploadOutcomeSchema = z.object({
  outcome: z.string(),
});

const finalizeRpcResultSchema = z.object({
  outcome: z.union([z.string(), z.number(), z.boolean()]).transform(String),
  status: z.string().optional(),
  row: z.json().nullable().optional(),
});

const finalizeGenerationSchema = z.object({
  outcome: z.string().optional(),
  status: z.string().optional(),
  row: z.json().nullable().optional(),
  generation: z.string().optional(),
  master_key: z.string().optional(),
  variants: z.record(z.string(), partialStoredVariantDigestSchema).optional(),
});

const staffMediaAccessRowSchema = z.object({
  tenant_id: z.string(),
  assignment_id: z.string(),
});

const purgeRunOpenSchema = z.object({
  run_id: z.string(),
  fencing_token: z.string(),
});

const abandonedUploadsSchema = z.object({
  abandoned_count: numericCountSchema.catch(0),
});

const purgeClaimIdSchema = z.object({ claim_id: uuidStringSchema });

const purgeClaimPayloadSchema = purgeClaimIdSchema.extend({
  tenant_id: z.string().optional(),
  content_hash: z.string().optional(),
  asset_id: z.string().optional(),
  storage_keys: z.array(z.json()),
  deleted_count: numericCountSchema.nullable().optional(),
  declared_failed_count: numericCountSchema.nullable().optional(),
});

const purgeClaimBatchSchema = z.object({
  scanned: numericCountSchema.catch(0),
  skipped_live_use: numericCountSchema.catch(0),
  skipped_shared: numericCountSchema.catch(0),
  claims: z.array(z.unknown()),
});

type StoredVariantJson = z.infer<typeof storedVariantJsonSchema>;

type MediaAssetRow = z.infer<typeof mediaAssetRowSchema>;

export interface MediaVariantMetadata {
  key: string;
  width: number;
  height: number;
  byteSize: number;
  mimeType: MediaMimeType;
}

export interface MediaAssetRecord {
  preparationStartedAt?: string;
  id: string;
  tenantId: string;
  status: MediaStatus;
  declaredByteSize: number;
  declaredMimeType: string;
  mimeType: MediaMimeType | null;
  contentHash: string | null;
  masterKey: string | null;
  variants: Partial<Record<MediaVariantName, MediaVariantMetadata>>;
  byteSize: number | null;
  width: number | null;
  height: number | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  purgeAfter: string | null;
}

export interface SignedMediaUploadResult {
  assetId: string;
  stagingPath: string;
  token: string;
  signedUrl: string;
}

export type ReadMediaVariantResult =
  | {
      notModified: true;
      etag: string;
      mimeType: MediaMimeType;
      variant: MediaVariantName;
    }
  | {
      notModified: false;
      stream: ReadableStream<Uint8Array>;
      byteSize: number;
      etag: string;
      mimeType: MediaMimeType;
      variant: MediaVariantName;
    };

function requireAdmittedTenantId(auth: AuthenticatedContext): string {
  const parsed = admittedAuthSchema.safeParse(auth);

  if (!parsed.success) {
    throw new ApiHttpError(401, "Unauthorized");
  }

  return parsed.data.tenantId;
}

function requireValidUuid(value: string): string {
  const parsed = uuidStringSchema.safeParse(value);

  if (!parsed.success) {
    throw new ApiHttpError(404, "Media asset not found");
  }

  return parsed.data.toLowerCase();
}

function requireMediaAdminClient() {
  const { client, error } = getAdminClient();

  if (!client) {
    throw new ApiHttpError(503, error || "Media storage unavailable");
  }

  return client;
}

function normalizeVariants(
  raw: JsonObject | null | undefined,
): Partial<Record<MediaVariantName, MediaVariantMetadata>> {
  const result: Partial<Record<MediaVariantName, MediaVariantMetadata>> = {};

  if (!raw) {
    return result;
  }

  for (const name of MEDIA_VARIANT_DESCENDING_ORDER) {
    const parsed = storedVariantJsonSchema.safeParse(raw[name]);

    if (parsed.success) {
      result[name] = {
        key: parsed.data.key,
        width: parsed.data.width,
        height: parsed.data.height,
        byteSize: parsed.data.byte_size,
        mimeType: parsed.data.mime_type,
      };
    }
  }

  return result;
}

function parseMediaAssetRow(data: Json): MediaAssetRow {
  const parsed = mediaAssetRowSchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Malformed media asset custody record");
  }

  return parsed.data;
}

function toMediaAssetRecord(row: MediaAssetRow): MediaAssetRecord {
  const mimeType =
    row.mime_type && isAllowedMediaMimeType(row.mime_type)
      ? row.mime_type
      : null;

  return {
    id: row.id,
    tenantId: row.tenant_id,
    status: row.status,
    declaredByteSize: row.declared_byte_size,
    declaredMimeType: row.declared_mime_type,
    mimeType,
    contentHash: row.content_hash,
    masterKey: row.master_key,
    variants: normalizeVariants(row.variants),
    byteSize: row.byte_size,
    width: row.width,
    height: row.height,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    purgeAfter: row.purge_after,
  };
}

function isNotFoundStorageError(cause: unknown): boolean {
  const parsed = storageErrorSchema.safeParse(cause);

  if (!parsed.success) {
    return false;
  }

  const statusCode =
    parsed.data.statusCode === undefined ? "" : String(parsed.data.statusCode);

  const status = Number(parsed.data.status ?? 0);
  const message = parsed.data.message ?? "";
  const originalStatus = Number(parsed.data.originalError?.status ?? 0);

  return (
    statusCode === "404" ||
    status === 404 ||
    originalStatus === 404 ||
    /not\s*found|no such (key|object)/i.test(message)
  );
}

function isClientValidationError(cause: unknown): boolean {
  return (
    cause instanceof ApiHttpError && cause.status >= 400 && cause.status < 500
  );
}

function isAlreadyExistsStorageError(cause: unknown): boolean {
  const parsed = storageErrorSchema.safeParse(cause);

  if (!parsed.success) {
    return false;
  }

  const statusCode =
    parsed.data.statusCode === undefined ? "" : String(parsed.data.statusCode);

  const status = Number(parsed.data.status ?? 0);
  const message = parsed.data.message ?? "";

  return (
    statusCode === "409" ||
    status === 409 ||
    /already exists|duplicate/i.test(message)
  );
}

function normalizeEtagToken(token: string): string {
  const trimmed = token.trim();

  return trimmed.startsWith("W/") ? trimmed.slice(2).trim() : trimmed;
}

function matchesIfNoneMatch(
  headerValue: string | null | undefined,
  etag: string,
): boolean {
  if (!headerValue) {
    return false;
  }

  if (headerValue.trim() === "*") {
    return true;
  }

  const normalizedTarget = normalizeEtagToken(etag);

  return headerValue
    .split(",")
    .some((part) => normalizeEtagToken(part) === normalizedTarget);
}

async function fetchMediaAssetRow(
  admin: ReturnType<typeof requireMediaAdminClient>,
  tenantId: string,
  assetId: string,
): Promise<MediaAssetRow | null> {
  const { data, error } = await admin
    .from("media_assets")
    .select("*")
    .eq("id", assetId)
    .eq("tenant_id", tenantId)
    .maybeSingle();

  if (error) {
    throw new ApiHttpError(500, "Failed to read media asset custody record");
  }

  return data === null || data === undefined ? null : parseMediaAssetRow(data);
}

async function markFailedIfUploading(
  admin: ReturnType<typeof requireMediaAdminClient>,
  tenantId: string,
  assetId: string,
): Promise<void> {
  const { error } = await admin
    .from("media_assets")
    .update({
      status: "failed",
      updated_at: new Date().toISOString(),
    })
    .eq("id", assetId)
    .eq("tenant_id", tenantId)
    .eq("status", "uploading");

  if (error) {
    throw new ApiHttpError(500, "Failed to record failed media asset state");
  }
}

function hasStorageTransport<Bucket extends object>(
  bucket: Bucket,
): bucket is Bucket & { fetch: typeof fetch } {
  return "fetch" in bucket && typeof bucket.fetch === "function";
}

async function uploadObjectIfAbsent(
  admin: ReturnType<typeof requireMediaAdminClient>,
  key: string,
  bytes: Buffer,
  mimeType: MediaMimeType,
  deadline?: AbortSignal,
): Promise<void> {
  const bucket = admin.storage.from(MEDIA_BUCKET);

  if (deadline) {
    deadline.throwIfAborted();

    if (hasStorageTransport(bucket)) {
      const transport = bucket.fetch;
      bucket.fetch = (url, init) =>
        transport(url, { ...init, signal: deadline });
    }
  }

  const { error } = await bucket.upload(key, bytes, {
    contentType: mimeType,
    upsert: false,
  });

  if (error && !isAlreadyExistsStorageError(error)) {
    throw new ApiHttpError(502, "Failed to persist sanitized media object");
  }
}

type StoredVariantDigestJson = StoredVariantJson & { sha256?: string };

const CMS_READ_TIMEOUT_MS = budgetLimit("picture.storageReadTime");
const STAGING_CLEANUP_TIMEOUT_MS = 5000;

type MediaAdmin = ReturnType<typeof requireMediaAdminClient>;

function mediaReader(admin: MediaAdmin, input: FinalizeInput) {
  return async (key: string, maxBytes?: number) => {
    const bucket = admin.storage.from(MEDIA_BUCKET);

    if (input.lane !== "cms") {
      return await bucket.download(key);
    }

    const timeout = AbortSignal.timeout(CMS_READ_TIMEOUT_MS);

    const signal = input.signal
      ? AbortSignal.any([timeout, input.signal])
      : timeout;

    const { data, error } = await bucket
      .download(key, {}, { signal })
      .asStream();

    if (error || !(data instanceof ReadableStream)) {
      return { data: null, error };
    }

    const overflow =
      maxBytes === undefined
        ? new ApiHttpError(413, "This image is larger than 15 MB.")
        : new ApiHttpError(502, "The stored image is larger than expected.");

    try {
      const stream = createBoundedMediaStream(
        data,
        maxBytes ?? MEDIA_MAX_BYTES,
        overflow,
      );

      const blob = await new Response(stream).blob();
      signal.throwIfAborted();

      return { data: blob, error: null };
    } catch (error_) {
      if (error_ === overflow) {
        return { data: null, error: overflow };
      }

      throw new ApiHttpError(502, "We couldn’t read the image. Try again.");
    }
  };
}

type EncodedImage = {
  bytes: Buffer;
  mimeType: MediaMimeType;
  sha256: string;
  width: number;
  height: number;
};

async function verifyStoredObjects(
  read: ReturnType<typeof mediaReader>,
  objects: (EncodedImage & { key: string })[],
  checkDimensions: boolean,
  assertZeroMetadata: ImageTransforms["assertZeroMetadata"],
) {
  for (const expected of objects) {
    const { data, error } = await read(expected.key, expected.bytes.byteLength);

    if (error || !(data instanceof Blob)) {
      throw new ApiHttpError(502, "Failed to verify persisted media object");
    }

    const bytes = Buffer.from(await data.arrayBuffer());
    const verified = await assertZeroMetadata(bytes);

    if (
      bytes.byteLength !== expected.bytes.byteLength ||
      verified.mimeType !== expected.mimeType ||
      (checkDimensions &&
        (verified.width !== expected.width ||
          verified.height !== expected.height)) ||
      createHash("sha256").update(bytes).digest("hex") !== expected.sha256
    ) {
      throw new ApiHttpError(500, "Stored media failed integrity verification");
    }
  }
}

export async function confirmCmsMediaRegistration(
  actor: { tenantId: string; userId: string; assignmentId: string },
  assetId: string,
) {
  const { data, error } = await requireMediaAdminClient().rpc(
    "confirm_cms_media_registration",
    {
      p_tenant_id: requireValidUuid(actor.tenantId),
      p_actor_id: requireValidUuid(actor.userId),
      p_assignment_id: requireValidUuid(actor.assignmentId),
      p_asset_id: requireValidUuid(assetId),
    },
  );

  return !error && z.literal(true).safeParse(data).success;
}

export async function probeCmsUpload(
  auth: AuthenticatedContext,
  id: string,
  signal: AbortSignal = AbortSignal.timeout(CMS_READ_TIMEOUT_MS),
): Promise<"waiting" | "uploaded" | "unknown"> {
  const tenantId = requireAdmittedTenantId(auth);
  const assetId = requireValidUuid(id);

  try {
    const admin = requireMediaAdminClient();
    const row = await fetchMediaAssetRow(admin, tenantId, assetId);

    if (
      !auth.userId ||
      row?.created_by !== auth.userId ||
      row.status !== "uploading"
    ) {
      return "unknown";
    }

    const bucket: Pick<
      ReturnType<typeof admin.storage.from>,
      "info"
    > = admin.storage.from(MEDIA_BUCKET);

    if (!hasStorageTransport(bucket)) {
      return "unknown";
    }

    const transport = bucket.fetch;
    bucket.fetch = async (url, init) => {
      const response = await transport(url, {
        ...init,
        signal,
        redirect: "error",
      });

      return response.body
        ? new Response(
            createBoundedMediaStream(response.body, 64 * 1024),
            response,
          )
        : response;
    };

    const { data, error } = await bucket.info(
      buildMediaStagingKey(tenantId, assetId),
    );

    if (signal.aborted) {
      return "unknown";
    }

    if (error) {
      const parsed = storageErrorSchema.safeParse(error);

      return parsed.success && String(parsed.data.statusCode) === "404"
        ? "waiting"
        : "unknown";
    }

    return z.object({ id: z.string().trim().min(1) }).safeParse(data).success
      ? "uploaded"
      : "unknown";
  } catch {
    return "unknown";
  }
}

export async function issueSignedUpload(
  auth: AuthenticatedContext,
  input: { assetId: string },
): Promise<SignedMediaUploadResult> {
  const tenantId = requireAdmittedTenantId(auth);
  const assetId = requireValidUuid(input.assetId);
  const admin = requireMediaAdminClient();

  const row = await fetchMediaAssetRow(admin, tenantId, assetId);

  if (
    !row ||
    !auth.userId ||
    row.created_by !== auth.userId ||
    row.status !== "uploading"
  ) {
    throw new ApiHttpError(404, "Media upload not found");
  }

  const { data: prepared, error: prepareError } = await admin.rpc(
    "prepare_media_upload_token",
    {
      p_tenant_id: tenantId,
      p_asset_id: assetId,
    },
  );

  if (prepareError) {
    throw new ApiHttpError(500, "Failed to prepare signed media upload");
  }

  const parsedPrepared = prepareUploadOutcomeSchema.safeParse(prepared);

  if (!parsedPrepared.success || parsedPrepared.data.outcome !== "prepared") {
    throw new ApiHttpError(404, "Media upload not found");
  }

  const stagingPath = buildMediaStagingKey(tenantId, assetId);

  const { data, error } = await admin.storage
    .from(MEDIA_BUCKET)
    .createSignedUploadUrl(stagingPath);

  if (error || !data?.token || !data?.signedUrl) {
    throw new ApiHttpError(502, "Failed to issue signed media upload");
  }

  const { data: confirmedRow, error: confirmError } = await admin
    .from("media_assets")
    .update({
      updated_at: new Date().toISOString(),
    })
    .eq("id", assetId)
    .eq("tenant_id", tenantId)
    .eq("status", "uploading")
    .eq("created_by", auth.userId)
    .select("id")
    .maybeSingle();

  if (confirmError) {
    throw new ApiHttpError(500, "Failed to confirm signed media upload");
  }

  if (!confirmedRow) {
    throw new ApiHttpError(404, "Media upload not found");
  }

  return {
    assetId,
    stagingPath,
    token: data.token,
    signedUrl: data.signedUrl,
  };
}

type FinalizeRpcResult = {
  outcome: string;
  status?: string;
  row?: MediaAssetRow;
};

function parseFinalizeRpcResult(data: Json): FinalizeRpcResult {
  const parsed = finalizeRpcResultSchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Unexpected media finalize RPC response");
  }

  return {
    outcome: parsed.data.outcome,
    status: parsed.data.status,
    row:
      parsed.data.row === undefined || parsed.data.row === null
        ? undefined
        : parseMediaAssetRow(parsed.data.row),
  };
}

type MediaSessionClient = SupabaseClient<Database> | CommandClient;

type FinalizeInput = { assetId: string; signal?: AbortSignal } & (
  | { lane: "cms" }
  | {
      lane: "ministry" | "care" | "donor_avatar" | "restricted_identity";
      sessionClient: MediaSessionClient;
    }
);

async function requireFinalizeLane(
  admin: ReturnType<typeof requireMediaAdminClient>,
  auth: AuthenticatedContext,
  tenantId: string,
  assetId: string,
  input: FinalizeInput,
): Promise<void> {
  if (input.lane === "care") {
    const { data, error } =
      "from" in input.sessionClient
        ? await input.sessionClient.rpc("admit_care_media_finalize", {
            p_asset_id: assetId,
          })
        : await input.sessionClient.rpc("admit_care_media_finalize", {
            p_asset_id: assetId,
          });

    if (error || data !== true) {
      throw new ApiHttpError(
        error && error.code !== "42501" ? 500 : 404,
        "Media asset not found",
      );
    }

    return;
  }

  if (input.lane === "restricted_identity") {
    const { data, error } =
      "from" in input.sessionClient
        ? await input.sessionClient.rpc("admit_restricted_photo_finalize", {
            p_asset_id: assetId,
          })
        : await input.sessionClient.rpc("admit_restricted_photo_finalize", {
            p_asset_id: assetId,
          });

    if (error || data !== true) {
      throw new ApiHttpError(
        error && error.code !== "42501" ? 500 : 404,
        "Media asset not found",
      );
    }

    return;
  }

  const [ministryLookup, donorAvatarLookup] = await Promise.all([
    admin
      .from("ministry_media_uploads")
      .select("created_by")
      .eq("tenant_id", tenantId)
      .eq("asset_id", assetId)
      .maybeSingle(),
    admin
      .from("donor_avatar_uploads")
      .select("user_id")
      .eq("tenant_id", tenantId)
      .eq("asset_id", assetId)
      .maybeSingle(),
  ]);

  if (ministryLookup.error || donorAvatarLookup.error) {
    throw new ApiHttpError(500, "Failed to read media asset custody record");
  }

  const ministryData = ministryLookup.data;
  const donorAvatarData = donorAvatarLookup.data;
  const uploadedBy = ministryData?.created_by ?? null;
  const donorAvatarOwner = donorAvatarData?.user_id ?? null;

  if (input.lane === "donor_avatar") {
    const assignment = auth.assignment;

    if (
      donorAvatarOwner !== auth.userId ||
      assignment?.membershipRole !== "donor" ||
      assignment.tenantId !== tenantId ||
      assignment.userId !== auth.userId
    ) {
      throw new ApiHttpError(404, "Media asset not found");
    }

    let live;

    try {
      live = await createRpcAssignmentReader(
        input.sessionClient,
      ).listActiveAssignments();
    } catch (error) {
      if (error instanceof AssignmentReaderError) {
        throw new ApiHttpError(
          500,
          "Failed to read the active donor assignment",
        );
      }

      throw error;
    }

    if (
      !live.some(
        (row) =>
          row.id === assignment.assignmentId &&
          row.user_id === auth.userId &&
          row.tenant_id === tenantId &&
          row.role === "donor",
      )
    ) {
      throw new ApiHttpError(404, "Media asset not found");
    }

    return;
  }

  if (input.lane !== "ministry") {
    if (ministryData !== null || donorAvatarData !== null) {
      throw new ApiHttpError(404, "Media asset not found");
    }

    return;
  }

  const assignment = auth.assignment;

  if (
    uploadedBy !== auth.userId ||
    assignment?.membershipRole !== "missionary" ||
    assignment.tenantId !== tenantId ||
    assignment.userId !== auth.userId
  ) {
    throw new ApiHttpError(404, "Media asset not found");
  }

  let live;

  try {
    live = await createRpcAssignmentReader(
      input.sessionClient,
    ).listActiveAssignments();
  } catch (error) {
    if (error instanceof AssignmentReaderError) {
      throw new ApiHttpError(
        500,
        "Failed to read the active missionary assignment",
      );
    }

    throw error;
  }

  if (
    !live.some(
      (row) =>
        row.id === assignment.assignmentId &&
        row.user_id === auth.userId &&
        row.tenant_id === tenantId &&
        row.role === "missionary",
    )
  ) {
    throw new ApiHttpError(404, "Media asset not found");
  }
}

function checkCmsPermission(error: { code: string } | null) {
  if (error?.code === "42501") {
    throw new ApiHttpError(403, "You can no longer finish this upload.");
  }

  if (error?.code === "55P03") {
    throw new ApiHttpError(409, "We couldn’t check your access. Try again.");
  }
}

async function checkCmsSource(
  admin: MediaAdmin,
  auth: AuthenticatedContext,
  assetId: string,
  source?: { size: number; type: MediaMimeType | null; sha256: string | null },
) {
  const { data, error } = await admin.rpc("check_cms_media_source", {
    p_tenant_id: requireAdmittedTenantId(auth),
    p_actor_id: auth.userId,
    p_assignment_id: auth.assignment?.assignmentId ?? null,
    p_asset_id: assetId,
    p_byte_size: source?.size ?? null,
    p_mime_type: source?.type ?? null,
    p_sha256: source?.sha256 ?? null,
  });

  checkCmsPermission(error);

  if (error) {
    throw new ApiHttpError(
      error.code === "P0002" ? 404 : 503,
      "We couldn’t check this upload.",
    );
  }

  if (
    data === "ready" ||
    data === (source ? "verified" : "uploading") ||
    (source?.type === null && data === "invalid") ||
    (source && source.size > MEDIA_MAX_BYTES && data === "size")
  ) {
    return;
  }

  if (["size", "type", "source"].includes(data)) {
    throw new ApiHttpError(
      422,
      "The image we received doesn’t match the file you chose. Choose the original image.",
    );
  }

  throw new ApiHttpError(409, "This upload is no longer open.");
}

export async function finalizeMediaUpload(
  auth: AuthenticatedContext,
  input: FinalizeInput,
): Promise<MediaAssetRecord> {
  const tenantId = requireAdmittedTenantId(auth);
  const assetId = requireValidUuid(input.assetId);

  if (input.lane !== "cms" && input.signal?.aborted) {
    throw createCancelledTransformError();
  }

  const admin = requireMediaAdminClient();

  const existing = await fetchMediaAssetRow(admin, tenantId, assetId);

  if (
    !existing ||
    (input.lane === "cms" &&
      (!auth.userId || existing.created_by !== auth.userId))
  ) {
    throw new ApiHttpError(404, "Media asset not found");
  }

  if (
    (existing.care_purpose !== undefined && existing.care_purpose !== null) !==
    (input.lane === "care")
  ) {
    throw new ApiHttpError(404, "Media asset not found");
  }

  if (
    (existing.restricted_identity_photo === true) !==
    (input.lane === "restricted_identity")
  ) {
    throw new ApiHttpError(404, "Media asset not found");
  }

  await requireFinalizeLane(admin, auth, tenantId, assetId, input);

  if (
    input.lane === "cms" &&
    (existing.status === "uploading" || existing.status === "ready")
  ) {
    await checkCmsSource(admin, auth, assetId);
  }

  const stagingPath = buildMediaStagingKey(tenantId, assetId);

  const cleanStaging = async () => {
    const bucket = admin.storage.from(MEDIA_BUCKET);

    if (hasStorageTransport(bucket)) {
      const transport = bucket.fetch;
      const signal = AbortSignal.timeout(STAGING_CLEANUP_TIMEOUT_MS);
      bucket.fetch = (url, init) => transport(url, { ...init, signal });
    }

    await bucket.remove([stagingPath]).catch(() => undefined);
  };

  if (existing.status === "ready") {
    if (input.lane === "cms") {
      await cleanStaging();
    }

    return toMediaAssetRecord(existing);
  }

  if (existing.status !== "uploading") {
    throw new ApiHttpError(404, "Media asset not found");
  }

  const picture =
    input.lane === "cms"
      ? picturePreparation(
          admin,
          tenantId,
          assetId,
          auth.userId,
          auth.assignment?.assignmentId ?? null,
        )
      : null;

  const transform = async () => {
    const current = await fetchMediaAssetRow(admin, tenantId, assetId);

    if (!current) {
      throw new ApiHttpError(404, "Media asset not found");
    }

    if (current.status === "ready") {
      if (picture) {
        await cleanStaging();
      }

      return toMediaAssetRecord(current);
    }

    if (current.status !== "uploading") {
      throw new ApiHttpError(404, "Media asset not found");
    }

    const preparation = await picture?.begin();
    const duration = budgetLimit("picture.preparationTime");
    const deadline = preparation ? AbortSignal.timeout(duration) : undefined;

    const read = mediaReader(admin, {
      ...input,
      signal: deadline ?? input.signal,
    });

    const { sanitizeMasterImage, encodeBoundedVariant, assertZeroMetadata } =
      createImageTransforms(
        FORMAT_TO_MIME,
        preparation ? performance.now() + duration : undefined,
      );

    const verifySource =
      preparation?.verify ??
      ((source: Parameters<typeof checkCmsSource>[3]) =>
        checkCmsSource(admin, auth, assetId, source));

    let shouldCleanStaging = false;

    try {
      const { data: stagedBlob, error: downloadError } =
        await read(stagingPath);

      if (
        picture &&
        downloadError instanceof ApiHttpError &&
        downloadError.status === 413
      ) {
        await verifySource({
          size: MEDIA_MAX_BYTES + 1,
          type: null,
          sha256: null,
        });
        shouldCleanStaging = true;
        throw downloadError;
      }

      if (downloadError || !(stagedBlob instanceof Blob)) {
        if (downloadError && !isNotFoundStorageError(downloadError)) {
          throw new ApiHttpError(502, "Failed to read staged media upload");
        }

        const reread = await fetchMediaAssetRow(admin, tenantId, assetId);

        if (reread?.status === "ready") {
          return toMediaAssetRecord(reread);
        }

        if (!reread || reread.status !== "uploading") {
          throw new ApiHttpError(404, "Media asset not found");
        }

        if (input.lane === "cms") {
          throw new ApiHttpError(
            409,
            "The image hasn’t arrived. Check the upload and send it again.",
            undefined,
            "missing_stage",
          );
        }

        await markFailedIfUploading(admin, tenantId, assetId);
        const afterFail = await fetchMediaAssetRow(admin, tenantId, assetId);

        if (afterFail?.status === "ready") {
          return toMediaAssetRecord(afterFail);
        }

        throw new ApiHttpError(400, "Uploaded media object is missing");
      }

      const rawBytes = Buffer.from(await stagedBlob.arrayBuffer());

      const evidence =
        input.lane === "cms"
          ? {
              size: rawBytes.byteLength,
              type: imageHeaderType(rawBytes),
              sha256: createHash("sha256").update(rawBytes).digest("hex"),
            }
          : null;

      if (evidence) {
        await verifySource(evidence);

        if (!evidence.type) {
          shouldCleanStaging = true;
          throw new ApiHttpError(
            415,
            "Choose a still JPEG, PNG or WebP image.",
          );
        }
      }

      let sanitizedMaster: Awaited<ReturnType<typeof sanitizeMasterImage>>;

      const encodedVariants: (EncodedImage & { name: MediaVariantName })[] = [];

      try {
        sanitizedMaster = await sanitizeMasterImage(rawBytes);
        const variantNames = selectBoundedVariantWidths(sanitizedMaster.width);

        for (const name of variantNames) {
          const encoded = await encodeBoundedVariant(
            sanitizedMaster.bytes,
            sanitizedMaster.mimeType,
            MEDIA_VARIANT_WIDTHS[name],
          );

          encodedVariants.push({
            name,
            ...encoded,
            sha256: createHash("sha256").update(encoded.bytes).digest("hex"),
          });
        }
      } catch (error) {
        if (!preparation && isClientValidationError(error)) {
          await (evidence
            ? verifySource({ ...evidence, type: null })
            : markFailedIfUploading(admin, tenantId, assetId));

          shouldCleanStaging = true;
        }

        throw error;
      }

      const { data: genData, error: genError } = await admin.rpc(
        "resolve_media_finalize_generation",
        {
          p_tenant_id: tenantId,
          p_asset_id: assetId,
          p_content_hash: sanitizedMaster.contentHash,
        },
      );

      const parsedGen = finalizeGenerationSchema.safeParse(genData);

      if (genError || !parsedGen.success) {
        if (input.lane === "cms") {
          checkCmsPermission(genError);
        }

        throw new ApiHttpError(
          500,
          "Failed to resolve media storage generation",
        );
      }

      const genRecord = parsedGen.data;

      if (
        genRecord.outcome === "ready" &&
        genRecord.row !== undefined &&
        genRecord.row !== null
      ) {
        shouldCleanStaging = true;

        return toMediaAssetRecord(parseMediaAssetRow(genRecord.row));
      }

      if (genRecord.outcome === "missing" || genRecord.outcome === "terminal") {
        if (genRecord.status === "failed") {
          shouldCleanStaging = true;
        }

        throw new ApiHttpError(404, "Media asset not found");
      }

      const { contentHash } = sanitizedMaster;

      const filesFor = (generation: string) => {
        const masterKey = buildMediaMasterKey(
          tenantId,
          contentHash,
          generation,
        );

        const variantsJson: Record<string, StoredVariantDigestJson> = {};

        const objects: (EncodedImage & { key: string })[] = [
          { ...sanitizedMaster, key: masterKey, sha256: contentHash },
        ];

        for (const variant of encodedVariants) {
          const key = buildMediaVariantKey(
            tenantId,
            contentHash,
            variant.name,
            generation,
          );

          objects.push({ ...variant, key });
          variantsJson[variant.name] = {
            key,
            width: variant.width,
            height: variant.height,
            byte_size: variant.bytes.byteLength,
            mime_type: variant.mimeType,
            sha256: variant.sha256,
          };
        }

        return { objects, variantsJson, masterKey };
      };

      let files = filesFor(
        genRecord.generation && UUID_RE.test(genRecord.generation)
          ? genRecord.generation
          : crypto.randomUUID(),
      );

      let reuseVerified = false;

      if (genRecord.outcome === "reuse_candidate") {
        const stored = genRecord.variants ?? {};

        const matches = Object.entries(files.variantsJson).every(
          ([name, variant]) => {
            const other = stored[name];

            return (
              other?.key === variant.key &&
              other.byte_size === variant.byte_size &&
              other.mime_type === variant.mime_type &&
              (other.sha256 === variant.sha256 ||
                (!preparation && other.sha256 === undefined)) &&
              (!preparation ||
                (other.width === variant.width &&
                  other.height === variant.height))
            );
          },
        );

        if (
          matches &&
          (!genRecord.master_key || genRecord.master_key === files.masterKey) &&
          (!preparation ||
            Object.keys(stored).length === encodedVariants.length)
        ) {
          try {
            await verifyStoredObjects(
              read,
              files.objects,
              !!preparation,
              assertZeroMetadata,
            );
            reuseVerified = true;
          } catch {
            deadline?.throwIfAborted();
          }
        }

        if (!reuseVerified) {
          files = filesFor(crypto.randomUUID());
        }
      }

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const { masterKey, variantsJson, objects } = files;

        const outputs = {
          contentHash,
          masterKey,
          variants: variantsJson,
          mimeType: sanitizedMaster.mimeType,
          byteSize: sanitizedMaster.bytes.byteLength,
          width: sanitizedMaster.width,
          height: sanitizedMaster.height,
          source: evidence?.sha256,
          processor: "sharp-v1",
          profile: "web-v1",
        };

        deadline?.throwIfAborted();

        const { data: declareData, error: declareError } = preparation
          ? await preparation.write("declare", outputs)
          : await admin.rpc("declare_media_finalize", {
              p_tenant_id: tenantId,
              p_asset_id: assetId,
              p_content_hash: sanitizedMaster.contentHash,
              p_master_key: masterKey,
              p_variants: variantsJson,
              p_mime_type: sanitizedMaster.mimeType,
              p_byte_size: sanitizedMaster.bytes.byteLength,
              p_width: sanitizedMaster.width,
              p_height: sanitizedMaster.height,
              p_now: new Date().toISOString(),
            });

        if (declareError) {
          if (input.lane === "cms") {
            checkCmsPermission(declareError);
          }

          throw new ApiHttpError(
            500,
            "Failed to declare media asset finalization",
          );
        }

        const parsedDeclare = parseFinalizeRpcResult(declareData);

        if (parsedDeclare.outcome === "ready" && parsedDeclare.row) {
          shouldCleanStaging = true;

          return toMediaAssetRecord(parsedDeclare.row);
        }

        if (
          parsedDeclare.outcome === "missing" ||
          parsedDeclare.outcome === "terminal"
        ) {
          if (parsedDeclare.status === "failed") {
            shouldCleanStaging = true;
          }

          throw new ApiHttpError(404, "Media asset not found");
        }

        if (parsedDeclare.outcome === "generation_claimed" && attempt === 0) {
          files = filesFor(crypto.randomUUID());
          reuseVerified = false;
          continue;
        }

        if (parsedDeclare.outcome !== "declared") {
          throw new ApiHttpError(
            500,
            "Unexpected media finalization declaration state",
          );
        }

        if (!reuseVerified) {
          for (const object of objects) {
            await uploadObjectIfAbsent(
              admin,
              object.key,
              object.bytes,
              object.mimeType,
              deadline,
            );
          }

          await verifyStoredObjects(
            read,
            objects,
            !!preparation,
            assertZeroMetadata,
          );
        }

        deadline?.throwIfAborted();

        const { data: publishData, error: publishError } = preparation
          ? await preparation.write("ready", outputs)
          : await admin.rpc("publish_media_finalize", {
              p_tenant_id: tenantId,
              p_asset_id: assetId,
              p_content_hash: sanitizedMaster.contentHash,
              p_now: new Date().toISOString(),
              p_expected_master_key: masterKey,
            });

        if (publishError) {
          if (input.lane === "cms") {
            checkCmsPermission(publishError);
          }

          throw new ApiHttpError(500, "Failed to finalize media asset custody");
        }

        const parsedPublish = parseFinalizeRpcResult(publishData);

        if (
          (parsedPublish.outcome === "published" ||
            parsedPublish.outcome === "ready") &&
          parsedPublish.row
        ) {
          shouldCleanStaging = true;

          const asset = toMediaAssetRecord(parsedPublish.row);

          return preparation
            ? { ...asset, preparationStartedAt: preparation.since }
            : asset;
        }

        if (parsedPublish.outcome === "mismatch") {
          throw new ApiHttpError(
            409,
            "Media finalize generation changed; retry finalize",
          );
        }

        if (parsedPublish.outcome === "generation_claimed" && attempt === 0) {
          files = filesFor(crypto.randomUUID());
          reuseVerified = false;
          continue;
        }

        if (parsedPublish.status === "failed") {
          shouldCleanStaging = true;
        }

        throw new ApiHttpError(404, "Media asset not found");
      }

      throw new ApiHttpError(409, "Media generation changed during finalize");
    } catch (error) {
      if (!preparation) {
        throw error;
      }

      if (
        error instanceof ApiHttpError &&
        (error.status === 403 || error.status === 404)
      ) {
        throw error;
      }

      const progress =
        error instanceof PictureProgressError
          ? error
          : await preparation.fail(
              error instanceof ApiHttpError ? error : null,
            );

      shouldCleanStaging = progress.discardSource;
      throw progress;
    } finally {
      if (shouldCleanStaging) {
        await cleanStaging();
      }
    }
  };

  if (!picture) {
    return await withMediaTransformSlot(transform, input.signal);
  }

  const wait = AbortSignal.timeout(budgetLimit("picture.transformWaitTime"));
  const signal = input.signal ? AbortSignal.any([wait, input.signal]) : wait;

  if (activeMediaTransforms >= MEDIA_MAX_CONCURRENT_TRANSFORMS) {
    const current = await picture.progress();

    if (current.progress.status === "preparing") {
      throw current;
    }
  }

  try {
    return await withMediaTransformSlot(transform, signal);
  } catch (error) {
    if (error instanceof ApiHttpError && error.status === 499) {
      throw await picture.progress();
    }

    throw error;
  }
}

interface ReadVariantInput {
  assetId: string;
  variant?: string | null;
  ifNoneMatch?: string | null;
}

async function askSignedInMediaAccess(
  sessionClient: MediaSessionClient,
  assetId: string,
): Promise<boolean> {
  const { data, error } =
    "from" in sessionClient
      ? await sessionClient.rpc("resolve_signed_in_media_access", {
          p_asset_id: assetId,
        })
      : await sessionClient.rpc("resolve_signed_in_media_access", {
          p_asset_id: assetId,
        });

  if (error) {
    throw new ApiHttpError(503, "Media authorization unavailable");
  }

  return data === true;
}

async function askStaffMediaAccess(
  sessionClient: MediaSessionClient,
  assetId: string,
): Promise<z.infer<typeof staffMediaAccessRowSchema>[]> {
  const { data, error } =
    "from" in sessionClient
      ? await sessionClient.rpc("resolve_staff_media_access", {
          p_asset_id: assetId,
        })
      : await sessionClient.rpc("resolve_staff_media_access", {
          p_asset_id: assetId,
        });

  if (error) {
    throw new ApiHttpError(503, "Media authorization unavailable");
  }

  if (!Array.isArray(data)) {
    return [];
  }

  const rows: z.infer<typeof staffMediaAccessRowSchema>[] = [];

  for (const row of data) {
    const parsed = staffMediaAccessRowSchema.safeParse(row);

    if (parsed.success) {
      rows.push(parsed.data);
    }
  }

  return rows;
}

async function requireReadableMedia(
  auth: AuthenticatedContext,
  tenantId: string,
  assetId: string,
  sessionClient: MediaSessionClient,
): Promise<void> {
  if (await askSignedInMediaAccess(sessionClient, assetId)) {
    return;
  }

  const assignmentId = auth.assignment?.assignmentId;

  const staffRows = assignmentId
    ? await askStaffMediaAccess(sessionClient, assetId)
    : [];

  const admitted = staffRows.some(
    (access) =>
      access.tenant_id === tenantId && access.assignment_id === assignmentId,
  );

  if (!admitted) {
    throw new ApiHttpError(404, "Media asset not found");
  }
}

async function readVariantBytes(
  tenantId: string,
  input: ReadVariantInput,
  selection: "exact" | "at-most",
  custody: "ordinary" | "restricted_identity" = "ordinary",
): Promise<ReadMediaVariantResult> {
  const assetId = requireValidUuid(input.assetId);

  let requestedVariant: MediaVariantName | null = null;

  if (
    input.variant !== undefined &&
    input.variant !== null &&
    input.variant !== ""
  ) {
    if (!isMediaVariantName(input.variant)) {
      throw new ApiHttpError(404, "Media variant not found");
    }

    requestedVariant = input.variant;
  }

  const admin = requireMediaAdminClient();
  const row = await fetchMediaAssetRow(admin, tenantId, assetId);

  if (
    !row ||
    row.status !== "ready" ||
    !row.content_hash ||
    (row.restricted_identity_photo === true) !==
      (custody === "restricted_identity")
  ) {
    throw new ApiHttpError(404, "Media asset not found");
  }

  const variants = normalizeVariants(row.variants);
  let selectedName: MediaVariantName | null = null;
  let selectedEntry: MediaVariantMetadata | null = null;

  let candidates: readonly MediaVariantName[] = MEDIA_VARIANT_DESCENDING_ORDER;

  if (requestedVariant) {
    candidates =
      selection === "exact"
        ? [requestedVariant]
        : MEDIA_VARIANT_DESCENDING_ORDER.slice(
            MEDIA_VARIANT_DESCENDING_ORDER.indexOf(requestedVariant),
          );
  }

  for (const candidate of candidates) {
    const entry = variants[candidate];

    if (entry) {
      selectedName = candidate;
      selectedEntry = entry;
      break;
    }
  }

  if (!selectedName || !selectedEntry) {
    throw new ApiHttpError(404, "Media variant not found");
  }

  const etag = `"${row.content_hash}-${selectedName}"`;

  if (matchesIfNoneMatch(input.ifNoneMatch, etag)) {
    return {
      notModified: true,
      etag,
      mimeType: selectedEntry.mimeType,
      variant: selectedName,
    };
  }

  if (selectedEntry.byteSize > MEDIA_MAX_VARIANT_BYTES) {
    throw new ApiHttpError(502, "Media variant exceeds maximum byte ceiling");
  }

  const { data: upstream, error } = await admin.storage
    .from(MEDIA_BUCKET)
    .download(selectedEntry.key)
    .asStream();

  if (error) {
    if (!isNotFoundStorageError(error)) {
      throw new ApiHttpError(502, "Failed to read media variant");
    }

    throw new ApiHttpError(404, "Media variant not found");
  }

  if (!(upstream instanceof ReadableStream)) {
    throw new ApiHttpError(404, "Media variant not found");
  }

  return {
    notModified: false,
    stream: createBoundedMediaStream(upstream, MEDIA_MAX_VARIANT_BYTES),
    byteSize: selectedEntry.byteSize,
    etag,
    mimeType: selectedEntry.mimeType,
    variant: selectedName,
  };
}

export async function readMediaVariant(
  auth: AuthenticatedContext,
  input: ReadVariantInput & { sessionClient: MediaSessionClient },
): Promise<ReadMediaVariantResult> {
  const tenantId = requireAdmittedTenantId(auth);
  const assetId = requireValidUuid(input.assetId);
  await requireReadableMedia(auth, tenantId, assetId, input.sessionClient);

  return await readVariantBytes(tenantId, input, "exact");
}

export async function readRestrictedMediaVariant(
  auth: AuthenticatedContext,
  { assetId, variant }: Pick<ReadVariantInput, "assetId" | "variant">,
): Promise<
  Pick<
    Extract<ReadMediaVariantResult, { notModified: false }>,
    "stream" | "byteSize" | "mimeType"
  >
> {
  const result = await readVariantBytes(
    requireAdmittedTenantId(auth),
    { assetId, variant },
    "exact",
    "restricted_identity",
  );

  if (result.notModified) {
    throw new ApiHttpError(500, "A real photo is never answered as unchanged");
  }

  const { stream, byteSize, mimeType } = result;

  return { stream, byteSize, mimeType };
}

export async function readPublicMediaVariant(
  tenantId: string,
  input: ReadVariantInput,
): Promise<ReadMediaVariantResult> {
  return await readVariantBytes(requireValidUuid(tenantId), input, "at-most");
}

export interface MediaPurgeRunSummary {
  runId: string;
  scanned: number;
  purged: number;
  skippedLiveUse: number;
  skippedShared: number;
  abandonedFailed: number;
  declaredFailedPurged: number;
  stagingSwept: number;
  failedStorageCalls: number;
  superseded?: true;
}

type PurgeRemovalScope =
  | { kind: "generation"; tenantId?: string; contentHash?: string }
  | { kind: "staging"; tenantId?: string; assetId?: string };

const CONTENT_HASH_RE = /^[0-9a-f]{64}$/;

const GENERATION_VARIANT_SUFFIX_RE =
  /^(?:-(?:w320|w960|w1600)|\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-(?:w320|w960|w1600))?)?$/;

function validatedScopedStorageKeys(
  keys: readonly Json[],
  scope: PurgeRemovalScope,
): string[] | null {
  const parsedKeys = z.array(z.string()).safeParse(keys);

  if (!parsedKeys.success) {
    return null;
  }

  if (scope.kind === "generation") {
    if (
      scope.tenantId === undefined ||
      !UUID_RE.test(scope.tenantId) ||
      scope.contentHash === undefined ||
      !CONTENT_HASH_RE.test(scope.contentHash)
    ) {
      return null;
    }

    const prefix = `${scope.tenantId}/${scope.contentHash}`;

    const allInScope = parsedKeys.data.every((key) => {
      if (!key.startsWith(prefix)) {
        return false;
      }

      const rest = key.slice(prefix.length);

      return GENERATION_VARIANT_SUFFIX_RE.test(rest);
    });

    return allInScope ? parsedKeys.data : null;
  }

  if (
    scope.tenantId === undefined ||
    !UUID_RE.test(scope.tenantId) ||
    scope.assetId === undefined ||
    !UUID_RE.test(scope.assetId)
  ) {
    return null;
  }

  const expectedKey = buildMediaStagingKey(scope.tenantId, scope.assetId);

  return parsedKeys.data.every((key) => key === expectedKey)
    ? parsedKeys.data
    : null;
}

function isConfirmedAbsentExistsResult(check: {
  data: boolean | null | undefined;
  error: unknown;
}): boolean {
  if (check.data !== false) {
    return false;
  }

  if (check.error === null || check.error === undefined) {
    return true;
  }

  const parsed = existsErrorStatusSchema.safeParse(check.error);

  if (!parsed.success) {
    return false;
  }

  const status =
    parsed.data.status ??
    parsed.data.statusCode ??
    parsed.data.originalError?.status;

  return status === 400 || status === 404;
}

async function removeAndVerifyAbsence(
  admin: ReturnType<typeof requireMediaAdminClient>,
  rawKeys: readonly Json[],
  scope: PurgeRemovalScope,
): Promise<{
  ok: boolean;
  failureCode: string | null;
  failedCalls: number;
}> {
  if (rawKeys.length === 0) {
    return { ok: true, failureCode: null, failedCalls: 0 };
  }

  const keys = validatedScopedStorageKeys(rawKeys, scope);

  if (!keys) {
    return {
      ok: false,
      failureCode: "invalid_storage_key_prefix",
      failedCalls: 1,
    };
  }

  const bucket = admin.storage.from(MEDIA_BUCKET);
  const { error: removeError } = await bucket.remove([...keys]);

  if (removeError) {
    return {
      ok: false,
      failureCode: "storage_remove_failed",
      failedCalls: 1,
    };
  }

  let failedCalls = 0;
  let failureCode: string | null = null;

  for (const key of keys) {
    try {
      const check = await bucket.exists(key);

      if (isConfirmedAbsentExistsResult(check)) {
        continue;
      }

      if (check.error) {
        failedCalls += 1;
        failureCode ??= "storage_verify_failed";
        continue;
      }

      failedCalls += 1;
      failureCode ??= "storage_still_present";
    } catch {
      failedCalls += 1;
      failureCode ??= "storage_verify_failed";
    }
  }

  return {
    ok: failedCalls === 0,
    failureCode,
    failedCalls,
  };
}

async function processPurgeBatch(
  admin: ReturnType<typeof requireMediaAdminClient>,
  fencingToken: string,
  kind: "generation" | "staging",
  data: Json,
  counts: Omit<MediaPurgeRunSummary, "runId" | "superseded">,
) {
  const batch = purgeClaimBatchSchema.safeParse(data);

  if (!batch.success) {
    throw new ApiHttpError(500, "Malformed media purge claim batch");
  }

  if (kind === "generation") {
    counts.scanned = batch.data.scanned;
    counts.skippedLiveUse = batch.data.skipped_live_use;
    counts.skippedShared = batch.data.skipped_shared;
  }

  let unidentified = false;

  for (const row of batch.data.claims) {
    const id = purgeClaimIdSchema.safeParse(row);

    if (!id.success) {
      unidentified = true;
      continue;
    }

    const claim = purgeClaimPayloadSchema.safeParse(row);

    const outcome = claim.success
      ? await removeAndVerifyAbsence(
          admin,
          claim.data.storage_keys,
          kind === "generation"
            ? {
                kind,
                tenantId: claim.data.tenant_id,
                contentHash: claim.data.content_hash,
              }
            : {
                kind,
                tenantId: claim.data.tenant_id,
                assetId: claim.data.asset_id,
              },
        )
      : {
          ok: false,
          failureCode: "invalid_storage_key_prefix",
          failedCalls: 1,
        };

    counts.failedStorageCalls += outcome.failedCalls;
    const completed = kind === "generation" ? "purged" : "swept";

    const { error } = await admin.rpc(
      "complete_media_purge_claim",
      rpcArgs("complete_media_purge_claim", {
        p_fencing_token: fencingToken,
        p_claim_id: id.data.claim_id,
        p_outcome: outcome.ok ? completed : "failed",
        p_failure_code: outcome.failureCode,
      }),
    );

    if (error) {
      throw new ApiHttpError(
        500,
        error.message ||
          (kind === "generation"
            ? "Failed to complete media purge claim"
            : "Failed to complete media staging claim"),
      );
    }

    if (outcome.ok && claim.success) {
      if (kind === "generation") {
        counts.purged += claim.data.deleted_count ?? 0;
        counts.declaredFailedPurged += claim.data.declared_failed_count ?? 0;
      } else {
        counts.stagingSwept += 1;
      }
    }
  }

  if (unidentified) {
    throw new ApiHttpError(500, "Malformed media purge claim id");
  }
}

async function executeMediaPurgeAndSweep(options: {
  limit?: number;
  ttlSeconds?: number;
  disposableTenantId: string | null;
}): Promise<MediaPurgeRunSummary> {
  const admin = requireMediaAdminClient();
  const limit = options.limit ?? budgetLimit("purge.batchRows");
  const ttlSeconds = options.ttlSeconds ?? budgetLimit("purge.leaseSeconds");

  const { data: opened, error: openError } = await admin.rpc(
    "open_media_purge_run",
    {
      p_ttl_seconds: ttlSeconds,
    },
  );

  const parsedOpen = purgeRunOpenSchema.safeParse(opened);

  if (openError || !parsedOpen.success) {
    throw new ApiHttpError(500, "Failed to open media purge run");
  }

  const runId = parsedOpen.data.run_id;
  const fencingToken = parsedOpen.data.fencing_token;

  if (!UUID_RE.test(runId) || !UUID_RE.test(fencingToken)) {
    throw new ApiHttpError(500, "Malformed media purge run token");
  }

  const counts = {
    scanned: 0,
    purged: 0,
    skippedLiveUse: 0,
    skippedShared: 0,
    abandonedFailed: 0,
    declaredFailedPurged: 0,
    stagingSwept: 0,
    failedStorageCalls: 0,
  };

  try {
    const abandonedArgs: Database["public"]["Functions"]["fail_abandoned_media_uploads"]["Args"] =
      {
        p_fencing_token: fencingToken,
        p_limit: limit,
      };

    if (options.disposableTenantId !== null) {
      abandonedArgs.p_disposable_tenant_id = options.disposableTenantId;
    }

    const { data: abandonedData, error: abandonedError } = await admin.rpc(
      "fail_abandoned_media_uploads",
      abandonedArgs,
    );

    if (abandonedError) {
      throw new ApiHttpError(
        abandonedError.code === "42501" ? 403 : 500,
        abandonedError.message || "Failed abandoned upload sweep",
      );
    }

    const parsedAbandoned = abandonedUploadsSchema.safeParse(abandonedData);

    if (parsedAbandoned.success) {
      counts.abandonedFailed = parsedAbandoned.data.abandoned_count;
    }

    const { data: genClaimData, error: genClaimError } = await admin.rpc(
      "claim_media_generation_purges",
      rpcArgs("claim_media_generation_purges", {
        p_fencing_token: fencingToken,
        p_limit: limit,
        p_disposable_tenant_id: options.disposableTenantId,
      }),
    );

    if (genClaimError) {
      throw new ApiHttpError(
        genClaimError.code === "42501" ? 403 : 500,
        genClaimError.message || "Failed to claim media generation purges",
      );
    }

    await processPurgeBatch(
      admin,
      fencingToken,
      "generation",
      genClaimData,
      counts,
    );

    const { data: stagingClaimData, error: stagingClaimError } =
      await admin.rpc(
        "claim_media_staging_sweeps",
        rpcArgs("claim_media_staging_sweeps", {
          p_fencing_token: fencingToken,
          p_limit: limit,
          p_disposable_tenant_id: options.disposableTenantId,
        }),
      );

    if (stagingClaimError) {
      throw new ApiHttpError(
        stagingClaimError.code === "42501" ? 403 : 500,
        stagingClaimError.message || "Failed to claim media staging sweeps",
      );
    }

    await processPurgeBatch(
      admin,
      fencingToken,
      "staging",
      stagingClaimData,
      counts,
    );

    const { error: finishError } = await admin.rpc(
      "finish_media_purge_run",
      rpcArgs("finish_media_purge_run", {
        p_fencing_token: fencingToken,
        p_status: "completed",
        p_counts: counts,
        p_failure_code: null,
      }),
    );

    if (finishError) {
      if (finishError.code === "40001") {
        return { runId, ...counts, superseded: true };
      }

      throw new ApiHttpError(500, "Failed to finish media purge run");
    }

    return {
      runId,
      ...counts,
    };
  } catch (error) {
    try {
      const { error: finishError } = await admin.rpc("finish_media_purge_run", {
        p_fencing_token: fencingToken,
        p_status: "failed",
        p_counts: counts,
        p_failure_code: "media_purge_run_failed",
      });

      if (finishError?.code === "40001") {
        return { runId, ...counts, superseded: true };
      }
    } catch {
      void 0;
    }

    throw error;
  }
}

export async function runMediaPurgeAndSweep(options?: {
  limit?: number;
  ttlSeconds?: number;
}): Promise<MediaPurgeRunSummary> {
  return await executeMediaPurgeAndSweep({
    limit: options?.limit,
    ttlSeconds: options?.ttlSeconds,
    disposableTenantId: null,
  });
}

export async function runDisposableMediaPurgeAndSweep(options: {
  tenantId: string;
  limit?: number;
  ttlSeconds?: number;
}): Promise<MediaPurgeRunSummary> {
  return await executeMediaPurgeAndSweep({
    limit: options.limit,
    ttlSeconds: options.ttlSeconds,
    disposableTenantId: requireValidUuid(options.tenantId),
  });
}

export {
  assertMatchingDonorAvatarTarget,
  parseLegacyDonorAvatarObjectKey,
} from "./donor-avatar-backfill";

export async function backfillLegacyDonorAvatars(options?: {
  tenantId?: string;
  origin?: string;
  limit?: number;
  afterId?: string;
  dryRun?: boolean;
}) {
  const { runLegacyDonorAvatarBackfill } =
    await import("./donor-avatar-backfill");

  return await runLegacyDonorAvatarBackfill(requireMediaAdminClient(), options);
}

export async function uploadEveReplayArtifactObject(
  auth: AuthenticatedContext,
  input: {
    storagePath: string;
    content: string;
    contentType: string;
  },
): Promise<{ error: { message: string } | null }> {
  const tenantId = requireAdmittedTenantId(auth);

  const { runUploadEveReplayArtifactObject } =
    await import("./eve-replay-artifact-store");

  return await runUploadEveReplayArtifactObject(
    requireMediaAdminClient(),
    tenantId,
    input,
  );
}

export async function removeEveReplayArtifactObject(
  auth: AuthenticatedContext,
  input: {
    storagePath: string;
  },
): Promise<{ error: { message: string; status?: number } | null }> {
  const tenantId = requireAdmittedTenantId(auth);

  const { runRemoveEveReplayArtifactObject } =
    await import("./eve-replay-artifact-store");

  return await runRemoveEveReplayArtifactObject(
    requireMediaAdminClient(),
    tenantId,
    input,
  );
}

export async function createEveReplayArtifactSignedUrl(
  auth: AuthenticatedContext,
  input: {
    storageBucket: string;
    storagePath: string;
    expiresInSeconds: number;
  },
): Promise<{ signedUrl: string | null; error: { message: string } | null }> {
  const tenantId = requireAdmittedTenantId(auth);

  const { runCreateEveReplayArtifactSignedUrl } =
    await import("./eve-replay-artifact-store");

  return await runCreateEveReplayArtifactSignedUrl(
    requireMediaAdminClient(),
    tenantId,
    input,
  );
}

export async function removeExpiredEveReplayArtifactObject(input: {
  storageBucket: string;
  storagePath: string;
}): Promise<{ error: { message: string; status?: number } | null }> {
  const { runRemoveExpiredEveReplayArtifactObject } =
    await import("./eve-replay-artifact-store");

  return await runRemoveExpiredEveReplayArtifactObject(
    requireMediaAdminClient(),
    input,
  );
}

const EMAIL_ASSET_TEMPLATE_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const EMAIL_ASSET_EXTENSIONS = new Set(["png", "jpg", "webp", "gif"]);

export async function uploadEmailAsset(
  auth: AuthenticatedContext,
  input: {
    templateId: string | null;
    extension: string;
    contentType: string;
    file: File;
  },
): Promise<{ url: string; path: string }> {
  const tenantId = requireAdmittedTenantId(auth);

  if (
    (input.templateId !== null &&
      !EMAIL_ASSET_TEMPLATE_RE.test(input.templateId)) ||
    !EMAIL_ASSET_EXTENSIONS.has(input.extension)
  ) {
    throw new ApiHttpError(400, "Invalid email asset.");
  }

  const path = `email-assets/${tenantId}/${input.templateId || "draft"}/${crypto.randomUUID()}.${input.extension}`;
  const bucket = requireMediaAdminClient().storage.from("email-assets");

  const { error } = await bucket.upload(path, input.file, {
    contentType: input.contentType,
    upsert: false,
  });

  if (error) {
    throw new ApiHttpError(502, error.message);
  }

  return { url: bucket.getPublicUrl(path).data.publicUrl, path };
}

function requireRequestSession(
  session: RequestSessionClient,
): asserts session is RequestSessionClient & CommandClient {
  if (!isRequestSessionClient(session)) {
    throw new Error("Private files need the request session Core made.");
  }
}

export async function startPrivateFile(
  session: RequestSessionClient,
  kind: FileKind,
  request: PrivateFileRequest,
): Promise<{ fileId: string; uploadUrl: string }> {
  requireRequestSession(session);
  requireFileUploadsOpen();

  const { runStartPrivateFile } = await import("./private-file-store");

  return await runStartPrivateFile(
    requireMediaAdminClient(),
    session,
    fileKindRule(kind),
    request,
  );
}

export async function checkPrivateFile(
  session: RequestSessionClient,
  kind: FileKind,
  fileId: string,
): Promise<void> {
  requireRequestSession(session);
  requireFileUploadsOpen();

  const { runCheckPrivateFile } = await import("./private-file-store");

  await runCheckPrivateFile(
    requireMediaAdminClient(),
    session,
    fileKindRule(kind),
    fileId,
  );
}

export async function readUploadedPrivateFile(
  session: RequestSessionClient,
  kind: FileKind,
  fileId: string,
): Promise<UploadedFile> {
  requireRequestSession(session);

  const { runReadUploadedPrivateFile } = await import("./private-file-store");

  return await runReadUploadedPrivateFile(
    requireMediaAdminClient(),
    session,
    fileKindRule(kind),
    fileId,
  );
}

export async function openPrivateFile(
  session: RequestSessionClient,
  kind: FileKind,
  fileId: string,
): Promise<OpenedFile> {
  requireRequestSession(session);

  const { runOpenPrivateFile } = await import("./private-file-store");

  return await runOpenPrivateFile(
    requireMediaAdminClient(),
    session,
    fileKindRule(kind),
    fileId,
  );
}

export async function cleanUpPrivateFiles(): Promise<PrivateFileCleanup> {
  const { runCleanUpPrivateFiles } = await import("./private-file-store");

  return await runCleanUpPrivateFiles(requireMediaAdminClient());
}
