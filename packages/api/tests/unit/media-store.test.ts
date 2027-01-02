import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { offlineFetch } from "./offline-supabase";
import { BROKEN_LIMITS, loadWithEveryLimit } from "../fixtures/cms-capacity";
import { strictTableClient } from "../fixtures/strict-table-client";
import { defined, entryAt } from "../fixtures/defined";
import {
  buildMediaMasterKey,
  buildMediaStagingKey,
  buildMediaVariantKey,
  MEDIA_ALLOWED_MIME_TYPES,
  MEDIA_BUCKET,
  MEDIA_MAX_BYTES,
  MEDIA_MAX_PIXELS,
  MEDIA_MAX_VARIANT_BYTES,
  MEDIA_PURGE_DELAY_DAYS,
  MEDIA_VARIANT_NAMES,
  MEDIA_VARIANT_WIDTHS,
  selectBoundedVariantWidths,
} from "../../src/storage/media-constants";

import type { ReadMediaVariantResult } from "../../src/storage/media-store";

import type { AuthenticatedContext } from "@asym/auth/context";
import type { Json } from "@asym/database/types";
import {
  injectJpegXmpSegment,
  injectWebpXmpChunk,
} from "../fixtures/media-xmp";

vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");

afterAll(() => vi.unstubAllEnvs());

const {
  confirmCmsMediaRegistration,
  probeCmsUpload,
  finalizeMediaUpload,
  issueSignedUpload,
  readMediaVariant,
  runDisposableMediaPurgeAndSweep,
  runMediaPurgeAndSweep,
} = await import("../../src/storage/media-store");

type RpcParams = Readonly<Record<string, Json | undefined>>;

type AssetRow = {
  id: string;
  tenant_id: string;
  status: "uploading" | "ready" | "failed" | "contained" | "deleted";
  declared_byte_size: Json;
  declared_mime_type: string;
  mime_type: string | null;
  content_hash: string | null;
  master_key: string | null;
  variants: Record<
    string,
    {
      key: string;
      width: number;
      height: number;
      byte_size: number;
      mime_type: string;
      sha256?: string;
    }
  >;
  byte_size: number | null;
  width: number | null;
  height: number | null;
  created_by: string | null;
  created_at: Json;
  updated_at: string;
  deleted_at: string | null;
  purge_after: string | null;
  generation?: string | null;
  upload_token_expires_at?: string | null;
  failed_at?: string | null;
  purged_at?: string | null;
  staging_swept_at?: string | null;
  purge_failure_code?: string | null;
  purge_failed_at?: string | null;
};

type MinistryUpload = {
  tenant_id: string;
  asset_id: string;
  created_by: string;
};

type DonorAvatarUpload = {
  tenant_id: string;
  asset_id: string;
  user_id: string;
};

type StoredObject = {
  bytes: Buffer;
  contentType: string;
  version: number;
};

type StorageFailure = { message: string; statusCode: string };

interface MediaState {
  rows: Map<string, AssetRow>;
  objects: Map<string, StoredObject>;
  uploadCalls: string[];
  removeCalls: string[][];
  signedUploadCalls: string[];
  downloadCalls: string[];
  streamDownloadCalls: string[];
  onBeforeCasUpdate: null | ((id: string) => void | Promise<void>);
  onBeforeStagingDownload: null | ((path: string) => void | Promise<void>);
  onAfterUpload: null | ((path: string) => void);
  nextDownloadError: StorageFailure | null;
  nextStreamError: StorageFailure | null;
  nextUploadError: StorageFailure | null;
  nextUpdateError: null | { message: string; code?: string };
  nextStreamBody: ReadableStream<Uint8Array> | null;
  ministryUploads: Map<string, MinistryUpload>;
  donorAvatarUploads: DonorAvatarUpload[];
  rpcCalls: { fn: string; params: RpcParams }[];
  existsCalls: string[];
  headStatuses: Map<string, number>;
  customRpcHandler:
    | null
    | ((
        fnName: string,
        params: RpcParams,
      ) => Promise<{ data: unknown; error: unknown } | null>);
  nextRemoveError: null | { message: string; statusCode?: string };
  keepObjectOnRemove: Set<string>;
}

const fakeState: MediaState = {
  rows: new Map(),
  objects: new Map(),
  uploadCalls: [],
  removeCalls: [],
  signedUploadCalls: [],
  downloadCalls: [],
  streamDownloadCalls: [],
  onBeforeCasUpdate: null,
  onBeforeStagingDownload: null,
  onAfterUpload: null,
  nextDownloadError: null,
  nextStreamError: null,
  nextUploadError: null,
  nextUpdateError: null,
  nextStreamBody: null,
  ministryUploads: new Map(),
  donorAvatarUploads: [],
  rpcCalls: [],
  existsCalls: [],
  headStatuses: new Map(),
  customRpcHandler: null,
  nextRemoveError: null,
  keepObjectOnRemove: new Set(),
};

const assetRpc = z.object({ p_tenant_id: z.string(), p_asset_id: z.string() });

const finalizeRpc = assetRpc.extend({
  p_content_hash: z.string(),
  p_now: z.string().nullish(),
});

const declareRpc = finalizeRpc.extend({
  p_master_key: z.string(),
  p_mime_type: z.string(),
  p_variants: z.record(
    z.string(),
    z.looseObject({
      key: z.string(),
      width: z.number(),
      height: z.number(),
      byte_size: z.number(),
      mime_type: z.string(),
      sha256: z.string().optional(),
    }),
  ),
  p_byte_size: z.number(),
  p_width: z.number(),
  p_height: z.number(),
});

async function mediaRpc(
  fnName: string,
  params: RpcParams,
): Promise<{ data: unknown; error: unknown }> {
  fakeState.rpcCalls.push({ fn: fnName, params: structuredClone(params) });

  if (fakeState.customRpcHandler) {
    const custom = await fakeState.customRpcHandler(fnName, params);

    if (custom !== null) {
      return custom;
    }
  }

  if (fnName === "cms_media_preparation") {
    const since = new Date().toISOString();
    const { p_action: action } = params;
    const body = z.record(z.string(), z.json()).parse(params.p_payload);
    const target = assetRpc.parse(params);

    if (action === "status") {
      return {
        data: {
          outcome: "current",
          status: "uploading",
          since: null,
          reason: null,
        },
        error: null,
      };
    }

    if (action === "begin") {
      return { data: { outcome: "started", attempt: 1, since }, error: null };
    }

    if (action === "fail") {
      const rejected = !["service", "waiting"].includes(
        z.string().parse(body.reason),
      );

      if (rejected) {
        const row = defined(fakeState.rows.get(target.p_asset_id));
        row.status = "failed";
      }

      return {
        data: {
          outcome: "recorded",
          status: rejected ? "failed" : "retry",
          reason: rejected ? body.reason : "service",
          since,
        },
        error: null,
      };
    }

    if (action === "source") {
      const checked = await mediaRpc("check_cms_media_source", {
        ...target,
        p_actor_id: params.p_actor_id,
        p_assignment_id: params.p_assignment_id,
        p_sha256: body.sha256,
        p_byte_size: body.size,
        p_mime_type: body.type,
      });

      return { data: { outcome: checked.data }, error: checked.error };
    }

    if (action === "declare") {
      return await mediaRpc("declare_media_finalize", {
        ...target,
        p_master_key: body.masterKey,
        p_content_hash: body.contentHash,
        p_variants: body.variants,
        p_mime_type: body.mimeType,
        p_width: body.width,
        p_height: body.height,
        p_byte_size: body.byteSize,
      });
    }

    expect(action).toBe("ready");

    return await mediaRpc("publish_media_finalize", {
      ...target,
      p_content_hash: body.contentHash,
      p_expected_master_key: body.masterKey,
    });
  }

  if (fnName === "check_cms_media_source") {
    if (params.p_byte_size === null) {
      return { data: "uploading", error: null };
    }

    if (params.p_mime_type === null) {
      if (fakeState.nextUpdateError) {
        const error = fakeState.nextUpdateError;
        fakeState.nextUpdateError = null;

        return { data: null, error };
      }

      const row = defined(
        fakeState.rows.get(assetRpc.parse(params).p_asset_id),
      );

      row.status = "failed";

      const tooLarge = z.number().parse(params.p_byte_size) > MEDIA_MAX_BYTES;

      return { data: tooLarge ? "size" : "invalid", error: null };
    }

    return { data: "verified", error: null };
  }

  if (fnName === "prepare_media_upload_token") {
    const { p_tenant_id: tenantId, p_asset_id: assetId } =
      assetRpc.parse(params);

    const row = fakeState.rows.get(assetId);

    if (!row || row.tenant_id !== tenantId || row.status !== "uploading") {
      return { data: { outcome: "missing" }, error: null };
    }

    const nextExpiry = new Date(Date.now() + 3 * 3_600_000).toISOString();
    const currentExpiry = row.upload_token_expires_at;

    const effective =
      currentExpiry && new Date(currentExpiry) > new Date(nextExpiry)
        ? currentExpiry
        : nextExpiry;

    fakeState.rows.set(assetId, {
      ...row,
      upload_token_expires_at: effective,
      updated_at: new Date().toISOString(),
    });

    return {
      data: { outcome: "prepared", upload_token_expires_at: effective },
      error: null,
    };
  }

  if (fnName === "resolve_media_finalize_generation") {
    const {
      p_tenant_id: tenantId,
      p_asset_id: assetId,
      p_content_hash: contentHash,
    } = finalizeRpc.parse(params);

    const row = fakeState.rows.get(assetId);

    if (!row || row.tenant_id !== tenantId) {
      return { data: { outcome: "missing" }, error: null };
    }

    if (row.status === "ready") {
      return {
        data: { outcome: "ready", row: structuredClone(row) },
        error: null,
      };
    }

    if (row.status !== "uploading") {
      return {
        data: { outcome: "terminal", status: row.status },
        error: null,
      };
    }

    for (const candidate of fakeState.rows.values()) {
      if (
        candidate.tenant_id === tenantId &&
        candidate.content_hash === contentHash &&
        (candidate.status === "ready" || candidate.status === "contained") &&
        candidate.generation &&
        candidate.master_key
      ) {
        return {
          data: {
            outcome: "reuse_candidate",
            generation: candidate.generation,
            master_key: candidate.master_key,
            variants: structuredClone(candidate.variants),
          },
          error: null,
        };
      }
    }

    return {
      data: { outcome: "new_generation", generation: randomUUID() },
      error: null,
    };
  }

  if (fnName === "declare_media_finalize") {
    const declared = declareRpc.parse(params);
    const tenantId = declared.p_tenant_id;
    const assetId = declared.p_asset_id;
    const contentHash = declared.p_content_hash;
    const row = fakeState.rows.get(assetId);

    if (!row || row.tenant_id !== tenantId) {
      return { data: { outcome: "missing" }, error: null };
    }

    if (row.status === "ready") {
      return {
        data: { outcome: "ready", row: structuredClone(row) },
        error: null,
      };
    }

    if (row.status !== "uploading") {
      return {
        data: { outcome: "terminal", status: row.status },
        error: null,
      };
    }

    const masterKeyStr = declared.p_master_key;
    const genMatch = /^[^/]+\/[^/]+\/([0-9a-f-]{36})$/i.exec(masterKeyStr);

    const updated: AssetRow = {
      ...row,
      mime_type: declared.p_mime_type,
      content_hash: contentHash,
      generation: genMatch ? entryAt(genMatch, 1) : null,
      master_key: masterKeyStr,
      variants: structuredClone(declared.p_variants),
      byte_size: declared.p_byte_size,
      width: declared.p_width,
      height: declared.p_height,
      updated_at: declared.p_now ?? new Date().toISOString(),
    };

    fakeState.rows.set(assetId, updated);

    return {
      data: { outcome: "declared", row: structuredClone(updated) },
      error: null,
    };
  }

  if (fnName === "publish_media_finalize") {
    const published = finalizeRpc.parse(params);
    const tenantId = published.p_tenant_id;
    const assetId = published.p_asset_id;
    const contentHash = published.p_content_hash;
    await fakeState.onBeforeCasUpdate?.(assetId);

    if (fakeState.nextUpdateError) {
      const err = fakeState.nextUpdateError;
      fakeState.nextUpdateError = null;

      return { data: null, error: err };
    }

    const row = fakeState.rows.get(assetId);

    if (!row || row.tenant_id !== tenantId) {
      return { data: { outcome: "missing" }, error: null };
    }

    if (row.status === "ready") {
      return {
        data: { outcome: "ready", row: structuredClone(row) },
        error: null,
      };
    }

    if (row.status !== "uploading") {
      return {
        data: { outcome: "terminal", status: row.status },
        error: null,
      };
    }

    if (row.content_hash !== contentHash) {
      return {
        data: { outcome: "mismatch", status: row.status },
        error: null,
      };
    }

    const updated: AssetRow = {
      ...row,
      status: "ready",
      updated_at: published.p_now ?? new Date().toISOString(),
    };

    fakeState.rows.set(assetId, updated);

    return {
      data: { outcome: "published", row: structuredClone(updated) },
      error: null,
    };
  }

  throw new Error(`Unexpected RPC: ${fnName}`);
}

const updateSchema = z.strictObject({
  status: z.literal("failed").optional(),
  updated_at: z.string(),
});

