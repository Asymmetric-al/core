import { createHash } from "node:crypto";

import sharp from "sharp";
import type { Metadata, Sharp } from "sharp";
import { z } from "zod";

import { validateStrictImageContainer } from "./image-container";
import {
  buildMediaMasterKey,
  buildMediaVariantKey,
  MEDIA_BUCKET,
  MEDIA_MAX_BYTES,
  MEDIA_MAX_PIXELS,
  MEDIA_MAX_VARIANT_BYTES,
  MEDIA_VARIANT_WIDTHS,
  selectBoundedVariantWidths,
} from "./media-constants";
import type { MediaMimeType, MediaVariantName } from "./media-constants";
import { ApiHttpError } from "../shared/api-http-error";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { Json } from "@asym/database/types";

sharp.cache(false);

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LEGACY_PROFILE_AVATAR_PREFIX = "/storage/v1/object/public/profiles/";

const CUSTODY_MEDIA_PREFIX_RE =
  /^\/(?:(?:admin|missionary)\/)?api\/media\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:$|\?)/i;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const HOSTED_SUPABASE_REF = /^([a-z0-9-]+)\.supabase\.co$/i;
const SUPABASE_HOST = /(?:^|\.)supabase\.(?:co|com)$/i;

const FORMAT_TO_MIME = new Map<string, MediaMimeType>([
  ["jpeg", "image/jpeg"],
  ["jpg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
]);

const storageErrorSchema = z.object({
  statusCode: z.union([z.string(), z.number()]).optional(),
  message: z.string().optional(),
});

const outcomeSchema = z.object({
  outcome: z.string(),
});

const startedAvatarSchema = z.object({
  asset_id: z.string(),
});

export interface DonorAvatarTargetOrigins {
  supabaseOrigin: string;
  storageOrigin: string;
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

type StoredVariantDigestJson = {
  key: string;
  width: number;
  height: number;
  byte_size: number;
  mime_type: MediaMimeType;
  sha256: string;
};

function requireValidUuid(value: string): string {
  if (!UUID_RE.test(value)) {
    throw new ApiHttpError(404, "Media asset not found");
  }

  return value.toLowerCase();
}

function hostedSupabaseRef(hostname: string): string | null {
  const match = HOSTED_SUPABASE_REF.exec(hostname);

  return match?.[1]?.toLowerCase() ?? null;
}

function parseTargetUrl(raw: string, label: string): URL {
  let parsed: URL;

  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid ${label} URL`);
  }

  const host = parsed.hostname.toLowerCase();

  const allowedProtocol =
    parsed.protocol === "https:" ||
    (parsed.protocol === "http:" && LOOPBACK_HOSTS.has(host));

  if (!allowedProtocol || parsed.username || parsed.password) {
    throw new Error(`Invalid ${label} origin`);
  }

  return parsed;
}

export function assertMatchingDonorAvatarTarget(input: {
  supabaseUrl: string;
  origin?: string;
  expectedProjectRef?: string;
}): DonorAvatarTargetOrigins {
  const clientUrl = parseTargetUrl(input.supabaseUrl, "Supabase client");

  const originUrl = input.origin
    ? parseTargetUrl(input.origin, "storage origin")
    : clientUrl;

  const clientHost = clientUrl.hostname.toLowerCase();
  const originHost = originUrl.hostname.toLowerCase();
  const clientRef = hostedSupabaseRef(clientHost);
  const originRef = hostedSupabaseRef(originHost);
  const clientHosted = Boolean(clientRef) || SUPABASE_HOST.test(clientHost);
  const originHosted = Boolean(originRef) || SUPABASE_HOST.test(originHost);
  const expected = input.expectedProjectRef?.trim().toLowerCase() || null;

  if (expected) {
    if (
      !clientRef ||
      !originRef ||
      clientRef !== expected ||
      originRef !== expected
    ) {
      throw new Error(
        "Supabase client and origin targets do not match expected project ref",
      );
    }

    return {
      supabaseOrigin: clientUrl.origin,
      storageOrigin: originUrl.origin,
    };
  }

  if (clientHosted || originHosted) {
    if (!clientRef || !originRef || clientRef !== originRef) {
      throw new Error(
        "Supabase client and origin targets identify different projects",
      );
    }

    return {
      supabaseOrigin: clientUrl.origin,
      storageOrigin: originUrl.origin,
    };
  }

  if (LOOPBACK_HOSTS.has(clientHost) !== LOOPBACK_HOSTS.has(originHost)) {
    throw new Error(
      "Supabase client and origin targets mix loopback and non-loopback hosts",
    );
  }

  if (
    !LOOPBACK_HOSTS.has(clientHost) &&
    clientUrl.origin !== originUrl.origin
  ) {
    throw new Error(
      "Supabase client and origin targets identify different origins",
    );
  }

  return {
    supabaseOrigin: clientUrl.origin,
    storageOrigin: originUrl.origin,
  };
}

function isSafeLegacyPathSegment(segment: string): boolean {
  if (!segment || /%(2f|5c)/i.test(segment)) {
    return false;
  }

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
  if (!url || /[?#\\]/.test(url)) {
    return null;
  }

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
    !parsed.pathname.startsWith(LEGACY_PROFILE_AVATAR_PREFIX)
  ) {
    return null;
  }

  const objectKey = parsed.pathname.slice(LEGACY_PROFILE_AVATAR_PREFIX.length);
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

function isAlreadyExistsStorageError(cause: unknown): boolean {
  const parsed = storageErrorSchema.safeParse(cause);

  if (!parsed.success) {
    return false;
  }

  const status = String(parsed.data.statusCode ?? "");
  const message = (parsed.data.message ?? "").toLowerCase();

  return (
    status === "409" ||
    message.includes("already exists") ||
    message.includes("duplicate")
  );
}

async function markFailedIfUploading(
  admin: AdminSupabaseClient,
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

  const mimeType = meta.format ? FORMAT_TO_MIME.get(meta.format) : undefined;

  if (
    !mimeType ||
    meta.width === undefined ||
    meta.height === undefined ||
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
    return await pipeline.jpeg({ quality, mozjpeg: false }).toBuffer();
  }

  if (mimeType === "image/webp") {
    return await pipeline.webp({ quality }).toBuffer();
  }

  return await pipeline.png({ compressionLevel: 9 }).toBuffer();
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

  const mimeType = probe.format ? FORMAT_TO_MIME.get(probe.format) : undefined;

  if (!mimeType || mimeType !== container.mimeType) {
    throw new ApiHttpError(
      415,
      "Unsupported image format; only JPEG, PNG, and WebP are allowed",
    );
  }

  if (
    probe.width === undefined ||
    probe.height === undefined ||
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
  admin: AdminSupabaseClient,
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

async function verifyStoredObjectMetadata(
  admin: AdminSupabaseClient,
  key: string,
  expected: { byteSize: number; mimeType: MediaMimeType; sha256: string },
): Promise<void> {
  const { data, error } = await admin.storage.from(MEDIA_BUCKET).download(key);

  if (error || !(data instanceof Blob)) {
    throw new ApiHttpError(502, "Failed to verify persisted media object");
  }

  const bytes = Buffer.from(await data.arrayBuffer());
  const verified = await assertZeroMetadata(bytes);
  const actualHash = createHash("sha256").update(bytes).digest("hex");

  if (
    bytes.byteLength !== expected.byteSize ||
    verified.mimeType !== expected.mimeType ||
    actualHash !== expected.sha256
  ) {
    throw new ApiHttpError(500, "Stored media failed integrity verification");
  }
}

function parseFinalizeOutcome(data: Json): string {
  const parsed = outcomeSchema.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Invalid finalize RPC response");
  }

  return parsed.data.outcome;
}

export async function runLegacyDonorAvatarBackfill(
  admin: AdminSupabaseClient,
  options?: {
    tenantId?: string;
    origin?: string;
    limit?: number;
    afterId?: string;
    dryRun?: boolean;
  },
): Promise<LegacyDonorAvatarBackfillSummary> {
  const originRaw =
    options?.origin?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();

  let origin: string | null = null;

  if (originRaw) {
    try {
      const u = new URL(originRaw);

      if (u.protocol === "https:" || u.protocol === "http:") {
        origin = u.origin;
      }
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
    .select("id, tenant_id, party_id, avatar_url")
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

  const donorRows = donors ?? [];
  const lastDonor = donorRows.at(-1);

  if (donorRows.length === limit && lastDonor) {
    summary.nextAfterId = lastDonor.id;
  }

  for (const donor of donorRows) {
    summary.scanned += 1;

    if (!donor.tenant_id || !donor.party_id) {
      summary.skippedUnownedOrInvalid += 1;
      continue;
    }

    const donorTenantId = donor.tenant_id;

    const { data: links, error: linkError } = await admin
      .from("account_links")
      .select("user_id")
      .eq("tenant_id", donorTenantId)
      .eq("party_id", donor.party_id)
      .limit(2);

    if (linkError) {
      summary.failed += 1;
      continue;
    }

    if (!Array.isArray(links) || links.length !== 1) {
      summary.skippedUnownedOrInvalid += 1;
      continue;
    }

    const [firstLink] = links;

    if (!firstLink) {
      summary.skippedUnownedOrInvalid += 1;
      continue;
    }

    const userId = firstLink.user_id;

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
      tenantId: donorTenantId,
      userId,
    });

    if (!objectKey) {
      summary.skippedUnownedOrInvalid += 1;
      continue;
    }

    const { data: legacyBlob, error: downloadError } = await admin.storage
      .from("profiles")
      .download(objectKey);

    if (downloadError || !(legacyBlob instanceof Blob)) {
      summary.failed += 1;
      continue;
    }

    let rawBytes: Buffer;
    let sanitizedMaster: Awaited<ReturnType<typeof sanitizeMasterImage>>;

    const encodedVariants: {
      name: MediaVariantName;
      bytes: Buffer;
      sha256: string;
      width: number;
      height: number;
      mimeType: MediaMimeType;
    }[] = [];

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
        p_tenant_id: donorTenantId,
        p_donor_id: donor.id,
        p_user_id: userId,
        p_byte_size: sanitizedMaster.bytes.byteLength,
        p_mime_type: sanitizedMaster.mimeType,
      },
    );

    const parsedStarted = startedAvatarSchema.safeParse(started);
    const assetId = parsedStarted.success ? parsedStarted.data.asset_id : null;

    if (startError || !assetId || !UUID_RE.test(assetId)) {
      summary.failed += 1;
      continue;
    }

    let published = false;

    try {
      const generation = crypto.randomUUID();

      const masterKey = buildMediaMasterKey(
        donorTenantId,
        sanitizedMaster.contentHash,
        generation,
      );

      const variantsJson: Record<string, StoredVariantDigestJson> = {};

      for (const variant of encodedVariants) {
        variantsJson[variant.name] = {
          key: buildMediaVariantKey(
            donorTenantId,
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
          p_tenant_id: donorTenantId,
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

      if (declareError || parseFinalizeOutcome(declareData) !== "declared") {
        await markFailedIfUploading(admin, donorTenantId, assetId);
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
            donorTenantId,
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
            donorTenantId,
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
          p_tenant_id: donorTenantId,
          p_asset_id: assetId,
          p_content_hash: sanitizedMaster.contentHash,
          p_now: new Date().toISOString(),
          p_expected_master_key: masterKey,
        },
      );

      const pubOutcome = pubError ? null : parseFinalizeOutcome(pubData);

      if (pubOutcome !== "published" && pubOutcome !== "ready") {
        await markFailedIfUploading(admin, donorTenantId, assetId);
        summary.failed += 1;
        continue;
      }

      published = true;

      const { data: attachData, error: attachError } = await admin.rpc(
        "attach_backfilled_donor_avatar",
        {
          p_tenant_id: donorTenantId,
          p_donor_id: donor.id,
          p_user_id: userId,
          p_asset_id: assetId,
          p_expected_legacy_url: candidateUrl,
        },
      );

      if (attachError) {
        await Promise.resolve(
          admin.rpc("discard_backfilled_donor_avatar", {
            p_tenant_id: donorTenantId,
            p_donor_id: donor.id,
            p_user_id: userId,
            p_asset_id: assetId,
          }),
        ).catch(() => undefined);
        summary.failed += 1;
        continue;
      }

      const parsedAttach = outcomeSchema.safeParse(attachData);
      const outcome = parsedAttach.success ? parsedAttach.data.outcome : "";

      if (outcome === "migrated") {
        summary.migrated += 1;
      } else {
        summary.skippedChanged += 1;
      }
    } catch {
      await (published
        ? Promise.resolve(
            admin.rpc("discard_backfilled_donor_avatar", {
              p_tenant_id: donorTenantId,
              p_donor_id: donor.id,
              p_user_id: userId,
              p_asset_id: assetId,
            }),
          ).catch(() => undefined)
        : markFailedIfUploading(admin, donorTenantId, assetId).catch(
            () => undefined,
          ));

      summary.failed += 1;
    }
  }

  return summary;
}
