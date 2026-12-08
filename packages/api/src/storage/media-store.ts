import "server-only";

import { createHash } from "node:crypto";

import { getAdminClient } from "@asym/database/supabase/admin";
import sharp, { type Metadata, type Sharp } from "sharp";

import { validateStrictImageContainer } from "./image-container";
import {
  buildMediaMasterKey,
  buildMediaStagingKey,
  buildMediaVariantKey,
  isAllowedMediaMimeType,
  isMediaVariantName,
  MEDIA_BUCKET,
  MEDIA_MAX_BYTES,
  MEDIA_MAX_CONCURRENT_TRANSFORMS,
  MEDIA_MAX_PIXELS,
  MEDIA_MAX_VARIANT_BYTES,
  MEDIA_STATUSES,
  MEDIA_VARIANT_DESCENDING_ORDER,
  MEDIA_VARIANT_WIDTHS,
  selectBoundedVariantWidths,
  type MediaMimeType,
  type MediaStatus,
  type MediaVariantName,
} from "./media-constants";
import { ApiHttpError } from "../shared/api-http-error";

import type { CommandClient } from "../posts/command-client";
import type { AuthenticatedContext } from "@asym/auth/context";

sharp.cache(false);

let activeMediaTransforms = 0;
const mediaTransformWaiters: Array<{
  grant: () => void;
  cancelled: boolean;
}> = [];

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
        if (idx >= 0) {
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
  upstream: ReadableStream<Uint8Array>,
  maxBytes: number,
): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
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
        if (reader !== current) return;
        if (done) {
          reader = null;
          current.releaseLock();
          controller.close();
          return;
        }
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            reader = null;
            await current
              .cancel("Media variant exceeded maximum byte ceiling")
              .catch(() => undefined);
            current.releaseLock();
            controller.error(
              new ApiHttpError(
                502,
                "Media variant exceeded maximum byte ceiling",
              ),
            );
            return;
          }
          controller.enqueue(value);
        }
      } catch (error) {
        if (reader !== current) return;
        reader = null;
        await current.cancel(error).catch(() => undefined);
        current.releaseLock();
        controller.error(error);
      }
    },
    async cancel(reason) {
      const current = reader;
      reader = null;
      if (!current) return;
      await current.cancel(reason).catch(() => undefined);
      current.releaseLock();
    },
  });
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FORMAT_TO_MIME: Readonly<Record<string, MediaMimeType>> = Object.freeze({
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
});

type StoredVariantJson = {
  key: string;
  width: number;
  height: number;
  byte_size: number;
  mime_type: MediaMimeType;
};

type MediaAssetRow = {
  id: string;
  tenant_id: string;
  status: MediaStatus;
  declared_byte_size: number;
  declared_mime_type: string;
  mime_type: string | null;
  content_hash: string | null;
  master_key: string | null;
  variants: Record<string, StoredVariantJson> | null;
  byte_size: number | null;
  width: number | null;
  height: number | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  purge_after: string | null;
};

export interface MediaVariantMetadata {
  key: string;
  width: number;
  height: number;
  byteSize: number;
  mimeType: MediaMimeType;
}

export interface MediaAssetRecord {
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
  if (
    !auth ||
    auth.isAuthenticated !== true ||
    typeof auth.tenantId !== "string" ||
    auth.tenantId.length === 0
  ) {
    throw new ApiHttpError(401, "Unauthorized");
  }
  return auth.tenantId;
}

function requireValidUuid(value: string): string {
  if (typeof value !== "string" || !UUID_RE.test(value)) {
    throw new ApiHttpError(404, "Media asset not found");
  }
  return value.toLowerCase();
}

function requireMediaAdminClient() {
  const { client, error } = getAdminClient();
  if (!client) {
    throw new ApiHttpError(503, error || "Media storage unavailable");
  }
  return client;
}

function normalizeVariants(
  raw: Record<string, StoredVariantJson> | null | undefined,
): Partial<Record<MediaVariantName, MediaVariantMetadata>> {
  const result: Partial<Record<MediaVariantName, MediaVariantMetadata>> = {};
  if (!raw || typeof raw !== "object") {
    return result;
  }
  for (const name of MEDIA_VARIANT_DESCENDING_ORDER) {
    const entry = raw[name];
    if (
      entry &&
      typeof entry.key === "string" &&
      typeof entry.width === "number" &&
      typeof entry.height === "number" &&
      typeof entry.byte_size === "number" &&
      typeof entry.mime_type === "string" &&
      isAllowedMediaMimeType(entry.mime_type)
    ) {
      result[name] = {
        key: entry.key,
        width: entry.width,
        height: entry.height,
        byteSize: entry.byte_size,
        mimeType: entry.mime_type,
      };
    }
  }
  return result;
}

const isText = (value: unknown): value is string => typeof value === "string";
const isTextOrNull = (value: unknown) => value === null || isText(value);
const isCount = (value: unknown) =>
  (typeof value === "number" && Number.isFinite(value)) ||
  (isText(value) && /^\d+$/.test(value));
const isCountOrNull = (value: unknown) => value === null || isCount(value);
const isDimensionOrNull = (value: unknown) =>
  value === null || (typeof value === "number" && Number.isFinite(value));

function parseMediaAssetRow(data: unknown): MediaAssetRow {
  const row = (data ?? {}) as Record<string, unknown>;
  const variants = row.variants;
  if (
    !data ||
    typeof data !== "object" ||
    !isText(row.id) ||
    !UUID_RE.test(row.id) ||
    !isText(row.tenant_id) ||
    !(MEDIA_STATUSES as readonly unknown[]).includes(row.status) ||
    !isCount(row.declared_byte_size) ||
    !isText(row.declared_mime_type) ||
    !isTextOrNull(row.mime_type) ||
    !isTextOrNull(row.content_hash) ||
    !isTextOrNull(row.master_key) ||
    !(
      variants === null ||
      (typeof variants === "object" && !Array.isArray(variants))
    ) ||
    !isCountOrNull(row.byte_size) ||
    !isDimensionOrNull(row.width) ||
    !isDimensionOrNull(row.height) ||
    !isTextOrNull(row.created_by) ||
    !isText(row.created_at) ||
    !isText(row.updated_at) ||
    !isTextOrNull(row.deleted_at) ||
    !isTextOrNull(row.purge_after)
  ) {
    throw new ApiHttpError(500, "Malformed media asset custody record");
  }
  return row as unknown as MediaAssetRow;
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
    declaredByteSize: Number(row.declared_byte_size),
    declaredMimeType: row.declared_mime_type,
    mimeType,
    contentHash: row.content_hash,
    masterKey: row.master_key,
    variants: normalizeVariants(row.variants),
    byteSize: row.byte_size === null ? null : Number(row.byte_size),
    width: row.width,
    height: row.height,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    purgeAfter: row.purge_after,
  };
}