async function mediaTable(url: URL, request: Request) {
  const table = url.pathname.slice("/rest/v1/".length);
  const id = url.searchParams.get("id")?.slice(3);
  const update = request.method === "PATCH";

  if (update) {
    if (fakeState.nextUpdateError) {
      const error = fakeState.nextUpdateError;
      fakeState.nextUpdateError = null;

      return Response.json(error, { status: 400 });
    }

    if (table !== "media_assets" || !id) {
      throw new Error("Unexpected media update");
    }

    await fakeState.onBeforeCasUpdate?.(id);
  }

  const db = strictTableClient<AssetRow | MinistryUpload | DonorAvatarUpload>({
    media_assets: [...fakeState.rows.values()],
    ministry_media_uploads: [...fakeState.ministryUploads.values()],
    donor_avatar_uploads: fakeState.donorAvatarUploads,
  });

  const query = db
    .from(table)
    .select(update ? "*" : defined(url.searchParams.get("select")));

  for (const [key, value] of url.searchParams) {
    if (key === "select") {
      continue;
    }

    if (!value.startsWith("eq.")) {
      throw new Error(`Unsupported media filter ${value}`);
    }

    query.eq(key, value.slice(3));
  }

  const { data } = await query;

  if (!update) {
    return Response.json(data);
  }

  const patch = updateSchema.parse(await request.json());
  const ids = z.array(z.object({ id: z.string() })).parse(data);

  for (const row of ids) {
    fakeState.rows.set(row.id, {
      ...defined(fakeState.rows.get(row.id)),
      ...patch,
    });
  }

  return Response.json(ids);
}

function download(key: string) {
  const error = fakeState.nextDownloadError ?? fakeState.nextStreamError;

  if (error) {
    if (fakeState.nextStreamError) {
      fakeState.streamDownloadCalls.push(key);
    } else {
      fakeState.downloadCalls.push(key);
    }

    fakeState.nextDownloadError = null;
    fakeState.nextStreamError = null;

    return Response.json(error, { status: Number(error.statusCode) });
  }

  const stored = fakeState.objects.get(key);

  if (!stored) {
    fakeState.downloadCalls.push(key);

    return Response.json(
      { message: "Object not found", statusCode: "404" },
      { status: 404 },
    );
  }

  const { bytes, contentType } = stored;

  const stream =
    fakeState.nextStreamBody ??
    new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = Math.max(1, Math.ceil(bytes.byteLength / 3));

        for (let offset = 0; offset < bytes.byteLength; offset += chunk) {
          controller.enqueue(
            new Uint8Array(bytes.subarray(offset, offset + chunk)),
          );
        }

        controller.close();
      },
    });

  fakeState.nextStreamBody = null;

  class StorageDownload extends Response {
    override get body() {
      fakeState.streamDownloadCalls.push(key);

      return super.body;
    }
    override async blob() {
      fakeState.downloadCalls.push(key);

      return await super.blob();
    }
  }

  return new StorageDownload(stream, {
    headers: { "content-type": contentType },
  });
}

async function mediaStorage(url: URL, request: Request) {
  const bucketPath = `/storage/v1/object/${MEDIA_BUCKET}`;
  const signPath = `/storage/v1/object/upload/sign/${MEDIA_BUCKET}/`;

  if (request.method === "POST" && url.pathname.startsWith(signPath)) {
    const key = url.pathname.slice(signPath.length);
    fakeState.signedUploadCalls.push(key);

    return Response.json({
      url: `/upload/sign/${MEDIA_BUCKET}/${key}?token=tok-${key}`,
    });
  }

  if (request.method === "DELETE" && url.pathname === bucketPath) {
    const { prefixes } = z
      .strictObject({ prefixes: z.array(z.string()) })
      .parse(await request.json());

    fakeState.removeCalls.push(prefixes);

    if (fakeState.nextRemoveError) {
      const error = fakeState.nextRemoveError;
      fakeState.nextRemoveError = null;

      return Response.json(error, { status: 500 });
    }

    return Response.json(
      prefixes
        .filter(
          (key) =>
            fakeState.keepObjectOnRemove.has(key) ||
            fakeState.objects.delete(key),
        )
        .map((name) => ({ name })),
    );
  }

  if (!url.pathname.startsWith(`${bucketPath}/`)) {
    throw new Error(`Unexpected storage URL ${url.pathname}`);
  }

  const key = decodeURIComponent(url.pathname.slice(bucketPath.length + 1));

  switch (request.method) {
    case "GET": {
      if (key.startsWith("tmp/")) {
        await fakeState.onBeforeStagingDownload?.(key);
      }

      return download(key);
    }

    case "HEAD": {
      fakeState.existsCalls.push(key);

      return new Response(null, {
        status:
          fakeState.headStatuses.get(key) ??
          (fakeState.objects.has(key) ? 200 : 404),
      });
    }

    case "POST": {
      fakeState.uploadCalls.push(key);

      if (fakeState.nextUploadError) {
        const error = fakeState.nextUploadError;
        fakeState.nextUploadError = null;

        return Response.json(error, { status: Number(error.statusCode) });
      }

      const prev = fakeState.objects.get(key);

      if (prev && request.headers.get("x-upsert") !== "true") {
        return Response.json(
          { message: "The resource already exists", statusCode: "409" },
          { status: 409 },
        );
      }

      fakeState.objects.set(key, {
        bytes: Buffer.from(await request.arrayBuffer()),
        contentType: defined(request.headers.get("content-type")),
        version: (prev?.version ?? 0) + 1,
      });
      fakeState.onAfterUpload?.(key);

      return Response.json({ Key: `${MEDIA_BUCKET}/${key}` });
    }

    default: {
      throw new Error(`Unexpected storage method ${request.method}`);
    }
  }
}

async function serveMedia(url: URL, request: Request) {
  expect(request.headers.get("authorization")).toBe("Bearer offline-admin");

  if (url.pathname.startsWith("/rest/v1/rpc/")) {
    const fn = url.pathname.slice("/rest/v1/rpc/".length);
    const args = z.record(z.string(), z.json()).parse(await request.json());
    const answer = await mediaRpc(fn, args);

    return answer.error === null || answer.error === undefined
      ? Response.json(answer.data)
      : Response.json(answer.error, { status: 400 });
  }

  if (url.pathname.startsWith("/rest/v1/")) {
    return await mediaTable(url, request);
  }

  return await mediaStorage(url, request);
}

beforeEach(() => {
  offlineFetch(serveMedia);
});

const creatorIds = new Map<string, string>();
const readableSession = { rpc: async () => ({ data: true, error: null }) };

function makeAuth(tenantId: string): AuthenticatedContext {
  const userId = randomUUID();
  creatorIds.set(tenantId, userId);

  return {
    userId,
    email: "staff@example.test",
    tenantId,
    role: "admin",
    profileId: randomUUID(),
    isAuthenticated: true,
    memberships: [
      {
        tenantId,
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin: false,
      },
    ],
  };
}

function streamedRead(read: ReadMediaVariantResult) {
  if (read.notModified) {
    throw new Error("expected a streamed read, not a 304");
  }

  return read;
}

function makeRow(
  overrides: Partial<AssetRow> & { id: string; tenant_id: string },
): AssetRow {
  const now = new Date().toISOString();

  return {
    status: "uploading",
    declared_byte_size: 4096,
    declared_mime_type: "image/jpeg",
    mime_type: null,
    content_hash: null,
    master_key: null,
    variants: {},
    byte_size: null,
    width: null,
    height: null,
    created_by: creatorIds.get(overrides.tenant_id) ?? null,
    created_at: now,
    updated_at: now,
    deleted_at: null,
    purge_after: null,
    ...overrides,
  };
}

async function createDirtyJpeg(width = 1800, height = 1200): Promise<Buffer> {
  const base = await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 64, g: 128, b: 192 },
    },
  })
    .withMetadata({ orientation: 6 })
    .withExifMerge({
      IFD0: { Make: "WP6TestCamera", Software: "LocationTag" },
      IFD3: {
        GPSLatitudeRef: "N",
        GPSLatitude: "37/1 46/1 30/1",
        GPSLongitudeRef: "W",
        GPSLongitude: "122/1 25/1 10/1",
      },
    })
    .withIccProfile("p3")
    .jpeg({ quality: 92 })
    .toBuffer();

  return injectJpegXmpSegment(base);
}

async function createDirtyPng(width = 2000, height = 1700): Promise<Buffer> {
  return await sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 44, g: 156, b: 92, alpha: 1 },
    },
  })
    .withMetadata({ orientation: 6 })
    .withExifMerge({
      IFD0: { Make: "WP6PngCamera", Software: "LocationTag" },
      IFD3: {
        GPSLatitudeRef: "N",
        GPSLatitude: "37/1 46/1 30/1",
        GPSLongitudeRef: "W",
        GPSLongitude: "122/1 25/1 10/1",
      },
    })
    .withIccProfile("p3")
    .png()
    .toBuffer();
}

async function createDirtyWebp(width = 2000, height = 1700): Promise<Buffer> {
  const base = await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 196, g: 112, b: 48 },
    },
  })
    .withMetadata({ orientation: 6 })
    .withExifMerge({
      IFD0: { Make: "WP6WebpCamera", Software: "LocationTag" },
      IFD3: {
        GPSLatitudeRef: "N",
        GPSLatitude: "37/1 46/1 30/1",
        GPSLongitudeRef: "W",
        GPSLongitude: "122/1 25/1 10/1",
      },
    })
    .withIccProfile("p3")
    .webp({ quality: 90 })
    .toBuffer();

  return injectWebpXmpChunk(base);
}

async function createTextured25MpJpeg(): Promise<Buffer> {
  const tileW = 250;
  const tileH = 250;
  const tile = Buffer.alloc(tileW * tileH * 3);
  let state = 0x13_57_24_68;

  for (let i = 0; i < tile.byteLength; i += 1) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    tile[i] = (state >>> 24) & 0xff;
  }

  return await sharp(tile, {
    raw: { width: tileW, height: tileH, channels: 3 },
  })
    .resize(5000, 5000, { kernel: "lanczos3" })
    .jpeg({ quality: 88 })
    .toBuffer();
}

describe("media constants single source of truth", () => {
  it("defines bucket, limits, purge delay and bounded variants", () => {
    expect(MEDIA_BUCKET).toBe("cms-media");
    expect(MEDIA_MAX_BYTES).toBe(15_728_640);
    expect(MEDIA_MAX_PIXELS).toBe(25_000_000);
    expect(MEDIA_MAX_VARIANT_BYTES).toBeLessThan(4_500_000);
    expect(MEDIA_PURGE_DELAY_DAYS).toBeGreaterThan(30);
    expect(MEDIA_ALLOWED_MIME_TYPES).toEqual([
      "image/jpeg",
      "image/png",
      "image/webp",
    ]);
    expect(MEDIA_VARIANT_NAMES).toEqual(["w320", "w960", "w1600"]);
    expect(MEDIA_VARIANT_WIDTHS).toEqual({ w320: 320, w960: 960, w1600: 1600 });
    expect(selectBoundedVariantWidths(200)).toEqual(["w320"]);
    expect(selectBoundedVariantWidths(600)).toEqual(["w320"]);
    expect(selectBoundedVariantWidths(1000)).toEqual(["w320", "w960"]);
    expect(selectBoundedVariantWidths(2000)).toEqual(["w320", "w960", "w1600"]);
    expect(buildMediaStagingKey("t1", "a1")).toBe("tmp/t1/a1");
    expect(buildMediaMasterKey("t1", "h1")).toBe("t1/h1");
    expect(buildMediaVariantKey("t1", "h1", "w960")).toBe("t1/h1-w960");
  });
});

