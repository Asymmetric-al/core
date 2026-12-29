import { isString, isNumber } from "../../../../apps/admin/lib/value-guards";
import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { z } from "zod";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";

import { POST as deleteMediaPost } from "@asym/api/cms/media/delete";
import { POST as finalizeMediaPost } from "@asym/api/cms/media/finalize";
import {
  GET as uploadStatusGet,
  POST as abandonPost,
} from "@asym/api/cms/media/status";
import { POST as startMediaPost } from "@asym/api/cms/media/start";
import { readCareOriginal } from "../../../../scripts/db/import-care-images.mjs";
import { adminPOST as careUpload } from "../../../../packages/api/src/upload/editor-image";
import { GET as mediaGet } from "@asym/api/media/route";
import {
  buildMediaMasterKey,
  buildMediaStagingKey,
  buildMediaVariantKey,
  MEDIA_BUCKET,
  MEDIA_MAX_BYTES,
  MEDIA_MAX_VARIANT_BYTES,
} from "@asym/api/storage/media-constants";
import {
  finalizeMediaUpload,
  runDisposableMediaPurgeAndSweep,
} from "@asym/api/storage/media-store";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { getAdminClient } from "@asym/database/supabase/admin";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { NextRequest } from "next/server";
import { applyProxyForwardedHeaders } from "../../helpers/proxy-forwarded-request";
import { Client } from "pg";
import sharp from "sharp";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  test,
  vi,
} from "vitest";

import type { AuthenticatedContext } from "@asym/auth/context";
import {
  readColumn,
  readRequiredRow,
  readRowId,
  readText,
} from "../../../fixtures/pg-results";
import {
  injectJpegXmpSegment,
  injectWebpXmpChunk,
} from "../../../../packages/api/tests/fixtures/media-xmp";

const url = process.env.WP6_MEDIA_IT_URL;
const database = process.env.WP6_MEDIA_IT_DATABASE_URL;
const anonKey = process.env.WP6_MEDIA_IT_ANON_KEY;
const serviceKey = process.env.WP6_MEDIA_IT_SERVICE_KEY;
const required = process.env.GITHUB_JOB === "local-supabase";
const configured = Boolean(url || database || anonKey || serviceKey);

const requestScope = new AsyncLocalStorage<NextRequest>();

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Storage routes need the requesting staff member's cookies from AsyncLocalStorage because Vitest has no Next.js request store.
vi.mock("next/headers", async (importOriginal) => {
  const original = await importOriginal<typeof import("next/headers")>();

  return {
    ...original,
    cookies: async () =>
      await (requestScope.getStore()?.cookies ?? original.cookies()),
  };
});

let realAdminClient: SupabaseClient<Database> | null = null;

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", process.env.WP6_MEDIA_IT_URL);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", process.env.WP6_MEDIA_IT_SERVICE_KEY);
});

const uploadStart = z.looseObject({
  assetId: z.string(),
  stagingPath: z.string(),
  token: z.string(),
  signedUrl: z.string(),
});

const uploadResult = z.looseObject({
  asset: z.looseObject({
    id: z.string(),
    status: z.string(),
    width: z.number().nullable(),
    height: z.number().nullable(),
    contentHash: z.string().nullable(),
    masterKey: z.string(),
    variants: z.record(
      z.string(),
      z.looseObject({ key: z.string(), byteSize: z.number() }),
    ),
  }),
});

function sourceIntent(bytes: Uint8Array) {
  return {
    operationId: randomUUID(),
    sha256: createHash("sha256").update(bytes).digest("hex"),
    details: { alt: "Registered", credit: null, folder: null },
  };
}

function storageStatus(error: unknown) {
  const status = isRecord(error) ? error.statusCode : undefined;

  return isString(status) || isNumber(status) ? status : undefined;
}

function downloaded(data: Blob | null) {
  if (!data) {
    throw new TypeError("Expected a downloaded media object");
  }

  return data;
}

