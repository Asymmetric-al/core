import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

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
import {
  finalizeMediaUpload,
  issueSignedUpload,
  readMediaVariant,
  runDisposableMediaPurgeAndSweep,
  runMediaPurgeAndSweep,
} from "../../src/storage/media-store";
import type { ReadMediaVariantResult } from "../../src/storage/media-store";

import type { AuthenticatedContext } from "@asym/auth/context";
import type { Json } from "@asym/database/types";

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

type StoredObject = {
  bytes: Buffer;
  contentType: string;
  version: number;
};

const fakeState = vi.hoisted(() => ({
  rows: new Map<string, AssetRow>(),
  objects: new Map<string, StoredObject>(),
  uploadCalls: [] as string[],
  removeCalls: [] as string[][],
  signedUploadCalls: [] as string[],
  downloadCalls: [] as string[],
  streamDownloadCalls: [] as string[],
  onBeforeCasUpdate: null as null | ((id: string) => void | Promise<void>),
  onBeforeStagingDownload: null as
    | null
    | ((path: string) => void | Promise<void>),
  onAfterUpload: null as null | ((path: string) => void),
  nextDownloadError: null as null | { message: string; statusCode: string },
  nextStreamError: null as null | { message: string; statusCode: string },
  nextUploadError: null as null | { message: string; statusCode: string },
  nextUpdateError: null as null | { message: string; code?: string },
  nextStreamBody: null as null | ReadableStream<Uint8Array>,
  ministryUploads: new Map<string, MinistryUpload>(),
  rpcCalls: [] as { fn: string; params: RpcParams }[],
  existsCalls: [] as string[],
  existsOverride: null as
    | ((objectPath: string) => Promise<{ data: boolean; error: unknown }>)
    | null,
  customRpcHandler: null as
    | null
    | ((
        fnName: string,
        params: RpcParams,
      ) => Promise<{ data: unknown; error: unknown } | null>),
  nextRemoveError: null as null | { message: string; statusCode?: string },
  keepObjectOnRemove: new Set<string>(),
}));

function cellOf(row: AssetRow | MinistryUpload, column: string) {
  return Object.entries(row).find(([key]) => key === column)?.[1];
}

const cellText = z.string();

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

function ministryUploadsTable() {
  const filters: { col: string; val: unknown }[] = [];

  const builder = {
    select(_columns?: string) {
      return builder;
    },
    eq(col: string, val: unknown) {
      filters.push({ col, val });

      return builder;
    },
    maybeSingle() {
      const row = [...fakeState.ministryUploads.values()].find((entry) =>
        filters.every((filter) => cellOf(entry, filter.col) === filter.val),
      );

      return Promise.resolve({
        data: row ? structuredClone(row) : null,
        error: null,
      });
    },
  };

  return builder;
}

function donorAvatarUploadsTable() {
  const filters: { col: string; val: unknown }[] = [];

  const builder = {
    select() {
      return builder;
    },
    eq(col: string, val: unknown) {
      filters.push({ col, val });

      return builder;
    },
    maybeSingle() {
      return Promise.resolve({ data: null, error: null });
    },
  };

  return builder;
}

function matchesFilters(
  row: AssetRow,
  filters: (
    | { op: "eq"; col: string; val: unknown }
    | { op: "neq"; col: string; val: unknown }
    | { op: "in"; col: string; vals: unknown[] }
    | { op: "is"; col: string; val: unknown }
    | { op: "notIs"; col: string; val: unknown }
    | { op: "lte"; col: string; val: unknown }
  )[],
): boolean {
  for (const f of filters) {
    const actual = cellOf(row, f.col);

    if (f.op === "eq" && actual !== f.val) {
      return false;
    }

    if (f.op === "neq" && actual === f.val) {
      return false;
    }

    if (f.op === "in" && !f.vals.includes(actual)) {
      return false;
    }

    if (f.op === "is" && actual !== f.val) {
      return false;
    }

    if (f.op === "notIs" && actual === f.val) {
      return false;
    }

    if (f.op === "lte") {
      const at = cellText.safeParse(actual);
      const limit = cellText.safeParse(f.val);

      if (!at.success || !limit.success) {
        return false;
      }

      if (new Date(at.data).getTime() > new Date(limit.data).getTime()) {
        return false;
      }
    }
  }

  return true;
}