describe("media-store custody and Sharp sanitization", () => {
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const authA = makeAuth(tenantA);
  const authB = makeAuth(tenantB);

  beforeEach(() => {
    fakeState.rows.clear();
    fakeState.objects.clear();
    fakeState.uploadCalls = [];
    fakeState.removeCalls = [];
    fakeState.signedUploadCalls = [];
    fakeState.downloadCalls = [];
    fakeState.streamDownloadCalls = [];
    fakeState.rpcCalls = [];
    fakeState.existsCalls = [];
    fakeState.headStatuses.clear();
    fakeState.customRpcHandler = null;
    fakeState.nextRemoveError = null;
    fakeState.keepObjectOnRemove.clear();
    fakeState.onBeforeCasUpdate = null;
    fakeState.onBeforeStagingDownload = null;
    fakeState.onAfterUpload = null;
    fakeState.nextDownloadError = null;
    fakeState.nextStreamError = null;
    fakeState.nextUploadError = null;
    fakeState.nextUpdateError = null;
  });

  it("returns the running attempt without downloading or starting another transform", async () => {
    const assetId = randomUUID();
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    const since = new Date().toISOString();

    fakeState.customRpcHandler = async (name) =>
      name === "cms_media_preparation"
        ? {
            data: {
              outcome: "current",
              status: "preparing",
              since,
              reason: null,
            },
            error: null,
          }
        : null;

    await expect(
      finalizeMediaUpload(authA, { assetId, lane: "cms" }),
    ).rejects.toMatchObject({
      status: 202,
      progress: {
        id: assetId,
        status: "preparing",
        since,
        reason: null,
        next: "check",
      },
    });

    expect(fakeState.streamDownloadCalls).toEqual([]);
    expect(fakeState.uploadCalls).toEqual([]);
    expect(
      fakeState.rpcCalls
        .filter((c) => c.params.p_action === "begin")
        .map((c) => c.params.p_payload),
    ).toEqual([{ capacityProfile: CAPACITY_PROFILE.version }]);
  });

  it("leaves cleanup to the owner when the source check returns a newer rejection", async () => {
    const assetId = randomUUID();
    const since = new Date().toISOString();
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
      bytes: await createDirtyJpeg(120, 90),
      contentType: "image/jpeg",
      version: 1,
    });

    fakeState.customRpcHandler = async (name, params) => {
      if (name !== "cms_media_preparation") {
        return null;
      }

      return {
        data:
          params.p_action === "begin"
            ? { outcome: "started", attempt: 1, since }
            : {
                outcome: "current",
                status: "failed",
                since,
                reason: "invalid",
              },
        error: null,
      };
    };

    await expect(
      finalizeMediaUpload(authA, { assetId, lane: "cms" }),
    ).rejects.toMatchObject({
      status: 409,
      progress: { id: assetId, status: "failed", next: "choose" },
    });
    expect(fakeState.uploadCalls).toEqual([]);
    expect(fakeState.removeCalls).toEqual([]);
  });

  it("checks the assignment and expiry before asking Storage for a picture", async () => {
    const assetId = randomUUID();
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));

    for (const [data, error, status] of [
      ["expired", null, 409],
      [null, { code: "P0002" }, 404],
    ] as const) {
      fakeState.customRpcHandler = async () => ({ data, error });
      await expect(
        finalizeMediaUpload(authA, { assetId, lane: "cms" }),
      ).rejects.toMatchObject({ status });
    }

    expect(fakeState.downloadCalls).toEqual([]);
    expect(fakeState.streamDownloadCalls).toEqual([]);
  });

  it("checks the header, byte count and digest before decoding a damaged JPEG", async () => {
    const assetId = randomUUID();
    const bytes = Buffer.from([255, 216, 0, 0]);
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
      bytes,
      contentType: "image/png",
      version: 1,
    });
    fakeState.customRpcHandler = async (name, params) =>
      name === "check_cms_media_source" && params.p_byte_size !== null
        ? { data: "size", error: null }
        : null;
    await expect(
      finalizeMediaUpload(authA, { assetId, lane: "cms" }),
    ).rejects.toMatchObject({ status: 422 });
    expect(fakeState.rpcCalls.at(-1)?.params).toMatchObject({
      p_byte_size: 4,
      p_mime_type: "image/jpeg",
      p_sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    expect(fakeState.uploadCalls).toEqual([]);
  });

  it("explains a change in editing rights during publication", async () => {
    const assetId = randomUUID();
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
      bytes: await createDirtyJpeg(120, 90),
      contentType: "image/jpeg",
      version: 1,
    });
    fakeState.nextUpdateError = { code: "42501", message: "denied" };
    await expect(
      finalizeMediaUpload(authA, { assetId, lane: "cms" }),
    ).rejects.toMatchObject({
      status: 403,
      message: "You can no longer finish this upload.",
    });
  });

  it("recognizes only a readable Storage id or a confirmed missing picture and bounds the wait", async () => {
    const assetId = randomUUID();
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    const timeout = new AbortController();

    const limit = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(timeout.signal);

    const replies = [
      Response.json({ id: assetId }),
      Response.json(
        { statusCode: "404", message: "Object not found" },
        { status: 404 },
      ),
      Response.json({ id: [] }),
      Response.json({ id: [1] }),
    ];

    offlineFetch(async (url, request) => {
      if (!url.pathname.includes("/object/info/")) {
        return await serveMedia(url, request);
      }

      const reply = replies.shift();

      if (reply) {
        return reply;
      }

      timeout.abort();

      return Response.json({ id: assetId });
    });

    try {
      for (const status of [
        "uploaded",
        "waiting",
        "unknown",
        "unknown",
        "unknown",
      ]) {
        await expect(probeCmsUpload(authA, assetId)).resolves.toBe(status);
      }

      expect(limit).toHaveBeenCalledWith(expect.any(Number));
    } finally {
      limit.mockRestore();
    }
  });

  it("ends the check of an upload with the limit its caller gives", async () => {
    const assetId = randomUUID();
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    const given = new AbortController();

    offlineFetch(async (url, request) => {
      if (!url.pathname.includes("/object/info/")) {
        return await serveMedia(url, request);
      }

      const stopped = new Promise((resolve) => {
        request.signal.addEventListener("abort", resolve, { once: true });
      });

      given.abort();
      await stopped;

      return Response.json({ id: assetId });
    });

    await expect(probeCmsUpload(authA, assetId, given.signal)).resolves.toBe(
      "unknown",
    );
  }, 5000);

  it("confirms registration only on an explicit positive answer for that assignment", async () => {
    const assetId = randomUUID();

    const actor = {
      tenantId: tenantA,
      userId: authA.userId,
      assignmentId: randomUUID(),
    };

    for (const data of [true, false, "true", null]) {
      fakeState.customRpcHandler = async () => ({ data, error: null });
      await expect(confirmCmsMediaRegistration(actor, assetId)).resolves.toBe(
        data === true,
      );
      expect(fakeState.rpcCalls.at(-1)?.params).toMatchObject({
        p_tenant_id: tenantA,
        p_actor_id: actor.userId,
        p_assignment_id: actor.assignmentId,
        p_asset_id: assetId,
      });
    }
  });

  it("refuses a second staff user custody of the creator's CMS upload", async () => {
    const assetId = randomUUID();
    fakeState.rows.set(
      assetId,
      makeRow({ id: assetId, tenant_id: tenantA, created_by: authA.userId }),
    );
    const colleague = { ...authA, userId: randomUUID() };
    await expect(
      issueSignedUpload(colleague, { assetId }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      finalizeMediaUpload(colleague, { assetId, lane: "cms" }),
    ).rejects.toMatchObject({ status: 404 });
    expect(fakeState.signedUploadCalls).toEqual([]);
    expect(fakeState.downloadCalls).toEqual([]);
  });

  it("refuses a signed-in variant before storage when the session RPC denies the asset", async () => {
    const assetId = randomUUID();

    const sessionClient = {
      rpc: vi.fn(async () => ({ data: false, error: null })),
    };

    await expect(
      readMediaVariant(authA, { assetId, sessionClient }),
    ).rejects.toMatchObject({ status: 404 });
    expect(sessionClient.rpc).toHaveBeenCalledWith(
      "resolve_signed_in_media_access",
      { p_asset_id: assetId },
    );
    expect(fakeState.downloadCalls).toEqual([]);
  });

  it("admits a staff read through the staff access row of the caller's own assignment only", async () => {
    const assetId = randomUUID();
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
      bytes: await createDirtyJpeg(640, 480),
      contentType: "image/jpeg",
      version: 1,
    });
    await finalizeMediaUpload(authA, { lane: "cms", assetId });
    const assignmentId = randomUUID();

    const staff: AuthenticatedContext = {
      ...authA,
      assignment: {
        assignmentId,
        tenantId: tenantA,
        userId: authA.userId,
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: false,
        revision: "1",
      },
    };

    const staffSession = (row: unknown) => ({
      rpc: vi.fn(async (fn: string) =>
        fn === "resolve_staff_media_access"
          ? { data: row, error: null }
          : { data: false, error: null },
      ),
    });

    const read = await readMediaVariant(staff, {
      assetId,
      sessionClient: staffSession([
        { tenant_id: tenantA, assignment_id: assignmentId },
      ]),
    });

    expect(read.notModified).toBe(false);

    if (!read.notModified) {
      await read.stream.cancel();
    }

    const downloads = fakeState.downloadCalls.length;

    for (const row of [
      [],
      [{ tenant_id: tenantA, assignment_id: randomUUID() }],
      [{ tenant_id: tenantB, assignment_id: assignmentId }],
    ]) {
      await expect(
        readMediaVariant(staff, { assetId, sessionClient: staffSession(row) }),
      ).rejects.toMatchObject({ status: 404 });
    }

    await expect(
      readMediaVariant(authA, {
        assetId,
        sessionClient: staffSession([
          { tenant_id: tenantA, assignment_id: assignmentId },
        ]),
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(fakeState.downloadCalls).toHaveLength(downloads);
  });

  it("answers 503 before storage when the access check fails", async () => {
    const assetId = randomUUID();

    const sessionClient = {
      rpc: vi.fn(async () => ({
        data: null,
        error: { code: "XX000", message: "unavailable" },
      })),
    };

    await expect(
      readMediaVariant(authA, { assetId, sessionClient }),
    ).rejects.toMatchObject({ status: 503 });
    expect(fakeState.downloadCalls).toEqual([]);
  });

  it("binds issueSignedUpload, finalizeMediaUpload and readMediaVariant to auth.tenantId and refuses foreign tenant assets", async () => {
    const assetB = randomUUID();
    fakeState.rows.set(assetB, makeRow({ id: assetB, tenant_id: tenantB }));
    fakeState.objects.set(buildMediaStagingKey(tenantB, assetB), {
      bytes: await createDirtyJpeg(400, 300),
      contentType: "image/jpeg",
      version: 1,
    });

    await expect(
      issueSignedUpload(authA, { assetId: assetB }),
    ).rejects.toMatchObject({ status: 404 });
    expect(fakeState.signedUploadCalls).toEqual([]);

    await expect(
      finalizeMediaUpload(authA, { lane: "cms", assetId: assetB }),
    ).rejects.toMatchObject({ status: 404 });
    expect(fakeState.uploadCalls).toEqual([]);
    expect(defined(fakeState.rows.get(assetB)).status).toBe("uploading");

    const signedB = await issueSignedUpload(authB, { assetId: assetB });
    expect(signedB.stagingPath).toBe(buildMediaStagingKey(tenantB, assetB));

    const readyB = await finalizeMediaUpload(authB, {
      lane: "cms",
      assetId: assetB,
    });

    expect(readyB.status).toBe("ready");

    await expect(
      readMediaVariant(authA, {
        sessionClient: readableSession,
        assetId: assetB,
      }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("finalizes another organization's asset with the refusal an asset that exists nowhere gets (WP6 rest, pull request 2, round 2, G2)", async () => {
    const assetB = randomUUID();
    fakeState.rows.set(assetB, makeRow({ id: assetB, tenant_id: tenantB }));

    const refusal = async (assetId: string) => {
      try {
        await finalizeMediaUpload(authA, { lane: "cms", assetId });

        return null;
      } catch (error) {
        return {
          status:
            error instanceof Object && "status" in error
              ? error.status
              : undefined,
          message: error instanceof Error ? error.message : undefined,
        };
      }
    };

    const foreign = await refusal(assetB);
    expect(foreign).toEqual(await refusal(randomUUID()));
    expect(foreign).toMatchObject({ status: 404 });
    expect(defined(fakeState.rows.get(assetB)).status).toBe("uploading");
  });

  it("strips EXIF GPS, ICC, and XMP, applies orientation 6, produces deterministic SHA-256, and never upscales", async () => {
    const dirtyJpeg = await createDirtyJpeg(1800, 1200);
    const beforeMeta = await sharp(dirtyJpeg).metadata();
    expect(beforeMeta.orientation).toBe(6);
    expect(beforeMeta.exif).toBeDefined();
    expect(beforeMeta.icc).toBeDefined();
    expect(beforeMeta.xmp).toBeDefined();

    const asset1 = randomUUID();
    const asset2 = randomUUID();
    fakeState.rows.set(asset1, makeRow({ id: asset1, tenant_id: tenantA }));
    fakeState.rows.set(asset2, makeRow({ id: asset2, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, asset1), {
      bytes: dirtyJpeg,
      contentType: "image/jpeg",
      version: 1,
    });
    fakeState.objects.set(buildMediaStagingKey(tenantA, asset2), {
      bytes: dirtyJpeg,
      contentType: "image/jpeg",
      version: 1,
    });

    const first = await finalizeMediaUpload(authA, {
      lane: "cms",
      assetId: asset1,
    });

    expect(first.status).toBe("ready");
    expect(first.width).toBe(1200);
    expect(first.height).toBe(1800);
    expect(first.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(first.masterKey).toMatch(
      new RegExp(`^${tenantA}/${first.contentHash}/[0-9a-f-]{36}$`),
    );
    expect(Object.keys(first.variants).sort()).toEqual(["w320", "w960"]);
    expect(fakeState.objects.has(buildMediaStagingKey(tenantA, asset1))).toBe(
      false,
    );

    const storedMaster = defined(
      fakeState.objects.get(defined(first.masterKey)),
    );

    expect(createHash("sha256").update(storedMaster.bytes).digest("hex")).toBe(
      first.contentHash,
    );
    const masterMeta = await sharp(storedMaster.bytes).metadata();
    expect(masterMeta.width).toBe(1200);
    expect(masterMeta.height).toBe(1800);
    expect(masterMeta.orientation).toBeUndefined();
    expect(masterMeta.exif).toBeUndefined();
    expect(masterMeta.icc).toBeUndefined();
    expect(masterMeta.xmp).toBeUndefined();
    expect(masterMeta.iptc).toBeUndefined();

    for (const [name, info] of Object.entries(first.variants)) {
      const storedVariant = defined(fakeState.objects.get(info.key));
      const vMeta = await sharp(storedVariant.bytes).metadata();
      expect(vMeta.orientation, `variant ${name}`).toBeUndefined();
      expect(vMeta.exif, `variant ${name}`).toBeUndefined();
      expect(vMeta.icc, `variant ${name}`).toBeUndefined();
      expect(vMeta.xmp, `variant ${name}`).toBeUndefined();
      expect(vMeta.iptc, `variant ${name}`).toBeUndefined();
      expect(vMeta.width, `variant ${name}`).toBeLessThanOrEqual(1200);
      expect(storedVariant.bytes.byteLength, `variant ${name}`).toBeLessThan(
        MEDIA_MAX_VARIANT_BYTES,
      );
    }

    const second = await finalizeMediaUpload(authA, {
      lane: "cms",
      assetId: asset2,
    });

    expect(second.contentHash).toBe(first.contentHash);
    expect(
      defined(fakeState.objects.get(defined(first.masterKey))).version,
    ).toBe(1);

    const tinyAsset = randomUUID();

    const tinyPng = await sharp({
      create: {
        width: 180,
        height: 120,
        channels: 4,
        background: { r: 20, g: 40, b: 60, alpha: 1 },
      },
    })
      .withIccProfile("p3")
      .png()
      .toBuffer();

    fakeState.rows.set(
      tinyAsset,
      makeRow({
        id: tinyAsset,
        tenant_id: tenantA,
        declared_mime_type: "image/png",
      }),
    );
    fakeState.objects.set(buildMediaStagingKey(tenantA, tinyAsset), {
      bytes: tinyPng,
      contentType: "image/png",
      version: 1,
    });

    const tinyReady = await finalizeMediaUpload(authA, {
      lane: "cms",
      assetId: tinyAsset,
    });

    expect(Object.keys(tinyReady.variants)).toEqual(["w320"]);
    expect(defined(tinyReady.variants.w320).width).toBe(180);
    expect(defined(tinyReady.variants.w320).height).toBe(120);

    for (const [label, mimeType, bytes, expectInputXmp] of [
      [
        "jpeg-all-variants",
        "image/jpeg",
        await createDirtyJpeg(2000, 1700),
        true,
      ],
      [
        "png-all-variants",
        "image/png",
        await createDirtyPng(2000, 1700),
        false,
      ],
      [
        "webp-all-variants",
        "image/webp",
        await createDirtyWebp(2000, 1700),
        true,
      ],
    ] as const) {
      const inMeta = await sharp(bytes).metadata();
      expect(inMeta.orientation, `${label} input`).toBe(6);
      expect(inMeta.exif, `${label} input`).toBeDefined();
      expect(inMeta.icc, `${label} input`).toBeDefined();

      expect(
        !expectInputXmp || inMeta.xmp !== undefined,
        `${label} input`,
      ).toBe(true);

      const id = randomUUID();
      fakeState.rows.set(
        id,
        makeRow({ id, tenant_id: tenantA, declared_mime_type: mimeType }),
      );
      fakeState.objects.set(buildMediaStagingKey(tenantA, id), {
        bytes,
        contentType: mimeType,
        version: 1,
      });

      const ready = await finalizeMediaUpload(authA, {
        lane: "cms",
        assetId: id,
      });

      expect(ready.width, `${label} result`).toBe(1700);
      expect(ready.height, `${label} result`).toBe(2000);
      expect(Object.keys(ready.variants).sort(), `${label} result`).toEqual([
        "w1600",
        "w320",
        "w960",
      ]);

      for (const [outLabel, key] of [
        ["master", defined(ready.masterKey)],
        ["w320", defined(ready.variants.w320).key],
        ["w960", defined(ready.variants.w960).key],
        ["w1600", defined(ready.variants.w1600).key],
      ] as const) {
        expect(fakeState.streamDownloadCalls, `${label}:${outLabel}`).toContain(
          key,
        );
        const stored = defined(fakeState.objects.get(key));
        const outMeta = await sharp(stored.bytes).metadata();
        expect(outMeta.orientation, `${label}:${outLabel}`).toBeUndefined();
        expect(outMeta.exif, `${label}:${outLabel}`).toBeUndefined();
        expect(outMeta.icc, `${label}:${outLabel}`).toBeUndefined();
        expect(outMeta.xmp, `${label}:${outLabel}`).toBeUndefined();
        expect(outMeta.iptc, `${label}:${outLabel}`).toBeUndefined();
      }
    }
  });

  it("refuses oversize bytes, >25 MP images, and disguised GIF/SVG while cleaning staging and marking failed", async () => {
    const overBytesId = randomUUID();
    fakeState.rows.set(
      overBytesId,
      makeRow({ id: overBytesId, tenant_id: tenantA }),
    );
    fakeState.objects.set(buildMediaStagingKey(tenantA, overBytesId), {
      bytes: Buffer.alloc(MEDIA_MAX_BYTES + 1, 0xff),
      contentType: "image/jpeg",
      version: 1,
    });
    await expect(
      finalizeMediaUpload(authA, { lane: "cms", assetId: overBytesId }),
    ).rejects.toMatchObject({ status: 413 });
    expect(defined(fakeState.rows.get(overBytesId)).status).toBe("failed");
    expect(
      fakeState.objects.has(buildMediaStagingKey(tenantA, overBytesId)),
    ).toBe(false);

    const gifId = randomUUID();
    fakeState.rows.set(
      gifId,
      makeRow({
        id: gifId,
        tenant_id: tenantA,
        declared_mime_type: "image/png",
      }),
    );
    fakeState.objects.set(buildMediaStagingKey(tenantA, gifId), {
      bytes: Buffer.from(
        "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
        "base64",
      ),
      contentType: "image/png",
      version: 1,
    });
    await expect(
      finalizeMediaUpload(authA, { lane: "cms", assetId: gifId }),
    ).rejects.toMatchObject({ status: 415 });
    expect(defined(fakeState.rows.get(gifId)).status).toBe("failed");

    const svgId = randomUUID();
    fakeState.rows.set(
      svgId,
      makeRow({
        id: svgId,
        tenant_id: tenantA,
        declared_mime_type: "image/png",
      }),
    );
    fakeState.objects.set(buildMediaStagingKey(tenantA, svgId), {
      bytes: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>',
      ),
      contentType: "image/png",
      version: 1,
    });
    await expect(
      finalizeMediaUpload(authA, { lane: "cms", assetId: svgId }),
    ).rejects.toMatchObject({ status: 415 });
    expect(defined(fakeState.rows.get(svgId)).status).toBe("failed");

    const bombId = randomUUID();

    const bombPng = await sharp({
      create: {
        width: 6000,
        height: 5000,
        channels: 3,
        background: { r: 10, g: 20, b: 30 },
      },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();

    fakeState.rows.set(
      bombId,
      makeRow({
        id: bombId,
        tenant_id: tenantA,
        declared_mime_type: "image/png",
      }),
    );
    fakeState.objects.set(buildMediaStagingKey(tenantA, bombId), {
      bytes: bombPng,
      contentType: "image/png",
      version: 1,
    });
    await expect(
      finalizeMediaUpload(authA, { lane: "cms", assetId: bombId }),
    ).rejects.toMatchObject({ status: 422 });
    expect(defined(fakeState.rows.get(bombId)).status).toBe("failed");
    expect(fakeState.objects.has(buildMediaStagingKey(tenantA, bombId))).toBe(
      false,
    );
  });

  it("rejects trailing content appended after valid JPEG, PNG, and WebP containers and never disables Sharp limitInputPixels", async () => {
    const imageSources = [
      "media-store.ts",
      "donor-avatar-backfill.ts",
      "image-transforms.ts",
    ]
      .map((file) =>
        readFileSync(
          path.resolve(import.meta.dirname, "../../src/storage", file),
          "utf-8",
        ),
      )
      .join("\n");

    expect(imageSources).toMatch(/limitInputPixels\s*:\s*MEDIA_MAX_PIXELS/);
    expect(imageSources).not.toMatch(/limitInputPixels\s*:\s*(?:false|0)\b/);

    const validJpeg = await sharp({
      create: {
        width: 120,
        height: 80,
        channels: 3,
        background: { r: 100, g: 120, b: 140 },
      },
    })
      .jpeg({ quality: 85 })
      .toBuffer();

    const validPng = await sharp({
      create: {
        width: 120,
        height: 80,
        channels: 4,
        background: { r: 100, g: 120, b: 140, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const validWebp = await sharp({
      create: {
        width: 120,
        height: 80,
        channels: 3,
        background: { r: 100, g: 120, b: 140 },
      },
    })
      .webp({ quality: 85 })
      .toBuffer();

    const trailingPayload = Buffer.from("BENIGN_TRAILING_BYTES_AFTER_EOF");

    for (const [label, mimeType, bytes] of [
      [
        "jpeg+trailing",
        "image/jpeg",
        Buffer.concat([validJpeg, trailingPayload]),
      ],
      ["png+trailing", "image/png", Buffer.concat([validPng, trailingPayload])],
      [
        "webp+trailing",
        "image/webp",
        Buffer.concat([validWebp, trailingPayload]),
      ],
    ] as const) {
      const assetId = randomUUID();
      fakeState.rows.set(
        assetId,
        makeRow({
          id: assetId,
          tenant_id: tenantA,
          declared_mime_type: mimeType,
        }),
      );
      fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
        bytes,
        contentType: mimeType,
        version: 1,
      });

      await expect(
        finalizeMediaUpload(authA, { lane: "cms", assetId }),
        `${label} refusal`,
      ).rejects.toMatchObject({ status: 415 });
      expect(
        defined(fakeState.rows.get(assetId)).status,
        `${label} refusal`,
      ).toBe("failed");
      expect(
        fakeState.objects.has(buildMediaStagingKey(tenantA, assetId)),
        `${label} refusal`,
      ).toBe(false);
    }

    const progressiveJpeg = await sharp({
      create: {
        width: 160,
        height: 120,
        channels: 3,
        background: { r: 30, g: 90, b: 150 },
      },
    })
      .jpeg({ quality: 85, progressive: true })
      .toBuffer();

    const losslessWebp = await sharp({
      create: {
        width: 160,
        height: 120,
        channels: 4,
        background: { r: 30, g: 90, b: 150, alpha: 1 },
      },
    })
      .webp({ lossless: true })
      .toBuffer();

    for (const [label, mimeType, bytes] of [
      ["progressive-jpeg", "image/jpeg", progressiveJpeg],
      ["lossless-webp", "image/webp", losslessWebp],
    ] as const) {
      const assetId = randomUUID();
      fakeState.rows.set(
        assetId,
        makeRow({
          id: assetId,
          tenant_id: tenantA,
          declared_mime_type: mimeType,
        }),
      );
      fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
        bytes,
        contentType: mimeType,
        version: 1,
      });
      const ready = await finalizeMediaUpload(authA, { lane: "cms", assetId });
      expect(ready.status, `${label} result`).toBe("ready");
    }
  });

  it("keeps largest bounded variant under 4.5 MB even for a high-entropy textured 25 MP ceiling image", async () => {
    const ceilingId = randomUUID();
    const ceilingJpeg = await createTextured25MpJpeg();
    expect(ceilingJpeg.byteLength).toBeGreaterThan(1_000_000);
    expect(ceilingJpeg.byteLength).toBeLessThanOrEqual(MEDIA_MAX_BYTES);
    fakeState.rows.set(
      ceilingId,
      makeRow({
        id: ceilingId,
        tenant_id: tenantA,
        declared_mime_type: "image/jpeg",
      }),
    );
    fakeState.objects.set(buildMediaStagingKey(tenantA, ceilingId), {
      bytes: ceilingJpeg,
      contentType: "image/jpeg",
      version: 1,
    });

    const ready = await finalizeMediaUpload(authA, {
      lane: "cms",
      assetId: ceilingId,
    });

    expect(ready.width).toBe(5000);
    expect(ready.height).toBe(5000);
    expect(Object.keys(ready.variants).sort()).toEqual([
      "w1600",
      "w320",
      "w960",
    ]);
    expect(defined(ready.variants.w1600).byteSize).toBeLessThan(4_500_000);
    expect(defined(ready.variants.w1600).byteSize).toBeLessThanOrEqual(
      MEDIA_MAX_VARIANT_BYTES,
    );
  });

  it("returns a ready picture although Storage never finishes removing its staged copy", async () => {
    const assetId = randomUUID();
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
      bytes: await createDirtyJpeg(64, 48),
      contentType: "image/jpeg",
      version: 1,
    });
    const first = await finalizeMediaUpload(authA, { lane: "cms", assetId });
    const timeout = new AbortController();

    const limit = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(timeout.signal);

    offlineFetch(async (url, request) => {
      if (request.method !== "DELETE") {
        return await serveMedia(url, request);
      }

      const stopped = new Promise((resolve) => {
        request.signal.addEventListener("abort", resolve, { once: true });
      });

      timeout.abort();
      await stopped;

      return Response.json({ message: "stopped" }, { status: 500 });
    });

    try {
      await expect(
        finalizeMediaUpload(authA, { lane: "cms", assetId }),
      ).resolves.toMatchObject({ status: "ready", masterKey: first.masterKey });
    } finally {
      limit.mockRestore();
    }
  }, 5000);

  it("handles idempotent retries, concurrent finalize races, and refuses failed/deleted rows with zero Storage writes", async () => {
    const assetId = randomUUID();
    const jpg = await createDirtyJpeg(640, 480);
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
      bytes: jpg,
      contentType: "image/jpeg",
      version: 1,
    });

    const first = await finalizeMediaUpload(authA, { lane: "cms", assetId });
    const uploadsAfterFirst = fakeState.uploadCalls.length;
    const retry = await finalizeMediaUpload(authA, { lane: "cms", assetId });
    expect(retry.status).toBe("ready");
    expect(retry.masterKey).toBe(first.masterKey);
    expect(fakeState.uploadCalls).toHaveLength(uploadsAfterFirst);

    const racedId = randomUUID();
    fakeState.rows.set(racedId, makeRow({ id: racedId, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, racedId), {
      bytes: jpg,
      contentType: "image/jpeg",
      version: 1,
    });

    const [raceA, raceB] = await Promise.all([
      finalizeMediaUpload(authA, { lane: "cms", assetId: racedId }),
      finalizeMediaUpload(authA, { lane: "cms", assetId: racedId }),
    ]);

    expect(raceA.status).toBe("ready");
    expect(raceB.status).toBe("ready");
    expect(raceA.masterKey).toBe(raceB.masterKey);
    expect(defined(fakeState.rows.get(racedId)).status).toBe("ready");

    const missingTempWinnerId = randomUUID();
    fakeState.rows.set(
      missingTempWinnerId,
      makeRow({ id: missingTempWinnerId, tenant_id: tenantA }),
    );
    fakeState.onBeforeStagingDownload = () => {
      const existing = defined(fakeState.rows.get(missingTempWinnerId));
      fakeState.rows.set(missingTempWinnerId, {
        ...existing,
        status: "ready",
        mime_type: first.mimeType,
        content_hash: first.contentHash,
        master_key: first.masterKey,
        variants: {
          w320: {
            key: defined(first.variants.w320).key,
            width: defined(first.variants.w320).width,
            height: defined(first.variants.w320).height,
            byte_size: defined(first.variants.w320).byteSize,
            mime_type: defined(first.variants.w320).mimeType,
          },
        },
        byte_size: first.byteSize,
        width: first.width,
        height: first.height,
      });
    };

    const recovered = await finalizeMediaUpload(authA, {
      lane: "cms",
      assetId: missingTempWinnerId,
    });

    expect(recovered.status).toBe("ready");
    expect(defined(fakeState.rows.get(missingTempWinnerId)).status).toBe(
      "ready",
    );
    fakeState.onBeforeStagingDownload = null;

    for (const status of ["failed", "deleted"] as const) {
      const badId = randomUUID();
      fakeState.rows.set(
        badId,
        makeRow({ id: badId, tenant_id: tenantA, status }),
      );
      const uploadsBefore = fakeState.uploadCalls.length;
      const removesBefore = fakeState.removeCalls.length;
      await expect(
        finalizeMediaUpload(authA, { lane: "cms", assetId: badId }),
      ).rejects.toMatchObject({ status: 404 });
      expect(fakeState.uploadCalls).toHaveLength(uploadsBefore);
      expect(fakeState.removeCalls).toHaveLength(removesBefore);
    }
  });

  it("serves bounded variants only, supports ETag 304, and refuses original/master/unknown variants", async () => {
    const assetId = randomUUID();

    const img = await sharp({
      create: {
        width: 1200,
        height: 800,
        channels: 3,
        background: { r: 200, g: 100, b: 50 },
      },
    })
      .webp({ quality: 85 })
      .toBuffer();

    fakeState.rows.set(
      assetId,
      makeRow({
        id: assetId,
        tenant_id: tenantA,
        declared_mime_type: "image/webp",
      }),
    );
    fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
      bytes: img,
      contentType: "image/webp",
      version: 1,
    });
    const ready = await finalizeMediaUpload(authA, { lane: "cms", assetId });

    const blobDownloadsBeforeRead = fakeState.downloadCalls.length;

    const defaultRead = await readMediaVariant(authA, {
      sessionClient: readableSession,
      assetId,
    });

    expect(defaultRead.notModified).toBe(false);
    expect(defaultRead.variant).toBe("w960");

    expect(fakeState.streamDownloadCalls).toContain(
      defined(ready.variants.w960).key,
    );
    expect(fakeState.downloadCalls).toHaveLength(blobDownloadsBeforeRead);

    const streamed = Buffer.from(
      await new Response(streamedRead(defaultRead).stream).arrayBuffer(),
    );

    expect(
      streamed.equals(
        defined(fakeState.objects.get(defined(ready.variants.w960).key)).bytes,
      ),
    ).toBe(true);
    expect(
      streamed.equals(
        defined(fakeState.objects.get(defined(ready.masterKey))).bytes,
      ),
    ).toBe(false);

    const oversizedKey = defined(ready.variants.w320).key;
    fakeState.objects.set(oversizedKey, {
      bytes: Buffer.alloc(MEDIA_MAX_VARIANT_BYTES + 1024, 0x11),
      contentType: "image/webp",
      version: 2,
    });

    const oversizedRead = await readMediaVariant(authA, {
      sessionClient: readableSession,
      assetId,
      variant: "w320",
    });

    expect(oversizedRead.notModified).toBe(false);

    await expect(
      new Response(streamedRead(oversizedRead).stream).arrayBuffer(),
    ).rejects.toThrow("Media variant exceeded maximum byte ceiling");

    const downloadsBefore304 =
      fakeState.downloadCalls.length + fakeState.streamDownloadCalls.length;

    const cached = await readMediaVariant(authA, {
      sessionClient: readableSession,
      assetId,
      ifNoneMatch: defaultRead.etag,
    });

    expect(cached.notModified).toBe(true);
    expect(
      fakeState.downloadCalls.length + fakeState.streamDownloadCalls.length,
    ).toBe(downloadsBefore304);

    const smallRead = await readMediaVariant(authA, {
      sessionClient: readableSession,
      assetId,
      variant: "w320",
    });

    expect(smallRead.variant).toBe("w320");

    for (const invalidVariant of ["original", "master", "w1600", "w9999"]) {
      await expect(
        readMediaVariant(authA, {
          sessionClient: readableSession,
          assetId,
          variant: invalidVariant,
        }),
      ).rejects.toMatchObject({ status: 404 });
    }
  });

  it("gives Sharp only the seconds remaining after downloading a picture", async () => {
    const assetId = randomUUID();
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
      bytes: await createDirtyJpeg(500, 400),
      contentType: "image/jpeg",
      version: 1,
    });
    const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
    const timer = vi.spyOn(sharp.prototype, "timeout");
    fakeState.onBeforeStagingDownload = () => {
      clock.mockReturnValue(91_000);
    };

    fakeState.onAfterUpload = () => {
      clock.mockReturnValue(106_000);
    };

    try {
      await finalizeMediaUpload(authA, { lane: "cms", assetId });
      expect(timer).toHaveBeenCalledWith({ seconds: 20 });
      expect(timer).toHaveBeenLastCalledWith({ seconds: 5 });
    } finally {
      clock.mockRestore();
      timer.mockRestore();
    }
  });

  it.each(["master", "variant"])(
    "reports a %s that grows too large after a valid upload",
    async (part) => {
      const assetId = randomUUID();
      const bytes = await createDirtyJpeg(500, 400);
      fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
      fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
        bytes,
        contentType: "image/jpeg",
        version: 1,
      });
      const master = await sharp(bytes).rotate().jpeg().toBuffer();

      const limit =
        part === "variant" ? MEDIA_MAX_VARIANT_BYTES : MEDIA_MAX_BYTES;

      const encode = vi
        .spyOn(sharp.prototype, "toBuffer")
        .mockResolvedValue(Buffer.alloc(limit + 1));

      if (part === "variant") {
        encode.mockResolvedValueOnce(master);
      }

      try {
        await expect(
          finalizeMediaUpload(authA, { lane: "cms", assetId }),
        ).rejects.toMatchObject({
          status: 413,
          progress: { status: "failed", reason: "output_size", next: "choose" },
        });
      } finally {
        encode.mockRestore();
      }
    },
  );

  it("serializes overlapping Sharp finalizes per instance so at most one transform runs at a time", async () => {
    const img1 = await createDirtyJpeg(400, 300);
    const img2 = await createDirtyJpeg(420, 310);
    const id1 = randomUUID();
    const id2 = randomUUID();
    fakeState.rows.set(id1, makeRow({ id: id1, tenant_id: tenantA }));
    fakeState.rows.set(id2, makeRow({ id: id2, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, id1), {
      bytes: img1,
      contentType: "image/jpeg",
      version: 1,
    });
    fakeState.objects.set(buildMediaStagingKey(tenantA, id2), {
      bytes: img2,
      contentType: "image/jpeg",
      version: 1,
    });

    let activeDownloads = 0;
    let maxActiveDownloads = 0;
    let releaseFirst!: () => void;

    const firstReleased = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const firstEntered = new Promise<void>((resolve) => {
      let seen = 0;
      fakeState.onBeforeStagingDownload = async () => {
        seen += 1;
        activeDownloads += 1;
        maxActiveDownloads = Math.max(maxActiveDownloads, activeDownloads);

        if (seen === 1) {
          resolve();
          await firstReleased;
        }

        activeDownloads -= 1;
      };
    });

    const p1 = finalizeMediaUpload(authA, { lane: "cms", assetId: id1 });
    await firstEntered;
    const p2 = finalizeMediaUpload(authA, { lane: "cms", assetId: id2 });
    await delay(40);
    expect(maxActiveDownloads).toBe(1);
    releaseFirst();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe("ready");
    expect(r2.status).toBe("ready");
    expect(maxActiveDownloads).toBe(1);
  });

  it("refuses to return a signed upload token when concurrent deletion transitions the row out of uploading before confirmation (W6-R16 point 7)", async () => {
    const assetId = randomUUID();
    fakeState.rows.set(
      assetId,
      makeRow({ id: assetId, tenant_id: tenantA, status: "uploading" }),
    );
    fakeState.onBeforeCasUpdate = (id) => {
      if (id === assetId) {
        const cur = defined(fakeState.rows.get(assetId));
        fakeState.rows.set(assetId, {
          ...cur,
          status: "deleted",
          deleted_at: new Date().toISOString(),
          purge_after: new Date(Date.now() + 35 * 86_400_000).toISOString(),
        });
      }
    };

    await expect(issueSignedUpload(authA, { assetId })).rejects.toMatchObject({
      status: 404,
    });
  });

  it.each(["disconnect", "timeout"])(
    "returns current progress without claiming a queued picture on %s",
    async (reason) => {
      const img1 = await createDirtyJpeg(400, 300);
      const img2 = await createDirtyJpeg(410, 305);
      const img3 = await createDirtyJpeg(420, 310);
      const id1 = randomUUID();
      const id2 = randomUUID();
      const id3 = randomUUID();

      for (const [id, img] of [
        [id1, img1],
        [id2, img2],
        [id3, img3],
      ] as const) {
        fakeState.rows.set(id, makeRow({ id, tenant_id: tenantA }));
        fakeState.objects.set(buildMediaStagingKey(tenantA, id), {
          bytes: img,
          contentType: "image/jpeg",
          version: 1,
        });
      }

      let releaseFirst!: () => void;

      const firstReleased = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });

      const firstEntered = new Promise<void>((resolve) => {
        fakeState.onBeforeStagingDownload = async (objectPath) => {
          if (objectPath === buildMediaStagingKey(tenantA, id1)) {
            resolve();
            await firstReleased;
          }
        };
      });

      const ac2 = new AbortController();
      const limit = new AbortController();
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      let pinned = false;
      const p1 = finalizeMediaUpload(authA, { lane: "cms", assetId: id1 });
      await firstEntered;

      const clock = vi
        .spyOn(AbortSignal, "timeout")
        .mockImplementation((ms) => {
          if (ms === 60_000 && !pinned) {
            pinned = true;

            return limit.signal;
          }

          return timeout(ms);
        });

      try {
        const p2 = finalizeMediaUpload(authA, {
          lane: "cms",
          assetId: id2,
          signal: ac2.signal,
        });

        const p3 = finalizeMediaUpload(authA, { lane: "cms", assetId: id3 });

        await vi.waitFor(() =>
          expect(
            fakeState.rpcCalls.filter((c) => c.params.p_action === "status"),
          ).toHaveLength(2),
        );

        const begun = fakeState.rpcCalls
          .filter((c) => c.params.p_action === "begin")
          .map((c) => c.params.p_asset_id);

        (reason === "disconnect" ? ac2 : limit).abort();

        const response = await Promise.race([
          p2.catch((error: unknown) => error),
          delay(500, "timed out"),
        ]);

        releaseFirst();
        const [r1, r3] = await Promise.all([p1, p3]);

        expect(begun).toEqual([id1]);
        expect(response).toMatchObject({
          progress: { id: id2, status: "uploading", next: "check" },
        });
        expect(
          fakeState.rpcCalls
            .filter((c) => c.params.p_asset_id === id2)
            .map((c) => c.params.p_action),
        ).not.toContain("fail");
        expect(r1.status).toBe("ready");
        expect(r3.status).toBe("ready");
        expect(fakeState.streamDownloadCalls).not.toContain(
          buildMediaStagingKey(tenantA, id2),
        );
        expect(defined(fakeState.rows.get(id2)).status).toBe("uploading");

        const preAborted = new AbortController();
        preAborted.abort();
        await expect(
          finalizeMediaUpload(authA, {
            lane: "cms",
            assetId: id2,
            signal: preAborted.signal,
          }),
        ).rejects.toMatchObject({
          progress: { status: "uploading", next: "check" },
        });
      } finally {
        releaseFirst();
        clock.mockRestore();
      }
    },
  );

  it("guards Storage mutations in media-store.ts against upsert:true, move, copy, emptyBucket, deleteBucket, and unguarded canonical removal (AL-2679)", () => {
    const mediaStoreSource = readFileSync(
      path.resolve(import.meta.dirname, "../../src/storage/media-store.ts"),
      "utf-8",
    );

    const mediaConstantsSource = readFileSync(
      path.resolve(import.meta.dirname, "../../src/storage/media-constants.ts"),
      "utf-8",
    );

    const forbiddenMutation =
      /upsert\s*:\s*true|\.move\s*\(|\.copy\s*\(|\bemptyBucket\b|\bdeleteBucket\b|\.remove\b(?!\s*\(\s*(?:\[stagingPath\]|\[\.\.\.keys\])\s*\))/;

    expect(mediaStoreSource).not.toMatch(forbiddenMutation);

    for (const negativeControl of [
      mediaStoreSource.replace("upsert: false", "upsert: true"),
      `${mediaStoreSource}\nawait bucket.move(a, b);`,
      `${mediaStoreSource}\nawait bucket.copy(a, b);`,
      `${mediaStoreSource}\nawait storage.emptyBucket("cms-media");`,
      `${mediaStoreSource}\nawait storage.deleteBucket("cms-media");`,
      `${mediaStoreSource}\nawait bucket.remove([masterKey]);`,
      `${mediaStoreSource}\nconst rm = bucket.remove.bind(bucket);`,
    ]) {
      expect(negativeControl).toMatch(forbiddenMutation);
    }

    const removeCalls = [
      ...mediaStoreSource.matchAll(/\.remove\s*\(([^)]*)\)/g),
    ];

    expect(removeCalls).toHaveLength(2);
    expect(removeCalls.map((m) => entryAt(m, 1).trim())).toEqual([
      "[stagingPath]",
      "[...keys]",
    ]);

    const stagingPathAssignments = [
      ...mediaStoreSource.matchAll(/\bstagingPath\s*=\s*([^\n;]+)/g),
    ].map((m) => entryAt(m, 1).trim());

    expect(stagingPathAssignments.length).toBeGreaterThanOrEqual(1);

    for (const rhs of stagingPathAssignments) {
      expect(rhs).toMatch(/^buildMediaStagingKey\(/);
    }

    expect(mediaStoreSource).toMatch(/\.exists\s*\(/);
    expect(mediaStoreSource).toMatch(/complete_media_purge_claim/);
    expect(mediaConstantsSource).toMatch(
      /function buildMediaStagingKey[\s\S]*?return `tmp\/\$\{tenantId\}\/\$\{assetId\}`/,
    );
  });

  it("keeps shared canonical bytes intact when one of two identical-content assets is deleted and preserves canonical keys on mid-finalize tombstones (W6-R15)", async () => {
    const img = await createDirtyJpeg(500, 400);
    const a1 = randomUUID();
    const a2 = randomUUID();
    fakeState.rows.set(a1, makeRow({ id: a1, tenant_id: tenantA }));
    fakeState.rows.set(a2, makeRow({ id: a2, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, a1), {
      bytes: img,
      contentType: "image/jpeg",
      version: 1,
    });
    fakeState.objects.set(buildMediaStagingKey(tenantA, a2), {
      bytes: img,
      contentType: "image/jpeg",
      version: 1,
    });

    const r1 = await finalizeMediaUpload(authA, { lane: "cms", assetId: a1 });
    const r2 = await finalizeMediaUpload(authA, { lane: "cms", assetId: a2 });
    expect(r1.masterKey).toBe(r2.masterKey);
    expect(r1.contentHash).toBe(r2.contentHash);

    for (const removedBatch of fakeState.removeCalls) {
      for (const removedKey of removedBatch) {
        expect(removedKey.startsWith("tmp/")).toBe(true);
      }
    }

    const row1 = defined(fakeState.rows.get(a1));
    const deletedAt = "2026-11-24T00:00:00.000Z";
    const purgeAfter = "2026-12-29T00:00:00.000Z";
    fakeState.rows.set(a1, {
      ...row1,
      status: "deleted",
      deleted_at: deletedAt,
      purge_after: purgeAfter,
    });

    expect(fakeState.objects.has(defined(r1.masterKey))).toBe(true);
    expect(fakeState.objects.has(defined(r1.variants.w320).key)).toBe(true);
    await expect(
      readMediaVariant(authA, { sessionClient: readableSession, assetId: a1 }),
    ).rejects.toMatchObject({ status: 404 });

    const surviving = await readMediaVariant(authA, {
      sessionClient: readableSession,
      assetId: a2,
    });

    expect(surviving.notModified).toBe(false);

    const streamed = Buffer.from(
      await new Response(streamedRead(surviving).stream).arrayBuffer(),
    );

    expect(
      streamed.equals(
        defined(fakeState.objects.get(defined(r2.variants.w320).key)).bytes,
      ),
    ).toBe(true);

    const midAssetId = randomUUID();
    const midStagingKey = buildMediaStagingKey(tenantA, midAssetId);
    fakeState.rows.set(
      midAssetId,
      makeRow({ id: midAssetId, tenant_id: tenantA }),
    );
    fakeState.objects.set(midStagingKey, {
      bytes: img,
      contentType: "image/jpeg",
      version: 1,
    });

    fakeState.onBeforeCasUpdate = (targetId) => {
      if (targetId === midAssetId) {
        const cur = defined(fakeState.rows.get(midAssetId));
        fakeState.rows.set(midAssetId, {
          ...cur,
          status: "deleted",
          deleted_at: deletedAt,
          purge_after: purgeAfter,
        });
      }
    };

    await expect(
      finalizeMediaUpload(authA, { lane: "cms", assetId: midAssetId }),
    ).rejects.toMatchObject({ status: 404 });

    const tomb = defined(fakeState.rows.get(midAssetId));
    expect(tomb.status).toBe("deleted");
    expect(tomb.content_hash).toBe(r1.contentHash);
    expect(tomb.master_key).toBe(r1.masterKey);
    expect(tomb.variants.w320?.key).toBe(defined(r1.variants.w320).key);
    expect(fakeState.objects.has(defined(r1.masterKey))).toBe(true);
    expect(fakeState.objects.has(defined(r1.variants.w320).key)).toBe(true);

    for (const removedBatch of fakeState.removeCalls) {
      for (const removedKey of removedBatch) {
        expect(removedKey.startsWith("tmp/")).toBe(true);
      }
    }
  });

  it("preserves staging and uploading state across transient Storage and database errors", async () => {
    const jpg = await createDirtyJpeg(480, 320);

    const transientDlId = randomUUID();
    const transientDlKey = buildMediaStagingKey(tenantA, transientDlId);
    fakeState.rows.set(
      transientDlId,
      makeRow({ id: transientDlId, tenant_id: tenantA }),
    );
    fakeState.objects.set(transientDlKey, {
      bytes: jpg,
      contentType: "image/jpeg",
      version: 1,
    });
    fakeState.nextDownloadError = {
      message: "Storage upstream unavailable",
      statusCode: "503",
    };
    await expect(
      finalizeMediaUpload(authA, { lane: "cms", assetId: transientDlId }),
    ).rejects.toMatchObject({ status: 502 });
    expect(defined(fakeState.rows.get(transientDlId)).status).toBe("uploading");
    expect(fakeState.objects.has(transientDlKey)).toBe(true);

    const retriedAfterDl = await finalizeMediaUpload(authA, {
      lane: "cms",
      assetId: transientDlId,
    });

    expect(retriedAfterDl.status).toBe("ready");

    const transientUploadJpg = await createDirtyJpeg(340, 260);
    const transientUploadId = randomUUID();
    const transientUploadKey = buildMediaStagingKey(tenantA, transientUploadId);
    fakeState.rows.set(
      transientUploadId,
      makeRow({ id: transientUploadId, tenant_id: tenantA }),
    );
    fakeState.objects.set(transientUploadKey, {
      bytes: transientUploadJpg,
      contentType: "image/jpeg",
      version: 1,
    });
    fakeState.nextUploadError = {
      message: "Temporary write failure",
      statusCode: "503",
    };
    await expect(
      finalizeMediaUpload(authA, { lane: "cms", assetId: transientUploadId }),
    ).rejects.toMatchObject({ status: 502 });
    expect(defined(fakeState.rows.get(transientUploadId)).status).toBe(
      "uploading",
    );
    expect(fakeState.objects.has(transientUploadKey)).toBe(true);

    const retriedAfterUpload = await finalizeMediaUpload(authA, {
      lane: "cms",
      assetId: transientUploadId,
    });

    expect(retriedAfterUpload.status).toBe("ready");

    const transientDbId = randomUUID();
    const transientDbKey = buildMediaStagingKey(tenantA, transientDbId);
    fakeState.rows.set(
      transientDbId,
      makeRow({ id: transientDbId, tenant_id: tenantA }),
    );
    fakeState.objects.set(transientDbKey, {
      bytes: jpg,
      contentType: "image/jpeg",
      version: 1,
    });
    fakeState.nextUpdateError = { message: "connection reset" };
    await expect(
      finalizeMediaUpload(authA, { lane: "cms", assetId: transientDbId }),
    ).rejects.toMatchObject({ status: 500 });
    expect(defined(fakeState.rows.get(transientDbId)).status).toBe("uploading");
    expect(fakeState.objects.has(transientDbKey)).toBe(true);

    const retriedAfterDb = await finalizeMediaUpload(authA, {
      lane: "cms",
      assetId: transientDbId,
    });

    expect(retriedAfterDb.status).toBe("ready");

    const failWriteErrId = randomUUID();
    const failWriteErrKey = buildMediaStagingKey(tenantA, failWriteErrId);
    fakeState.rows.set(
      failWriteErrId,
      makeRow({ id: failWriteErrId, tenant_id: tenantA }),
    );
    fakeState.objects.set(failWriteErrKey, {
      bytes: Buffer.from("not-an-image"),
      contentType: "image/jpeg",
      version: 1,
    });
    fakeState.nextUpdateError = { message: "db write unavailable" };
    await expect(
      finalizeMediaUpload(authA, { lane: "cms", assetId: failWriteErrId }),
    ).rejects.toMatchObject({ status: 503 });
    expect(defined(fakeState.rows.get(failWriteErrId)).status).toBe(
      "uploading",
    );
    expect(fakeState.objects.has(failWriteErrKey)).toBe(true);

    fakeState.nextStreamError = {
      message: "Storage gateway timeout",
      statusCode: "503",
    };
    await expect(
      readMediaVariant(authA, {
        sessionClient: readableSession,
        assetId: transientDlId,
      }),
    ).rejects.toMatchObject({ status: 502 });
  });
});

describe("#2773 (WP6 rest, pull request 2): media-store before any screen calls it", () => {
  const tenantA = randomUUID();
  const authA = makeAuth(tenantA);

  beforeEach(() => {
    fakeState.rows.clear();
    fakeState.objects.clear();
    fakeState.uploadCalls = [];
    fakeState.removeCalls = [];
    fakeState.signedUploadCalls = [];
    fakeState.downloadCalls = [];
    fakeState.streamDownloadCalls = [];
    fakeState.onBeforeCasUpdate = null;
    fakeState.onBeforeStagingDownload = null;
    fakeState.onAfterUpload = null;
    fakeState.nextDownloadError = null;
    fakeState.nextStreamError = null;
    fakeState.nextUploadError = null;
    fakeState.nextUpdateError = null;
    fakeState.nextStreamBody = null;
  });

  async function stagedJpeg(assetId: string) {
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
      bytes: await createDirtyJpeg(640, 480),
      contentType: "image/jpeg",
      version: 1,
    });
  }

  it("finalizes and reads an upper-case spelling of the asset id as the same asset", async () => {
    const assetId = randomUUID();
    await stagedJpeg(assetId);

    const ready = await finalizeMediaUpload(authA, {
      lane: "cms",
      assetId: assetId.toUpperCase(),
    });

    expect(ready).toMatchObject({ id: assetId, status: "ready" });
    expect(defined(fakeState.rows.get(assetId)).status).toBe("ready");
    expect(fakeState.streamDownloadCalls).toContain(
      buildMediaStagingKey(tenantA, assetId),
    );

    const read = await readMediaVariant(authA, {
      sessionClient: readableSession,
      assetId: assetId.toUpperCase(),
    });

    expect(read.notModified).toBe(false);
  });

  it("treats If-None-Match * as a wildcard only when it is the whole value", async () => {
    const assetId = randomUUID();
    await stagedJpeg(assetId);
    await finalizeMediaUpload(authA, { lane: "cms", assetId });

    const first = await readMediaVariant(authA, {
      sessionClient: readableSession,
      assetId,
    });

    if (!first.notModified) {
      await first.stream.cancel();
    }

    for (const header of ['"x,*,y"', '"abc", *', '*, W/"other"']) {
      const read = await readMediaVariant(authA, {
        sessionClient: readableSession,
        assetId,
        ifNoneMatch: header,
      });

      expect(read.notModified, `If-None-Match: ${header}`).toBe(false);

      if (!read.notModified) {
        await read.stream.cancel();
      }
    }

    for (const header of [
      "*",
      " * ",
      first.etag,
      `W/${first.etag}`,
      `"x", ${first.etag}`,
    ]) {
      const read = await readMediaVariant(authA, {
        sessionClient: readableSession,
        assetId,
        ifNoneMatch: header,
      });

      expect(read.notModified, `If-None-Match: ${header}`).toBe(true);
    }
  });

  it("refuses a malformed custody row read from the table, before any Storage read", async () => {
    const assetId = randomUUID();
    fakeState.rows.set(
      assetId,
      makeRow({
        id: assetId,
        tenant_id: tenantA,
        status: "ready",
        content_hash: "a".repeat(64),
        declared_byte_size: "lots",
      }),
    );
    await expect(
      readMediaVariant(authA, { sessionClient: readableSession, assetId }),
    ).rejects.toMatchObject({
      status: 500,
    });
    const uploading = randomUUID();
    await stagedJpeg(uploading);
    defined(fakeState.rows.get(uploading)).created_at = 17;
    await expect(
      finalizeMediaUpload(authA, { lane: "cms", assetId: uploading }),
    ).rejects.toMatchObject({ status: 500 });
    expect(fakeState.downloadCalls).toEqual([]);
    expect(fakeState.streamDownloadCalls).toEqual([]);
    expect(fakeState.uploadCalls).toEqual([]);
  });

  it("refuses a malformed custody row the finalize command returns", async () => {
    const assetId = randomUUID();
    await stagedJpeg(assetId);
    fakeState.onBeforeCasUpdate = (id) => {
      defined(fakeState.rows.get(id)).created_at = 5;
    };

    await expect(
      finalizeMediaUpload(authA, { lane: "cms", assetId }),
    ).rejects.toMatchObject({ status: 500 });
  });

  it("raises nothing when a viewer cancels while a read is pending", async () => {
    const assetId = randomUUID();
    await stagedJpeg(assetId);
    await finalizeMediaUpload(authA, { lane: "cms", assetId });
    const parkedPulls: (() => void)[] = [];
    fakeState.nextStreamBody = new ReadableStream<Uint8Array>({
      pull: () =>
        new Promise<void>((resolve) => {
          parkedPulls.push(resolve);
        }),
      cancel: () => delay(20),
    });

    const read = await readMediaVariant(authA, {
      sessionClient: readableSession,
      assetId,
    });

    if (read.notModified) {
      throw new Error("expected a body");
    }

    const reader = read.stream.getReader();
    const pending = reader.read();
    await delay(0);
    await expect(reader.cancel("viewer left")).resolves.toBeUndefined();
    await expect(pending).resolves.toMatchObject({ done: true });
    await delay(40);
  });
});