async function createDirtyJpeg(
  width = 1800,
  height = 1200,
  background?: { r: number; g: number; b: number },
): Promise<Buffer> {
  const base = await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: background ?? { r: 44, g: 112, b: 184 },
    },
  })
    .withMetadata({ orientation: 6 })
    .withExifMerge({
      IFD0: { Make: "WP6LocalStackCam", Software: "GPSLocationFixture" },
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
      background: { r: 16, g: 144, b: 96, alpha: 1 },
    },
  })
    .withMetadata({ orientation: 6 })
    .withExifMerge({
      IFD0: { Make: "WP6LocalPngCam", Software: "GPSLocationFixture" },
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
      background: { r: 210, g: 120, b: 30 },
    },
  })
    .withMetadata({ orientation: 6 })
    .withExifMerge({
      IFD0: { Make: "WP6LocalWebpCam", Software: "GPSLocationFixture" },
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
  let state = 0x24_68_13_57;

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

type CreatedUser = {
  id: string;
  email: string;
  password: string;
  accessToken: string;
  cookieHeader: string;
};

test.runIf(required && !configured)(
  "local-supabase supplies WP6_MEDIA_IT settings (fails, never skips)",
  () => {
    expect(configured).toBe(true);
  },
);

describe.skipIf(!required && !configured)(
  "AL-2679 WP6 part 1 media custody on disposable local Auth, PostgREST and Storage stack only",
  () => {
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const mStaffA = randomUUID();
    const mStaffB = randomUUID();
    const mMultiA = randomUUID();
    const mMultiB = randomUUID();
    const mSub1 = randomUUID();
    const mSub2 = randomUUID();
    const mInactive = randomUUID();
    const mLive = randomUUID();
    const mDonorA = randomUUID();
    const mMissionaryA = randomUUID();
    const mStaffNoCapA = randomUUID();

    let db: Client | undefined;
    let storageAdmin: SupabaseClient<Database>;
    let mediaUrl: string;
    let uploadKey: string;
    let adminKey: string;

    function connectedDb() {
      if (!db) {
        throw new Error("Media fixture database is not connected");
      }

      return db;
    }

    let staffA!: CreatedUser;
    let staffB!: CreatedUser;
    let multiUser!: CreatedUser;
    let twoSubrolesUser!: CreatedUser;
    let inactiveLiveUser!: CreatedUser;
    let donorA!: CreatedUser;
    let missionaryA!: CreatedUser;
    let staffNoCapA!: CreatedUser;
    const createdUserIds: string[] = [];
    const createdStorageKeys = new Set<string>();

    async function createSignedInUser(prefix: string): Promise<CreatedUser> {
      const email = `wp6-${prefix}-${randomUUID()}@example.test`;
      const password = randomUUID();

      const createRes = await fetch(`${url}/auth/v1/admin/users`, {
        method: "POST",
        headers: {
          apikey: adminKey,
          Authorization: `Bearer ${serviceKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email, password, email_confirm: true }),
      });

      expect(createRes.ok, `create user ${prefix}`).toBe(true);
      const createdId = readRowId(await createRes.json());
      createdUserIds.push(createdId);

      const capturedCookies = new Map<string, string>();

      const ssrClient = createServerClient<Database>(mediaUrl, uploadKey, {
        cookies: {
          getAll: () =>
            [...capturedCookies.entries()].map(([name, value]) => ({
              name,
              value,
            })),
          setAll: (cookiesToSet) => {
            for (const { name, value } of cookiesToSet) {
              if (value === "") {
                capturedCookies.delete(name);
              } else {
                capturedCookies.set(name, value);
              }
            }
          },
        },
      });

      const { data: signInData, error: signInError } =
        await ssrClient.auth.signInWithPassword({ email, password });

      expect(signInError, `login user ${prefix}`).toBeNull();
      expect(signInData.session?.access_token).toBeTruthy();

      const cookieHeader = [...capturedCookies.entries()]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");

      expect(cookieHeader).toContain("-auth-token");

      return {
        id: createdId,
        email,
        password,
        accessToken: readText(signInData.session?.access_token),
        cookieHeader,
      };
    }

    function staffRequest(
      path: string,
      user: CreatedUser,
      tenantId: string,
      assignmentId: string,
      body: JsonBodyObject,
    ) {
      return new NextRequest(`http://127.0.0.1:3001${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${user.accessToken}`,
          "content-type": "application/json",
          "x-asym-role-class": "staff",
          "x-asym-tenant": tenantId,
          "x-asym-assignment": assignmentId,
        },
        body: JSON.stringify(body),
      });
    }

    function makeAdmittedAuth(
      user: CreatedUser,
      tenantId: string,
      assignmentId: string,
    ): AuthenticatedContext {
      return {
        userId: user.id,
        email: user.email,
        tenantId,
        role: "admin",
        profileId: user.id,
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
        assignment: {
          assignmentId,
          userId: user.id,
          tenantId,
          revision: "rev-1",
          membershipRole: "staff",
          staffRole: "development",
          isTenantAdmin: false,
        },
      };
    }

    async function trackAssetKeys(asset: {
      masterKey?: string | null;
      variants?: Record<string, { key: string } | undefined>;
    }) {
      if (asset.masterKey) {
        createdStorageKeys.add(asset.masterKey);
      }

      for (const variant of Object.values(asset.variants ?? {})) {
        if (variant?.key) {
          createdStorageKeys.add(variant.key);
        }
      }
    }

    beforeAll(async () => {
      if (
        !url ||
        !database ||
        !anonKey ||
        !serviceKey ||
        ![url, database].every((value) =>
          ["localhost", "127.0.0.1", "[::1]"].includes(new URL(value).hostname),
        )
      ) {
        throw new Error(
          "A disposable local loopback Supabase stack is required for WP6_MEDIA_IT",
        );
      }

      mediaUrl = url;
      uploadKey = anonKey;
      adminKey = serviceKey;
      db = new Client({ connectionString: database });
      await db.connect();

      const envMarker = await db.query<{ kind: string | null }>(
        `select kind from platform.environment`,
      );

      if (
        envMarker.rows.length !== 1 ||
        envMarker.rows[0]?.kind !== "disposable"
      ) {
        await db.end();
        db = undefined;
        throw new Error(
          `Refusing to run WP6_MEDIA_IT against non-disposable database (platform.environment.kind=${envMarker.rows[0]?.kind ?? "missing"})`,
        );
      }

      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", anonKey);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", anonKey);

      const admin = getAdminClient();

      if (!admin.client) {
        throw new Error(admin.error);
      }

      storageAdmin = admin.client;
      realAdminClient = storageAdmin;

      staffA = await createSignedInUser("staff-a");
      staffB = await createSignedInUser("staff-b");
      multiUser = await createSignedInUser("multi");
      twoSubrolesUser = await createSignedInUser("subroles");
      inactiveLiveUser = await createSignedInUser("inactivelive");
      donorA = await createSignedInUser("donor-a");
      missionaryA = await createSignedInUser("missionary-a");
      staffNoCapA = await createSignedInUser("staff-nocap-a");

      await db.query("begin");

      try {
        await db.query(
          `insert into public.tenants (id, name, slug, status)
           values ($1::uuid, 'WP6 Stack A', 'wp6-stack-a-' || $1::uuid::text, 'active'),
                  ($2::uuid, 'WP6 Stack B', 'wp6-stack-b-' || $2::uuid::text, 'active')`,
          [tenantA, tenantB],
        );
        await db.query(
          `delete from authz.memberships where user_id = any($1::uuid[])`,
          [createdUserIds],
        );
        await db.query(
          `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active, revoked_at)
           values
             ($1, $2, $3, 'staff', 'development', true, null),
             ($4, $5, $6, 'staff', 'development', true, null),
             ($7, $8, $3, 'staff', 'finance', true, null),
             ($9, $8, $6, 'staff', 'mobilizer', true, null),
             ($10, $11, $3, 'staff', 'finance', true, null),
             ($12, $11, $3, 'staff', 'development', true, null),
             ($13, $14, $3, 'staff', 'hr', false, null),
             ($15, $14, $3, 'staff', 'finance', true, null),
             ($16, $17, $3, 'donor', null, true, null),
             ($18, $19, $3, 'missionary', null, true, null),
             ($20, $21, $3, 'staff', 'hr', true, null)`,
          [
            mStaffA,
            staffA.id,
            tenantA,
            mStaffB,
            staffB.id,
            tenantB,
            mMultiA,
            multiUser.id,
            mMultiB,
            mSub1,
            twoSubrolesUser.id,
            mSub2,
            mInactive,
            inactiveLiveUser.id,
            mLive,
            mDonorA,
            donorA.id,
            mMissionaryA,
            missionaryA.id,
            mStaffNoCapA,
            staffNoCapA.id,
          ],
        );
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    });

    afterAll(async () => {
      try {
        if (realAdminClient && createdStorageKeys.size > 0) {
          await realAdminClient.storage
            .from(MEDIA_BUCKET)
            .remove([...createdStorageKeys])
            .catch(() => undefined);
        }

        if (db) {
          await db.query("begin");

          try {
            await db.query(
              `delete from public.media_purge_claims where tenant_id in ($1, $2)`,
              [tenantA, tenantB],
            );
            await db.query(
              "delete from private.cms_media_intakes where tenant_id in ($1,$2)",
              [tenantA, tenantB],
            );
            await db.query(
              `delete from public.media_assets where tenant_id in ($1, $2)`,
              [tenantA, tenantB],
            );
            await db.query(
              `delete from public.media_storage_generations where tenant_id in ($1, $2)`,
              [tenantA, tenantB],
            );
            await db.query(
              `delete from authz.memberships where tenant_id in ($1, $2)`,
              [tenantA, tenantB],
            );
            await db.query(`delete from public.tenants where id in ($1, $2)`, [
              tenantA,
              tenantB,
            ]);
            await db.query("commit");
          } catch (error) {
            await db.query("rollback");
            throw error;
          } finally {
            await db.end();
          }
        }
      } finally {
        for (const uid of createdUserIds) {
          await fetch(`${url}/auth/v1/admin/users/${uid}`, {
            method: "DELETE",
            headers: {
              apikey: adminKey,
              Authorization: `Bearer ${serviceKey}`,
            },
          }).catch(() => undefined);
        }

        vi.unstubAllEnvs();
      }
    });

    async function assignMemberCareForTest() {
      const assignment = randomUUID();
      await connectedDb().query(
        "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_active) values($1,$2,$3,'staff','member_care',true)",
        [assignment, staffA.id, tenantA],
      );
      onTestFinished(async () => {
        await connectedDb().query(
          "delete from authz.memberships where id = $1",
          [assignment],
        );
      });

      return assignment;
    }

    it("uploads both care purposes through private storage and checks access before conditional reads with its own Member Care assignment (AL-2671)", async () => {
      const assignment = await assignMemberCareForTest();

      const before = await connectedDb().query(
        "select count(*) from storage.objects where bucket_id='document-uploads' and name like $1",
        [`editor/${tenantA}/%`],
      );

      const careIds: string[] = [];

      for (const purpose of ["care-thread", "care-note"]) {
        const headers = staffRequest(
          "/",
          staffA,
          tenantA,
          assignment,
          {},
        ).headers;

        headers.delete("content-type");
        const form = new FormData();
        form.set("purpose", purpose);
        form.set(
          "file",
          new File(
            [new Uint8Array(await createDirtyJpeg(96, 64))],
            "fixture.jpg",
            { type: "image/jpeg" },
          ),
        );

        const req = new NextRequest(
          "http://127.0.0.1:3001/api/upload/editor-image",
          { method: "POST", headers, body: form },
        );

        const res = await requestScope.run(req, () => careUpload(req));
        const body: unknown = await res.json();
        expect(res.status, JSON.stringify(body)).toBe(201);
        const mediaPath = readText(readColumn(body, "url"));
        const assetId = mediaPath.slice(mediaPath.lastIndexOf("/") + 1);
        careIds.push(assetId);
        expect(mediaPath).toBe(`/api/media/${assetId}`);

        const query = await connectedDb().query<{
          master_key: string | null;
          variants: Record<string, { key: string }>;
        }>("select master_key,variants from public.media_assets where id=$1", [
          assetId,
        ]);

        await trackAssetKeys({
          masterKey: readRequiredRow(query.rows[0]).master_key,
          variants: readRequiredRow(query.rows[0]).variants,
        });

        const read = async (requestHeaders: HeadersInit) => {
          const r = new NextRequest(`http://127.0.0.1:3001${mediaPath}`, {
            headers: requestHeaders,
          });

          return await requestScope.run(r, () =>
            mediaGet(r, { params: Promise.resolve({ assetId }) }),
          );
        };

        const allowed = await read(headers);
        expect(allowed.status).toBe(200);
        const etag = allowed.headers.get("etag");
        expect(etag).toBeTruthy();
        const bytes = Buffer.from(await allowed.arrayBuffer());
        const metadata = await sharp(bytes).metadata();
        expect(metadata.exif).toBeUndefined();
        expect(metadata.xmp).toBeUndefined();
        const conditionalAllowed = new Headers(headers);
        conditionalAllowed.set("if-none-match", readText(etag));
        expect((await read(conditionalAllowed)).status).toBe(304);
        const other = staffRequest("/", staffB, tenantB, mStaffB, {}).headers;
        other.set("if-none-match", readText(etag));
        expect((await read(other)).status).toBe(404);
        expect((await read({})).status).toBe(401);

        const cms = staffRequest(
          "/api/cms/media/finalize",
          staffA,
          tenantA,
          mStaffA,
          { assetId },
        );

        expect(
          (await requestScope.run(cms, () => finalizeMediaPost(cms))).status,
        ).toBe(404);
      }

      expect(
        (
          await connectedDb().query(
            "select count(*) from storage.objects where bucket_id='document-uploads' and name like $1",
            [`editor/${tenantA}/%`],
          )
        ).rows,
      ).toEqual(before.rows);
      const foreignOrphanId = randomUUID();
      await connectedDb().query(
        `insert into public.media_assets(id,tenant_id,created_by,care_purpose,status,declared_byte_size,declared_mime_type,mime_type,content_hash,master_key,byte_size,width,height,updated_at)
         values($1,$2,$3,'care-thread','ready',128,'image/jpeg','image/jpeg',repeat('f',64),$4,128,1,1,clock_timestamp()-interval '3 days')`,
        [
          foreignOrphanId,
          tenantB,
          staffB.id,
          `${tenantB}/${"f".repeat(64)}/${randomUUID()}`,
        ],
      );
      await connectedDb().query(
        "update public.media_assets set updated_at=clock_timestamp()-interval '2 days' where id=any($1::uuid[])",
        [careIds],
      );
      await runDisposableMediaPurgeAndSweep({ tenantId: tenantA });

      const orphans = await connectedDb().query<{ master_key: string | null }>(
        "select master_key from public.media_assets where id=any($1::uuid[]) and status='deleted' and purge_after>=deleted_at+interval '35 days'",
        [careIds],
      );

      expect(orphans.rowCount).toBe(2);

      const foreignOrphanStatus = await connectedDb().query<{ status: string }>(
        "select status from public.media_assets where id=$1",
        [foreignOrphanId],
      );

      expect(foreignOrphanStatus.rows).toEqual([{ status: "ready" }]);
      await connectedDb().query(
        "update public.media_assets set deleted_at=now()-interval '36 days',purge_after=now()-interval '1 day' where id=any($1::uuid[])",
        [careIds],
      );

      const swept = await runDisposableMediaPurgeAndSweep({
        tenantId: tenantA,
      });

      expect(swept.purged).toBeGreaterThanOrEqual(1);

      for (const orphan of orphans.rows) {
        expect(
          (
            await storageAdmin.storage
              .from(MEDIA_BUCKET)
              .exists(readText(orphan.master_key))
          ).data,
        ).toBe(false);
      }

      const legacyKey = `editor/${tenantA}/${staffA.id}/${randomUUID()}.jpg`;
      const legacyBucket = storageAdmin.storage.from("document-uploads");
      const originalBytes = new Uint8Array(await createDirtyJpeg(32, 16));

      try {
        const uploader = createClient<Database>(mediaUrl, uploadKey, {
          global: {
            headers: {
              Authorization: `Bearer ${staffA.accessToken}`,
              "x-asym-tenant": tenantA,
              "x-asym-assignment": assignment,
            },
          },
        });

        expect(
          (
            await uploader.storage
              .from("document-uploads")
              .upload(legacyKey, originalBytes, { contentType: "image/jpeg" })
          ).error,
        ).toBeNull();

        const object = await connectedDb().query(
          "select metadata from storage.objects where bucket_id='document-uploads' and name=$1",
          [legacyKey],
        );

        const file = await readCareOriginal({
          storage: new URL(mediaUrl),
          auth: { authorization: `Bearer ${staffA.accessToken}` },
          anonKey: uploadKey,
          key: legacyKey,
          metadata: readColumn(object.rows[0], "metadata"),
        });

        expect(Buffer.from(await file.arrayBuffer())).toEqual(
          Buffer.from(originalBytes),
        );
      } finally {
        await legacyBucket.remove([legacyKey]);
      }
    });

    async function storedAsset(id: string) {
      const result = await connectedDb().query(
        `select id, status, width, height, content_hash as "contentHash", master_key as "masterKey",
          (select jsonb_object_agg(key,value || jsonb_build_object('byteSize',value->'byte_size')) from jsonb_each(variants)) variants
        from public.media_assets where id=$1`,
        [id],
      );

      const asset: unknown = result.rows[0];

      return uploadResult.parse({ asset });
    }

    const readyResponse = z
      .strictObject({
        asset: z.strictObject({
          id: z.guid(),
          status: z.literal("ready"),
          since: z.iso.datetime({ offset: true }).nullable(),
          reason: z.null(),
          next: z.literal("library"),
        }),
      })
      .transform(async ({ asset }) => await storedAsset(asset.id));

    async function stagePicture(bytes: Buffer, mimeType = "image/jpeg") {
      const started = await startMediaPost(
        staffRequest("/api/cms/media/start", staffA, tenantA, mStaffA, {
          ...sourceIntent(bytes),
          byteSize: bytes.byteLength,
          mimeType,
        }),
      );

      expect(started.status).toBe(201);
      const grant = uploadStart.parse(await started.json());
      createdStorageKeys.add(grant.stagingPath);

      const put = await fetch(grant.signedUrl, {
        method: "PUT",
        headers: { "content-type": mimeType },
        body: new Uint8Array(bytes),
      });

      expect(put.ok).toBe(true);

      return grant;
    }

    async function runPictureProcess(assetId: string, point: string) {
      const admin = createRequire(
        new URL("../../../../apps/admin/package.json", import.meta.url),
      );

      const loader = createRequire(admin.resolve("payload")).resolve("tsx");

      const program = fileURLToPath(
        new URL("picture-process.ts", import.meta.url),
      );

      const child = spawn(
        process.execPath,
        [
          "--conditions=react-server",
          "--import",
          loader,
          program,
          tenantA,
          staffA.id,
          mStaffA,
          assetId,
          point,
        ],
        {
          env: {
            ...process.env,
            NEXT_PUBLIC_SUPABASE_URL: mediaUrl,
            SUPABASE_SERVICE_ROLE_KEY: adminKey,
          },
          timeout: 90_000,
        },
      );

      try {
        let output = "";
        child.stdout.on("data", (chunk: Buffer) => {
          output += chunk.toString();
        });

        const [code, signal] = z
          .tuple([z.number().nullable(), z.string().nullable()])
          .parse(await once(child, "close"));

        const killed = checkpoints.includes(point);
        expect(signal).toBe(killed ? "SIGKILL" : null);
        expect(code).toBe(killed ? null : 0);
        expect(killed ? output : point).toBe(point);

        if (killed) {
          return null;
        }

        return z
          .object({
            status: z.literal("ready"),
            writes: z.number(),
            ms: z.number(),
            peakKiB: z.number(),
          })
          .parse(JSON.parse(output));
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      }
    }

    const checkpoints = [
      "before declaration",
      "stored 1",
      "stored 2",
      "stored 3",
      "stored 4",
      "before commit",
      "after commit",
      "before cleanup",
    ];

    it.each(["begin", "before declaration", "stored 4"])(
      "finishes with no service failure when the editor leaves at %s",
      async (point) => {
        const { assetId } = await stagePicture(
          await createDirtyJpeg(1801 + point.length, 1666),
        );

        await runPictureProcess(assetId, `leave at ${point}`);
        const { asset } = await storedAsset(assetId);
        await trackAssetKeys(asset);
        expect(asset.status).toBe("ready");

        const receipt = await connectedDb().query(
          "select service_failures,attempt_no::integer from private.cms_media_intakes where asset_id=$1",
          [assetId],
        );

        expect(receipt.rows).toEqual([{ service_failures: 0, attempt_no: 1 }]);
      },
    );

    it("finishes an upload without a receipt using its original source declaration", async () => {
      const { assetId } = await stagePicture(await createDirtyJpeg(481, 319));
      await connectedDb().query(
        "delete from private.cms_media_intakes where asset_id=$1",
        [assetId],
      );

      const asset = await finalizeMediaUpload(
        makeAdmittedAuth(staffA, tenantA, mStaffA),
        { lane: "cms", assetId },
      );

      await trackAssetKeys(asset);
      expect(asset.status).toBe("ready");
      expect(asset.preparationStartedAt).toBeUndefined();
      await expect(
        connectedDb().query(
          "select asset_id from private.cms_media_intakes where asset_id=$1",
          [assetId],
        ),
      ).resolves.toMatchObject({ rows: [] });
    });

    it.each(checkpoints)(
      "recovers in a fresh process after SIGKILL at %s",
      async (point) => {
        const { assetId, stagingPath } = await stagePicture(
          await createDirtyJpeg(1800 + checkpoints.indexOf(point), 1701),
        );

        await runPictureProcess(assetId, point);

        const committed =
          point === "after commit" || point === "before cleanup";

        const interrupted = await connectedDb().query(
          "select status, master_key, verified_at is not null as verified from public.media_assets a join private.cms_media_intakes i on i.asset_id=a.id where a.id=$1",
          [assetId],
        );

        expect(interrupted.rows).toMatchObject([
          {
            status: committed ? "ready" : "uploading",
            verified: committed,
          },
        ]);

        const progress = await connectedDb().query(
          "select (private.picture_progress(a.status,i))->>'status' as state from private.cms_media_intakes i join public.media_assets a on a.id=i.asset_id where i.asset_id=$1",
          [assetId],
        );

        expect(progress.rows).toEqual([
          { state: committed ? "ready" : "preparing" },
        ]);

        if (!committed) {
          await connectedDb().query(
            "update private.cms_media_intakes set attempt_started_at=now()-interval '3 minutes', attempt_until=now()-interval '1 second' where asset_id=$1",
            [assetId],
          );
        }

        await runPictureProcess(assetId, "finish");
        const { asset } = await storedAsset(assetId);
        await trackAssetKeys(asset);
        expect(asset.status).toBe("ready");

        const objects = await connectedDb().query(
          `select name from storage.objects where bucket_id=$1 and (name=$2 or name like $3) order by name`,
          [MEDIA_BUCKET, stagingPath, `${tenantA}/${asset.contentHash}/%`],
        );

        expect(objects.rows).toEqual(
          [asset.masterKey, ...Object.values(asset.variants).map((v) => v.key)]
            .sort()
            .map((name) => ({ name })),
        );
        expect(objects.rows).toHaveLength(4);

        const verified = await connectedDb().query(
          `select attempt_no::integer,verified_source_sha256=expected_source_sha256 as source,
        manifest_sha256=declared_manifest as outputs from private.cms_media_intakes where asset_id=$1`,
          [assetId],
        );

        expect(verified.rows).toEqual([
          { attempt_no: committed ? 1 : 2, source: true, outputs: true },
        ]);
      },
      200_000,
    );

    async function finishStaged(assetId: string) {
      const response = await finalizeMediaPost(
        staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
          assetId,
        }),
      );

      return z
        .strictObject({
          asset: z.strictObject({
            id: z.guid(),
            status: z.string(),
            reason: z.string(),
            since: z.iso.datetime({ offset: true }),
            next: z.string(),
          }),
        })
        .parse(await response.json());
    }

    it("replaces a missing size but refuses changed bytes and stops after three failures", async () => {
      const { assetId } = await stagePicture(await createDirtyJpeg(1907, 1717));
      await runPictureProcess(assetId, "before commit");
      const { asset } = await storedAsset(assetId);
      await trackAssetKeys(asset);
      const removed = readRequiredRow(asset.variants.w320).key;
      const changed = readRequiredRow(asset.variants.w960).key;
      const bucket = storageAdmin.storage.from(MEDIA_BUCKET);

      expect((await bucket.remove([removed])).error).toBeNull();
      const original = await bucket.download(changed);

      const bytes = Buffer.from(
        await z.instanceof(Blob).parse(original.data).arrayBuffer(),
      );

      bytes[100] = (bytes[100] ?? 0) ^ 1;

      const overwritten = await bucket.update(changed, bytes, {
        contentType: "image/jpeg",
      });

      expect(overwritten.error).toBeNull();

      await connectedDb().query(
        "update private.cms_media_intakes set attempt_started_at=now()-interval '3 minutes', attempt_until=now()-interval '1 second' where asset_id=$1",
        [assetId],
      );

      for (const status of ["retry", "retry", "support", "support"]) {
        await expect(finishStaged(assetId)).resolves.toMatchObject({
          asset: {
            id: assetId,
            status,
            reason: "service",
            next: status === "retry" ? "finish" : "support",
          },
        });
      }

      expect((await bucket.exists(removed)).data).toBe(true);

      const denied = await connectedDb().query(
        "select status,attempt_no::integer, service_failures, verified_at from private.cms_media_intakes i join public.media_assets a on a.id=i.asset_id where a.id=$1",
        [assetId],
      );

      expect(denied.rows).toEqual([
        {
          status: "uploading",
          attempt_no: 4,
          service_failures: 3,
          verified_at: null,
        },
      ]);
    }, 120_000);

    it("distinguishes cut-off pictures from moving pictures", async () => {
      const jpeg = await createDirtyJpeg(600, 400);
      const incomplete = await stagePicture(jpeg.subarray(0, -50));

      await expect(finishStaged(incomplete.assetId)).resolves.toMatchObject({
        asset: { status: "failed", reason: "invalid", next: "choose" },
      });

      const raw = Buffer.alloc(32 * 64 * 3);
      raw.fill(255, 32 * 32 * 3);

      const animated = await sharp(raw, {
        raw: { width: 32, height: 64, pageHeight: 32, channels: 3 },
      })
        .webp({ loop: 0, delay: [100, 100] })
        .toBuffer();

      const moving = await stagePicture(animated, "image/webp");

      await expect(finishStaged(moving.assetId)).resolves.toMatchObject({
        asset: { status: "failed", reason: "animated", next: "choose" },
      });
    });

    it("measures the largest noisy picture in one fresh process", async () => {
      const noise = Buffer.alloc(5000 * 5000 * 3);
      let seed = 1389;

      for (let n = 0; n < noise.length; n++) {
        seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
        noise[n] = seed >>> 24;
      }

      const jpeg = await sharp(noise, {
        raw: { width: 5000, height: 5000, channels: 3 },
      })
        .jpeg({ quality: 68 })
        .toBuffer();

      const parts = [jpeg.subarray(0, 2)];
      let remaining = MEDIA_MAX_BYTES - jpeg.length;

      while (remaining > 0) {
        const length =
          remaining > 65_537 ? Math.min(65_537, remaining - 4) : remaining;

        const segment = Buffer.alloc(length);
        segment.writeUInt16BE(0xff_fe);
        segment.writeUInt16BE(length - 2, 2);
        parts.push(segment);
        remaining -= length;
      }

      const bytes = Buffer.concat([...parts, jpeg.subarray(2)]);
      expect(bytes.byteLength).toBe(MEDIA_MAX_BYTES);
      const { assetId } = await stagePicture(bytes);
      const metrics = await runPictureProcess(assetId, "finish");
      expect(metrics).toMatchObject({ writes: 4 });
      process.stdout.write(`Picture preparation ${JSON.stringify(metrics)}\n`);
      const { asset } = await storedAsset(assetId);
      await trackAssetKeys(asset);
      expect(asset).toMatchObject({
        width: 5000,
        height: 5000,
        status: "ready",
      });
    }, 150_000);

    it("reconciles lost replies and concurrent tabs without overwriting the first PUT or trusting another editor", async () => {
      const image = await createDirtyJpeg(108, 144);

      const intent = {
        ...sourceIntent(image),
        byteSize: image.byteLength,
        mimeType: "image/jpeg",
      };

      const start = () =>
        startMediaPost(
          staffRequest(
            "/api/cms/media/start",
            staffA,
            tenantA,
            mStaffA,
            intent,
          ),
        );

      const status = (
        user = staffA,
        tenant = tenantA,
        assignment = mStaffA,
      ) => {
        const { headers } = staffRequest("/", user, tenant, assignment, {});

        return uploadStatusGet(
          new NextRequest(
            `http://127.0.0.1:3001/api/cms/media/status?operationId=${intent.operationId}`,
            { headers },
          ),
        );
      };

      const [first, second] = await Promise.all([start(), start()]);
      const issued = uploadStart.parse(await first.json());

      createdStorageKeys.add(issued.stagingPath);
      expect(second.status).toBe(201);
      const replay = uploadStart.parse(await second.json());
      expect(issued.assetId).toBe(replay.assetId);

      const check = async () => {
        const response = await status();
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toContain("no-store");

        return z
          .object({
            uploads: z.array(
              z.looseObject({ status: z.string(), assetId: z.string() }),
            ),
          })
          .parse(await response.json()).uploads;
      };

      await expect(check()).resolves.toMatchObject([
        { assetId: issued.assetId, status: "waiting" },
      ]);
      await expect(
        (await status(multiUser, tenantA, mMultiA)).json(),
      ).resolves.toEqual({ uploads: [] });
      await expect(
        (await status(staffB, tenantB, mStaffB)).json(),
      ).resolves.toEqual({ uploads: [] });

      const put = (address: string) =>
        fetch(address, {
          method: "PUT",
          headers: { "content-type": "image/jpeg" },
          body: new Uint8Array(image),
        });

      await expect(put(replay.signedUrl)).resolves.toMatchObject({ ok: true });
      await expect(put(issued.signedUrl)).resolves.toMatchObject({ ok: false });
      await expect(check()).resolves.toMatchObject([
        { assetId: issued.assetId, status: "uploaded" },
      ]);
      await expect(start()).resolves.toMatchObject({ status: 409 });
      await expect(check()).resolves.toMatchObject([
        { assetId: issued.assetId, status: "uploaded" },
      ]);

      const finish = () =>
        finalizeMediaPost(
          staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
            assetId: issued.assetId,
          }),
        );

      await connectedDb().query(
        "update authz.memberships set is_active=false where id=$1",
        [mStaffA],
      );

      try {
        await expect(start()).resolves.toMatchObject({ ok: false });
        await expect(status()).resolves.toMatchObject({ ok: false });
        await expect(finish()).resolves.toMatchObject({ ok: false });
      } finally {
        await connectedDb().query(
          "update authz.memberships set is_active=true where id=$1",
          [mStaffA],
        );
      }

      await expect(finish()).resolves.toMatchObject({ status: 200 });
      await expect(check()).resolves.toMatchObject([
        { assetId: issued.assetId, status: "ready" },
      ]);

      const repeated = await readyResponse.parseAsync(
        await (await finish()).json(),
      );

      await trackAssetKeys(repeated.asset);
      expect(repeated.asset.id).toBe(issued.assetId);

      const receipts = await connectedDb().query(
        "select asset_id from private.cms_media_intakes where operation_id=$1",
        [intent.operationId],
      );

      expect(receipts.rows).toEqual([{ asset_id: issued.assetId }]);
    });

    it("serializes stopping with finishing and sweeps late bytes only after the last grant", async () => {
      const image = await createDirtyJpeg(121, 87);

      const issue = async () => {
        const intent = {
          ...sourceIntent(image),
          byteSize: image.byteLength,
          mimeType: "image/jpeg",
        };

        const start = async () => {
          const reply = await startMediaPost(
            staffRequest(
              "/api/cms/media/start",
              staffA,
              tenantA,
              mStaffA,
              intent,
            ),
          );

          expect(reply.status).toBe(201);

          return uploadStart.parse(await reply.json());
        };

        const grant = await start();
        const { assetId, stagingPath, signedUrl } = grant;
        createdStorageKeys.add(stagingPath);

        const stop = () =>
          abandonPost(
            staffRequest("/api/cms/media/abandon", staffA, tenantA, mStaffA, {
              operationId: intent.operationId,
            }),
          );

        const finish = () =>
          finalizeMediaPost(
            staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
              assetId,
            }),
          );

        const send = () =>
          fetch(signedUrl, {
            method: "PUT",
            headers: { "content-type": "image/jpeg" },
            body: new Uint8Array(image),
          });

        return { assetId, stagingPath, start, stop, finish, send };
      };

      const race = await issue();
      await expect(race.send()).resolves.toMatchObject({ ok: true });

      const [finished, stopped] = await Promise.all([
        race.finish(),
        race.stop(),
      ]);

      expect(stopped.ok).toBe(true);
      const outcome = finished.ok ? "ready" : "deleted";
      await expect(stopped.json()).resolves.toEqual({ status: outcome });
      await expect((await race.stop()).json()).resolves.toEqual({
        status: outcome,
      });
      expect((await race.finish()).ok).toBe(finished.ok);

      if (finished.ok) {
        await trackAssetKeys(
          (await readyResponse.parseAsync(await finished.json())).asset,
        );
      }

      const late = await issue();

      await connectedDb().query(
        "update public.media_assets set upload_token_expires_at=now()-interval '1 minute' where id=$1",
        [late.assetId],
      );

      const reissued = await late.start();
      expect(reissued.assetId).toBe(late.assetId);

      const fence = await connectedDb().query(
        "select upload_token_expires_at>now()+interval '2 hours' as protected from public.media_assets where id=$1",
        [late.assetId],
      );

      expect(fence.rows).toEqual([{ protected: true }]);
      await expect((await late.stop()).json()).resolves.toEqual({
        status: "deleted",
      });
      await expect(late.send()).resolves.toMatchObject({ ok: true });
      expect((await late.finish()).ok).toBe(false);

      const sweep = () =>
        runDisposableMediaPurgeAndSweep({ tenantId: tenantA });

      const exists = () =>
        storageAdmin.storage.from(MEDIA_BUCKET).exists(late.stagingPath);

      await sweep();
      expect((await exists()).data).toBe(true);

      await connectedDb().query(
        "update public.media_assets set upload_token_expires_at=now()-interval '1 minute' where id=any($1::uuid[])",
        [[late.assetId, race.assetId]],
      );

      expect((await sweep()).failedStorageCalls).toBe(0);
      expect((await exists()).data).toBe(false);
      expect((await sweep()).stagingSwept).toBe(0);
      await expect((await late.stop()).json()).resolves.toEqual({
        status: "deleted",
      });
    });

    it.each(["type", "size", "source"])(
      "refuses a valid JPEG when the declared %s differs",
      async (reason) => {
        const image = await createDirtyJpeg(64, 64);

        const intent = {
          ...sourceIntent(reason === "source" ? Buffer.from("changed") : image),
          byteSize: image.byteLength + Number(reason === "size"),
          mimeType: reason === "type" ? "image/png" : "image/jpeg",
        };

        const started = uploadStart.parse(
          await (
            await startMediaPost(
              staffRequest(
                "/api/cms/media/start",
                staffA,
                tenantA,
                mStaffA,
                intent,
              ),
            )
          ).json(),
        );

        createdStorageKeys.add(started.stagingPath);

        const stored = await fetch(started.signedUrl, {
          method: "PUT",
          headers: { "content-type": "image/jpeg" },
          body: new Uint8Array(image),
        });

        expect(stored.ok).toBe(true);

        const response = await finalizeMediaPost(
          staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
            assetId: started.assetId,
          }),
        );

        expect(response.status).toBe(422);

        const evidence = await connectedDb().query(
          "select a.status, i.failure_code, a.master_key from public.media_assets a join private.cms_media_intakes i on a.id=i.asset_id where a.id=$1",
          [started.assetId],
        );

        expect(evidence.rows).toEqual([
          { status: "failed", failure_code: reason, master_key: null },
        ]);
      },
    );

    it("proves signed upload, per-format EXIF/GPS/ICC/XMP stripping on master and all variants, token scope, and tenant isolation (1024, 1026)", async () => {
      const dirtyJpeg = await createDirtyJpeg(2000, 1700);
      const jpegInMeta = await sharp(dirtyJpeg).metadata();
      expect(jpegInMeta.orientation).toBe(6);
      expect(jpegInMeta.exif).toBeDefined();
      expect(jpegInMeta.icc).toBeDefined();
      expect(jpegInMeta.xmp).toBeDefined();

      const startRes = await startMediaPost(
        staffRequest("/api/cms/media/start", staffA, tenantA, mStaffA, {
          ...sourceIntent(dirtyJpeg),
          byteSize: dirtyJpeg.byteLength,
          mimeType: "image/jpeg",
        }),
      );

      expect(startRes.status).toBe(201);

      const started = uploadStart.parse(await startRes.json());

      expect(started.stagingPath).toBe(
        buildMediaStagingKey(tenantA, started.assetId),
      );
      createdStorageKeys.add(started.stagingPath);

      const userClient = createClient<Database>(mediaUrl, uploadKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const wrongKeyRes = await userClient.storage
        .from(MEDIA_BUCKET)
        .uploadToSignedUrl(
          buildMediaStagingKey(tenantA, randomUUID()),
          started.token,
          dirtyJpeg,
          { contentType: "image/jpeg" },
        );

      expect(wrongKeyRes.error).not.toBeNull();

      const uploadRes = await userClient.storage
        .from(MEDIA_BUCKET)
        .uploadToSignedUrl(started.stagingPath, started.token, dirtyJpeg, {
          contentType: "image/jpeg",
        });

      expect(uploadRes.error).toBeNull();

      const reuseRes = await userClient.storage
        .from(MEDIA_BUCKET)
        .uploadToSignedUrl(started.stagingPath, started.token, dirtyJpeg, {
          contentType: "image/jpeg",
        });

      expect(reuseRes.error).not.toBeNull();

      const crossFinalize = await finalizeMediaPost(
        staffRequest("/api/cms/media/finalize", staffB, tenantB, mStaffB, {
          assetId: started.assetId,
        }),
      );

      expect(crossFinalize.status).toBe(404);

      const finalizeRes = await finalizeMediaPost(
        staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
          assetId: started.assetId,
        }),
      );

      expect(finalizeRes.status).toBe(200);

      const { asset } = await readyResponse.parseAsync(
        await finalizeRes.json(),
      );

      await trackAssetKeys(asset);
      expect(asset.status).toBe("ready");
      expect(asset.width).toBe(1700);
      expect(asset.height).toBe(2000);
      expect(Object.keys(asset.variants).sort()).toEqual([
        "w1600",
        "w320",
        "w960",
      ]);

      const stagedAfter = await storageAdmin.storage
        .from(MEDIA_BUCKET)
        .download(started.stagingPath);

      expect(stagedAfter.error).not.toBeNull();

      for (const [outLabel, key] of [
        ["master", asset.masterKey],
        ["w320", readRequiredRow(asset.variants.w320).key],
        ["w960", readRequiredRow(asset.variants.w960).key],
        ["w1600", readRequiredRow(asset.variants.w1600).key],
      ] as const) {
        const dl = await storageAdmin.storage.from(MEDIA_BUCKET).download(key);

        expect(dl.error, `jpeg:${outLabel}`).toBeNull();
        const buf = Buffer.from(await downloaded(dl.data).arrayBuffer());
        const meta = await sharp(buf).metadata();
        expect(meta.exif, `jpeg:${outLabel}`).toBeUndefined();
        expect(meta.icc, `jpeg:${outLabel}`).toBeUndefined();
        expect(meta.xmp, `jpeg:${outLabel}`).toBeUndefined();
        expect(meta.iptc, `jpeg:${outLabel}`).toBeUndefined();
        expect(meta.orientation, `jpeg:${outLabel}`).toBeUndefined();
      }

      const crossDelete = await deleteMediaPost(
        staffRequest("/api/cms/media/delete", staffB, tenantB, mStaffB, {
          assetId: asset.id,
        }),
      );

      expect(crossDelete.status).toBe(404);

      for (const [ext, buf, mimeType, expectInputXmp] of [
        ["png", await createDirtyPng(2000, 1700), "image/png", false],
        ["webp", await createDirtyWebp(2000, 1700), "image/webp", true],
      ] as const) {
        const inMeta = await sharp(buf).metadata();
        expect(inMeta.orientation, ext).toBe(6);
        expect(inMeta.exif, ext).toBeDefined();
        expect(inMeta.icc, ext).toBeDefined();

        expect(!expectInputXmp || inMeta.xmp !== undefined, ext).toBe(true);

        const s = await startMediaPost(
          staffRequest("/api/cms/media/start", staffA, tenantA, mStaffA, {
            ...sourceIntent(buf),
            byteSize: buf.byteLength,
            mimeType,
          }),
        );

        expect(s.status, ext).toBe(201);

        const sJson = uploadStart.parse(await s.json());

        createdStorageKeys.add(sJson.stagingPath);

        const u = await userClient.storage
          .from(MEDIA_BUCKET)
          .uploadToSignedUrl(sJson.stagingPath, sJson.token, buf, {
            contentType: mimeType,
          });

        expect(u.error, ext).toBeNull();

        const f = await finalizeMediaPost(
          staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
            assetId: sJson.assetId,
          }),
        );

        expect(f.status, ext).toBe(200);

        const fJson = await readyResponse.parseAsync(await f.json());

        await trackAssetKeys(fJson.asset);
        expect(fJson.asset.width, ext).toBe(1700);
        expect(fJson.asset.height, ext).toBe(2000);
        expect(Object.keys(fJson.asset.variants).sort(), ext).toEqual([
          "w1600",
          "w320",
          "w960",
        ]);

        for (const [outLabel, key] of [
          ["master", fJson.asset.masterKey],
          ["w320", readRequiredRow(fJson.asset.variants.w320).key],
          ["w960", readRequiredRow(fJson.asset.variants.w960).key],
          ["w1600", readRequiredRow(fJson.asset.variants.w1600).key],
        ] as const) {
          const dl = await storageAdmin.storage
            .from(MEDIA_BUCKET)
            .download(key);

          expect(dl.error, `${ext}:${outLabel}`).toBeNull();

          const meta = await sharp(
            Buffer.from(await downloaded(dl.data).arrayBuffer()),
          ).metadata();

          expect(meta.icc, `${ext}:${outLabel}`).toBeUndefined();
          expect(meta.exif, `${ext}:${outLabel}`).toBeUndefined();
          expect(meta.xmp, `${ext}:${outLabel}`).toBeUndefined();
          expect(meta.iptc, `${ext}:${outLabel}`).toBeUndefined();
          expect(meta.orientation, `${ext}:${outLabel}`).toBeUndefined();
        }
      }
    });

    it("refuses every direct signed-in Storage operation on cms-media and every direct Data API write on public.media_assets (1028, W6-R2)", async () => {
      const sampleJpeg = await createDirtyJpeg(400, 300);

      const startRes = await startMediaPost(
        staffRequest("/api/cms/media/start", staffA, tenantA, mStaffA, {
          ...sourceIntent(sampleJpeg),
          byteSize: sampleJpeg.byteLength,
          mimeType: "image/jpeg",
        }),
      );

      const started = uploadStart.parse(await startRes.json());

      const anonStorageClient = createClient<Database>(mediaUrl, uploadKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      await anonStorageClient.storage
        .from(MEDIA_BUCKET)
        .uploadToSignedUrl(started.stagingPath, started.token, sampleJpeg, {
          contentType: "image/jpeg",
        });

      const finRes = await finalizeMediaPost(
        staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
          assetId: started.assetId,
        }),
      );

      const { asset } = await readyResponse.parseAsync(await finRes.json());

      await trackAssetKeys(asset);

      const signedInClient = createClient<Database>(mediaUrl, uploadKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          headers: {
            Authorization: `Bearer ${staffA.accessToken}`,
            "x-asym-tenant": tenantA,
            "x-asym-assignment": mStaffA,
          },
        },
      });

      const directUpload = await signedInClient.storage
        .from(MEDIA_BUCKET)
        .upload(`${tenantA}/direct-forged.jpg`, sampleJpeg, {
          contentType: "image/jpeg",
        });

      expect(directUpload.error).not.toBeNull();

      const directOverwrite = await signedInClient.storage
        .from(MEDIA_BUCKET)
        .upload(asset.masterKey, sampleJpeg, {
          contentType: "image/jpeg",
          upsert: true,
        });

      expect(directOverwrite.error).not.toBeNull();

      const directDownload = await signedInClient.storage
        .from(MEDIA_BUCKET)
        .download(asset.masterKey);

      expect(directDownload.error).not.toBeNull();

      const directList = await signedInClient.storage
        .from(MEDIA_BUCKET)
        .list(tenantA);

      expect(directList.data ?? []).toEqual([]);

      const directUpdate = await signedInClient.storage
        .from(MEDIA_BUCKET)
        .update(asset.masterKey, sampleJpeg, { contentType: "image/jpeg" });

      expect(directUpdate.error).not.toBeNull();

      const directRemove = await signedInClient.storage
        .from(MEDIA_BUCKET)
        .remove([asset.masterKey]);

      expect(directRemove.data ?? []).toEqual([]);

      const stillPresent = await storageAdmin.storage
        .from(MEDIA_BUCKET)
        .download(asset.masterKey);

      expect(stillPresent.error).toBeNull();

      const directSignedUrl = await signedInClient.storage
        .from(MEDIA_BUCKET)
        .createSignedUrl(asset.masterKey, 60);

      expect(directSignedUrl.error).not.toBeNull();

      const directSignedUpload = await signedInClient.storage
        .from(MEDIA_BUCKET)
        .createSignedUploadUrl(`${tenantA}/forged-upload.jpg`);

      expect(directSignedUpload.error).not.toBeNull();

      const directInsert = await signedInClient.from("media_assets").insert({
        tenant_id: tenantA,
        status: "uploading",
        declared_byte_size: 100,
        declared_mime_type: "image/jpeg",
      });

      expect(directInsert.error).not.toBeNull();

      const directRowUpdate = await signedInClient
        .from("media_assets")
        .update({ master_key: "forged", status: "ready" })
        .eq("id", asset.id);

      expect(directRowUpdate.error).not.toBeNull();

      const directRowDelete = await signedInClient
        .from("media_assets")
        .delete()
        .eq("id", asset.id);

      expect(directRowDelete.error).not.toBeNull();
    });

    it("serves /api/media/[assetId] with no headers and no Web Studio cookie across multi-tenant, multi-subrole and inactive+live staff (1027, W6-R4, W6-R5)", async () => {
      const uploadAndFinalize = async (
        user: CreatedUser,
        tenantId: string,
        assignmentId: string,
        width: number,
        height: number,
      ) => {
        const jpeg = await createDirtyJpeg(width, height);

        const s = await startMediaPost(
          staffRequest("/api/cms/media/start", user, tenantId, assignmentId, {
            ...sourceIntent(jpeg),
            byteSize: jpeg.byteLength,
            mimeType: "image/jpeg",
          }),
        );

        const sJson = uploadStart.parse(await s.json());

        const c = createClient<Database>(mediaUrl, uploadKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });

        await c.storage
          .from(MEDIA_BUCKET)
          .uploadToSignedUrl(sJson.stagingPath, sJson.token, jpeg, {
            contentType: "image/jpeg",
          });

        const f = await finalizeMediaPost(
          staffRequest(
            "/api/cms/media/finalize",
            user,
            tenantId,
            assignmentId,
            {
              assetId: sJson.assetId,
            },
          ),
        );

        const fJson = await readyResponse.parseAsync(await f.json());

        await trackAssetKeys(fJson.asset);

        return fJson.asset;
      };

      const assetA = await uploadAndFinalize(
        staffA,
        tenantA,
        mStaffA,
        1400,
        1200,
      );

      const assetB = await uploadAndFinalize(
        staffB,
        tenantB,
        mStaffB,
        1400,
        1200,
      );

      const multiCookieA = await mediaGet(
        new NextRequest(`http://127.0.0.1:3000/api/media/${assetA.id}`, {
          headers: { cookie: multiUser.cookieHeader },
        }),
        { params: Promise.resolve({ assetId: assetA.id }) },
      );

      expect(multiCookieA.status).toBe(200);
      expect(multiCookieA.headers.get("cache-control")).toBe(
        "private, no-cache",
      );
      expect(multiCookieA.headers.get("cache-control")).not.toMatch(
        /public|immutable/i,
      );
      expect(multiCookieA.headers.get("x-content-type-options")).toBe(
        "nosniff",
      );
      const etagA = multiCookieA.headers.get("etag");
      expect(etagA).toBeTruthy();
      const servedBytesA = Buffer.from(await multiCookieA.arrayBuffer());

      const variantBytesA = Buffer.from(
        await downloaded(
          (
            await storageAdmin.storage
              .from(MEDIA_BUCKET)
              .download(readRequiredRow(assetA.variants.w960).key)
          ).data,
        ).arrayBuffer(),
      );

      const masterBytesA = Buffer.from(
        await downloaded(
          (
            await storageAdmin.storage
              .from(MEDIA_BUCKET)
              .download(assetA.masterKey)
          ).data,
        ).arrayBuffer(),
      );

      expect(servedBytesA.equals(variantBytesA)).toBe(true);
      expect(servedBytesA.equals(masterBytesA)).toBe(false);

      const notModifiedA = await mediaGet(
        new NextRequest(`http://127.0.0.1:3000/api/media/${assetA.id}`, {
          headers: {
            cookie: multiUser.cookieHeader,
            "if-none-match": readText(etagA),
          },
        }),
        { params: Promise.resolve({ assetId: assetA.id }) },
      );

      expect(notModifiedA.status).toBe(304);
      await expect(notModifiedA.arrayBuffer()).resolves.toHaveProperty(
        "byteLength",
        0,
      );

      const multiBearerB = await mediaGet(
        new NextRequest(`http://127.0.0.1:3000/api/media/${assetB.id}`, {
          headers: { authorization: `Bearer ${multiUser.accessToken}` },
        }),
        { params: Promise.resolve({ assetId: assetB.id }) },
      );

      expect(multiBearerB.status).toBe(200);

      const twoSubrolesRes = await mediaGet(
        new NextRequest(`http://127.0.0.1:3000/api/media/${assetA.id}`, {
          headers: { cookie: twoSubrolesUser.cookieHeader },
        }),
        { params: Promise.resolve({ assetId: assetA.id }) },
      );

      expect(twoSubrolesRes.status).toBe(200);

      const inactiveLiveRes = await mediaGet(
        new NextRequest(`http://127.0.0.1:3000/api/media/${assetA.id}`, {
          headers: { cookie: inactiveLiveUser.cookieHeader },
        }),
        { params: Promise.resolve({ assetId: assetA.id }) },
      );

      expect(inactiveLiveRes.status).toBe(200);

      const foreignStaffRes = await mediaGet(
        new NextRequest(`http://127.0.0.1:3000/api/media/${assetA.id}`, {
          headers: { cookie: staffB.cookieHeader },
        }),
        { params: Promise.resolve({ assetId: assetA.id }) },
      );

      expect(foreignStaffRes.status).toBe(404);
      await expect(foreignStaffRes.arrayBuffer()).resolves.toHaveProperty(
        "byteLength",
        0,
      );

      const unknownId = randomUUID();

      const unknownRes = await mediaGet(
        new NextRequest(`http://127.0.0.1:3000/api/media/${unknownId}`, {
          headers: { cookie: staffA.cookieHeader },
        }),
        { params: Promise.resolve({ assetId: unknownId }) },
      );

      expect(unknownRes.status).toBe(404);
      await expect(unknownRes.arrayBuffer()).resolves.toHaveProperty(
        "byteLength",
        0,
      );

      const donorRes = await mediaGet(
        new NextRequest(`http://127.0.0.1:3000/api/media/${assetA.id}`, {
          headers: { cookie: donorA.cookieHeader },
        }),
        { params: Promise.resolve({ assetId: assetA.id }) },
      );

      expect(donorRes.status).toBe(404);
      await expect(donorRes.arrayBuffer()).resolves.toHaveProperty(
        "byteLength",
        0,
      );

      const anonRes = await mediaGet(
        new NextRequest(`http://127.0.0.1:3000/api/media/${assetA.id}`),
        { params: Promise.resolve({ assetId: assetA.id }) },
      );

      expect(anonRes.status).toBe(401);
      await expect(anonRes.arrayBuffer()).resolves.toHaveProperty(
        "byteLength",
        0,
      );

      const originalRefused = await mediaGet(
        new NextRequest(
          `http://127.0.0.1:3000/api/media/${assetA.id}?variant=original`,
          { headers: { cookie: staffA.cookieHeader } },
        ),
        { params: Promise.resolve({ assetId: assetA.id }) },
      );

      expect(originalRefused.status).toBe(404);

      const [
        { proxy: missionaryProxy },
        { GET: missionaryMediaMount },
        { proxy: donorProxy },
        { GET: donorMediaMount },
      ] = await Promise.all([
        import("../../../../apps/missionary/proxy"),
        import("../../../../apps/missionary/app/api/media/[assetId]/route"),
        import("../../../../apps/donor/proxy"),
        import("../../../../apps/donor/app/api/media/[assetId]/route"),
      ]);

      const missionaryIncoming = new NextRequest(
        `http://127.0.0.1:3002/api/media/${assetA.id}`,
        { headers: { cookie: missionaryA.cookieHeader } },
      );

      const missionaryProxyRes = await missionaryProxy(missionaryIncoming);

      const missionaryMountRes = await requestScope.run(
        missionaryIncoming,
        () =>
          missionaryMediaMount(
            applyProxyForwardedHeaders(missionaryIncoming, missionaryProxyRes),
            { params: Promise.resolve({ assetId: assetA.id }) },
          ),
      );

      expect(missionaryMountRes.status).toBe(404);
      await expect(missionaryMountRes.arrayBuffer()).resolves.toHaveProperty(
        "byteLength",
        0,
      );

      const staffOnMissionaryIncoming = new NextRequest(
        `http://127.0.0.1:3002/api/media/${assetA.id}`,
        { headers: { cookie: staffA.cookieHeader } },
      );

      const staffOnMissionaryProxyRes = await missionaryProxy(
        staffOnMissionaryIncoming,
      );

      const staffOnMissionaryRes = await missionaryMediaMount(
        applyProxyForwardedHeaders(
          staffOnMissionaryIncoming,
          staffOnMissionaryProxyRes,
        ),
        { params: Promise.resolve({ assetId: assetA.id }) },
      );

      expect(staffOnMissionaryRes.status).toBe(200);
      expect(
        Buffer.from(await staffOnMissionaryRes.arrayBuffer()).equals(
          variantBytesA,
        ),
      ).toBe(true);

      const donorIncoming = new NextRequest(
        `http://127.0.0.1:3000/api/media/${assetA.id}`,
        { headers: { cookie: donorA.cookieHeader } },
      );

      const donorProxyRes = await donorProxy(donorIncoming);

      const donorMountRes = await requestScope.run(donorIncoming, () =>
        donorMediaMount(
          applyProxyForwardedHeaders(donorIncoming, donorProxyRes),
          { params: Promise.resolve({ assetId: assetA.id }) },
        ),
      );

      expect(donorMountRes.status).toBe(404);
      await expect(donorMountRes.arrayBuffer()).resolves.toHaveProperty(
        "byteLength",
        0,
      );

      const staffOnDonorIncoming = new NextRequest(
        `http://127.0.0.1:3000/api/media/${assetA.id}`,
        { headers: { cookie: staffA.cookieHeader } },
      );

      const staffOnDonorProxyRes = await donorProxy(staffOnDonorIncoming);

      const staffOnDonorRes = await donorMediaMount(
        applyProxyForwardedHeaders(staffOnDonorIncoming, staffOnDonorProxyRes),
        { params: Promise.resolve({ assetId: assetA.id }) },
      );

      expect(staffOnDonorRes.status).toBe(200);
      expect(
        Buffer.from(await staffOnDonorRes.arrayBuffer()).equals(variantBytesA),
      ).toBe(true);

      const originalCapFn = String(
        readColumn(
          (
            await connectedDb().query(
              `select pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) as def`,
            )
          ).rows[0],
          "def",
        ),
      );

      try {
        await connectedDb().query(
          `create or replace function authz.assignment_capabilities(p_assignment_id uuid)
           returns text[] language sql stable security invoker set search_path = '' as $$
             select case
               when p_assignment_id = '${mStaffNoCapA}'::uuid then array['admin.dashboard.access']::text[]
               else array['web_studio.edit']::text[]
             end;
           $$`,
        );

        const staffNoCapRes = await mediaGet(
          new NextRequest(`http://127.0.0.1:3000/api/media/${assetA.id}`, {
            headers: { cookie: staffNoCapA.cookieHeader },
          }),
          { params: Promise.resolve({ assetId: assetA.id }) },
        );

        expect(staffNoCapRes.status).toBe(404);
        await expect(staffNoCapRes.arrayBuffer()).resolves.toHaveProperty(
          "byteLength",
          0,
        );
      } finally {
        await connectedDb().query(originalCapFn);
      }
    });

    it("refuses over-limit bytes, MIME and pixels at all three layers and keeps 25 MP w1600 under 4.5 MB (1030, W6-R5)", async () => {
      const signedInClient = createClient<Database>(mediaUrl, uploadKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          headers: {
            Authorization: `Bearer ${staffA.accessToken}`,
            "x-asym-tenant": tenantA,
            "x-asym-assignment": mStaffA,
          },
        },
      });

      const overCmd = await signedInClient.rpc("start_media_upload", {
        p_tenant_id: tenantA,
        p_byte_size: MEDIA_MAX_BYTES + 1,
        p_mime_type: "image/jpeg",
      });

      expect(overCmd.error?.code).toBe("22023");

      const gifCmd = await signedInClient.rpc("start_media_upload", {
        p_tenant_id: tenantA,
        p_byte_size: 1024,
        p_mime_type: "image/gif",
      });

      expect(gifCmd.error?.code).toBe("22023");

      const anonStorage = createClient<Database>(mediaUrl, uploadKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const startForLimit = async (
        mimeType: "image/jpeg" | "image/png",
        bytes = Buffer.alloc(1024),
      ) => {
        const res = await startMediaPost(
          staffRequest("/api/cms/media/start", staffA, tenantA, mStaffA, {
            ...sourceIntent(bytes),
            byteSize: bytes.byteLength,
            mimeType,
          }),
        );

        expect(res.status).toBe(201);

        const json = uploadStart.parse(await res.json());

        createdStorageKeys.add(json.stagingPath);

        return json;
      };

      const overBucketStarted = await startForLimit("image/png");

      const bucketOversize = await anonStorage.storage
        .from(MEDIA_BUCKET)
        .uploadToSignedUrl(
          overBucketStarted.stagingPath,
          overBucketStarted.token,
          Buffer.alloc(MEDIA_MAX_BYTES + 1, 0xaa),
          { contentType: "image/png" },
        );

      expect(bucketOversize.error).not.toBeNull();
      expect(String(storageStatus(bucketOversize.error) ?? "")).toBe("413");

      const gifBucketStarted = await startForLimit("image/png");

      const bucketGif = await anonStorage.storage
        .from(MEDIA_BUCKET)
        .uploadToSignedUrl(
          gifBucketStarted.stagingPath,
          gifBucketStarted.token,
          Buffer.from(
            "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
            "base64",
          ),
          { contentType: "image/gif" },
        );

      expect(bucketGif.error).not.toBeNull();
      expect(String(storageStatus(bucketGif.error) ?? "")).toBe("415");

      const disguisedGif = Buffer.from(
        "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
        "base64",
      );

      const disguisedStarted = await startForLimit("image/png", disguisedGif);

      const disguisedUpload = await anonStorage.storage
        .from(MEDIA_BUCKET)
        .uploadToSignedUrl(
          disguisedStarted.stagingPath,
          disguisedStarted.token,
          disguisedGif,
          { contentType: "image/png" },
        );

      expect(disguisedUpload.error).toBeNull();

      const disguisedFinalize = await finalizeMediaPost(
        staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
          assetId: disguisedStarted.assetId,
        }),
      );

      expect(disguisedFinalize.status).toBe(415);
      await expect(disguisedFinalize.json()).resolves.toMatchObject({
        asset: { status: "failed", reason: "unsupported", next: "choose" },
      });

      const failedRow = await connectedDb().query(
        `select a.status, i.failure_code from public.media_assets a join private.cms_media_intakes i on a.id=i.asset_id where a.id=$1`,
        [disguisedStarted.assetId],
      );

      expect(failedRow.rows).toEqual([
        { status: "failed", failure_code: "invalid" },
      ]);

      const bombPng = await sharp({
        create: {
          width: 6000,
          height: 5000,
          channels: 3,
          background: { r: 20, g: 30, b: 40 },
        },
      })
        .png({ compressionLevel: 9 })
        .toBuffer();

      const bombStart = await startMediaPost(
        staffRequest("/api/cms/media/start", staffA, tenantA, mStaffA, {
          ...sourceIntent(bombPng),
          byteSize: bombPng.byteLength,
          mimeType: "image/png",
        }),
      );

      const bombStarted = uploadStart.parse(await bombStart.json());

      createdStorageKeys.add(bombStarted.stagingPath);

      const bombUpload = await anonStorage.storage
        .from(MEDIA_BUCKET)
        .uploadToSignedUrl(
          bombStarted.stagingPath,
          bombStarted.token,
          bombPng,
          { contentType: "image/png" },
        );

      expect(bombUpload.error).toBeNull();

      const bombFinalize = await finalizeMediaPost(
        staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
          assetId: bombStarted.assetId,
        }),
      );

      expect(bombFinalize.status).toBe(422);
      await expect(bombFinalize.json()).resolves.toMatchObject({
        asset: { status: "failed", reason: "pixels", next: "choose" },
      });

      const ceilingJpeg = await createTextured25MpJpeg();
      expect(ceilingJpeg.byteLength).toBeGreaterThan(1_000_000);
      expect(ceilingJpeg.byteLength).toBeLessThanOrEqual(MEDIA_MAX_BYTES);

      const ceilStart = await startMediaPost(
        staffRequest("/api/cms/media/start", staffA, tenantA, mStaffA, {
          ...sourceIntent(ceilingJpeg),
          byteSize: ceilingJpeg.byteLength,
          mimeType: "image/jpeg",
        }),
      );

      const ceilStarted = uploadStart.parse(await ceilStart.json());

      createdStorageKeys.add(ceilStarted.stagingPath);
      await anonStorage.storage
        .from(MEDIA_BUCKET)
        .uploadToSignedUrl(
          ceilStarted.stagingPath,
          ceilStarted.token,
          ceilingJpeg,
          { contentType: "image/jpeg" },
        );

      const ceilFin = await finalizeMediaPost(
        staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
          assetId: ceilStarted.assetId,
        }),
      );

      expect(ceilFin.status).toBe(200);

      const { asset: ceilAsset } = await readyResponse.parseAsync(
        await ceilFin.json(),
      );

      await trackAssetKeys(ceilAsset);
      expect(readRequiredRow(ceilAsset.variants.w1600).byteSize).toBeLessThan(
        4_500_000,
      );
      expect(
        readRequiredRow(ceilAsset.variants.w1600).byteSize,
      ).toBeLessThanOrEqual(MEDIA_MAX_VARIANT_BYTES);

      const trailingSuffix = Buffer.from(
        "BENIGN_TRAILING_DATA_AFTER_CONTAINER",
      );

      for (const [label, mimeType, validBytes] of [
        ["jpeg", "image/jpeg", await createDirtyJpeg(320, 240)],
        ["png", "image/png", await createDirtyPng(320, 240)],
        ["webp", "image/webp", await createDirtyWebp(320, 240)],
      ] as const) {
        const trailingBytes = Buffer.concat([validBytes, trailingSuffix]);

        const trStart = await startMediaPost(
          staffRequest("/api/cms/media/start", staffA, tenantA, mStaffA, {
            ...sourceIntent(trailingBytes),
            byteSize: trailingBytes.byteLength,
            mimeType,
          }),
        );

        expect(trStart.status, label).toBe(201);

        const trStarted = uploadStart.parse(await trStart.json());

        createdStorageKeys.add(trStarted.stagingPath);

        const trUpload = await anonStorage.storage
          .from(MEDIA_BUCKET)
          .uploadToSignedUrl(
            trStarted.stagingPath,
            trStarted.token,
            trailingBytes,
            { contentType: mimeType },
          );

        expect(trUpload.error, label).toBeNull();

        const trFin = await finalizeMediaPost(
          staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
            assetId: trStarted.assetId,
          }),
        );

        expect(trFin.status, label).toBe(415);

        const trRow = await connectedDb().query(
          `select status from public.media_assets where id = $1`,
          [trStarted.assetId],
        );

        expect(readColumn(trRow.rows[0], "status"), label).toBe("failed");
      }
    });

    async function finishDuringPreparation(
      stagingPath: string,
      finish: () => Promise<Response>,
    ) {
      const reading = Promise.withResolvers<true>();
      const resume = Promise.withResolvers<true>();
      const transport = globalThis.fetch;

      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const address = new URL(input instanceof Request ? input.url : input);

          if (
            address.pathname.endsWith(`/${stagingPath}`) &&
            (init?.method ?? "GET") === "GET"
          ) {
            reading.resolve(true);
            await resume.promise;
          }

          return await transport(input, init);
        },
      );

      const first = finish();
      const timeout = setTimeout(() => resume.resolve(true), 10_000);

      try {
        await Promise.race([reading.promise, first]);
        const second = await finish();
        resume.resolve(true);

        return { winner: await first, second };
      } finally {
        clearTimeout(timeout);
        resume.resolve(true);
        vi.unstubAllGlobals();
      }
    }

    it("proves idempotent finalize across all objects, brand-new concurrent finalize, surviving shared bytes on delete, and mid-finalize tombstone key retention (1031, W6-R15)", async () => {
      const jpg = await createDirtyJpeg(800, 600, { r: 30, g: 90, b: 170 });

      const anonStorage = createClient<Database>(mediaUrl, uploadKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const start1 = uploadStart.parse(
        await (
          await startMediaPost(
            staffRequest("/api/cms/media/start", staffA, tenantA, mStaffA, {
              ...sourceIntent(jpg),
              byteSize: jpg.byteLength,
              mimeType: "image/jpeg",
            }),
          )
        ).json(),
      );

      createdStorageKeys.add(start1.stagingPath);
      await anonStorage.storage
        .from(MEDIA_BUCKET)
        .uploadToSignedUrl(start1.stagingPath, start1.token, jpg, {
          contentType: "image/jpeg",
        });

      const fin1 = await readyResponse.parseAsync(
        await (
          await finalizeMediaPost(
            staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
              assetId: start1.assetId,
            }),
          )
        ).json(),
      );

      await trackAssetKeys(fin1.asset);

      const allFin1Keys = [
        fin1.asset.masterKey,
        ...Object.values(fin1.asset.variants).map((v) => v.key),
      ].sort();

      const objsBefore = await connectedDb().query(
        `select id, name, created_at from storage.objects
          where bucket_id = $1 and name = any($2::text[])
          order by name`,
        [MEDIA_BUCKET, allFin1Keys],
      );

      expect(objsBefore.rows).toHaveLength(allFin1Keys.length);

      const retryRes = await finalizeMediaPost(
        staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
          assetId: start1.assetId,
        }),
      );

      expect(retryRes.status).toBe(200);

      const objsAfter = await connectedDb().query(
        `select id, name, created_at from storage.objects
          where bucket_id = $1 and name = any($2::text[])
          order by name`,
        [MEDIA_BUCKET, allFin1Keys],
      );

      expect(objsAfter.rows).toEqual(objsBefore.rows);

      const freshConcurrentJpg = await createDirtyJpeg(820, 620, {
        r: 175,
        g: 42,
        b: 118,
      });

      const startRace = uploadStart.parse(
        await (
          await startMediaPost(
            staffRequest("/api/cms/media/start", staffA, tenantA, mStaffA, {
              ...sourceIntent(freshConcurrentJpg),
              byteSize: freshConcurrentJpg.byteLength,
              mimeType: "image/jpeg",
            }),
          )
        ).json(),
      );

      createdStorageKeys.add(startRace.stagingPath);
      await anonStorage.storage
        .from(MEDIA_BUCKET)
        .uploadToSignedUrl(
          startRace.stagingPath,
          startRace.token,
          freshConcurrentJpg,
          { contentType: "image/jpeg" },
        );
      const authA = makeAdmittedAuth(staffA, tenantA, mStaffA);

      const finishRace = () =>
        finalizeMediaPost(
          staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
            assetId: startRace.assetId,
          }),
        );

      const { winner, second } = await finishDuringPreparation(
        startRace.stagingPath,
        finishRace,
      );

      const { asset: race1 } = await readyResponse.parseAsync(
        await winner.json(),
      );

      await trackAssetKeys(race1);
      expect(winner.status).toBe(200);
      expect(second.status).toBe(202);
      await expect(second.json()).resolves.toMatchObject({
        asset: { id: startRace.assetId, status: "preparing" },
      });
      expect(race1.status).toBe("ready");
      expect(race1.masterKey).not.toBe(fin1.asset.masterKey);

      const raceKeys = [
        readText(race1.masterKey),
        ...Object.values(race1.variants)
          .filter((v): v is NonNullable<typeof v> => Boolean(v))
          .map((v) => v.key),
      ].sort();

      const raceObjs = await connectedDb().query(
        `select id, name, created_at from storage.objects
          where bucket_id = $1 and name = any($2::text[])
          order by name`,
        [MEDIA_BUCKET, raceKeys],
      );

      expect(raceObjs.rows).toHaveLength(raceKeys.length);

      const startDuplicate = uploadStart.parse(
        await (
          await startMediaPost(
            staffRequest("/api/cms/media/start", staffA, tenantA, mStaffA, {
              ...sourceIntent(jpg),
              byteSize: jpg.byteLength,
              mimeType: "image/jpeg",
            }),
          )
        ).json(),
      );

      createdStorageKeys.add(startDuplicate.stagingPath);
      await anonStorage.storage
        .from(MEDIA_BUCKET)
        .uploadToSignedUrl(
          startDuplicate.stagingPath,
          startDuplicate.token,
          jpg,
          {
            contentType: "image/jpeg",
          },
        );

      const finDup = await finalizeMediaUpload(authA, {
        lane: "cms",
        assetId: startDuplicate.assetId,
      });

      expect(finDup.masterKey).toBe(fin1.asset.masterKey);

      const del1 = await deleteMediaPost(
        staffRequest("/api/cms/media/delete", staffA, tenantA, mStaffA, {
          assetId: start1.assetId,
        }),
      );

      expect(del1.status).toBe(200);

      const del1Body = z
        .object({
          status: z.string(),
          deletedAt: z.string(),
          purgeAfter: z.string(),
        })
        .parse(await del1.json());

      expect(del1Body.status).toBe("deleted");
      expect(
        Date.parse(del1Body.purgeAfter) - Date.parse(del1Body.deletedAt),
      ).toBe(35 * 24 * 60 * 60 * 1000);

      const finalizeDeleted = await finalizeMediaPost(
        staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
          assetId: start1.assetId,
        }),
      );

      expect(finalizeDeleted.status).toBe(404);

      const deletedGet = await mediaGet(
        new NextRequest(`http://127.0.0.1:3000/api/media/${start1.assetId}`, {
          headers: { cookie: staffA.cookieHeader },
        }),
        { params: Promise.resolve({ assetId: start1.assetId }) },
      );

      expect(deletedGet.status).toBe(404);

      const objsAfterDelete = await connectedDb().query(
        `select id, name, created_at from storage.objects
          where bucket_id = $1 and name = any($2::text[])
          order by name`,
        [MEDIA_BUCKET, allFin1Keys],
      );

      expect(objsAfterDelete.rows).toEqual(objsBefore.rows);

      const survivingGet = await mediaGet(
        new NextRequest(
          `http://127.0.0.1:3000/api/media/${startDuplicate.assetId}`,
          { headers: { cookie: staffA.cookieHeader } },
        ),
        { params: Promise.resolve({ assetId: startDuplicate.assetId }) },
      );

      expect(survivingGet.status).toBe(200);
      expect((await survivingGet.arrayBuffer()).byteLength).toBeGreaterThan(0);

      const midDelJpg = await createDirtyJpeg(440, 320, {
        r: 92,
        g: 180,
        b: 64,
      });

      const midDelStart = uploadStart.parse(
        await (
          await startMediaPost(
            staffRequest("/api/cms/media/start", staffA, tenantA, mStaffA, {
              ...sourceIntent(midDelJpg),
              byteSize: midDelJpg.byteLength,
              mimeType: "image/jpeg",
            }),
          )
        ).json(),
      );

      createdStorageKeys.add(midDelStart.stagingPath);
      await anonStorage.storage
        .from(MEDIA_BUCKET)
        .uploadToSignedUrl(
          midDelStart.stagingPath,
          midDelStart.token,
          midDelJpg,
          { contentType: "image/jpeg" },
        );
      const midHash = "c".repeat(64);
      const generation = randomUUID();
      const midMasterKey = buildMediaMasterKey(tenantA, midHash, generation);

      const midVariantKey = buildMediaVariantKey(
        tenantA,
        midHash,
        "w320",
        generation,
      );

      createdStorageKeys.add(midMasterKey);
      createdStorageKeys.add(midVariantKey);

      const digest = createHash("sha256").update(midDelJpg).digest("hex");

      const advance = (action: string, payload: Json) =>
        storageAdmin.rpc("cms_media_preparation", {
          p_tenant_id: tenantA,
          p_asset_id: midDelStart.assetId,
          p_actor_id: staffA.id,
          p_assignment_id: mStaffA,
          p_action: action,
          p_attempt: 1,
          p_payload: payload,
        });

      await expect(advance("begin", {})).resolves.toMatchObject({
        data: { attempt: 1 },
      });

      const midDeclare = await storageAdmin.rpc("declare_media_finalize", {
        p_tenant_id: tenantA,
        p_asset_id: midDelStart.assetId,
        p_content_hash: midHash,
        p_master_key: midMasterKey,
        p_variants: {
          w320: {
            key: midVariantKey,
            width: 320,
            height: 240,
            byte_size: midDelJpg.byteLength,
            mime_type: "image/jpeg",
          },
        },
        p_mime_type: "image/jpeg",
        p_byte_size: midDelJpg.byteLength,
        p_width: 320,
        p_height: 440,
        p_now: new Date().toISOString(),
      });

      expect(midDeclare.error?.code).toBe("42501");
      await expect(
        advance("source", {
          size: midDelJpg.byteLength,
          type: "image/jpeg",
          sha256: digest,
        }),
      ).resolves.toMatchObject({ data: { outcome: "verified" } });

      const declaration = {
        source: digest,
        processor: "sharp-v1",
        profile: "web-v1",
        contentHash: midHash,
        masterKey: midMasterKey,
        variants: {
          w320: {
            key: midVariantKey,
            width: 320,
            height: 440,
            byte_size: midDelJpg.byteLength,
            mime_type: "image/jpeg",
            sha256: digest,
          },
        },
        mimeType: "image/jpeg",
        byteSize: midDelJpg.byteLength,
        width: 320,
        height: 440,
      };

      await expect(advance("declare", declaration)).resolves.toMatchObject({
        data: { outcome: "declared" },
      });

      await storageAdmin.storage
        .from(MEDIA_BUCKET)
        .upload(midMasterKey, midDelJpg, {
          contentType: "image/jpeg",
          upsert: false,
        });
      await storageAdmin.storage
        .from(MEDIA_BUCKET)
        .upload(midVariantKey, midDelJpg, {
          contentType: "image/jpeg",
          upsert: false,
        });

      const midDeleteRes = await deleteMediaPost(
        staffRequest("/api/cms/media/delete", staffA, tenantA, mStaffA, {
          assetId: midDelStart.assetId,
        }),
      );

      expect(midDeleteRes.status).toBe(200);
      await expect(advance("ready", declaration)).resolves.toMatchObject({
        data: { outcome: "current", status: "deleted" },
      });

      const midPublish = await storageAdmin.rpc("publish_media_finalize", {
        p_tenant_id: tenantA,
        p_asset_id: midDelStart.assetId,
        p_content_hash: midHash,
        p_now: new Date().toISOString(),
      });

      expect(midPublish.error).toBeNull();
      expect(midPublish.data).toEqual({
        outcome: "terminal",
        status: "deleted",
      });

      const midTombRow = await connectedDb().query(
        `select status, content_hash, master_key, variants, deleted_at, purge_after
           from public.media_assets
          where id = $1`,
        [midDelStart.assetId],
      );

      expect(midTombRow.rows[0]).toMatchObject({
        status: "deleted",
        content_hash: midHash,
        master_key: midMasterKey,
      });
      expect(readColumn(midTombRow.rows[0], "deleted_at")).not.toBeNull();
      expect(readColumn(midTombRow.rows[0], "purge_after")).not.toBeNull();
      expect(readColumn(midTombRow.rows[0], "variants", "w320", "key")).toBe(
        midVariantKey,
      );

      const keptMidObjs = await connectedDb().query(
        `select name from storage.objects
          where bucket_id = $1 and name = any($2::text[])
          order by name`,
        [MEDIA_BUCKET, [midMasterKey, midVariantKey]],
      );

      expect(keptMidObjs.rows.map((r) => readColumn(r, "name"))).toEqual(
        [midMasterKey, midVariantKey].sort(),
      );
    });

    it("registers an upload only after the person's own token reads it as ready in the organization Web Studio selected, and a retry writes no second object (WP6 rest, pull request 2, invariants 1, 3 and 4)", async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = url;
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anonKey;

      const { webStudioMediaRegisterEndpoint } =
        await import("../../../../apps/admin/src/cms/media-endpoints");

      const { BasePayload, createPayloadRequest } =
        await import("../../../../apps/admin/node_modules/payload/dist/index.js");

      const payload = Object.assign(new BasePayload(), { marker: "payload" });
      payload.config = await (
        await import("../../../../apps/admin/payload.config")
      ).default;

      const registered: { id: string; tenantId: string }[] = [];
      const registerFailures: Error[] = [];

      const saved: { id: string; tenant: string; alt: string }[] = [];

      const find = vi.spyOn(payload, "find").mockResolvedValue({
        docs: saved,
        hasNextPage: false,
        hasPrevPage: false,
        limit: 1,
        pagingCounter: 1,
        totalDocs: 0,
        totalPages: 1,
      });

      const create = vi
        .spyOn(payload, "create")
        .mockImplementation(async (options) => {
          const { data } = z
            .object({
              collection: z.literal("media"),
              data: z.looseObject({
                id: z.string(),
                tenant: z.string(),
                alt: z.literal("Registered"),
              }),
            })
            .parse(options);

          registered.push({ id: data.id, tenantId: data.tenant });
          const failure = registerFailures.shift();

          if (failure) {
            throw failure;
          }

          saved.push(data);

          return data;
        });

      onTestFinished(() => {
        find.mockRestore();
        create.mockRestore();
      });

      const actor = (
        user: CreatedUser,
        tenantId: string,
        assignmentId: string,
      ) => ({
        id: user.id,
        collection: "principal-links",
        tenantId,
        assignmentId,
        staffRole: "development",
        isTenantAdmin: false,
      });

      const ask = async (
        user: CreatedUser,
        who: ReturnType<typeof actor>,
        assetId: string,
      ) =>
        await webStudioMediaRegisterEndpoint.handler(
          await createPayloadRequest({
            payload,
            user: who,
            req: new Request(
              "http://127.0.0.1:3001/web-studio/api/web-studio/media/register",
              {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  cookie: user.cookieHeader,
                },
                body: JSON.stringify({ assetId, alt: "Registered" }),
              },
            ),
            context: {},
          }),
        );

      const bytes = await sharp({
        create: { width: 320, height: 240, channels: 3, background: "#2c70b8" },
      })
        .jpeg()
        .toBuffer();

      const stageUpload = async (
        user: CreatedUser,
        tenantId: string,
        assignmentId: string,
      ) => {
        const startRes = await startMediaPost(
          staffRequest("/api/cms/media/start", user, tenantId, assignmentId, {
            ...sourceIntent(bytes),
            byteSize: bytes.byteLength,
            mimeType: "image/jpeg",
          }),
        );

        expect(startRes.status).toBe(201);

        const started = uploadStart.parse(await startRes.json());

        createdStorageKeys.add(started.stagingPath);

        const put = await fetch(started.signedUrl, {
          method: "PUT",
          headers: { "content-type": "image/jpeg" },
          body: new Uint8Array(bytes),
        });

        expect(put.ok, `signed PUT ${put.status}`).toBe(true);

        return started.assetId;
      };

      const upload = async (
        user: CreatedUser,
        tenantId: string,
        assignmentId: string,
      ) => {
        const assetId = await stageUpload(user, tenantId, assignmentId);

        const finalizeRes = await finalizeMediaPost(
          staffRequest(
            "/api/cms/media/finalize",
            user,
            tenantId,
            assignmentId,
            {
              assetId,
            },
          ),
        );

        expect(finalizeRes.status).toBe(200);
        await trackAssetKeys(
          (await readyResponse.parseAsync(await finalizeRes.json())).asset,
        );

        return assetId;
      };

      const objectsUnder = async (tenantId: string) =>
        Number(
          readColumn(
            (
              await connectedDb().query(
                "select count(*) from storage.objects where bucket_id = $1 and name like $2",
                [MEDIA_BUCKET, `${tenantId}/%`],
              )
            ).rows[0],
            "count",
          ),
        );

      const readyA = await upload(staffA, tenantA, mStaffA);
      const readyB = await upload(staffB, tenantB, mStaffB);
      const uploadingA = await stageUpload(staffA, tenantA, mStaffA);
      const deletedA = await upload(staffA, tenantA, mStaffA);
      expect(
        (
          await deleteMediaPost(
            staffRequest("/api/cms/media/delete", staffA, tenantA, mStaffA, {
              assetId: deletedA,
            }),
          )
        ).status,
      ).toBe(200);
      const multiUnderB = await upload(multiUser, tenantB, mMultiB);

      const refusals: [
        string,
        CreatedUser,
        ReturnType<typeof actor>,
        string,
      ][] = [
        ["B's asset from A", staffA, actor(staffA, tenantA, mStaffA), readyB],
        ["a random id", staffA, actor(staffA, tenantA, mStaffA), randomUUID()],
        [
          "an asset still uploading",
          staffA,
          actor(staffA, tenantA, mStaffA),
          uploadingA,
        ],
        ["a deleted asset", staffA, actor(staffA, tenantA, mStaffA), deletedA],
        [
          "B's tenant claimed without a B membership",
          staffA,
          actor(staffA, tenantB, mStaffA),
          readyB,
        ],
        [
          "an asset the person finalized under B, with Web Studio on A",
          multiUser,
          actor(multiUser, tenantA, mMultiA),
          multiUnderB,
        ],
      ];

      for (const [label, user, who, assetId] of refusals) {
        const refused = await ask(user, who, assetId);
        expect(refused.status, label).toBeGreaterThanOrEqual(400);
      }

      expect(find).not.toHaveBeenCalled();
      expect(registered).toEqual([]);

      const objectsBefore = await objectsUnder(tenantA);
      registerFailures.push(new Error("connection terminated"));
      await expect(
        ask(staffA, actor(staffA, tenantA, mStaffA), readyA),
      ).rejects.toThrow("connection terminated");

      const retried = await ask(
        staffA,
        actor(staffA, tenantA, mStaffA),
        readyA.toUpperCase(),
      );

      expect(retried.status).toBe(200);
      await expect(objectsUnder(tenantA)).resolves.toBe(objectsBefore);
      expect(find).toHaveBeenCalledTimes(3);

      const confirmation = await connectedDb().query(
        "select registered_at is not null as confirmed from private.cms_media_intakes where asset_id = $1",
        [readyA],
      );

      expect(confirmation.rows).toEqual([{ confirmed: true }]);

      for (const [options] of find.mock.calls) {
        expect(options).toMatchObject({
          collection: "media",
          where: { id: { equals: readyA } },
        });
      }

      expect(registered).toEqual([
        { id: readyA, tenantId: tenantA },
        { id: readyA, tenantId: tenantA },
      ]);
    });

    it("AL-2679 PR 1 local Storage proof: late-delete generation race, #2773 variant-bytes mismatch, shared/legacy purge, half-way exists() retry, and disposable guard", async () => {
      const anonStorage = createClient<Database>(mediaUrl, uploadKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const sampleJpg = await sharp({
        create: {
          width: 480,
          height: 360,
          channels: 3,
          background: { r: 28, g: 120, b: 196 },
        },
      })
        .jpeg({ quality: 88 })
        .toBuffer();

      const startAndFinalize = async (
        user: CreatedUser,
        tenantId: string,
        membershipId: string,
      ) => {
        const started = uploadStart.parse(
          await (
            await startMediaPost(
              staffRequest(
                "/api/cms/media/start",
                user,
                tenantId,
                membershipId,
                {
                  ...sourceIntent(sampleJpg),
                  byteSize: sampleJpg.byteLength,
                  mimeType: "image/jpeg",
                },
              ),
            )
          ).json(),
        );

        createdStorageKeys.add(started.stagingPath);

        const up = await anonStorage.storage
          .from(MEDIA_BUCKET)
          .uploadToSignedUrl(started.stagingPath, started.token, sampleJpg, {
            contentType: "image/jpeg",
          });

        expect(up.error).toBeNull();

        const finRes = await finalizeMediaPost(
          staffRequest(
            "/api/cms/media/finalize",
            user,
            tenantId,
            membershipId,
            {
              assetId: started.assetId,
            },
          ),
        );

        expect(finRes.status).toBe(200);

        const { asset } = await readyResponse.parseAsync(await finRes.json());

        createdStorageKeys.add(asset.masterKey);

        for (const v of Object.values(asset.variants)) {
          createdStorageKeys.add(v.key);
        }

        return asset;
      };

      const a1 = await startAndFinalize(staffA, tenantA, mStaffA);
      const b1 = await startAndFinalize(staffB, tenantB, mStaffB);
      expect(a1.masterKey).toMatch(
        new RegExp(`^${tenantA}/${a1.contentHash}/[0-9a-f-]{36}$`),
      );

      const tamperedBytes = await sharp({
        create: {
          width: 320,
          height: 240,
          channels: 3,
          background: { r: 200, g: 40, b: 40 },
        },
      })
        .jpeg({ quality: 80 })
        .toBuffer();

      const a1VariantKey = readRequiredRow(a1.variants.w320).key;
      await storageAdmin.storage.from(MEDIA_BUCKET).remove([a1VariantKey]);
      await storageAdmin.storage
        .from(MEDIA_BUCKET)
        .upload(a1VariantKey, tamperedBytes, {
          contentType: "image/jpeg",
          upsert: false,
        });

      const a2 = await startAndFinalize(staffA, tenantA, mStaffA);
      expect(a2.masterKey).not.toBe(a1.masterKey);
      expect(readRequiredRow(a2.variants.w320).key).not.toBe(a1VariantKey);

      const del1 = await deleteMediaPost(
        staffRequest("/api/cms/media/delete", staffA, tenantA, mStaffA, {
          assetId: a1.id,
        }),
      );

      expect(del1.status).toBe(200);
      await connectedDb().query(
        `UPDATE public.media_assets
            SET deleted_at = clock_timestamp() - interval '40 days',
                purge_after = clock_timestamp() - interval '5 days'
          WHERE id = $1`,
        [a1.id],
      );

      const openRes = await storageAdmin.rpc("open_media_purge_run", {
        p_ttl_seconds: 300,
      });

      expect(openRes.error).toBeNull();

      const fenceToken = readText(readColumn(openRes.data, "fencing_token"));

      const claimRes = await storageAdmin.rpc("claim_media_generation_purges", {
        p_fencing_token: fenceToken,
        p_limit: 50,
        p_disposable_tenant_id: tenantA,
      });

      expect(claimRes.error).toBeNull();

      const a1Claim = z
        .array(
          z.looseObject({
            claim_id: z.string(),
            storage_keys: z.array(z.string()),
          }),
        )
        .parse(readColumn(claimRes.data, "claims"))
        .find((c) => c.storage_keys.includes(a1.masterKey));

      expect(a1Claim).toBeDefined();

      const a3 = await startAndFinalize(staffA, tenantA, mStaffA);
      expect(a3.masterKey).not.toBe(a1.masterKey);
      expect(a3.masterKey).toBe(a2.masterKey);

      const rmLate = await storageAdmin.storage
        .from(MEDIA_BUCKET)
        .remove(readRequiredRow(a1Claim).storage_keys);

      expect(rmLate.error).toBeNull();

      const compRes = await storageAdmin.rpc(
        "complete_media_purge_claim",
        rpcArgs("complete_media_purge_claim", {
          p_fencing_token: fenceToken,
          p_claim_id: readRequiredRow(a1Claim).claim_id,
          p_outcome: "purged",
          p_failure_code: null,
        }),
      );

      expect(compRes.error).toBeNull();

      const finRunRes = await storageAdmin.rpc(
        "finish_media_purge_run",
        rpcArgs("finish_media_purge_run", {
          p_fencing_token: fenceToken,
          p_status: "completed",
          p_counts: {},
          p_failure_code: null,
        }),
      );

      expect(finRunRes.error).toBeNull();

      const a1Check = await storageAdmin.storage
        .from(MEDIA_BUCKET)
        .exists(a1.masterKey);

      expect(a1Check.data).toBe(false);

      const a3Serve = await mediaGet(
        new NextRequest(`http://127.0.0.1:3000/api/media/${a3.id}`, {
          headers: { cookie: staffA.cookieHeader },
        }),
        { params: Promise.resolve({ assetId: a3.id }) },
      );

      expect(a3Serve.status).toBe(200);

      const b1Serve = await mediaGet(
        new NextRequest(`http://127.0.0.1:3000/api/media/${b1.id}`, {
          headers: { cookie: staffB.cookieHeader },
        }),
        { params: Promise.resolve({ assetId: b1.id }) },
      );

      expect(b1Serve.status).toBe(200);

      const a1Row = await connectedDb().query(
        "SELECT purged_at FROM public.media_assets WHERE id = $1",
        [a1.id],
      );

      expect(readColumn(a1Row.rows[0], "purged_at")).not.toBeNull();

      const del2 = await deleteMediaPost(
        staffRequest("/api/cms/media/delete", staffA, tenantA, mStaffA, {
          assetId: a2.id,
        }),
      );

      expect(del2.status).toBe(200);
      await connectedDb().query(
        `UPDATE public.media_assets
            SET deleted_at = clock_timestamp() - interval '40 days',
                purge_after = clock_timestamp() - interval '5 days'
          WHERE id = $1`,
        [a2.id],
      );

      const legacyHash = "d".repeat(64);
      const legacyMaster = buildMediaMasterKey(tenantA, legacyHash);
      const legacyVariant = buildMediaVariantKey(tenantA, legacyHash, "w320");
      createdStorageKeys.add(legacyMaster);
      createdStorageKeys.add(legacyVariant);
      await storageAdmin.storage
        .from(MEDIA_BUCKET)
        .upload(legacyMaster, sampleJpg, {
          contentType: "image/jpeg",
          upsert: false,
        });
      await storageAdmin.storage
        .from(MEDIA_BUCKET)
        .upload(legacyVariant, tamperedBytes, {
          contentType: "image/jpeg",
          upsert: false,
        });
      const legacyId = randomUUID();
      await connectedDb().query(
        `INSERT INTO public.media_assets (
           id, tenant_id, status, declared_byte_size, declared_mime_type,
           mime_type, content_hash, generation, master_key, variants,
           byte_size, width, height, deleted_at, purge_after
         ) VALUES (
           $1, $2, 'deleted', $3, 'image/jpeg', 'image/jpeg', $4, NULL, $5, $6::jsonb,
           $3, 480, 360, clock_timestamp() - interval '40 days', clock_timestamp() - interval '5 days'
         )`,
        [
          legacyId,
          tenantA,
          sampleJpg.byteLength,
          legacyHash,
          legacyMaster,
          JSON.stringify({
            w320: {
              key: legacyVariant,
              width: 320,
              height: 240,
              byte_size: tamperedBytes.byteLength,
              mime_type: "image/jpeg",
            },
          }),
        ],
      );
      await connectedDb().query(
        `INSERT INTO public.media_storage_generations (
           tenant_id, content_hash, generation, master_key, variants, state
         ) VALUES ($1, $2, '', $3, $4::jsonb, 'active')
         ON CONFLICT (tenant_id, content_hash, generation) DO NOTHING`,
        [
          tenantA,
          legacyHash,
          legacyMaster,
          JSON.stringify({
            w320: {
              key: legacyVariant,
              width: 320,
              height: 240,
              byte_size: tamperedBytes.byteLength,
              mime_type: "image/jpeg",
            },
          }),
        ],
      );

      const abandoned = uploadStart.parse(
        await (
          await startMediaPost(
            staffRequest("/api/cms/media/start", staffA, tenantA, mStaffA, {
              ...sourceIntent(sampleJpg),
              byteSize: sampleJpg.byteLength,
              mimeType: "image/jpeg",
            }),
          )
        ).json(),
      );

      createdStorageKeys.add(abandoned.stagingPath);

      const abUp = await anonStorage.storage
        .from(MEDIA_BUCKET)
        .uploadToSignedUrl(abandoned.stagingPath, abandoned.token, sampleJpg, {
          contentType: "image/jpeg",
        });

      expect(abUp.error).toBeNull();
      await connectedDb().query(
        `UPDATE public.media_assets
            SET created_at = clock_timestamp() - interval '10 days',
                upload_token_expires_at = clock_timestamp() - interval '9 days'
          WHERE id = $1`,
        [abandoned.assetId],
      );

      const purgeSummary = await runDisposableMediaPurgeAndSweep({
        tenantId: tenantA,
      });

      expect(purgeSummary.runId).toBeTruthy();
      expect(purgeSummary.abandonedFailed).toBeGreaterThanOrEqual(1);
      expect(purgeSummary.stagingSwept).toBeGreaterThanOrEqual(1);
      expect(purgeSummary.purged).toBeGreaterThanOrEqual(1);
      expect(purgeSummary.failedStorageCalls).toBe(0);
      expect(
        (await storageAdmin.storage.from(MEDIA_BUCKET).exists(legacyMaster))
          .data,
      ).toBe(false);
      expect(
        (await storageAdmin.storage.from(MEDIA_BUCKET).exists(legacyVariant))
          .data,
      ).toBe(false);
      expect(
        (
          await storageAdmin.storage
            .from(MEDIA_BUCKET)
            .exists(abandoned.stagingPath)
        ).data,
      ).toBe(false);

      const a3StillAlive = await mediaGet(
        new NextRequest(`http://127.0.0.1:3000/api/media/${a3.id}`, {
          headers: { cookie: staffA.cookieHeader },
        }),
        { params: Promise.resolve({ assetId: a3.id }) },
      );

      expect(a3StillAlive.status).toBe(200);
    });

    it("rejects unauthenticated public GET on closed profiles and document-uploads buckets while preserving email-assets public GET, authenticated owner Storage access, and custody /api/media reads (AL-2678 Media Purge PR 2b, AL-2671 requires Member Care for the editor upload)", async () => {
      await assignMemberCareForTest();
      const probeBytes = new Uint8Array(await createDirtyJpeg(48, 32));
      const profileKey = `avatars/${tenantA}/${donorA.id}/${randomUUID()}.jpg`;
      const editorKey = `editor/${tenantA}/${staffA.id}/${randomUUID()}.jpg`;
      const emailKey = `email-assets/${tenantA}/probe/${randomUUID()}.jpg`;

      const donorStorageClient = createClient<Database>(mediaUrl, uploadKey, {
        global: {
          headers: {
            Authorization: `Bearer ${donorA.accessToken}`,
          },
        },
      });

      const staffStorageClient = createClient<Database>(mediaUrl, uploadKey, {
        global: {
          headers: {
            Authorization: `Bearer ${staffA.accessToken}`,
          },
        },
      });

      const anonStorage = createClient<Database>(mediaUrl, uploadKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const cleanup = async (primaryError?: unknown) => {
        const cleanupErrors: string[] = [];

        for (const [bucket, key] of [
          ["profiles", profileKey],
          ["document-uploads", editorKey],
          ["email-assets", emailKey],
        ] as const) {
          try {
            const { error } = await storageAdmin.storage
              .from(bucket)
              .remove([key]);

            if (error) {
              cleanupErrors.push(`${bucket}/${key}: ${error.message}`);
            }
          } catch (error) {
            cleanupErrors.push(
              `${bucket}/${key}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }

        if (cleanupErrors.length > 0) {
          const cleanupError = new Error(
            `Disposable Storage closure proof cleanup failed: ${cleanupErrors.join("; ")}`,
          );

          const hasPrimaryError = Boolean(primaryError);

          throw hasPrimaryError
            ? new AggregateError(
                [primaryError, cleanupError],
                `Disposable Storage closure proof failed and cleanup also failed: ${cleanupErrors.join("; ")}`,
              )
            : cleanupError;
        }
      };

      try {
        const upProfile = await donorStorageClient.storage
          .from("profiles")
          .upload(profileKey, probeBytes, {
            contentType: "image/jpeg",
            upsert: false,
          });

        expect(upProfile.error, "profiles owner folder upload").toBeNull();

        const upEditor = await staffStorageClient.storage
          .from("document-uploads")
          .upload(editorKey, probeBytes, {
            contentType: "image/jpeg",
            upsert: false,
          });

        expect(
          upEditor.error,
          "document-uploads owner folder upload",
        ).toBeNull();

        const upEmail = await storageAdmin.storage
          .from("email-assets")
          .upload(emailKey, probeBytes, {
            contentType: "image/jpeg",
            upsert: false,
          });

        expect(upEmail.error, "email-assets upload").toBeNull();

        const publicProfileRes = await fetch(
          `${url}/storage/v1/object/public/profiles/${profileKey}`,
        );

        expect([400, 404]).toContain(publicProfileRes.status);

        const publicRenderProfileRes = await fetch(
          `${url}/storage/v1/render/image/public/profiles/${profileKey}`,
        );

        expect([400, 404]).toContain(publicRenderProfileRes.status);

        const publicEditorRes = await fetch(
          `${url}/storage/v1/object/public/document-uploads/${editorKey}`,
        );

        expect([400, 404]).toContain(publicEditorRes.status);

        const publicRenderEditorRes = await fetch(
          `${url}/storage/v1/render/image/public/document-uploads/${editorKey}`,
        );

        expect([400, 404]).toContain(publicRenderEditorRes.status);

        const publicEmailRes = await fetch(
          `${url}/storage/v1/object/public/email-assets/${emailKey}`,
        );

        expect(publicEmailRes.status).toBe(200);
        expect(Buffer.from(await publicEmailRes.arrayBuffer())).toEqual(
          Buffer.from(probeBytes),
        );

        const ownerProfileRes = await fetch(
          `${url}/storage/v1/object/authenticated/profiles/${profileKey}`,
          {
            headers: {
              apikey: uploadKey,
              Authorization: `Bearer ${donorA.accessToken}`,
            },
          },
        );

        expect(ownerProfileRes.status).toBe(200);
        expect(Buffer.from(await ownerProfileRes.arrayBuffer())).toEqual(
          Buffer.from(probeBytes),
        );

        const sameTenantNonOwnerProfileRes = await fetch(
          `${url}/storage/v1/object/authenticated/profiles/${profileKey}`,
          {
            headers: {
              apikey: uploadKey,
              Authorization: `Bearer ${staffA.accessToken}`,
            },
          },
        );

        expect([400, 403, 404]).toContain(sameTenantNonOwnerProfileRes.status);

        const foreignProfileRes = await fetch(
          `${url}/storage/v1/object/authenticated/profiles/${profileKey}`,
          {
            headers: {
              apikey: uploadKey,
              Authorization: `Bearer ${staffB.accessToken}`,
            },
          },
        );

        expect([400, 403, 404]).toContain(foreignProfileRes.status);

        const ownerEditorRes = await fetch(
          `${url}/storage/v1/object/authenticated/document-uploads/${editorKey}`,
          {
            headers: {
              apikey: uploadKey,
              Authorization: `Bearer ${staffA.accessToken}`,
            },
          },
        );

        expect(ownerEditorRes.status).toBe(200);
        expect(Buffer.from(await ownerEditorRes.arrayBuffer())).toEqual(
          Buffer.from(probeBytes),
        );

        const sameTenantNonOwnerEditorRes = await fetch(
          `${url}/storage/v1/object/authenticated/document-uploads/${editorKey}`,
          {
            headers: {
              apikey: uploadKey,
              Authorization: `Bearer ${donorA.accessToken}`,
            },
          },
        );

        expect([400, 403, 404]).toContain(sameTenantNonOwnerEditorRes.status);

        const foreignEditorRes = await fetch(
          `${url}/storage/v1/object/authenticated/document-uploads/${editorKey}`,
          {
            headers: {
              apikey: uploadKey,
              Authorization: `Bearer ${staffB.accessToken}`,
            },
          },
        );

        expect([400, 403, 404]).toContain(foreignEditorRes.status);

        const startRes = await startMediaPost(
          staffRequest("/api/cms/media/start", staffA, tenantA, mStaffA, {
            ...sourceIntent(probeBytes),
            byteSize: probeBytes.byteLength,
            mimeType: "image/jpeg",
          }),
        );

        expect(startRes.status).toBe(201);

        const started = uploadStart.parse(await startRes.json());

        createdStorageKeys.add(started.stagingPath);

        const signedUp = await anonStorage.storage
          .from(MEDIA_BUCKET)
          .uploadToSignedUrl(started.stagingPath, started.token, probeBytes, {
            contentType: "image/jpeg",
          });

        expect(signedUp.error).toBeNull();

        const finRes = await finalizeMediaPost(
          staffRequest("/api/cms/media/finalize", staffA, tenantA, mStaffA, {
            assetId: started.assetId,
          }),
        );

        expect(finRes.status).toBe(200);

        const finalized = await readyResponse.parseAsync(await finRes.json());

        await trackAssetKeys(finalized.asset);

        const custodyRes = await mediaGet(
          new NextRequest(
            `http://127.0.0.1:3000/api/media/${finalized.asset.id}`,
            {
              headers: { cookie: staffA.cookieHeader },
            },
          ),
          { params: Promise.resolve({ assetId: finalized.asset.id }) },
        );

        expect(custodyRes.status).toBe(200);
      } catch (error) {
        await cleanup(error);

        const failed = Boolean(error);

        if (failed) {
          throw error;
        }

        return;
      }

      await cleanup();
    });
  },
);