function isNotFoundStorageError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const statusCode =
    "statusCode" in error
      ? String((error as { statusCode?: unknown }).statusCode)
      : "";
  const status =
    "status" in error ? Number((error as { status?: unknown }).status) : 0;
  const message =
    "message" in error ? String((error as { message?: unknown }).message) : "";
  const originalStatus =
    "originalError" in error &&
    error.originalError &&
    typeof error.originalError === "object" &&
    "status" in error.originalError
      ? Number((error.originalError as { status?: unknown }).status)
      : 0;
  return (
    statusCode === "404" ||
    status === 404 ||
    originalStatus === 404 ||
    /not\s*found|no such (key|object)/i.test(message)
  );
}

function isClientValidationError(error: unknown): boolean {
  return (
    error instanceof ApiHttpError && error.status >= 400 && error.status < 500
  );
}

function isAlreadyExistsStorageError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const statusCode =
    "statusCode" in error
      ? String((error as { statusCode?: unknown }).statusCode)
      : "";
  const status =
    "status" in error ? Number((error as { status?: unknown }).status) : 0;
  const message =
    "message" in error ? String((error as { message?: unknown }).message) : "";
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

async function assertZeroMetadata(bytes: Buffer): Promise<{
  width: number;
  height: number;
  mimeType: MediaMimeType;
}> {
  const meta = await sharp(bytes, {
    limitInputPixels: MEDIA_MAX_PIXELS,
    failOn: "error",
  }).metadata();
  const mimeType = meta.format ? FORMAT_TO_MIME[meta.format] : undefined;
  if (
    !mimeType ||
    typeof meta.width !== "number" ||
    typeof meta.height !== "number" ||
    meta.width <= 0 ||
    meta.height <= 0 ||
    meta.exif !== undefined ||
    meta.icc !== undefined ||
    meta.iptc !== undefined ||
    meta.xmp !== undefined ||
    meta.orientation !== undefined
  ) {
    throw new ApiHttpError(
      500,
      "Stored media failed metadata sanitization verification",
    );
  }
  return {
    width: meta.width,
    height: meta.height,
    mimeType,
  };
}

async function encodeImageFormat(
  pipeline: Sharp,
  mimeType: MediaMimeType,
  quality: number,
): Promise<Buffer> {
  if (mimeType === "image/jpeg") {
    return pipeline.jpeg({ quality, mozjpeg: false }).toBuffer();
  }
  if (mimeType === "image/webp") {
    return pipeline.webp({ quality }).toBuffer();
  }
  return pipeline.png({ compressionLevel: 9 }).toBuffer();
}

async function sanitizeMasterImage(rawBytes: Buffer): Promise<{
  bytes: Buffer;
  width: number;
  height: number;
  mimeType: MediaMimeType;
  contentHash: string;
}> {
  if (rawBytes.byteLength === 0) {
    throw new ApiHttpError(400, "Uploaded media object is empty");
  }
  if (rawBytes.byteLength > MEDIA_MAX_BYTES) {
    throw new ApiHttpError(413, "Uploaded media exceeds maximum byte limit");
  }

  const container = validateStrictImageContainer(rawBytes);

  let probe: Metadata;
  try {
    probe = await sharp(rawBytes, {
      limitInputPixels: MEDIA_MAX_PIXELS,
      failOn: "error",
    }).metadata();
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/pixel limit/i.test(message)) {
      throw new ApiHttpError(422, "Image exceeds 25 megapixel limit");
    }
    throw new ApiHttpError(415, "Unsupported or corrupted image file");
  }

  const mimeType = probe.format ? FORMAT_TO_MIME[probe.format] : undefined;
  if (!mimeType || mimeType !== container.mimeType) {
    throw new ApiHttpError(
      415,
      "Unsupported image format; only JPEG, PNG, and WebP are allowed",
    );
  }

  if (
    typeof probe.width !== "number" ||
    typeof probe.height !== "number" ||
    probe.width <= 0 ||
    probe.height <= 0
  ) {
    throw new ApiHttpError(415, "Invalid image dimensions");
  }

  if (probe.width * probe.height > MEDIA_MAX_PIXELS) {
    throw new ApiHttpError(422, "Image exceeds 25 megapixel limit");
  }

  let masterBytes: Buffer;
  try {
    masterBytes = await encodeImageFormat(
      sharp(rawBytes, {
        limitInputPixels: MEDIA_MAX_PIXELS,
        failOn: "error",
      }).rotate(),
      mimeType,
      88,
    );
  } catch {
    throw new ApiHttpError(415, "Image could not be decoded safely");
  }

  if (masterBytes.byteLength > MEDIA_MAX_BYTES && mimeType !== "image/png") {
    for (const quality of [75, 60]) {
      masterBytes = await encodeImageFormat(
        sharp(rawBytes, {
          limitInputPixels: MEDIA_MAX_PIXELS,
          failOn: "error",
        }).rotate(),
        mimeType,
        quality,
      );
      if (masterBytes.byteLength <= MEDIA_MAX_BYTES) {
        break;
      }
    }
  }

  if (masterBytes.byteLength > MEDIA_MAX_BYTES) {
    throw new ApiHttpError(413, "Sanitized master exceeds maximum byte limit");
  }

  const verified = await assertZeroMetadata(masterBytes);
  const contentHash = createHash("sha256").update(masterBytes).digest("hex");

  return {
    bytes: masterBytes,
    width: verified.width,
    height: verified.height,
    mimeType: verified.mimeType,
    contentHash,
  };
}