describe("WP7 2a: finalize lanes (never-item 3)", () => {
  const tenantA = randomUUID();
  const authA = makeAuth(tenantA);

  beforeEach(() => {
    fakeState.rows.clear();
    fakeState.objects.clear();
    fakeState.ministryUploads.clear();
    fakeState.uploadCalls = [];
    fakeState.removeCalls = [];
    fakeState.downloadCalls = [];
    fakeState.onBeforeCasUpdate = null;
    fakeState.onBeforeStagingDownload = null;
    fakeState.onAfterUpload = null;
    fakeState.nextDownloadError = null;
    fakeState.nextUploadError = null;
    fakeState.nextUpdateError = null;
  });

  async function staged(assetId: string, uploadedBy?: string) {
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
      bytes: await createDirtyJpeg(640, 480),
      contentType: "image/jpeg",
      version: 1,
    });

    if (uploadedBy) {
      fakeState.ministryUploads.set(assetId, {
        tenant_id: tenantA,
        asset_id: assetId,
        created_by: uploadedBy,
      });
    }
  }

  it("Web Studio's lane refuses a missionary's upload with the missing-asset refusal and writes nothing", async () => {
    const assetId = randomUUID();
    await staged(assetId, randomUUID());
    await expect(
      finalizeMediaUpload(authA, { assetId, lane: "cms" }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      finalizeMediaUpload(authA, { lane: "cms", assetId }),
    ).rejects.toMatchObject({ status: 404 });
    expect(defined(fakeState.rows.get(assetId)).status).toBe("uploading");
    expect(fakeState.downloadCalls).toEqual([]);
    expect(fakeState.uploadCalls).toEqual([]);
  });

  it("the ministry lane finalizes only the caller's own upload; another's, or one with no upload record, gets the missing-asset refusal", async () => {
    const own = randomUUID();
    const another = randomUUID();
    const unmarked = randomUUID();
    await staged(own, authA.userId);
    await staged(another, randomUUID());
    await staged(unmarked);
    const assignmentId = randomUUID();

    const missionary: AuthenticatedContext = {
      ...authA,
      role: "missionary",
      memberships: [
        {
          tenantId: tenantA,
          role: "missionary",
          isActive: true,
          staffRole: null,
          isTenantAdmin: false,
        },
      ],
      assignment: {
        userId: authA.userId,
        tenantId: tenantA,
        assignmentId,
        membershipRole: "missionary",
        revision: "1",
        staffRole: null,
        isTenantAdmin: false,
      },
    };

    const sessionClient = {
      rpc: vi.fn().mockResolvedValue({ data: [], error: null }),
    };

    const ministry = { lane: "ministry", sessionClient } as const;
    await expect(
      finalizeMediaUpload(authA, { assetId: own, ...ministry }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      finalizeMediaUpload(missionary, { assetId: own, ...ministry }),
    ).rejects.toMatchObject({ status: 404 });
    sessionClient.rpc.mockResolvedValue({
      data: [
        {
          id: assignmentId,
          user_id: authA.userId,
          tenant_id: tenantA,
          role: "missionary",
          staff_role: null,
          is_tenant_admin: false,
          updated_at: "2026-01-01T00:00:00.000Z",
        },
      ],
      error: null,
    });

    for (const assetId of [another, unmarked]) {
      await expect(
        finalizeMediaUpload(missionary, { assetId, ...ministry }),
      ).rejects.toMatchObject({ status: 404 });
    }

    expect(fakeState.downloadCalls).toEqual([]);
    expect(defined(fakeState.rows.get(another)).status).toBe("uploading");
    await expect(
      finalizeMediaUpload(missionary, { assetId: own, ...ministry }),
    ).resolves.toMatchObject({ id: own, status: "ready" });
  });
});