function createFakeAdminClient() {
  return {
    async rpc(fnName: string, params: RpcParams) {
      fakeState.rpcCalls.push({ fn: fnName, params: structuredClone(params) });

      if (fakeState.customRpcHandler) {
        const custom = await fakeState.customRpcHandler(fnName, params);

        if (custom !== null) {
          return custom;
        }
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
            (candidate.status === "ready" ||
              candidate.status === "contained") &&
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
    },
    from(table: string) {
      if (table === "ministry_media_uploads") {
        return ministryUploadsTable();
      }

      if (table === "donor_avatar_uploads") {
        return donorAvatarUploadsTable();
      }

      if (table !== "media_assets") {
        throw new Error(`Unexpected table: ${table}`);
      }

      const filters: (
        | { op: "eq"; col: string; val: unknown }
        | { op: "neq"; col: string; val: unknown }
        | { op: "in"; col: string; vals: unknown[] }
        | { op: "is"; col: string; val: unknown }
        | { op: "notIs"; col: string; val: unknown }
        | { op: "lte"; col: string; val: unknown }
      )[] = [];

      let pendingUpdate: Partial<AssetRow> | null = null;
      let wantCountOnly = false;

      const execute = async (singleMode: "many" | "maybeSingle") => {
        if (pendingUpdate) {
          if (fakeState.nextUpdateError) {
            const err = fakeState.nextUpdateError;
            fakeState.nextUpdateError = null;

            return { data: null, error: err };
          }

          const matched: AssetRow[] = [];

          const idFilter = filters.find(
            (f): f is { op: "eq"; col: string; val: unknown } =>
              f.op === "eq" && f.col === "id",
          );

          const casId = cellText.safeParse(idFilter?.val);

          if (casId.success) {
            await fakeState.onBeforeCasUpdate?.(casId.data);
          }

          for (const row of fakeState.rows.values()) {
            if (matchesFilters(row, filters)) {
              const updated: AssetRow = { ...row, ...pendingUpdate };
              fakeState.rows.set(updated.id, updated);
              matched.push(structuredClone(updated));
            }
          }

          if (singleMode === "maybeSingle") {
            return { data: matched[0] ?? null, error: null };
          }

          return { data: matched, error: null };
        }

        const matched = [...fakeState.rows.values()].flatMap((row) =>
          matchesFilters(row, filters) ? [structuredClone(row)] : [],
        );

        if (wantCountOnly) {
          return { data: null, count: matched.length, error: null };
        }

        if (singleMode === "maybeSingle") {
          return { data: matched[0] ?? null, error: null };
        }

        return { data: matched, error: null };
      };

      let settled = false;

      const builder = Object.assign(
        new Promise<ReturnType<typeof execute>>((resolve) => {
          queueMicrotask(() => {
            if (!settled) {
              resolve(execute("many"));
            }
          });
        }),
        {
          select(
            _columns?: string,
            opts?: { count?: "exact"; head?: boolean },
          ) {
            if (opts?.head) {
              wantCountOnly = true;
            }

            return builder;
          },
          update(patch: Partial<AssetRow>) {
            pendingUpdate = patch;

            return builder;
          },
          eq(col: string, val: unknown) {
            filters.push({ op: "eq", col, val });

            return builder;
          },
          neq(col: string, val: unknown) {
            filters.push({ op: "neq", col, val });

            return builder;
          },
          in(col: string, vals: unknown[]) {
            filters.push({ op: "in", col, vals });

            return builder;
          },
          is(col: string, val: unknown) {
            filters.push({ op: "is", col, val });

            return builder;
          },
          not(col: string, operator: string, val: unknown) {
            if (operator === "is") {
              filters.push({ op: "notIs", col, val });
            }

            return builder;
          },
          lte(col: string, val: unknown) {
            filters.push({ op: "lte", col, val });

            return builder;
          },
          limit(_n: number) {
            return builder;
          },
          maybeSingle() {
            settled = true;

            return Promise.resolve(execute("maybeSingle"));
          },
        },
      );

      return builder;
    },
    storage: {
      from(bucket: string) {
        if (bucket !== MEDIA_BUCKET) {
          throw new Error(`Unexpected bucket: ${bucket}`);
        }

        return {
          async createSignedUploadUrl(objectPath: string) {
            fakeState.signedUploadCalls.push(objectPath);
            const token = `tok-${objectPath}`;

            return {
              data: {
                signedUrl: `http://127.0.0.1:54321/storage/v1/upload/sign/${bucket}/${objectPath}?token=${token}`,
                path: objectPath,
                token,
              },
              error: null,
            };
          },
          download(objectPath: string) {
            const executeBlob = async () => {
              fakeState.downloadCalls.push(objectPath);

              if (objectPath.startsWith("tmp/")) {
                await fakeState.onBeforeStagingDownload?.(objectPath);
              }

              if (fakeState.nextDownloadError) {
                const err = fakeState.nextDownloadError;
                fakeState.nextDownloadError = null;

                return { data: null, error: err };
              }

              const stored = fakeState.objects.get(objectPath);

              if (!stored) {
                return {
                  data: null,
                  error: { message: "Object not found", statusCode: "404" },
                };
              }

              return {
                data: new Blob([new Uint8Array(stored.bytes)], {
                  type: stored.contentType,
                }),
                error: null,
              };
            };

            const executeStream = async () => {
              fakeState.streamDownloadCalls.push(objectPath);

              if (fakeState.nextStreamBody) {
                const body = fakeState.nextStreamBody;
                fakeState.nextStreamBody = null;

                return { data: body, error: null };
              }

              if (fakeState.nextStreamError) {
                const err = fakeState.nextStreamError;
                fakeState.nextStreamError = null;

                return { data: null, error: err };
              }

              const stored = fakeState.objects.get(objectPath);

              if (!stored) {
                return {
                  data: null,
                  error: { message: "Object not found", statusCode: "404" },
                };
              }

              const chunkSize = Math.max(
                1,
                Math.ceil(stored.bytes.byteLength / 3),
              );

              const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                  for (
                    let offset = 0;
                    offset < stored.bytes.byteLength;
                    offset += chunkSize
                  ) {
                    controller.enqueue(
                      new Uint8Array(
                        stored.bytes.subarray(
                          offset,
                          Math.min(offset + chunkSize, stored.bytes.byteLength),
                        ),
                      ),
                    );
                  }

                  controller.close();
                },
              });

              return { data: stream, error: null };
            };

            let streamed = false;

            return Object.assign(
              new Promise<Awaited<ReturnType<typeof executeBlob>>>(
                (resolve, reject) => {
                  queueMicrotask(() => {
                    if (!streamed) {
                      executeBlob().then(resolve).catch(reject);
                    }
                  });
                },
              ),
              {
                asStream() {
                  streamed = true;

                  return executeStream();
                },
              },
            );
          },
          async upload(
            objectPath: string,
            body: Uint8Array | Buffer,
            options?: { contentType?: string; upsert?: boolean },
          ) {
            fakeState.uploadCalls.push(objectPath);

            if (fakeState.nextUploadError) {
              const err = fakeState.nextUploadError;
              fakeState.nextUploadError = null;

              return { data: null, error: err };
            }

            if (fakeState.objects.has(objectPath) && !options?.upsert) {
              return {
                data: null,
                error: {
                  message: "The resource already exists",
                  statusCode: "409",
                },
              };
            }

            const prev = fakeState.objects.get(objectPath);
            fakeState.objects.set(objectPath, {
              bytes: Buffer.from(body),
              contentType: options?.contentType ?? "application/octet-stream",
              version: (prev?.version ?? 0) + 1,
            });
            fakeState.onAfterUpload?.(objectPath);

            return { data: { path: objectPath }, error: null };
          },
          async exists(objectPath: string) {
            fakeState.existsCalls.push(objectPath);

            if (fakeState.existsOverride) {
              return await fakeState.existsOverride(objectPath);
            }

            return { data: fakeState.objects.has(objectPath), error: null };
          },
          async info(objectPath: string) {
            fakeState.existsCalls.push(objectPath);
            const stored = fakeState.objects.get(objectPath);

            if (!stored) {
              return {
                data: null,
                error: { message: "Object not found", statusCode: "404" },
              };
            }

            return {
              data: {
                id: objectPath,
                name: objectPath,
                size: stored.bytes.byteLength,
                contentType: stored.contentType,
              },
              error: null,
            };
          },
          async remove(paths: string[]) {
            fakeState.removeCalls.push([...paths]);

            if (fakeState.nextRemoveError) {
              const err = fakeState.nextRemoveError;
              fakeState.nextRemoveError = null;

              return { data: null, error: err };
            }

            const removed: { name: string }[] = [];

            for (const p of paths) {
              if (fakeState.keepObjectOnRemove.has(p)) {
                removed.push({ name: p });
                continue;
              }

              if (fakeState.objects.delete(p)) {
                removed.push({ name: p });
              }
            }

            return { data: removed, error: null };
          },
        };
      },
    },
  };
}

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: vi.fn(() => ({
    client: createFakeAdminClient(),
    error: null,
  })),
}));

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