async function encodeBoundedVariant(
  masterBytes: Buffer,
  sourceMimeType: MediaMimeType,
  targetWidth: number,
): Promise<{
  bytes: Buffer;
  width: number;
  height: number;
  mimeType: MediaMimeType;
}> {
  let variantMime: MediaMimeType = sourceMimeType;
  let bytes = await encodeImageFormat(
    sharp(masterBytes, {
      limitInputPixels: MEDIA_MAX_PIXELS,
      failOn: "error",
    }).resize({
      width: targetWidth,
      withoutEnlargement: true,
    }),
    variantMime,
    85,
  );

  if (bytes.byteLength > MEDIA_MAX_VARIANT_BYTES) {
    if (variantMime === "image/png") {
      bytes = await sharp(masterBytes, {
        limitInputPixels: MEDIA_MAX_PIXELS,
        failOn: "error",
      })
        .resize({ width: targetWidth, withoutEnlargement: true })
        .png({ palette: true, quality: 85, compressionLevel: 9 })
        .toBuffer();

      if (bytes.byteLength > MEDIA_MAX_VARIANT_BYTES) {
        variantMime = "image/webp";
        bytes = await sharp(masterBytes, {
          limitInputPixels: MEDIA_MAX_PIXELS,
          failOn: "error",
        })
          .resize({ width: targetWidth, withoutEnlargement: true })
          .webp({ quality: 82 })
          .toBuffer();
      }
    } else {
      for (const quality of [72, 58]) {
        bytes = await encodeImageFormat(
          sharp(masterBytes, {
            limitInputPixels: MEDIA_MAX_PIXELS,
            failOn: "error",
          }).resize({
            width: targetWidth,
            withoutEnlargement: true,
          }),
          variantMime,
          quality,
        );
        if (bytes.byteLength <= MEDIA_MAX_VARIANT_BYTES) {
          break;
        }
      }
    }
  }

  if (bytes.byteLength > MEDIA_MAX_VARIANT_BYTES) {
    throw new ApiHttpError(413, "Bounded variant exceeds maximum byte limit");
  }

  const verified = await assertZeroMetadata(bytes);
  return {
    bytes,
    width: verified.width,
    height: verified.height,
    mimeType: verified.mimeType,
  };
}

async function uploadObjectIfAbsent(
  admin: ReturnType<typeof requireMediaAdminClient>,
  key: string,
  bytes: Buffer,
  mimeType: MediaMimeType,
): Promise<void> {
  const { error } = await admin.storage
    .from(MEDIA_BUCKET)
    .upload(key, bytes, { contentType: mimeType, upsert: false });
  if (error && !isAlreadyExistsStorageError(error)) {
    throw new ApiHttpError(502, "Failed to persist sanitized media object");
  }
}

type StoredVariantDigestJson = StoredVariantJson & { sha256?: string };

async function verifyStoredObjectIntegrity(
  admin: ReturnType<typeof requireMediaAdminClient>,
  key: string,
  expected: { byteSize: number; mimeType: MediaMimeType; sha256: string },
): Promise<boolean> {
  const { data, error } = await admin.storage.from(MEDIA_BUCKET).download(key);
  if (error || !data) {
    return false;
  }
  const bytes = Buffer.from(await data.arrayBuffer());
  if (bytes.byteLength !== expected.byteSize) {
    return false;
  }
  const actualHash = createHash("sha256").update(bytes).digest("hex");
  if (actualHash !== expected.sha256) {
    return false;
  }
  try {
    const meta = await assertZeroMetadata(bytes);
    return meta.mimeType === expected.mimeType;
  } catch {
    return false;
  }
}