describe.each(BROKEN_LIMITS)("while every limit is %s", (limit) => {
  it("prepares the picture that a donor sends and shows it to visitors", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");
    const tenantId = randomUUID();
    const assetId = randomUUID();
    const assignmentId = randomUUID();
    const auth = makeAuth(tenantId);

    const donor: AuthenticatedContext = {
      ...auth,
      role: "donor",
      memberships: [
        {
          tenantId,
          role: "donor",
          isActive: true,
          staffRole: null,
          isTenantAdmin: false,
        },
      ],
      assignment: {
        userId: auth.userId,
        tenantId,
        assignmentId,
        membershipRole: "donor",
        revision: "1",
        staffRole: null,
        isTenantAdmin: false,
      },
    };

    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantId }));
    fakeState.objects.set(buildMediaStagingKey(tenantId, assetId), {
      bytes: await createDirtyJpeg(640, 480),
      contentType: "image/jpeg",
      version: 1,
    });
    fakeState.donorAvatarUploads = [
      { tenant_id: tenantId, asset_id: assetId, user_id: auth.userId },
    ];

    const { finalizeMediaUpload: finalize, readPublicMediaVariant: read } =
      await loadWithEveryLimit(
        limit,
        () => import("../../src/storage/media-store"),
      );

    await expect(
      finalize(donor, {
        assetId,
        lane: "donor_avatar",
        signal: AbortSignal.timeout(4000),
        sessionClient: {
          rpc: async () => ({
            data: [
              {
                id: assignmentId,
                user_id: auth.userId,
                tenant_id: tenantId,
                role: "donor",
                staff_role: null,
                is_tenant_admin: false,
                updated_at: "2026-01-01T00:00:00.000Z",
              },
            ],
            error: null,
          }),
        },
      }),
    ).resolves.toMatchObject({ id: assetId, status: "ready" });

    const { stream } = streamedRead(
      await read(tenantId, { assetId, variant: "w320" }),
    );

    await expect(
      sharp(await new Response(stream).arrayBuffer()).metadata(),
    ).resolves.toMatchObject({ width: 320 });
  });
});