const SAMPLE_XMP_XML =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description exif:GPSLatitude="37,46.5N" xmlns:exif="http://ns.adobe.com/exif/1.0/"/></rdf:RDF></x:xmpmeta>';

function injectJpegXmpSegment(jpeg: Buffer): Buffer {
  const xmpPayload = Buffer.concat([
    Buffer.from("http://ns.adobe.com/xap/1.0/\0", "utf-8"),
    Buffer.from(SAMPLE_XMP_XML, "utf-8"),
  ]);

  const length = xmpPayload.byteLength + 2;
  const header = Buffer.from([0xff, 0xe1, (length >> 8) & 0xff, length & 0xff]);

  return Buffer.concat([
    jpeg.subarray(0, 2),
    header,
    xmpPayload,
    jpeg.subarray(2),
  ]);
}

function injectWebpXmpChunk(webp: Buffer): Buffer {
  const xmpBuf = Buffer.from(SAMPLE_XMP_XML, "utf-8");
  const pad = xmpBuf.byteLength & 1;
  const header = Buffer.alloc(8);
  header.write("XMP ", 0, "ascii");
  header.writeUInt32LE(xmpBuf.byteLength, 4);

  const xmpChunk = pad
    ? Buffer.concat([header, xmpBuf, Buffer.from([0])])
    : Buffer.concat([header, xmpBuf]);

  const out = Buffer.concat([webp, xmpChunk]);
  out.writeUInt32LE(out.byteLength - 8, 4);

  if (out.toString("ascii", 12, 16) === "VP8X") {
    out.writeUInt8(out.readUInt8(20) | 0x04, 20);
  }

  return out;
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
    fakeState.existsOverride = null;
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
    await finalizeMediaUpload(authA, { assetId });
    const assignmentId = randomUUID();

    const staff = {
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
    } as AuthenticatedContext;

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
      finalizeMediaUpload(authA, { assetId: assetB }),
    ).rejects.toMatchObject({ status: 404 });
    expect(fakeState.uploadCalls).toEqual([]);
    expect(defined(fakeState.rows.get(assetB)).status).toBe("uploading");

    const signedB = await issueSignedUpload(authB, { assetId: assetB });
    expect(signedB.stagingPath).toBe(buildMediaStagingKey(tenantB, assetB));
    const readyB = await finalizeMediaUpload(authB, { assetId: assetB });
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
        await finalizeMediaUpload(authA, { assetId });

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

    const first = await finalizeMediaUpload(authA, { assetId: asset1 });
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

    const second = await finalizeMediaUpload(authA, { assetId: asset2 });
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
    const tinyReady = await finalizeMediaUpload(authA, { assetId: tinyAsset });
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
      const ready = await finalizeMediaUpload(authA, { assetId: id });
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
      finalizeMediaUpload(authA, { assetId: overBytesId }),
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
      finalizeMediaUpload(authA, { assetId: gifId }),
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
      finalizeMediaUpload(authA, { assetId: svgId }),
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
      finalizeMediaUpload(authA, { assetId: bombId }),
    ).rejects.toMatchObject({ status: 422 });
    expect(defined(fakeState.rows.get(bombId)).status).toBe("failed");
    expect(fakeState.objects.has(buildMediaStagingKey(tenantA, bombId))).toBe(
      false,
    );
  });

  it("rejects trailing content appended after valid JPEG, PNG, and WebP containers and never disables Sharp limitInputPixels", async () => {
    const mediaStoreSource = readFileSync(
      path.resolve(import.meta.dirname, "../../src/storage/media-store.ts"),
      "utf-8",
    );

    expect(mediaStoreSource).not.toMatch(/limitInputPixels\s*:\s*false/);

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
        finalizeMediaUpload(authA, { assetId }),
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
      const ready = await finalizeMediaUpload(authA, { assetId });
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
    const ready = await finalizeMediaUpload(authA, { assetId: ceilingId });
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

  it("handles idempotent retries, concurrent finalize races, and refuses failed/deleted rows with zero Storage writes", async () => {
    const assetId = randomUUID();
    const jpg = await createDirtyJpeg(640, 480);
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
      bytes: jpg,
      contentType: "image/jpeg",
      version: 1,
    });

    const first = await finalizeMediaUpload(authA, { assetId });
    const uploadsAfterFirst = fakeState.uploadCalls.length;
    const retry = await finalizeMediaUpload(authA, { assetId });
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
      finalizeMediaUpload(authA, { assetId: racedId }),
      finalizeMediaUpload(authA, { assetId: racedId }),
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
        finalizeMediaUpload(authA, { assetId: badId }),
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
    const ready = await finalizeMediaUpload(authA, { assetId });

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

    const p1 = finalizeMediaUpload(authA, { assetId: id1 });
    await firstEntered;
    const p2 = finalizeMediaUpload(authA, { assetId: id2 });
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

  it("drops an aborted waiter from the transform slot queue without running work and lets the next waiter proceed (W6-R16 point 9)", async () => {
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
    const ac3 = new AbortController();
    const p1 = finalizeMediaUpload(authA, { assetId: id1 });
    await firstEntered;

    const p2 = finalizeMediaUpload(authA, {
      assetId: id2,
      signal: ac2.signal,
    });

    const p3 = finalizeMediaUpload(authA, {
      assetId: id3,
      signal: ac3.signal,
    });

    await delay(30);

    ac2.abort();

    const settledStatus = async (pending: Promise<unknown>) => {
      try {
        await pending;

        return "resolved" as const;
      } catch (error) {
        return (
          (error instanceof Object && "status" in error
            ? error.status
            : undefined) ?? -1
        );
      }
    };

    const cancelledOutcome = await Promise.race([
      settledStatus(p2),
      delay(200, "timed_out" as const),
    ]);

    releaseFirst();

    const [r1, r3] = await Promise.all([p1, p3]);
    expect(cancelledOutcome).toBe(499);
    expect(r1.status).toBe("ready");
    expect(r3.status).toBe("ready");
    expect(fakeState.downloadCalls).not.toContain(
      buildMediaStagingKey(tenantA, id2),
    );
    expect(defined(fakeState.rows.get(id2)).status).toBe("uploading");

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      finalizeMediaUpload(authA, {
        assetId: id2,
        signal: preAborted.signal,
      }),
    ).rejects.toMatchObject({ status: 499 });
  });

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

    const r1 = await finalizeMediaUpload(authA, { assetId: a1 });
    const r2 = await finalizeMediaUpload(authA, { assetId: a2 });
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
      finalizeMediaUpload(authA, { assetId: midAssetId }),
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
      finalizeMediaUpload(authA, { assetId: transientDlId }),
    ).rejects.toMatchObject({ status: 502 });
    expect(defined(fakeState.rows.get(transientDlId)).status).toBe("uploading");
    expect(fakeState.objects.has(transientDlKey)).toBe(true);

    const retriedAfterDl = await finalizeMediaUpload(authA, {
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
      finalizeMediaUpload(authA, { assetId: transientUploadId }),
    ).rejects.toMatchObject({ status: 502 });
    expect(defined(fakeState.rows.get(transientUploadId)).status).toBe(
      "uploading",
    );
    expect(fakeState.objects.has(transientUploadKey)).toBe(true);

    const retriedAfterUpload = await finalizeMediaUpload(authA, {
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
      finalizeMediaUpload(authA, { assetId: transientDbId }),
    ).rejects.toMatchObject({ status: 500 });
    expect(defined(fakeState.rows.get(transientDbId)).status).toBe("uploading");
    expect(fakeState.objects.has(transientDbKey)).toBe(true);

    const retriedAfterDb = await finalizeMediaUpload(authA, {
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
      finalizeMediaUpload(authA, { assetId: failWriteErrId }),
    ).rejects.toMatchObject({ status: 500 });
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
      assetId: assetId.toUpperCase(),
    });

    expect(ready).toMatchObject({ id: assetId, status: "ready" });
    expect(defined(fakeState.rows.get(assetId)).status).toBe("ready");
    expect(fakeState.downloadCalls).toContain(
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
    await finalizeMediaUpload(authA, { assetId });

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
      finalizeMediaUpload(authA, { assetId: uploading }),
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

    await expect(finalizeMediaUpload(authA, { assetId })).rejects.toMatchObject(
      { status: 500 },
    );
  });

  it("raises nothing when a viewer cancels while a read is pending", async () => {
    const assetId = randomUUID();
    await stagedJpeg(assetId);
    await finalizeMediaUpload(authA, { assetId });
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
    await expect(finalizeMediaUpload(authA, { assetId })).rejects.toMatchObject(
      { status: 404 },
    );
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
    fakeState.existsOverride = null;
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
    fakeState.rows.set(assetId, makeRow({ id: assetId, tenant_id: tenantA }));
    fakeState.objects.set(buildMediaStagingKey(tenantA, assetId), {
      bytes: await createDirtyJpeg(640, 480),
      contentType: "image/jpeg",
      version: 1,
    });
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

    const first = await finalizeMediaUpload(authA, { assetId: a1 });
    const w320Key1 = defined(first.variants.w320).key;
    const tampered = await createDirtyJpeg(320, 240);
    fakeState.objects.set(w320Key1, {
      bytes: tampered,
      contentType: "image/jpeg",
      version: 2,
    });

    const second = await finalizeMediaUpload(authA, { assetId: a2 });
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

    fakeState.existsOverride = async (objectPath: string) => {
      if (objectPath === keyOk) {
        return { data: false, error: { originalError: { status: 404 } } };
      }

      throw new Error("storage 503");
    };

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

    await expect(finalizeMediaUpload(authA, { assetId })).rejects.toMatchObject(
      { status: 409 },
    );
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