async function verifyStoredObjectMetadata(
  admin: ReturnType<typeof requireMediaAdminClient>,
  key: string,
  expected?: { byteSize: number; mimeType: MediaMimeType; sha256: string },
): Promise<void> {
  const { data, error } = await admin.storage.from(MEDIA_BUCKET).download(key);
  if (error || !data) {
    throw new ApiHttpError(502, "Failed to verify persisted media object");
  }
  const bytes = Buffer.from(await data.arrayBuffer());
  const verified = await assertZeroMetadata(bytes);
  if (expected) {
    const actualHash = createHash("sha256").update(bytes).digest("hex");
    if (
      bytes.byteLength !== expected.byteSize ||
      verified.mimeType !== expected.mimeType ||
      actualHash !== expected.sha256
    ) {
      throw new ApiHttpError(500, "Stored media failed integrity verification");
    }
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
  if (!row || row.status !== "uploading") {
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
  if (
    !prepared ||
    typeof prepared !== "object" ||
    (prepared as Record<string, unknown>).outcome !== "prepared"
  ) {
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

function parseFinalizeRpcResult(data: unknown): FinalizeRpcResult {
  if (!data || typeof data !== "object" || !("outcome" in data)) {
    throw new ApiHttpError(500, "Unexpected media finalize RPC response");
  }
  const record = data as Record<string, unknown>;
  return {
    outcome: String(record.outcome),
    status: typeof record.status === "string" ? record.status : undefined,
    row:
      record.row === undefined || record.row === null
        ? undefined
        : parseMediaAssetRow(record.row),
  };
}

export type MediaFinalizeLane = "cms" | "ministry" | "care" | "donor_avatar";

type FinalizeInput = { assetId: string; signal?: AbortSignal } & (
  | { lane?: "cms" }
  | { lane: "ministry" | "care" | "donor_avatar"; sessionClient: CommandClient }
);

async function requireFinalizeLane(
  admin: ReturnType<typeof requireMediaAdminClient>,
  auth: AuthenticatedContext,
  tenantId: string,
  assetId: string,
  input: FinalizeInput,
): Promise<void> {
  if (input.lane === "care") {
    const { data, error } = await input.sessionClient.rpc(
      "admit_care_media_finalize",
      { p_asset_id: assetId },
    );
    if (error || data !== true)
      throw new ApiHttpError(
        error && error.code !== "42501" ? 500 : 404,
        "Media asset not found",
      );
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
  const uploadedBy =
    ministryData &&
    typeof ministryData === "object" &&
    "created_by" in ministryData
      ? ministryData.created_by
      : null;
  const donorAvatarOwner =
    donorAvatarData &&
    typeof donorAvatarData === "object" &&
    "user_id" in donorAvatarData
      ? donorAvatarData.user_id
      : null;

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
    const { data: live, error: readError } = await input.sessionClient.rpc(
      "current_user_assignments",
      {},
    );
    if (readError) {
      throw new ApiHttpError(500, "Failed to read the active donor assignment");
    }
    if (
      !Array.isArray(live) ||
      !live.some(
        (row) =>
          row?.id === assignment.assignmentId &&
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
    if (ministryData != null || donorAvatarData != null) {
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
  const { data: live, error: readError } = await input.sessionClient.rpc(
    "current_user_assignments",
    {},
  );
  if (readError)
    throw new ApiHttpError(
      500,
      "Failed to read the active missionary assignment",
    );
  if (
    !Array.isArray(live) ||
    !live.some(
      (row) =>
        row?.id === assignment.assignmentId &&
        row.user_id === auth.userId &&
        row.tenant_id === tenantId &&
        row.role === "missionary",
    )
  ) {
    throw new ApiHttpError(404, "Media asset not found");
  }
}

export async function finalizeMediaUpload(
  auth: AuthenticatedContext,
  input: FinalizeInput,
): Promise<MediaAssetRecord> {
  const tenantId = requireAdmittedTenantId(auth);
  const assetId = requireValidUuid(input.assetId);
  if (input.signal?.aborted) {
    throw createCancelledTransformError();
  }
  const admin = requireMediaAdminClient();

  const existing = await fetchMediaAssetRow(admin, tenantId, assetId);
  if (!existing) {
    throw new ApiHttpError(404, "Media asset not found");
  }
  if (
    ("care_purpose" in existing && existing.care_purpose != null) !==
    (input.lane === "care")
  )
    throw new ApiHttpError(404, "Media asset not found");
  await requireFinalizeLane(admin, auth, tenantId, assetId, input);
  if (existing.status === "ready") {
    return toMediaAssetRecord(existing);
  }
  if (existing.status !== "uploading") {
    throw new ApiHttpError(404, "Media asset not found");
  }

  const stagingPath = buildMediaStagingKey(tenantId, assetId);

  return withMediaTransformSlot(async () => {
    const current = await fetchMediaAssetRow(admin, tenantId, assetId);
    if (!current) {
      throw new ApiHttpError(404, "Media asset not found");
    }
    if (current.status === "ready") {
      return toMediaAssetRecord(current);
    }
    if (current.status !== "uploading") {
      throw new ApiHttpError(404, "Media asset not found");
    }

    let shouldCleanStaging = false;

    try {
      const { data: stagedBlob, error: downloadError } = await admin.storage
        .from(MEDIA_BUCKET)
        .download(stagingPath);

      if (downloadError || !stagedBlob) {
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
        await markFailedIfUploading(admin, tenantId, assetId);
        const afterFail = await fetchMediaAssetRow(admin, tenantId, assetId);
        if (afterFail?.status === "ready") {
          return toMediaAssetRecord(afterFail);
        }
        throw new ApiHttpError(400, "Uploaded media object is missing");
      }

      const rawBytes = Buffer.from(await stagedBlob.arrayBuffer());

      let sanitizedMaster: Awaited<ReturnType<typeof sanitizeMasterImage>>;
      try {
        sanitizedMaster = await sanitizeMasterImage(rawBytes);
      } catch (error) {
        if (isClientValidationError(error)) {
          await markFailedIfUploading(admin, tenantId, assetId);
          shouldCleanStaging = true;
        }
        throw error;
      }

      const variantNames = selectBoundedVariantWidths(sanitizedMaster.width);
      const encodedVariants: Array<{
        name: MediaVariantName;
        bytes: Buffer;
        sha256: string;
        width: number;
        height: number;
        mimeType: MediaMimeType;
      }> = [];

      try {
        for (const name of variantNames) {
          const encoded = await encodeBoundedVariant(
            sanitizedMaster.bytes,
            sanitizedMaster.mimeType,
            MEDIA_VARIANT_WIDTHS[name],
          );
          encodedVariants.push({
            name,
            bytes: encoded.bytes,
            sha256: createHash("sha256").update(encoded.bytes).digest("hex"),
            width: encoded.width,
            height: encoded.height,
            mimeType: encoded.mimeType,
          });
        }
      } catch (error) {
        if (isClientValidationError(error)) {
          await markFailedIfUploading(admin, tenantId, assetId);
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
      if (genError || !genData || typeof genData !== "object") {
        throw new ApiHttpError(
          500,
          "Failed to resolve media storage generation",
        );
      }
      const genRecord = genData as Record<string, unknown>;
      if (genRecord.outcome === "ready" && genRecord.row) {
        shouldCleanStaging = true;
        return toMediaAssetRecord(parseMediaAssetRow(genRecord.row));
      }
      if (genRecord.outcome === "missing" || genRecord.outcome === "terminal") {
        if (genRecord.status === "failed") {
          shouldCleanStaging = true;
        }
        throw new ApiHttpError(404, "Media asset not found");
      }

      let activeGeneration: string =
        typeof genRecord.generation === "string" &&
        UUID_RE.test(genRecord.generation)
          ? genRecord.generation
          : crypto.randomUUID();
      let reuseVerified = false;

      if (genRecord.outcome === "reuse_candidate") {
        const candidateMasterKey =
          typeof genRecord.master_key === "string"
            ? genRecord.master_key
            : buildMediaMasterKey(
                tenantId,
                sanitizedMaster.contentHash,
                activeGeneration,
              );
        const candidateVariants =
          genRecord.variants && typeof genRecord.variants === "object"
            ? (genRecord.variants as Record<
                string,
                Partial<StoredVariantDigestJson>
              >)
            : {};
        let allValid = await verifyStoredObjectIntegrity(
          admin,
          candidateMasterKey,
          {
            byteSize: sanitizedMaster.bytes.byteLength,
            mimeType: sanitizedMaster.mimeType,
            sha256: sanitizedMaster.contentHash,
          },
        );
        if (allValid) {
          for (const variant of encodedVariants) {
            const declaredVariant = candidateVariants[variant.name];
            const expectedVariantKey = buildMediaVariantKey(
              tenantId,
              sanitizedMaster.contentHash,
              variant.name,
              activeGeneration,
            );
            if (
              !declaredVariant ||
              declaredVariant.key !== expectedVariantKey ||
              declaredVariant.byte_size !== variant.bytes.byteLength ||
              declaredVariant.mime_type !== variant.mimeType ||
              (declaredVariant.sha256 !== undefined &&
                declaredVariant.sha256 !== variant.sha256)
            ) {
              allValid = false;
              break;
            }
            const ok = await verifyStoredObjectIntegrity(
              admin,
              expectedVariantKey,
              {
                byteSize: variant.bytes.byteLength,
                mimeType: variant.mimeType,
                sha256: variant.sha256,
              },
            );
            if (!ok) {
              allValid = false;
              break;
            }
          }
        }
        if (allValid) {
          reuseVerified = true;
        } else {
          activeGeneration = crypto.randomUUID();
        }
      }

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const masterKey = buildMediaMasterKey(
          tenantId,
          sanitizedMaster.contentHash,
          activeGeneration,
        );
        const variantsJson: Record<string, StoredVariantDigestJson> = {};
        for (const variant of encodedVariants) {
          variantsJson[variant.name] = {
            key: buildMediaVariantKey(
              tenantId,
              sanitizedMaster.contentHash,
              variant.name,
              activeGeneration,
            ),
            width: variant.width,
            height: variant.height,
            byte_size: variant.bytes.byteLength,
            mime_type: variant.mimeType,
            sha256: variant.sha256,
          };
        }

        const { data: declareData, error: declareError } = await admin.rpc(
          "declare_media_finalize",
          {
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
          },
        );
        if (declareError) {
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
          activeGeneration = crypto.randomUUID();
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
          await uploadObjectIfAbsent(
            admin,
            masterKey,
            sanitizedMaster.bytes,
            sanitizedMaster.mimeType,
          );
          for (const variant of encodedVariants) {
            const vKey = buildMediaVariantKey(
              tenantId,
              sanitizedMaster.contentHash,
              variant.name,
              activeGeneration,
            );
            await uploadObjectIfAbsent(
              admin,
              vKey,
              variant.bytes,
              variant.mimeType,
            );
          }

          await verifyStoredObjectMetadata(admin, masterKey, {
            byteSize: sanitizedMaster.bytes.byteLength,
            mimeType: sanitizedMaster.mimeType,
            sha256: sanitizedMaster.contentHash,
          });
          for (const variant of encodedVariants) {
            const vKey = buildMediaVariantKey(
              tenantId,
              sanitizedMaster.contentHash,
              variant.name,
              activeGeneration,
            );
            await verifyStoredObjectMetadata(admin, vKey, {
              byteSize: variant.bytes.byteLength,
              mimeType: variant.mimeType,
              sha256: variant.sha256,
            });
          }
        }

        const { data: publishData, error: publishError } = await admin.rpc(
          "publish_media_finalize",
          {
            p_tenant_id: tenantId,
            p_asset_id: assetId,
            p_content_hash: sanitizedMaster.contentHash,
            p_now: new Date().toISOString(),
            p_expected_master_key: masterKey,
          },
        );

        if (publishError) {
          throw new ApiHttpError(500, "Failed to finalize media asset custody");
        }

        const parsedPublish = parseFinalizeRpcResult(publishData);
        if (
          (parsedPublish.outcome === "published" ||
            parsedPublish.outcome === "ready") &&
          parsedPublish.row
        ) {
          shouldCleanStaging = true;
          return toMediaAssetRecord(parsedPublish.row);
        }
        if (parsedPublish.outcome === "mismatch") {
          throw new ApiHttpError(
            409,
            "Media finalize generation changed; retry finalize",
          );
        }
        if (parsedPublish.outcome === "generation_claimed" && attempt === 0) {
          activeGeneration = crypto.randomUUID();
          reuseVerified = false;
          continue;
        }
        if (parsedPublish.status === "failed") {
          shouldCleanStaging = true;
        }
        throw new ApiHttpError(404, "Media asset not found");
      }
      throw new ApiHttpError(409, "Media generation changed during finalize");
    } finally {
      if (shouldCleanStaging) {
        await admin.storage
          .from(MEDIA_BUCKET)
          .remove([stagingPath])
          .catch(() => undefined);
      }
    }
  }, input.signal);
}

interface ReadVariantInput {
  assetId: string;
  variant?: string | null;
  ifNoneMatch?: string | null;
}

export async function readMediaVariant(
  auth: AuthenticatedContext,
  input: ReadVariantInput,
): Promise<ReadMediaVariantResult> {
  return readVariantBytes(requireAdmittedTenantId(auth), input, "exact");
}

export async function readPublicMediaVariant(
  tenantId: string,
  input: ReadVariantInput,
): Promise<ReadMediaVariantResult> {
  return readVariantBytes(requireValidUuid(tenantId), input, "at-most");
}

async function readVariantBytes(
  tenantId: string,
  input: ReadVariantInput,
  selection: "exact" | "at-most",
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
  if (!row || row.status !== "ready" || !row.content_hash) {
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
  if (error || !upstream) {
    if (error && !isNotFoundStorageError(error)) {
      throw new ApiHttpError(502, "Failed to read media variant");
    }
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

type PurgeClaimPayload = {
  claim_id: string;
  tenant_id?: string;
  content_hash?: string;
  asset_id?: string;
  storage_keys: string[];
  deleted_count?: number;
  declared_failed_count?: number;
};

type PurgeRemovalScope =
  | { kind: "generation"; tenantId?: string; contentHash?: string }
  | { kind: "staging"; tenantId?: string; assetId?: string };

const CONTENT_HASH_RE = /^[0-9a-f]{64}$/;
const GENERATION_VARIANT_SUFFIX_RE =
  /^(?:-(?:w320|w960|w1600)|\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:-(?:w320|w960|w1600))?)?$/;

function areStorageKeysWithinScope(
  keys: readonly string[],
  scope: PurgeRemovalScope,
): boolean {
  if (scope.kind === "generation") {
    if (
      typeof scope.tenantId !== "string" ||
      !UUID_RE.test(scope.tenantId) ||
      typeof scope.contentHash !== "string" ||
      !CONTENT_HASH_RE.test(scope.contentHash)
    ) {
      return false;
    }
    const prefix = `${scope.tenantId}/${scope.contentHash}`;
    return keys.every((key) => {
      if (typeof key !== "string" || !key.startsWith(prefix)) {
        return false;
      }
      const rest = key.slice(prefix.length);
      return GENERATION_VARIANT_SUFFIX_RE.test(rest);
    });
  }
  if (
    typeof scope.tenantId !== "string" ||
    !UUID_RE.test(scope.tenantId) ||
    typeof scope.assetId !== "string" ||
    !UUID_RE.test(scope.assetId)
  ) {
    return false;
  }
  const expectedKey = buildMediaStagingKey(scope.tenantId, scope.assetId);
  return keys.every((key) => key === expectedKey);
}

function isConfirmedAbsentExistsResult(check: {
  data: boolean | null | undefined;
  error: unknown;
}): boolean {
  if (check.data !== false) {
    return false;
  }
  if (!check.error) {
    return true;
  }
  if (typeof check.error === "object" && check.error !== null) {
    const err = check.error as {
      status?: unknown;
      statusCode?: unknown;
      originalError?: { status?: unknown };
    };
    const status =
      typeof err.status === "number"
        ? err.status
        : typeof err.statusCode === "number"
          ? err.statusCode
          : typeof err.originalError?.status === "number"
            ? err.originalError.status
            : undefined;
    return status === 400 || status === 404;
  }
  return false;
}

async function removeAndVerifyAbsence(
  admin: ReturnType<typeof requireMediaAdminClient>,
  keys: readonly string[],
  scope: PurgeRemovalScope,
): Promise<{
  ok: boolean;
  failureCode: string | null;
  failedCalls: number;
}> {
  if (keys.length === 0) {
    return { ok: true, failureCode: null, failedCalls: 0 };
  }
  if (!areStorageKeysWithinScope(keys, scope)) {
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

async function executeMediaPurgeAndSweep(options: {
  limit?: number;
  ttlSeconds?: number;
  disposableTenantId: string | null;
}): Promise<MediaPurgeRunSummary> {
  const admin = requireMediaAdminClient();
  const limit = options.limit ?? 50;
  const ttlSeconds = options.ttlSeconds ?? 900;

  const { data: opened, error: openError } = await admin.rpc(
    "open_media_purge_run",
    {
      p_ttl_seconds: ttlSeconds,
    },
  );
  if (openError || !opened || typeof opened !== "object") {
    throw new ApiHttpError(500, "Failed to open media purge run");
  }
  const openRecord = opened as Record<string, unknown>;
  const runId = String(openRecord.run_id ?? "");
  const fencingToken = String(openRecord.fencing_token ?? "");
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
    const { data: abandonedData, error: abandonedError } = await admin.rpc(
      "fail_abandoned_media_uploads",
      {
        p_fencing_token: fencingToken,
        p_limit: limit,
      },
    );
    if (abandonedError) {
      throw new ApiHttpError(
        500,
        abandonedError.message || "Failed abandoned upload sweep",
      );
    }
    if (abandonedData && typeof abandonedData === "object") {
      counts.abandonedFailed = Number(
        (abandonedData as Record<string, unknown>).abandoned_count ?? 0,
      );
    }

    const { data: genClaimData, error: genClaimError } = await admin.rpc(
      "claim_media_generation_purges",
      {
        p_fencing_token: fencingToken,
        p_limit: limit,
        p_disposable_tenant_id: options.disposableTenantId,
      },
    );
    if (genClaimError) {
      throw new ApiHttpError(
        genClaimError.code === "42501" ? 403 : 500,
        genClaimError.message || "Failed to claim media generation purges",
      );
    }
    const genPayload = (genClaimData ?? {}) as Record<string, unknown>;
    counts.scanned = Number(genPayload.scanned ?? 0);
    counts.skippedLiveUse = Number(genPayload.skipped_live_use ?? 0);
    counts.skippedShared = Number(genPayload.skipped_shared ?? 0);
    const genClaims = Array.isArray(genPayload.claims)
      ? (genPayload.claims as PurgeClaimPayload[])
      : [];

    for (const claim of genClaims) {
      const outcome = await removeAndVerifyAbsence(
        admin,
        Array.isArray(claim.storage_keys) ? claim.storage_keys : [],
        {
          kind: "generation",
          tenantId: claim.tenant_id,
          contentHash: claim.content_hash,
        },
      );
      counts.failedStorageCalls += outcome.failedCalls;
      const { error: completeError } = await admin.rpc(
        "complete_media_purge_claim",
        {
          p_fencing_token: fencingToken,
          p_claim_id: claim.claim_id,
          p_outcome: outcome.ok ? "purged" : "failed",
          p_failure_code: outcome.failureCode,
        },
      );
      if (completeError) {
        throw new ApiHttpError(
          500,
          completeError.message || "Failed to complete media purge claim",
        );
      }
      if (outcome.ok) {
        counts.purged += Number(claim.deleted_count ?? 0);
        counts.declaredFailedPurged += Number(claim.declared_failed_count ?? 0);
      }
    }

    const { data: stagingClaimData, error: stagingClaimError } =
      await admin.rpc("claim_media_staging_sweeps", {
        p_fencing_token: fencingToken,
        p_limit: limit,
        p_disposable_tenant_id: options.disposableTenantId,
      });
    if (stagingClaimError) {
      throw new ApiHttpError(
        stagingClaimError.code === "42501" ? 403 : 500,
        stagingClaimError.message || "Failed to claim media staging sweeps",
      );
    }
    const stagingPayload = (stagingClaimData ?? {}) as Record<string, unknown>;
    const stagingClaims = Array.isArray(stagingPayload.claims)
      ? (stagingPayload.claims as PurgeClaimPayload[])
      : [];

    for (const claim of stagingClaims) {
      const outcome = await removeAndVerifyAbsence(
        admin,
        Array.isArray(claim.storage_keys) ? claim.storage_keys : [],
        {
          kind: "staging",
          tenantId: claim.tenant_id,
          assetId: claim.asset_id,
        },
      );
      counts.failedStorageCalls += outcome.failedCalls;
      const { error: completeError } = await admin.rpc(
        "complete_media_purge_claim",
        {
          p_fencing_token: fencingToken,
          p_claim_id: claim.claim_id,
          p_outcome: outcome.ok ? "swept" : "failed",
          p_failure_code: outcome.failureCode,
        },
      );
      if (completeError) {
        throw new ApiHttpError(
          500,
          completeError.message || "Failed to complete media staging claim",
        );
      }
      if (outcome.ok) {
        counts.stagingSwept += 1;
      }
    }

    const { error: finishError } = await admin.rpc("finish_media_purge_run", {
      p_fencing_token: fencingToken,
      p_status: "completed",
      p_counts: counts,
      p_failure_code: null,
    });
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
  return executeMediaPurgeAndSweep({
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
  return executeMediaPurgeAndSweep({
    limit: options.limit,
    ttlSeconds: options.ttlSeconds,
    disposableTenantId: requireValidUuid(options.tenantId),
  });
}

const LEGACY_PROFILES_AVATAR_PREFIX = "/storage/v1/object/public/profiles/";
const CUSTODY_MEDIA_PREFIX_RE =
  /^\/api\/media\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isSafeLegacyPathSegment(segment: string): boolean {
  if (!segment || /%(2f|5c)/i.test(segment)) return false;
  try {
    const decoded = decodeURIComponent(segment);
    return decoded !== "." && decoded !== "..";
  } catch {
    return false;
  }
}

export function parseLegacyDonorAvatarObjectKey(
  url: string | null | undefined,
  expected: { origin: string; tenantId: string; userId: string },
): string | null {
  if (!url || /[?#\\]/.test(url)) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (
    parsed.href !== url ||
    parsed.origin !== expected.origin ||
    parsed.username ||
    parsed.password ||
    !parsed.pathname.startsWith(LEGACY_PROFILES_AVATAR_PREFIX)
  ) {
    return null;
  }
  const objectKey = parsed.pathname.slice(LEGACY_PROFILES_AVATAR_PREFIX.length);
  const [purpose, tenantSegment, userSegment, ...rest] = objectKey.split("/");
  if (
    !expected.tenantId ||
    !expected.userId ||
    purpose !== "avatars" ||
    tenantSegment !== expected.tenantId ||
    userSegment !== expected.userId ||
    rest.length === 0 ||
    !rest.every(isSafeLegacyPathSegment)
  ) {
    return null;
  }
  return objectKey;
}

export interface LegacyDonorAvatarBackfillSummary {
  scanned: number;
  migrated: number;
  skippedAlreadyCustody: number;
  skippedUnownedOrInvalid: number;
  skippedChanged: number;
  failed: number;
  nextAfterId: string | null;
}

export async function backfillLegacyDonorAvatars(options?: {
  tenantId?: string;
  origin?: string;
  limit?: number;
  afterId?: string;
  dryRun?: boolean;
}): Promise<LegacyDonorAvatarBackfillSummary> {
  const originRaw = options?.origin ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  let origin: string | null = null;
  if (originRaw) {
    try {
      const u = new URL(originRaw);
      if (u.protocol === "https:" || u.protocol === "http:") origin = u.origin;
    } catch {
      origin = null;
    }
  }
  if (!origin) {
    throw new ApiHttpError(
      503,
      "Storage origin is not configured for backfill",
    );
  }
  const admin = requireMediaAdminClient();
  const limit = Math.max(1, Math.min(options?.limit ?? 100, 500));
  const summary: LegacyDonorAvatarBackfillSummary = {
    scanned: 0,
    migrated: 0,
    skippedAlreadyCustody: 0,
    skippedUnownedOrInvalid: 0,
    skippedChanged: 0,
    failed: 0,
    nextAfterId: null,
  };

  let donorQuery = admin
    .from("donors")
    .select("id, tenant_id, party_id, profile_id, avatar_url")
    .not("party_id", "is", null)
    .order("id", { ascending: true })
    .limit(limit);
  if (options?.tenantId) {
    donorQuery = donorQuery.eq("tenant_id", requireValidUuid(options.tenantId));
  }
  if (options?.afterId) {
    donorQuery = donorQuery.gt("id", requireValidUuid(options.afterId));
  }
  const { data: donors, error: donorError } = await donorQuery;
  if (donorError) {
    throw new ApiHttpError(500, "Failed to list donors for avatar backfill");
  }

  const donorRows = (donors ?? []) as Array<{
    id: string;
    tenant_id: string;
    party_id: string | null;
    profile_id: string | null;
    avatar_url: string | null;
  }>;
  if (donorRows.length === limit) {
    summary.nextAfterId = donorRows[donorRows.length - 1]!.id;
  }

  for (const donor of donorRows) {
    summary.scanned += 1;
    if (!donor.party_id) {
      summary.skippedUnownedOrInvalid += 1;
      continue;
    }
    const { data: links, error: linkError } = await admin
      .from("account_links")
      .select("user_id")
      .eq("tenant_id", donor.tenant_id)
      .eq("party_id", donor.party_id)
      .limit(2);
    if (linkError || !Array.isArray(links) || links.length !== 1) {
      summary.skippedUnownedOrInvalid += 1;
      continue;
    }
    const userId = String((links[0] as { user_id: string }).user_id);

    const { data: profileRow, error: profileError } = await admin
      .from("profiles")
      .select("id, avatar_url")
      .eq("user_id", userId)
      .maybeSingle();
    if (profileError) {
      summary.failed += 1;
      continue;
    }
    const profileAvatar =
      (profileRow as { avatar_url?: string | null } | null)?.avatar_url ?? null;
    const tenantAvatar = donor.avatar_url ?? null;
    let candidateUrl: string | null = null;
    if (tenantAvatar) {
      if (CUSTODY_MEDIA_PREFIX_RE.test(tenantAvatar)) {
        summary.skippedAlreadyCustody += 1;
        continue;
      }
      candidateUrl = tenantAvatar;
    } else if (profileAvatar) {
      if (CUSTODY_MEDIA_PREFIX_RE.test(profileAvatar)) {
        summary.skippedUnownedOrInvalid += 1;
        continue;
      }
      candidateUrl = profileAvatar;
    }
    if (!candidateUrl) {
      summary.skippedUnownedOrInvalid += 1;
      continue;
    }

    const objectKey = parseLegacyDonorAvatarObjectKey(candidateUrl, {
      origin,
      tenantId: donor.tenant_id,
      userId,
    });
    if (!objectKey) {
      summary.skippedUnownedOrInvalid += 1;
      continue;
    }

    const { data: legacyBlob, error: downloadError } = await admin.storage
      .from("profiles")
      .download(objectKey);
    if (downloadError || !legacyBlob) {
      summary.failed += 1;
      continue;
    }

    let rawBytes: Buffer;
    let sanitizedMaster: Awaited<ReturnType<typeof sanitizeMasterImage>>;
    const encodedVariants: Array<{
      name: MediaVariantName;
      bytes: Buffer;
      sha256: string;
      width: number;
      height: number;
      mimeType: MediaMimeType;
    }> = [];
    try {
      rawBytes = Buffer.from(await legacyBlob.arrayBuffer());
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
          bytes: encoded.bytes,
          sha256: createHash("sha256").update(encoded.bytes).digest("hex"),
          width: encoded.width,
          height: encoded.height,
          mimeType: encoded.mimeType,
        });
      }
    } catch {
      summary.skippedUnownedOrInvalid += 1;
      continue;
    }

    if (options?.dryRun) {
      summary.migrated += 1;
      continue;
    }

    const { data: started, error: startError } = await admin.rpc(
      "start_backfill_donor_avatar",
      {
        p_tenant_id: donor.tenant_id,
        p_donor_id: donor.id,
        p_user_id: userId,
        p_byte_size: sanitizedMaster.bytes.byteLength,
        p_mime_type: sanitizedMaster.mimeType,
      },
    );
    const assetId =
      started && typeof started === "object" && "asset_id" in started
        ? String((started as Record<string, unknown>).asset_id)
        : null;
    if (startError || !assetId || !UUID_RE.test(assetId)) {
      summary.failed += 1;
      continue;
    }

    let published = false;
    try {
      const generation = crypto.randomUUID();
      const masterKey = buildMediaMasterKey(
        donor.tenant_id,
        sanitizedMaster.contentHash,
        generation,
      );
      const variantsJson: Record<string, StoredVariantDigestJson> = {};
      for (const variant of encodedVariants) {
        variantsJson[variant.name] = {
          key: buildMediaVariantKey(
            donor.tenant_id,
            sanitizedMaster.contentHash,
            variant.name,
            generation,
          ),
          width: variant.width,
          height: variant.height,
          byte_size: variant.bytes.byteLength,
          mime_type: variant.mimeType,
          sha256: variant.sha256,
        };
      }

      const { data: declareData, error: declareError } = await admin.rpc(
        "declare_media_finalize",
        {
          p_tenant_id: donor.tenant_id,
          p_asset_id: assetId,
          p_content_hash: sanitizedMaster.contentHash,
          p_master_key: masterKey,
          p_variants: variantsJson,
          p_mime_type: sanitizedMaster.mimeType,
          p_byte_size: sanitizedMaster.bytes.byteLength,
          p_width: sanitizedMaster.width,
          p_height: sanitizedMaster.height,
          p_now: new Date().toISOString(),
        },
      );
      if (
        declareError ||
        parseFinalizeRpcResult(declareData).outcome !== "declared"
      ) {
        await markFailedIfUploading(admin, donor.tenant_id, assetId);
        summary.failed += 1;
        continue;
      }

      await uploadObjectIfAbsent(
        admin,
        masterKey,
        sanitizedMaster.bytes,
        sanitizedMaster.mimeType,
      );
      for (const variant of encodedVariants) {
        await uploadObjectIfAbsent(
          admin,
          buildMediaVariantKey(
            donor.tenant_id,
            sanitizedMaster.contentHash,
            variant.name,
            generation,
          ),
          variant.bytes,
          variant.mimeType,
        );
      }
      await verifyStoredObjectMetadata(admin, masterKey, {
        byteSize: sanitizedMaster.bytes.byteLength,
        mimeType: sanitizedMaster.mimeType,
        sha256: sanitizedMaster.contentHash,
      });
      for (const variant of encodedVariants) {
        await verifyStoredObjectMetadata(
          admin,
          buildMediaVariantKey(
            donor.tenant_id,
            sanitizedMaster.contentHash,
            variant.name,
            generation,
          ),
          {
            byteSize: variant.bytes.byteLength,
            mimeType: variant.mimeType,
            sha256: variant.sha256,
          },
        );
      }

      const { data: pubData, error: pubError } = await admin.rpc(
        "publish_media_finalize",
        {
          p_tenant_id: donor.tenant_id,
          p_asset_id: assetId,
          p_content_hash: sanitizedMaster.contentHash,
          p_now: new Date().toISOString(),
          p_expected_master_key: masterKey,
        },
      );
      const parsedPub = pubError ? null : parseFinalizeRpcResult(pubData);
      if (
        !parsedPub ||
        (parsedPub.outcome !== "published" && parsedPub.outcome !== "ready")
      ) {
        await markFailedIfUploading(admin, donor.tenant_id, assetId);
        summary.failed += 1;
        continue;
      }
      published = true;

      const { data: attachData, error: attachError } = await admin.rpc(
        "attach_backfilled_donor_avatar",
        {
          p_tenant_id: donor.tenant_id,
          p_donor_id: donor.id,
          p_user_id: userId,
          p_asset_id: assetId,
          p_expected_legacy_url: candidateUrl,
        },
      );
      if (attachError) {
        await Promise.resolve(
          admin.rpc("discard_backfilled_donor_avatar", {
            p_tenant_id: donor.tenant_id,
            p_donor_id: donor.id,
            p_user_id: userId,
            p_asset_id: assetId,
          }),
        ).catch(() => undefined);
        summary.failed += 1;
        continue;
      }
      const outcome =
        attachData && typeof attachData === "object" && "outcome" in attachData
          ? String((attachData as Record<string, unknown>).outcome)
          : "";
      if (outcome === "migrated") {
        summary.migrated += 1;
      } else {
        summary.skippedChanged += 1;
      }
    } catch {
      if (published) {
        await Promise.resolve(
          admin.rpc("discard_backfilled_donor_avatar", {
            p_tenant_id: donor.tenant_id,
            p_donor_id: donor.id,
            p_user_id: userId,
            p_asset_id: assetId,
          }),
        ).catch(() => undefined);
      } else {
        await markFailedIfUploading(admin, donor.tenant_id, assetId).catch(
          () => undefined,
        );
      }
      summary.failed += 1;
    }
  }

  return summary;
}