describe("AL-2680 WP7 PR 3 R6: contained media asset custody state", () => {
  const tenantA = randomUUID();
  const authA = makeAuth(tenantA);

  beforeEach(() => {
    fakeState.rows.clear();
    fakeState.objects.clear();
    fakeState.ministryUploads.clear();
    fakeState.uploadCalls = [];
    fakeState.removeCalls = [];
    fakeState.signedUploadCalls = [];
    fakeState.downloadCalls = [];
    fakeState.streamDownloadCalls = [];
    fakeState.rpcCalls = [];
    fakeState.headStatuses.clear();
    fakeState.customRpcHandler = null;
    fakeState.onBeforeCasUpdate = null;
    fakeState.onBeforeStagingDownload = null;
    fakeState.onAfterUpload = null;
    fakeState.nextDownloadError = null;
    fakeState.nextStreamError = null;
    fakeState.nextUploadError = null;
    fakeState.nextUpdateError = null;
    fakeState.nextStreamBody = null;
  });

  function seedContainedAsset(assetId: string, uploadedBy?: string): AssetRow {
    const hash = createHash("sha256")
      .update(`contained-${assetId}`)
      .digest("hex");

    const masterKey = buildMediaMasterKey(tenantA, hash);
    const variants: AssetRow["variants"] = {};
    const body = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    fakeState.objects.set(masterKey, {
      bytes: body,
      contentType: "image/jpeg",
      version: 1,
    });

    for (const name of MEDIA_VARIANT_NAMES) {
      const key = buildMediaVariantKey(tenantA, hash, name);
      variants[name] = {
        key,
        width: MEDIA_VARIANT_WIDTHS[name],
        height: 240,
        byte_size: body.byteLength,
        mime_type: "image/jpeg",
      };
      fakeState.objects.set(key, {
        bytes: body,
        contentType: "image/jpeg",
        version: 1,
      });
    }

    const row: AssetRow = {
      ...makeRow({ id: assetId, tenant_id: tenantA }),
      status: "contained",
      mime_type: "image/jpeg",
      content_hash: hash,
      master_key: masterKey,
      variants,
      byte_size: body.byteLength,
      width: 1600,
      height: 1200,
    };

    fakeState.rows.set(assetId, row);

    if (uploadedBy) {
      fakeState.ministryUploads.set(assetId, {
        tenant_id: tenantA,
        asset_id: assetId,
        created_by: uploadedBy,
      });
    }

    return row;
  }

  it("refuses readMediaVariant with 404 (never 500) for default/master and every variant of a contained asset without downloading bytes", async () => {
    const assetId = randomUUID();
    seedContainedAsset(assetId);

    for (const variant of [undefined, null, ...MEDIA_VARIANT_NAMES] as const) {
      await expect(
        readMediaVariant(authA, {
          sessionClient: readableSession,
          assetId,
          variant,
        }),
      ).rejects.toMatchObject({ status: 404 });
    }

    expect(fakeState.downloadCalls).toEqual([]);
    expect(fakeState.streamDownloadCalls).toEqual([]);
    expect(fakeState.rows.get(assetId)?.status).toBe("contained");
  });

  it("refuses issueSignedUpload and finalizeMediaUpload (cms and ministry lanes) with 404 (never 500) when meeting a contained row and never resurrects it to ready", async () => {
    const cmsContainedId = randomUUID();
    const ministryContainedId = randomUUID();
    seedContainedAsset(cmsContainedId);
    seedContainedAsset(ministryContainedId, authA.userId);

    await expect(
      issueSignedUpload(authA, { assetId: cmsContainedId }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      finalizeMediaUpload(authA, { assetId: cmsContainedId, lane: "cms" }),
    ).rejects.toMatchObject({ status: 404 });

    const assignmentId = randomUUID();

    const missionary: AuthenticatedContext = {
      ...authA,
      role: "missionary",
      memberships: [
        {
          tenantId: tenantA,
          role: "missionary",
          isActive: true,
          staffRole: null,
          isTenantAdmin: false,
        },
      ],
      assignment: {
        userId: authA.userId,
        tenantId: tenantA,
        assignmentId,
        membershipRole: "missionary",
        revision: "1",
        staffRole: null,
        isTenantAdmin: false,
      },
    };

    const sessionClient = {
      rpc: vi.fn().mockResolvedValue({
        data: [
          {
            id: assignmentId,
            user_id: authA.userId,
            tenant_id: tenantA,
            role: "missionary",
            staff_role: null,
            is_tenant_admin: false,
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        ],
        error: null,
      }),
    };

    await expect(
      issueSignedUpload(missionary, { assetId: ministryContainedId }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      finalizeMediaUpload(missionary, {
        assetId: ministryContainedId,
        lane: "ministry",
        sessionClient,
      }),
    ).rejects.toMatchObject({ status: 404 });

    expect(fakeState.signedUploadCalls).toEqual([]);
    expect(fakeState.downloadCalls).toEqual([]);
    expect(fakeState.uploadCalls).toEqual([]);
    expect(fakeState.rows.get(cmsContainedId)?.status).toBe("contained");
    expect(fakeState.rows.get(ministryContainedId)?.status).toBe("contained");
  });

  it("refuses with 404 and leaves the row contained when containment races before publish_media_finalize", async () => {
    const assetId = randomUUID();
    const bytes = await createDirtyJpeg(640, 480);
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
      bytes,
      contentType: "image/jpeg",
      version: 1,
    });

    fakeState.customRpcHandler = async (name, params) => {
      if (name !== "check_cms_media_source" || params.p_byte_size === null) {
        return null;
      }

      expect(params).toMatchObject({
        p_tenant_id: tenantA,
        p_actor_id: authA.userId,
        p_asset_id: assetId,
        p_byte_size: bytes.byteLength,
        p_mime_type: "image/jpeg",
        p_sha256: createHash("sha256").update(bytes).digest("hex"),
      });

      return { data: "verified", error: null };
    };

    fakeState.onBeforeCasUpdate = (id) => {
      const current = fakeState.rows.get(id);

      if (current) {
        fakeState.rows.set(id, { ...current, status: "contained" });
      }
    };

    await expect(
      finalizeMediaUpload(authA, { assetId, lane: "cms" }),
    ).rejects.toMatchObject({ status: 404 });
    expect(fakeState.rows.get(assetId)?.status).toBe("contained");
  });

  it("AL-2679 Rule 5: issueSignedUpload writes DB-clock upload_token_expires_at before calling createSignedUploadUrl", async () => {
    const assetId = randomUUID();
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    const order: string[] = [];
    const origRpc = fakeState.customRpcHandler;
    fakeState.customRpcHandler = async (fnName) => {
      if (fnName === "prepare_media_upload_token") {
        order.push("prepare_media_upload_token");
      }

      return origRpc ? await origRpc(fnName, {}) : null;
    };

    const res = await issueSignedUpload(authA, { assetId });
    expect(res.assetId).toBe(assetId);
    expect(order).toEqual(["prepare_media_upload_token"]);
    expect(fakeState.signedUploadCalls).toEqual([
      buildMediaStagingKey(tenantA, assetId),
    ]);
    expect(fakeState.rows.get(assetId)?.upload_token_expires_at).toBeTruthy();
  });

  it("AL-2679 Rule 1 & #2773: finalizeMediaUpload rejects reusing a candidate generation whose stored variant bytes/SHA-256 disagree and writes a fresh verified generation", async () => {
    const img = await createDirtyJpeg(500, 400);
    const a1 = randomUUID();
    const a2 = randomUUID();
    fakeState.rows.set(a1, makeRow({ id: a1, tenant_id: tenantA }));
    fakeState.rows.set(a2, makeRow({ id: a2, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, a1), {
      bytes: img,
      contentType: "image/jpeg",
      version: 1,
    });
    fakeState.objects.set(buildMediaStagingKey(tenantA, a2), {
      bytes: img,
      contentType: "image/jpeg",
      version: 1,
    });

    const first = await finalizeMediaUpload(authA, {
      lane: "cms",
      assetId: a1,
    });

    const w320Key1 = defined(first.variants.w320).key;
    const tampered = await createDirtyJpeg(320, 240);
    fakeState.objects.set(w320Key1, {
      bytes: tampered,
      contentType: "image/jpeg",
      version: 2,
    });

    const second = await finalizeMediaUpload(authA, {
      lane: "cms",
      assetId: a2,
    });

    expect(second.status).toBe("ready");
    expect(second.masterKey).not.toBe(first.masterKey);
    expect(defined(second.variants.w320).key).not.toBe(w320Key1);
  });

  it("AL-2679 Rule 6 & Rule 8: runMediaPurgeAndSweep requires exists() absence proof after remove(), records failure when still present or remove fails, and retries cleanly", async () => {
    const claimId = randomUUID();
    const runId = randomUUID();
    const token = randomUUID();
    const key1 = `${tenantA}/${"a".repeat(64)}/${randomUUID()}`;
    const key2 = `${key1}-w320`;
    fakeState.objects.set(key1, {
      bytes: Buffer.from("m"),
      contentType: "image/jpeg",
      version: 1,
    });
    fakeState.objects.set(key2, {
      bytes: Buffer.from("v"),
      contentType: "image/jpeg",
      version: 1,
    });
    fakeState.keepObjectOnRemove.add(key2);

    const completed: { outcome: unknown; failureCode: unknown }[] = [];
    fakeState.customRpcHandler = async (fnName, params) => {
      if (fnName === "open_media_purge_run") {
        return {
          data: {
            run_id: runId,
            fencing_token: token,
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          },
          error: null,
        };
      }

      if (fnName === "fail_abandoned_media_uploads") {
        return { data: { abandoned_count: 0 }, error: null };
      }

      if (fnName === "claim_media_generation_purges") {
        return {
          data: {
            scanned: 1,
            skipped_live_use: 0,
            skipped_shared: 0,
            claims: [
              {
                claim_id: claimId,
                tenant_id: tenantA,
                content_hash: "a".repeat(64),
                storage_keys: [key1, key2],
                deleted_count: 1,
                declared_failed_count: 0,
              },
            ],
          },
          error: null,
        };
      }

      if (fnName === "claim_media_staging_sweeps") {
        return { data: { claims: [] }, error: null };
      }

      if (fnName === "complete_media_purge_claim") {
        completed.push({
          outcome: params.p_outcome,
          failureCode: params.p_failure_code,
        });

        return { data: { ok: true }, error: null };
      }

      if (fnName === "finish_media_purge_run") {
        return { data: { ok: true }, error: null };
      }

      return null;
    };

    const firstRun = await runMediaPurgeAndSweep();
    expect(firstRun.purged).toBe(0);
    expect(firstRun.failedStorageCalls).toBeGreaterThan(0);
    expect(completed).toEqual([
      { outcome: "failed", failureCode: "storage_still_present" },
    ]);

    fakeState.keepObjectOnRemove.clear();
    completed.length = 0;
    const secondRun = await runMediaPurgeAndSweep();
    expect(secondRun.purged).toBe(1);
    expect(secondRun.failedStorageCalls).toBe(0);
    expect(completed).toEqual([{ outcome: "purged", failureCode: null }]);

    fakeState.customRpcHandler = async (fnName) => {
      if (fnName === "open_media_purge_run") {
        return {
          data: {
            run_id: runId,
            fencing_token: token,
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          },
          error: null,
        };
      }

      if (fnName === "fail_abandoned_media_uploads") {
        return { data: { abandoned_count: 0 }, error: null };
      }

      if (fnName === "claim_media_generation_purges") {
        return {
          data: null,
          error: {
            code: "42501",
            message: "media_purge_disposable_scope_refused",
          },
        };
      }

      if (fnName === "finish_media_purge_run") {
        return { data: { ok: true }, error: null };
      }

      return null;
    };

    await expect(
      runDisposableMediaPurgeAndSweep({ tenantId: tenantA }),
    ).rejects.toThrow(/disposable/i);
  });

  it("AL-2679 Rule 6: treats storage-js 404 exists() responses as confirmed absence and fails closed on thrown 503 errors", async () => {
    const claimA = randomUUID();
    const claimB = randomUUID();
    const runId = randomUUID();
    const token = randomUUID();
    const keyOk = `${tenantA}/${"c".repeat(64)}/${randomUUID()}`;
    const keyBoom = `${tenantA}/${"d".repeat(64)}/${randomUUID()}`;

    const completed: {
      claimId: unknown;
      outcome: unknown;
      failureCode: unknown;
    }[] = [];

    fakeState.customRpcHandler = async (fnName, params) => {
      if (fnName === "open_media_purge_run") {
        return {
          data: {
            run_id: runId,
            fencing_token: token,
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          },
          error: null,
        };
      }

      if (fnName === "fail_abandoned_media_uploads") {
        return { data: { abandoned_count: 0 }, error: null };
      }

      if (fnName === "claim_media_generation_purges") {
        return {
          data: {
            scanned: 2,
            skipped_live_use: 0,
            skipped_shared: 0,
            claims: [
              {
                claim_id: claimA,
                tenant_id: tenantA,
                content_hash: "c".repeat(64),
                storage_keys: [keyOk],
                deleted_count: 1,
                declared_failed_count: 0,
              },
              {
                claim_id: claimB,
                tenant_id: tenantA,
                content_hash: "d".repeat(64),
                storage_keys: [keyBoom],
                deleted_count: 1,
                declared_failed_count: 0,
              },
            ],
          },
          error: null,
        };
      }

      if (fnName === "claim_media_staging_sweeps") {
        return { data: { claims: [] }, error: null };
      }

      if (fnName === "complete_media_purge_claim") {
        completed.push({
          claimId: params.p_claim_id,
          outcome: params.p_outcome,
          failureCode: params.p_failure_code,
        });

        return { data: { ok: true }, error: null };
      }

      if (fnName === "finish_media_purge_run") {
        return { data: { ok: true }, error: null };
      }

      return null;
    };

    fakeState.headStatuses.set(keyOk, 404);
    fakeState.headStatuses.set(keyBoom, 503);

    const summary = await runMediaPurgeAndSweep();
    expect(summary.purged).toBe(1);
    expect(summary.failedStorageCalls).toBe(1);
    expect(completed).toEqual([
      { claimId: claimA, outcome: "purged", failureCode: null },
      {
        claimId: claimB,
        outcome: "failed",
        failureCode: "storage_verify_failed",
      },
    ]);
  });

  it("AL-2679 notes: a run taken over ends as superseded with one finish call, and any other finish error still fails the job", async () => {
    const runId = randomUUID();
    let finishCalls = 0;

    let finishError = {
      code: "40001",
      message: "media_purge_run_token_stale",
    };

    fakeState.customRpcHandler = async (fnName) => {
      if (fnName === "open_media_purge_run") {
        return {
          data: {
            run_id: runId,
            fencing_token: randomUUID(),
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          },
          error: null,
        };
      }

      if (fnName === "fail_abandoned_media_uploads") {
        return { data: { abandoned_count: 0 }, error: null };
      }

      if (fnName === "claim_media_generation_purges") {
        return {
          data: {
            scanned: 0,
            skipped_live_use: 0,
            skipped_shared: 0,
            claims: [],
          },
          error: null,
        };
      }

      if (fnName === "claim_media_staging_sweeps") {
        return { data: { claims: [] }, error: null };
      }

      if (fnName === "finish_media_purge_run") {
        finishCalls += 1;

        return { data: null, error: finishError };
      }

      return null;
    };

    const summary = await runMediaPurgeAndSweep();
    expect(summary).toMatchObject({ runId, superseded: true, purged: 0 });
    expect(finishCalls).toBe(1);

    finishCalls = 0;
    finishError = { code: "XX000", message: "finish failed" };
    await expect(runMediaPurgeAndSweep()).rejects.toMatchObject({
      status: 500,
    });
    expect(finishCalls).toBe(2);
  });

  it.each(["claim_media_staging_sweeps", "complete_media_purge_claim"])(
    "reports a mid-run takeover first seen at %s when the failure finish confirms it",
    async (firstRefusal) => {
      const runId = randomUUID();
      const token = randomUUID();
      const assetId = randomUUID();

      const staleToken = {
        code: "40001",
        message: "media_purge_run_token_stale",
      };

      let finishError = staleToken;
      fakeState.customRpcHandler = async (fnName) => {
        if (fnName === firstRefusal) {
          return { data: null, error: staleToken };
        }

        switch (fnName) {
          case "open_media_purge_run": {
            return {
              data: { run_id: runId, fencing_token: token },
              error: null,
            };
          }

          case "fail_abandoned_media_uploads": {
            return { data: { abandoned_count: 2 }, error: null };
          }

          case "claim_media_generation_purges": {
            return { data: { claims: [] }, error: null };
          }

          case "claim_media_staging_sweeps": {
            return {
              data: {
                claims: [
                  {
                    claim_id: randomUUID(),
                    tenant_id: tenantA,
                    asset_id: assetId,
                    storage_keys: [buildMediaStagingKey(tenantA, assetId)],
                  },
                ],
              },
              error: null,
            };
          }

          case "finish_media_purge_run": {
            return { data: null, error: finishError };
          }

          default: {
            throw new Error(`Unexpected purge RPC: ${fnName}`);
          }
        }
      };

      const result = await runMediaPurgeAndSweep();
      expect(result).toMatchObject({
        runId,
        superseded: true,
        abandonedFailed: 2,
        stagingSwept: 0,
        failedStorageCalls: 0,
      });
      expect(fakeState.rpcCalls.map(({ fn }) => fn).slice(-2)).toEqual([
        firstRefusal,
        "finish_media_purge_run",
      ]);
      expect(
        fakeState.rpcCalls.filter(({ fn }) => fn === "open_media_purge_run"),
      ).toHaveLength(1);
      expect(
        fakeState.rpcCalls.filter(({ fn }) => fn === "finish_media_purge_run"),
      ).toMatchObject([
        { params: { p_fencing_token: token, p_status: "failed" } },
      ]);

      finishError = { code: "XX000", message: "failure finish unavailable" };
      await expect(runMediaPurgeAndSweep()).rejects.toMatchObject({
        status: 500,
        message: staleToken.message,
      });
    },
  );

  it("Fix round Note 1: finalizeMediaUpload passes p_expected_master_key to publish_media_finalize and refuses with 409 when overtaken by another attempt", async () => {
    const img = await createDirtyJpeg(420, 320);
    const assetId = randomUUID();
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
      bytes: img,
      contentType: "image/jpeg",
      version: 1,
    });

    const publishParams: RpcParams[] = [];
    fakeState.customRpcHandler = async (fnName, params) => {
      if (fnName === "publish_media_finalize") {
        publishParams.push(structuredClone(params));

        return {
          data: { outcome: "mismatch", status: "uploading" },
          error: null,
        };
      }

      return null;
    };

    await expect(
      finalizeMediaUpload(authA, { lane: "cms", assetId }),
    ).rejects.toMatchObject({ status: 409 });
    expect(publishParams).toHaveLength(1);
    expect(entryAt(publishParams, 0).p_expected_master_key).toBeTypeOf(
      "string",
    );
    expect(entryAt(publishParams, 0).p_expected_master_key).toEqual(
      expect.stringMatching(
        new RegExp(`^${tenantA}/[0-9a-f]{64}/[0-9a-f-]{36}$`),
      ),
    );
    expect(defined(fakeState.rows.get(assetId)).status).toBe("uploading");
  });

  it("Fix round Note 5: runMediaPurgeAndSweep refuses keys outside <tenant_id>/<content_hash> before calling remove() and records failure", async () => {
    const badClaimId = randomUUID();
    const runId = randomUUID();
    const token = randomUUID();
    const expectedHash = "e".repeat(64);
    const foreignKey = `${randomUUID()}/${expectedHash}/${randomUUID()}`;

    const completed: {
      claimId: unknown;
      outcome: unknown;
      failureCode: unknown;
    }[] = [];

    fakeState.customRpcHandler = async (fnName, params) => {
      if (fnName === "open_media_purge_run") {
        return {
          data: {
            run_id: runId,
            fencing_token: token,
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          },
          error: null,
        };
      }

      if (fnName === "fail_abandoned_media_uploads") {
        return { data: { abandoned_count: 0 }, error: null };
      }

      if (fnName === "claim_media_generation_purges") {
        return {
          data: {
            scanned: 1,
            skipped_live_use: 0,
            skipped_shared: 0,
            claims: [
              {
                claim_id: badClaimId,
                tenant_id: tenantA,
                content_hash: expectedHash,
                storage_keys: [foreignKey],
                deleted_count: 1,
                declared_failed_count: 0,
              },
            ],
          },
          error: null,
        };
      }

      if (fnName === "claim_media_staging_sweeps") {
        return { data: { claims: [] }, error: null };
      }

      if (fnName === "complete_media_purge_claim") {
        completed.push({
          claimId: params.p_claim_id,
          outcome: params.p_outcome,
          failureCode: params.p_failure_code,
        });

        return { data: { ok: true }, error: null };
      }

      if (fnName === "finish_media_purge_run") {
        return { data: { ok: true }, error: null };
      }

      return null;
    };

    const summary = await runMediaPurgeAndSweep();
    expect(fakeState.removeCalls).toHaveLength(0);
    expect(summary.purged).toBe(0);
    expect(summary.failedStorageCalls).toBe(1);
    expect(completed).toEqual([
      {
        claimId: badClaimId,
        outcome: "failed",
        failureCode: "invalid_storage_key_prefix",
      },
    ]);
  });

  it("AL-2678 WP4b: scopes disposable fail_abandoned_media_uploads to the fixture tenant and omits the parameter in production runs", async () => {
    const runId = randomUUID();
    const token = randomUUID();
    const seenFailParams: RpcParams[] = [];

    fakeState.customRpcHandler = async (fnName, params) => {
      if (fnName === "open_media_purge_run") {
        return {
          data: {
            run_id: runId,
            fencing_token: token,
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          },
          error: null,
        };
      }

      if (fnName === "fail_abandoned_media_uploads") {
        seenFailParams.push({ ...params });

        return { data: { abandoned_count: 0 }, error: null };
      }

      if (fnName === "claim_media_generation_purges") {
        return {
          data: {
            scanned: 0,
            skipped_live_use: 0,
            skipped_shared: 0,
            claims: [],
          },
          error: null,
        };
      }

      if (fnName === "claim_media_staging_sweeps") {
        return { data: { claims: [] }, error: null };
      }

      if (fnName === "finish_media_purge_run") {
        return { data: { ok: true }, error: null };
      }

      return null;
    };

    await runDisposableMediaPurgeAndSweep({ tenantId: tenantA });
    await runMediaPurgeAndSweep();

    expect(seenFailParams).toEqual([
      {
        p_fencing_token: token,
        p_limit: 50,
        p_disposable_tenant_id: tenantA,
      },
      {
        p_fencing_token: token,
        p_limit: 50,
      },
    ]);

    fakeState.customRpcHandler = async (fnName) => {
      if (fnName === "open_media_purge_run") {
        return {
          data: {
            run_id: runId,
            fencing_token: token,
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          },
          error: null,
        };
      }

      if (fnName === "fail_abandoned_media_uploads") {
        return {
          data: null,
          error: {
            code: "42501",
            message: "media_purge_disposable_scope_refused",
          },
        };
      }

      if (fnName === "finish_media_purge_run") {
        return { data: { ok: true }, error: null };
      }

      return null;
    };

    await expect(
      runDisposableMediaPurgeAndSweep({ tenantId: tenantA }),
    ).rejects.toMatchObject({ status: 403 });
  });
});
