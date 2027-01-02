import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import { z } from "zod";
import { isString } from "../../../../apps/admin/lib/value-guards";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { loadManifest } from "../../../../scripts/verify/field-policy-census.mjs";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import {
  readColumn,
  readInteger,
  readRequiredRow,
  readRow,
  readText,
} from "../../../fixtures/pg-results";

const claimList = z.array(
  z.looseObject({ claim_id: z.string(), storage_keys: z.array(z.string()) }),
);

function purgeClaims(row: unknown) {
  return claimList.parse(readColumn(row, "res", "claims"));
}

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const MIGRATION_PATH = path.resolve(
  process.cwd(),
  "supabase/migrations/20270113010000_media_purge_and_generations.sql",
);

const ROLLBACK_PATH = path.resolve(
  process.cwd(),
  "supabase/migrations/rollback_20270113010000_media_purge_and_generations.sql",
);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

async function queryAs(
  pool: Pool,
  role: "service_role" | "authenticated" | "anon",
  sql: string,
  params: unknown[] = [],
  claims?: { sub: string; tenantId?: string },
) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query(`SET LOCAL ROLE ${role}`);

    if (claims) {
      await client.query(`SELECT set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: claims.sub, role: "authenticated" }),
      ]);

      if (claims.tenantId) {
        await client.query(`SELECT set_config('request.headers', $1, true)`, [
          JSON.stringify({ "x-asym-tenant-id": claims.tenantId }),
        ]);
      }
    }

    const res = await client.query<{ res?: unknown }>(sql, params);
    await client.query("COMMIT");

    return {
      rows: res.rows,
      code: null,
      message: "",
    };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    const pgErr = isRecord(error) ? error : undefined;

    return {
      rows: [],
      code: isString(pgErr?.code) ? pgErr.code : "ERR",
      message: isString(pgErr?.message) ? pgErr.message : String(error),
    };
  } finally {
    client.release();
  }
}

describe.skipIf(!ADMIN_URL)(
  "AL-2679 Media Purge PR 1: generation fence, DB-clock bounds, 2-session races, grants, and fail-closed Down (real stack)",
  () => {
    let pool: Pool;
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const userStaffA = randomUUID();
    const userMissionaryA = randomUUID();
    const userDonorA = randomUUID();

    async function seedTenant(tenantId: string, slug: string) {
      await pool.query(
        `INSERT INTO public.tenants (id, name, slug, status)
         VALUES ($1, $2, $3, 'active')`,
        [tenantId, `Media Purge ${slug}`, slug],
      );
    }

    async function seedUser(userId: string, email: string) {
      await pool.query(
        `INSERT INTO auth.users (
           id, instance_id, aud, role, email, encrypted_password,
           email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
         ) VALUES (
           $1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
           $2, 'not-a-real-hash', now(), '{}'::jsonb, '{}'::jsonb, now(), now()
         )`,
        [userId, email],
      );
    }

    async function insertAsset(opts: {
      id?: string;
      tenantId?: string;
      status: "uploading" | "ready" | "contained" | "failed" | "deleted";
      contentHash?: string | null;
      generation?: string | null;
      masterKey?: string | null;
      variants?: JsonBodyObject;
      createdAt?: string;
      updatedAt?: string;
      deletedAt?: string | null;
      purgeAfter?: string | null;
      failedAt?: string | null;
      uploadTokenExpiresAt?: string | null;
    }) {
      const id = opts.id ?? randomUUID();
      const tenantId = opts.tenantId ?? tenantA;

      const hash =
        opts.contentHash === undefined ? "a".repeat(64) : opts.contentHash;

      const gen =
        opts.generation === undefined ? randomUUID() : opts.generation;

      const suffix = gen ? `/${gen}` : "";
      const defaultKey = hash ? `${tenantId}/${hash}${suffix}` : null;

      const masterKey =
        opts.masterKey === undefined ? defaultKey : opts.masterKey;

      const variants =
        opts.variants ??
        (masterKey
          ? {
              w320: {
                key: `${masterKey}-w320`,
                width: 320,
                height: 240,
                byte_size: 1024,
                mime_type: "image/jpeg",
                sha256: "b".repeat(64),
              },
            }
          : {});

      await pool.query(
        `INSERT INTO public.media_assets (
           id, tenant_id, status, declared_byte_size, declared_mime_type,
           mime_type, content_hash, generation, master_key, variants,
           byte_size, width, height, created_at, updated_at,
           deleted_at, purge_after, failed_at, upload_token_expires_at
         ) VALUES (
           $1, $2, $3, 2048, 'image/jpeg',
           CASE WHEN $4::text IS NOT NULL THEN 'image/jpeg' ELSE NULL END,
           $4, $5, $6, $7::jsonb,
           CASE WHEN $4::text IS NOT NULL THEN 2048 ELSE NULL END,
           CASE WHEN $4::text IS NOT NULL THEN 640 ELSE NULL END,
           CASE WHEN $4::text IS NOT NULL THEN 480 ELSE NULL END,
           COALESCE($8::timestamptz, now()),
           COALESCE($9::timestamptz, now()),
           $10::timestamptz, $11::timestamptz, $12::timestamptz, $13::timestamptz
         )`,
        [
          id,
          tenantId,
          opts.status,
          hash,
          gen,
          masterKey,
          JSON.stringify(variants),
          opts.createdAt ?? null,
          opts.updatedAt ?? null,
          opts.deletedAt ?? null,
          opts.purgeAfter ?? null,
          opts.failedAt ?? null,
          opts.uploadTokenExpiresAt ?? null,
        ],
      );

      if (hash && masterKey) {
        await pool.query(
          `INSERT INTO public.media_storage_generations (
             tenant_id, content_hash, generation, master_key, variants, state
           ) VALUES ($1, $2, COALESCE($3, ''), $4, $5::jsonb, 'active')
           ON CONFLICT (tenant_id, content_hash, generation) DO NOTHING`,
          [tenantId, hash, gen, masterKey, JSON.stringify(variants)],
        );
      }

      return { id, tenantId, hash, gen, masterKey, variants };
    }

    beforeAll(async () => {
      pool = new Pool({ connectionString: ADMIN_URL, max: 6 });
      await seedTenant(tenantA, `mp-a-${tenantA.slice(0, 8)}`);
      await seedTenant(tenantB, `mp-b-${tenantB.slice(0, 8)}`);
      await seedUser(
        userStaffA,
        `mp-staff-${userStaffA.slice(0, 8)}@example.test`,
      );
      await seedUser(
        userMissionaryA,
        `mp-miss-${userMissionaryA.slice(0, 8)}@example.test`,
      );
      await seedUser(
        userDonorA,
        `mp-donor-${userDonorA.slice(0, 8)}@example.test`,
      );
    });

    afterAll(async () => {
      await pool
        .query(
          `DELETE FROM public.media_purge_claims WHERE tenant_id IN ($1, $2)`,
          [tenantA, tenantB],
        )
        .catch(() => undefined);
      await pool
        .query(`DELETE FROM public.media_uses WHERE tenant_id IN ($1, $2)`, [
          tenantA,
          tenantB,
        ])
        .catch(() => undefined);
      await pool
        .query(`DELETE FROM public.media_assets WHERE tenant_id IN ($1, $2)`, [
          tenantA,
          tenantB,
        ])
        .catch(() => undefined);
      await pool
        .query(
          `DELETE FROM public.media_storage_generations WHERE tenant_id IN ($1, $2)`,
          [tenantA, tenantB],
        )
        .catch(() => undefined);
      await pool
        .query(`DELETE FROM public.tenants WHERE id IN ($1, $2)`, [
          tenantA,
          tenantB,
        ])
        .catch(() => undefined);
      await pool
        .query(`DELETE FROM auth.users WHERE id IN ($1, $2, $3)`, [
          userStaffA,
          userMissionaryA,
          userDonorA,
        ])
        .catch(() => undefined);
      await pool.end();
    });

    it("Rule 8 & #2773: enforces zero authenticated/anon write grants on media_assets, zero new service_role table/column grants, RLS+FORCE RLS, and 5xcols field_policies", async () => {
      const priv = await pool.query(`
        SELECT
          pg_catalog.has_table_privilege('authenticated', 'public.media_assets', 'INSERT') AS auth_ins,
          pg_catalog.has_table_privilege('authenticated', 'public.media_assets', 'UPDATE') AS auth_upd,
          pg_catalog.has_table_privilege('authenticated', 'public.media_assets', 'DELETE') AS auth_del,
          pg_catalog.has_table_privilege('anon', 'public.media_assets', 'INSERT') AS anon_ins,
          pg_catalog.has_table_privilege('anon', 'public.media_assets', 'UPDATE') AS anon_upd,
          pg_catalog.has_column_privilege('service_role', 'public.media_assets', 'purged_at', 'UPDATE') AS sr_purged,
          pg_catalog.has_column_privilege('service_role', 'public.media_assets', 'staging_swept_at', 'UPDATE') AS sr_swept,
          pg_catalog.has_column_privilege('service_role', 'public.media_assets', 'upload_token_expires_at', 'UPDATE') AS sr_tok,
          pg_catalog.has_column_privilege('service_role', 'public.media_assets', 'failed_at', 'UPDATE') AS sr_failed,
          pg_catalog.has_column_privilege('service_role', 'public.media_assets', 'generation', 'UPDATE') AS sr_gen,
          pg_catalog.has_column_privilege('service_role', 'public.media_assets', 'purge_failure_code', 'UPDATE') AS sr_fail_code,
          pg_catalog.has_table_privilege('service_role', 'public.media_purge_runs', 'INSERT') AS sr_runs_ins,
          pg_catalog.has_table_privilege('service_role', 'public.media_storage_generations', 'INSERT') AS sr_gen_ins,
          pg_catalog.has_table_privilege('service_role', 'public.media_purge_claims', 'INSERT') AS sr_claims_ins
      `);

      expect(priv.rows[0]).toEqual({
        auth_ins: false,
        auth_upd: false,
        auth_del: false,
        anon_ins: false,
        anon_upd: false,
        sr_purged: false,
        sr_swept: false,
        sr_tok: false,
        sr_failed: false,
        sr_gen: false,
        sr_fail_code: false,
        sr_runs_ins: false,
        sr_gen_ins: false,
        sr_claims_ins: false,
      });

      const colWriteGrants = await pool.query(`
        SELECT grantee, column_name, privilege_type
          FROM information_schema.column_privileges
         WHERE table_schema = 'public'
           AND table_name = 'media_assets'
           AND grantee IN ('authenticated', 'anon')
           AND privilege_type IN ('INSERT', 'UPDATE')
      `);

      expect(colWriteGrants.rows).toEqual([]);

      const rls = await pool.query(`
        SELECT relname, relrowsecurity, relforcerowsecurity
          FROM pg_catalog.pg_class c
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND relname IN ('media_purge_runs', 'media_storage_generations', 'media_purge_claims')
         ORDER BY relname
      `);

      expect(rls.rows).toEqual([
        {
          relname: "media_purge_claims",
          relrowsecurity: true,
          relforcerowsecurity: true,
        },
        {
          relname: "media_purge_runs",
          relrowsecurity: true,
          relforcerowsecurity: true,
        },
        {
          relname: "media_storage_generations",
          relrowsecurity: true,
          relforcerowsecurity: true,
        },
      ]);

      const records = readRow(readColumn(loadManifest(), "record_types"));

      for (const table of [
        "media_purge_runs",
        "media_storage_generations",
        "media_purge_claims",
      ]) {
        expect(records[table]).toBeDefined();
      }
    });

    it("Rule 1 & Rule 8: rejects stale/expired run tokens with 40001, refuses non-service callers, and refuses disposable tenant scope when kind <> disposable", async () => {
      const r1 = await queryAs(
        pool,
        "service_role",
        "SELECT public.open_media_purge_run(300) AS res",
      );

      expect(r1.code).toBeNull();
      const tok1 = readText(readColumn(r1.rows[0], "res", "fencing_token"));

      const r2 = await queryAs(
        pool,
        "service_role",
        "SELECT public.open_media_purge_run(300) AS res",
      );

      expect(r2.code).toBeNull();
      const tok2 = readText(readColumn(r2.rows[0], "res", "fencing_token"));
      expect(tok2).not.toBe(tok1);

      const staleClaim = await queryAs(
        pool,
        "service_role",
        "SELECT public.claim_media_generation_purges($1::uuid, 10, $2::uuid)",
        [tok1, tenantA],
      );

      expect(staleClaim.code).toBe("40001");

      for (const role of ["authenticated", "anon"] as const) {
        const denied = await queryAs(
          pool,
          role,
          "SELECT public.open_media_purge_run(300)",
          [],
          role === "authenticated"
            ? { sub: userStaffA, tenantId: tenantA }
            : undefined,
        );

        expect(denied.code).toBe("42501");
      }

      const tx = await pool.connect();

      try {
        await tx.query("BEGIN");
        await tx.query(
          "ALTER TABLE platform.environment DISABLE TRIGGER environment_marker_forward_only",
        );
        await tx.query("UPDATE platform.environment SET kind = 'production'");
        await tx.query("SET LOCAL ROLE service_role");
        await expect(
          tx.query(
            "SELECT public.claim_media_generation_purges($1::uuid, 10, $2::uuid)",
            [tok2, tenantA],
          ),
        ).rejects.toMatchObject({ code: "42501" });
      } finally {
        await tx.query("ROLLBACK");
        tx.release();
      }
    });

    it("Rule 1, Rule 2, Rule 4, Rule 5: enforces DB-clock 35d delay, declared-failed bound, abandoned upload bound ignoring updated_at, upload_token_expires_at monotonicity, and shared-generation/staggered-tombstone safety", async () => {
      const hashShared = "1".repeat(64);
      const genShared = randomUUID();
      const past40d = new Date(Date.now() - 40 * 86_400_000).toISOString();
      const past5d = new Date(Date.now() - 5 * 86_400_000).toISOString();
      const future5d = new Date(Date.now() + 5 * 86_400_000).toISOString();

      const expiredHolder = await insertAsset({
        status: "deleted",
        contentHash: hashShared,
        generation: genShared,
        deletedAt: past40d,
        purgeAfter: past5d,
      });

      const unexpiredHolder = await insertAsset({
        status: "deleted",
        contentHash: hashShared,
        generation: genShared,
        deletedAt: new Date(Date.now() - 30 * 86_400_000).toISOString(),
        purgeAfter: future5d,
      });

      const uploadingOld = await insertAsset({
        status: "uploading",
        contentHash: null,
        generation: null,
        masterKey: null,
        createdAt: new Date(Date.now() - 26 * 3_600_000).toISOString(),
        updatedAt: new Date().toISOString(),
        uploadTokenExpiresAt: new Date(Date.now() - 3_600_000).toISOString(),
      });

      const uploadingFreshToken = await insertAsset({
        status: "uploading",
        contentHash: null,
        generation: null,
        masterKey: null,
        createdAt: new Date(Date.now() - 26 * 3_600_000).toISOString(),
      });

      const prep1 = await queryAs(
        pool,
        "service_role",
        "SELECT public.prepare_media_upload_token($1::uuid, $2::uuid) AS res",
        [tenantA, uploadingFreshToken.id],
      );

      expect(prep1.code).toBeNull();

      const exp1 = readText(
        readColumn(prep1.rows[0], "res", "upload_token_expires_at"),
      );

      expect(new Date(exp1).getTime()).toBeGreaterThan(
        Date.now() + 2.5 * 3_600_000,
      );

      await pool.query(
        `UPDATE public.media_assets SET upload_token_expires_at = clock_timestamp() + interval '5 hours' WHERE id = $1`,
        [uploadingFreshToken.id],
      );

      const prep2 = await queryAs(
        pool,
        "service_role",
        "SELECT public.prepare_media_upload_token($1::uuid, $2::uuid) AS res",
        [tenantA, uploadingFreshToken.id],
      );

      const exp2 = readText(
        readColumn(prep2.rows[0], "res", "upload_token_expires_at"),
      );

      expect(new Date(exp2).getTime()).toBeGreaterThan(
        Date.now() + 4.5 * 3_600_000,
      );

      const failedRecent = await insertAsset({
        status: "failed",
        contentHash: "2".repeat(64),
        generation: randomUUID(),
        failedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
      });

      const failedOld = await insertAsset({
        status: "failed",
        contentHash: "3".repeat(64),
        generation: randomUUID(),
        failedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
        uploadTokenExpiresAt: new Date(Date.now() - 3_600_000).toISOString(),
      });

      const open = await queryAs(
        pool,
        "service_role",
        "SELECT public.open_media_purge_run(300) AS res",
      );

      const token = readText(readColumn(open.rows[0], "res", "fencing_token"));

      const abandoned = await queryAs(
        pool,
        "service_role",
        "SELECT public.fail_abandoned_media_uploads($1::uuid, 50) AS res",
        [token],
      );

      expect(abandoned.code).toBeNull();

      const oldRow = await pool.query(
        "SELECT status, failed_at FROM public.media_assets WHERE id = $1",
        [uploadingOld.id],
      );

      expect(readColumn(oldRow.rows[0], "status")).toBe("failed");
      expect(readColumn(oldRow.rows[0], "failed_at")).not.toBeNull();

      const freshRow = await pool.query(
        "SELECT status FROM public.media_assets WHERE id = $1",
        [uploadingFreshToken.id],
      );

      expect(readColumn(freshRow.rows[0], "status")).toBe("uploading");

      const claim1 = await queryAs(
        pool,
        "service_role",
        "SELECT public.claim_media_generation_purges($1::uuid, 50, $2::uuid) AS res",
        [token, tenantA],
      );

      expect(claim1.code).toBeNull();

      const claims1 = purgeClaims(claim1.rows[0]);

      const allClaimedKeys1 = claims1.flatMap((c) => c.storage_keys);
      expect(allClaimedKeys1).not.toContain(expiredHolder.masterKey);
      expect(allClaimedKeys1).not.toContain(failedRecent.masterKey);
      expect(allClaimedKeys1).toContain(failedOld.masterKey);

      await pool.query(
        `UPDATE public.media_assets SET purge_after = clock_timestamp() - interval '1 minute' WHERE id = $1`,
        [unexpiredHolder.id],
      );

      const claim2 = await queryAs(
        pool,
        "service_role",
        "SELECT public.claim_media_generation_purges($1::uuid, 50, $2::uuid) AS res",
        [token, tenantA],
      );

      const claims2 = purgeClaims(claim2.rows[0]);

      const sharedClaim = claims2.find((c) =>
        c.storage_keys.includes(readText(expiredHolder.masterKey)),
      );

      expect(sharedClaim).toBeDefined();

      const complete = await queryAs(
        pool,
        "service_role",
        "SELECT public.complete_media_purge_claim($1::uuid, $2::uuid, 'purged', NULL) AS res",
        [token, readRequiredRow(sharedClaim).claim_id],
      );

      expect(complete.code).toBeNull();

      const holdersAfter = await pool.query(
        "SELECT id, purged_at FROM public.media_assets WHERE id IN ($1, $2)",
        [expiredHolder.id, unexpiredHolder.id],
      );

      expect(
        holdersAfter.rows.every((r) => readColumn(r, "purged_at") !== null),
      ).toBe(true);
    });

    it("Rule 1 (2-session race): claimed generation is never reused on late-delete finalize race, and concurrent claims serialize on FOR UPDATE without double-claiming", async () => {
      const raceHash = "4".repeat(64);
      const gen1 = randomUUID();

      const expired = await insertAsset({
        status: "deleted",
        contentHash: raceHash,
        generation: gen1,
        deletedAt: new Date(Date.now() - 40 * 86_400_000).toISOString(),
        purgeAfter: new Date(Date.now() - 3_600_000).toISOString(),
      });

      const uploadingNew = await insertAsset({
        status: "uploading",
        contentHash: null,
        generation: null,
        masterKey: null,
      });

      const open = await queryAs(
        pool,
        "service_role",
        "SELECT public.open_media_purge_run(300) AS res",
      );

      const token = readText(readColumn(open.rows[0], "res", "fencing_token"));

      const s1 = await pool.connect();
      const s2 = await pool.connect();

      try {
        await s1.query("BEGIN");
        await s1.query("SET LOCAL ROLE service_role");

        const c1 = await s1.query(
          "SELECT public.claim_media_generation_purges($1::uuid, 50, $2::uuid) AS res",
          [token, tenantA],
        );

        const claimed = purgeClaims(c1.rows[0]).find((c) =>
          c.storage_keys.includes(readText(expired.masterKey)),
        );

        expect(claimed).toBeDefined();

        const p2 = s2.query("BEGIN").then(async () => {
          await s2.query("SET LOCAL ROLE service_role");

          const r = await s2.query(
            "SELECT public.claim_media_generation_purges($1::uuid, 50, $2::uuid) AS res",
            [token, tenantA],
          );

          await s2.query("COMMIT");

          return r;
        });

        await s1.query("COMMIT");
        const c2 = await p2;

        const dup = purgeClaims(c2.rows[0]).find((c) =>
          c.storage_keys.includes(readText(expired.masterKey)),
        );

        expect(dup).toBeUndefined();
      } finally {
        s1.release();
        s2.release();
      }

      const declareStaleGen = await queryAs(
        pool,
        "service_role",
        `SELECT public.declare_media_finalize(
           $1::uuid, $2::uuid, $3::text, $4::text, $5::jsonb,
           'image/jpeg', 2048, 640, 480, now()
         ) AS res`,
        [
          tenantA,
          uploadingNew.id,
          raceHash,
          expired.masterKey,
          JSON.stringify(expired.variants),
        ],
      );

      expect(declareStaleGen.code).toBeNull();
      expect(
        readText(readColumn(declareStaleGen.rows[0], "res", "outcome")),
      ).toBe("generation_claimed");

      const resolved = await queryAs(
        pool,
        "service_role",
        "SELECT public.resolve_media_finalize_generation($1::uuid, $2::uuid, $3::text) AS res",
        [tenantA, uploadingNew.id, raceHash],
      );

      const gen2 = readText(readColumn(resolved.rows[0], "res", "generation"));

      expect(gen2).not.toBe(gen1);
    });

    it("Rule 3 & Rule 8 (2-session race + status immutability + catalog pin): unknown-kind media_uses fails closed, direct service_role status restore is refused, and no other function moves a row out of deleted", async () => {
      const unknownHash = "5".repeat(64);

      const unknownAsset = await insertAsset({
        status: "deleted",
        contentHash: unknownHash,
        generation: randomUUID(),
        deletedAt: new Date(Date.now() - 40 * 86_400_000).toISOString(),
        purgeAfter: new Date(Date.now() - 3_600_000).toISOString(),
      });

      const directRestore = await queryAs(
        pool,
        "service_role",
        "UPDATE public.media_assets SET status = 'ready' WHERE id = $1",
        [unknownAsset.id],
      );

      expect(directRestore.code).toBe("23514");

      const tx = await pool.connect();

      try {
        await tx.query("BEGIN");
        await tx.query(
          "ALTER TABLE public.media_uses DROP CONSTRAINT media_use_subject",
        );
        await tx.query(
          "ALTER TABLE public.media_uses DISABLE TRIGGER media_uses_reject_deleted_or_claimed_trg",
        );
        await tx.query(
          `INSERT INTO public.media_uses (tenant_id, asset_id, post_id, content_version, profile_revision_id, release_id, created_by)
           VALUES ($1, $2, NULL, NULL, NULL, NULL, $3)`,
          [tenantA, unknownAsset.id, userStaffA],
        );
        await tx.query("SET LOCAL ROLE service_role");

        const open = await tx.query(
          "SELECT public.open_media_purge_run(300) AS res",
        );

        const token = readText(
          readColumn(open.rows[0], "res", "fencing_token"),
        );

        const claim = await tx.query(
          "SELECT public.claim_media_generation_purges($1::uuid, 50, $2::uuid) AS res",
          [token, tenantA],
        );

        const claimed = purgeClaims(claim.rows[0]).find((c) =>
          c.storage_keys.includes(readText(unknownAsset.masterKey)),
        );

        expect(claimed).toBeUndefined();
      } finally {
        await tx.query("ROLLBACK");
        tx.release();
      }

      const useOnDeleted = await pool.query(`
        SELECT pg_get_triggerdef(t.oid) AS def
          FROM pg_trigger t
          JOIN pg_class c ON c.oid = t.tgrelid
         WHERE c.relname = 'media_uses'
           AND t.tgname = 'media_uses_reject_deleted_or_claimed_trg'
      `);

      expect(useOnDeleted.rows).toHaveLength(1);

      const statusChangers = await pool.query(`
        SELECT n.nspname || '.' || p.proname AS fn
          FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname IN ('public', 'private', 'tenant_guard', 'platform', 'authz')
           AND p.prosrc ~* 'UPDATE\\s+public\\.media_assets[\\s\\S]*?SET[\\s\\S]*?\\bstatus\\s*='
           AND p.prosrc ~* 'status\\s*=\\s*''(ready|uploading|contained)'''
           AND p.proname NOT IN ('publish_media_finalize', 'contain_media_asset')
      `);

      expect(statusChangers.rows).toEqual([]);
    });

    it("Rule 9: Down migration fails closed when purged_at IS NOT NULL, a generation is claimed, or a failure record is open", async () => {
      const rollbackSql = readFileSync(ROLLBACK_PATH, "utf-8").replace(
        /^\\set\s+ON_ERROR_STOP\s+on\r?\n/m,
        "",
      );

      expect(readFileSync(MIGRATION_PATH, "utf-8")).toContain(
        "SET LOCAL lock_timeout = '5s'",
      );

      const open = await queryAs(
        pool,
        "service_role",
        "SELECT public.open_media_purge_run(300) AS res",
      );

      const token = readText(readColumn(open.rows[0], "res", "fencing_token"));

      const failedAsset = await insertAsset({
        status: "deleted",
        contentHash: "6".repeat(64),
        generation: randomUUID(),
        deletedAt: new Date(Date.now() - 40 * 86_400_000).toISOString(),
        purgeAfter: new Date(Date.now() - 3_600_000).toISOString(),
      });

      const claim = await queryAs(
        pool,
        "service_role",
        "SELECT public.claim_media_generation_purges($1::uuid, 50, $2::uuid) AS res",
        [token, tenantA],
      );

      const claimId = readRequiredRow(
        purgeClaims(claim.rows[0]).find((c) =>
          c.storage_keys.includes(readText(failedAsset.masterKey)),
        ),
      ).claim_id;

      const tx = await pool.connect();

      try {
        await expect(tx.query(rollbackSql)).rejects.toMatchObject({
          code: "23514",
        });
      } finally {
        await tx.query("ROLLBACK").catch(() => undefined);
        tx.release();
      }

      await queryAs(
        pool,
        "service_role",
        "SELECT public.complete_media_purge_claim($1::uuid, $2::uuid, 'failed', 'storage_remove_failed')",
        [token, claimId],
      );
    });

    it("Fix round Note 1: publish_media_finalize fences on expected master_key so an overtaken finalize cannot publish another attempt's generation", async () => {
      const asset = await insertAsset({ status: "uploading" });
      const hash = "a1".repeat(32);
      const gen1 = randomUUID();
      const gen2 = randomUUID();
      const key1 = `${tenantA}/${hash}/${gen1}`;
      const key2 = `${tenantA}/${hash}/${gen2}`;

      const d1 = await queryAs(
        pool,
        "service_role",
        `SELECT public.declare_media_finalize(
           $1::uuid, $2::uuid, $3, $4, $5::jsonb, 'image/jpeg', 1000, 320, 240, now()
         ) AS res`,
        [
          tenantA,
          asset.id,
          hash,
          key1,
          JSON.stringify({
            w320: {
              key: `${key1}-w320`,
              width: 320,
              height: 240,
              byte_size: 400,
              mime_type: "image/jpeg",
            },
          }),
        ],
      );

      expect(readText(readColumn(d1.rows[0], "res", "outcome"))).toBe(
        "declared",
      );

      const d2 = await queryAs(
        pool,
        "service_role",
        `SELECT public.declare_media_finalize(
           $1::uuid, $2::uuid, $3, $4, $5::jsonb, 'image/jpeg', 1000, 320, 240, now()
         ) AS res`,
        [
          tenantA,
          asset.id,
          hash,
          key2,
          JSON.stringify({
            w320: {
              key: `${key2}-w320`,
              width: 320,
              height: 240,
              byte_size: 400,
              mime_type: "image/jpeg",
            },
          }),
        ],
      );

      expect(readText(readColumn(d2.rows[0], "res", "outcome"))).toBe(
        "declared",
      );

      const stalePublish = await queryAs(
        pool,
        "service_role",
        `SELECT public.publish_media_finalize($1::uuid, $2::uuid, $3, now(), $4) AS res`,
        [tenantA, asset.id, hash, key1],
      );

      expect(stalePublish.code, stalePublish.message).toBeNull();
      expect(readText(readColumn(stalePublish.rows[0], "res", "outcome"))).toBe(
        "mismatch",
      );

      const stillUploading = await pool.query(
        "SELECT status, master_key FROM public.media_assets WHERE id = $1",
        [asset.id],
      );

      expect(readColumn(stillUploading.rows[0], "status")).toBe("uploading");
      expect(readColumn(stillUploading.rows[0], "master_key")).toBe(key2);

      const validPublish = await queryAs(
        pool,
        "service_role",
        `SELECT public.publish_media_finalize($1::uuid, $2::uuid, $3, now(), $4) AS res`,
        [tenantA, asset.id, hash, key2],
      );

      expect(validPublish.code, validPublish.message).toBeNull();
      expect(readText(readColumn(validPublish.rows[0], "res", "outcome"))).toBe(
        "published",
      );
    });

    it("Fix round Note 2: no orphan generation rows on missing/ready/terminal declare, uploading retry resumes own generation, and superseded holderless generations are purgeable", async () => {
      const hashNoOrphan = "b2".repeat(32);
      const genMissing = randomUUID();
      const keyMissing = `${tenantA}/${hashNoOrphan}/${genMissing}`;

      const missingDecl = await queryAs(
        pool,
        "service_role",
        `SELECT public.declare_media_finalize(
           $1::uuid, $2::uuid, $3, $4, '{}'::jsonb, 'image/jpeg', 1000, 320, 240, now()
         ) AS res`,
        [tenantA, randomUUID(), hashNoOrphan, keyMissing],
      );

      expect(readText(readColumn(missingDecl.rows[0], "res", "outcome"))).toBe(
        "missing",
      );

      const readyAsset = await insertAsset({
        status: "ready",
        contentHash: "b3".repeat(32),
        generation: randomUUID(),
      });

      const genReady = randomUUID();
      const keyReady = `${tenantA}/${hashNoOrphan}/${genReady}`;

      const readyDecl = await queryAs(
        pool,
        "service_role",
        `SELECT public.declare_media_finalize(
           $1::uuid, $2::uuid, $3, $4, '{}'::jsonb, 'image/jpeg', 1000, 320, 240, now()
         ) AS res`,
        [tenantA, readyAsset.id, hashNoOrphan, keyReady],
      );

      expect(readText(readColumn(readyDecl.rows[0], "res", "outcome"))).toBe(
        "ready",
      );

      const deletedAsset = await insertAsset({
        status: "deleted",
        contentHash: "b4".repeat(32),
        generation: randomUUID(),
        deletedAt: new Date().toISOString(),
        purgeAfter: new Date(Date.now() + 86_400_000).toISOString(),
      });

      const genTerm = randomUUID();
      const keyTerm = `${tenantA}/${hashNoOrphan}/${genTerm}`;

      const termDecl = await queryAs(
        pool,
        "service_role",
        `SELECT public.declare_media_finalize(
           $1::uuid, $2::uuid, $3, $4, '{}'::jsonb, 'image/jpeg', 1000, 320, 240, now()
         ) AS res`,
        [tenantA, deletedAsset.id, hashNoOrphan, keyTerm],
      );

      expect(readText(readColumn(termDecl.rows[0], "res", "outcome"))).toBe(
        "terminal",
      );

      const orphans = await pool.query(
        `SELECT generation FROM public.media_storage_generations
          WHERE tenant_id = $1 AND content_hash = $2`,
        [tenantA, hashNoOrphan],
      );

      expect(orphans.rows).toEqual([]);

      const retryAsset = await insertAsset({ status: "uploading" });
      const retryHash = "b5".repeat(32);
      const genA = randomUUID();
      const keyA = `${tenantA}/${retryHash}/${genA}`;
      await queryAs(
        pool,
        "service_role",
        `SELECT public.declare_media_finalize(
           $1::uuid, $2::uuid, $3, $4, $5::jsonb, 'image/jpeg', 1000, 320, 240, now()
         )`,
        [
          tenantA,
          retryAsset.id,
          retryHash,
          keyA,
          JSON.stringify({
            w320: {
              key: `${keyA}-w320`,
              width: 320,
              height: 240,
              byte_size: 400,
              mime_type: "image/jpeg",
            },
          }),
        ],
      );

      const resolved = await queryAs(
        pool,
        "service_role",
        `SELECT public.resolve_media_finalize_generation($1::uuid, $2::uuid, $3) AS res`,
        [tenantA, retryAsset.id, retryHash],
      );

      const resolvedRes = readRow(readColumn(resolved.rows[0], "res"));

      expect(resolvedRes.generation).toBe(genA);

      const genB = randomUUID();
      const keyB = `${tenantA}/${retryHash}/${genB}`;
      await queryAs(
        pool,
        "service_role",
        `SELECT public.declare_media_finalize(
           $1::uuid, $2::uuid, $3, $4, $5::jsonb, 'image/jpeg', 1000, 320, 240, now()
         )`,
        [
          tenantA,
          retryAsset.id,
          retryHash,
          keyB,
          JSON.stringify({
            w320: {
              key: `${keyB}-w320`,
              width: 320,
              height: 240,
              byte_size: 400,
              mime_type: "image/jpeg",
            },
          }),
        ],
      );
      await pool.query(
        `UPDATE public.media_storage_generations
            SET created_at = clock_timestamp() - interval '2 hours'
          WHERE tenant_id = $1 AND content_hash = $2 AND generation = $3`,
        [tenantA, retryHash, genA],
      );

      const open = await queryAs(
        pool,
        "service_role",
        "SELECT public.open_media_purge_run(300) AS res",
      );

      const token = readText(readColumn(open.rows[0], "res", "fencing_token"));

      const claims = await queryAs(
        pool,
        "service_role",
        "SELECT public.claim_media_generation_purges($1::uuid, 50, $2::uuid) AS res",
        [token, tenantA],
      );

      const claimed = purgeClaims(claims.rows[0]);

      expect(claimed.some((c) => c.storage_keys.includes(keyA))).toBe(true);
    });

    it("Fix round Note 3: skipped shared generations never starve p_limit for newer purgeable generations", async () => {
      const tenantNote3 = randomUUID();
      await pool.query(
        `INSERT INTO public.tenants (id, name, slug, status)
         VALUES ($1, 'Note3 Org', $2, 'active')`,
        [tenantNote3, `note3-${tenantNote3.slice(0, 8)}`],
      );

      try {
        for (let i = 0; i < 3; i += 1) {
          const sharedHash = `c${i}`.repeat(32);
          const sharedGen = randomUUID();
          await insertAsset({
            tenantId: tenantNote3,
            status: "ready",
            contentHash: sharedHash,
            generation: sharedGen,
          });
          await insertAsset({
            tenantId: tenantNote3,
            status: "deleted",
            contentHash: sharedHash,
            generation: sharedGen,
            deletedAt: new Date(Date.now() - 40 * 86_400_000).toISOString(),
            purgeAfter: new Date(Date.now() - 5 * 86_400_000).toISOString(),
          });
          await pool.query(
            `UPDATE public.media_storage_generations
                SET created_at = clock_timestamp() - interval '90 days' + make_interval(mins => $1)
              WHERE tenant_id = $2 AND content_hash = $3 AND generation = $4`,
            [i, tenantNote3, sharedHash, sharedGen],
          );
        }

        const freshHash = "cf".repeat(32);
        const freshGen = randomUUID();

        const freshEligible = await insertAsset({
          tenantId: tenantNote3,
          status: "deleted",
          contentHash: freshHash,
          generation: freshGen,
          deletedAt: new Date(Date.now() - 40 * 86_400_000).toISOString(),
          purgeAfter: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        });

        const open = await queryAs(
          pool,
          "service_role",
          "SELECT public.open_media_purge_run(300) AS res",
        );

        const token = readText(
          readColumn(open.rows[0], "res", "fencing_token"),
        );

        const res = await queryAs(
          pool,
          "service_role",
          "SELECT public.claim_media_generation_purges($1::uuid, 2, $2::uuid) AS res",
          [token, tenantNote3],
        );

        const claims = purgeClaims(res.rows[0]);

        expect(claims).toHaveLength(1);
        expect(readRequiredRow(claims[0]).storage_keys).toContain(
          readText(freshEligible.masterKey),
        );
      } finally {
        await pool.query(
          "DELETE FROM public.media_purge_claims WHERE tenant_id = $1",
          [tenantNote3],
        );
        await pool.query(
          "DELETE FROM public.media_assets WHERE tenant_id = $1",
          [tenantNote3],
        );
        await pool.query(
          "DELETE FROM public.media_storage_generations WHERE tenant_id = $1",
          [tenantNote3],
        );
        await pool.query("DELETE FROM public.tenants WHERE id = $1", [
          tenantNote3,
        ]);
      }
    });

    it("Fix round Note 8: deleting a failed asset with a claimed generation raises 55P03 and deleting an already-purged failed asset succeeds keeping purged_at", async () => {
      const claimedFailed = await insertAsset({
        status: "failed",
        contentHash: "e1".repeat(32),
        generation: randomUUID(),
        failedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
        uploadTokenExpiresAt: new Date(
          Date.now() - 2 * 3_600_000,
        ).toISOString(),
      });

      const purgedFailed = await insertAsset({
        status: "failed",
        contentHash: "e2".repeat(32),
        generation: randomUUID(),
        failedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
        uploadTokenExpiresAt: new Date(
          Date.now() - 2 * 3_600_000,
        ).toISOString(),
      });

      const open = await queryAs(
        pool,
        "service_role",
        "SELECT public.open_media_purge_run(300) AS res",
      );

      const token = readText(readColumn(open.rows[0], "res", "fencing_token"));

      const claimRes = await queryAs(
        pool,
        "service_role",
        "SELECT public.claim_media_generation_purges($1::uuid, 50, $2::uuid) AS res",
        [token, tenantA],
      );

      const claims = purgeClaims(claimRes.rows[0]);

      const purgedClaim = claims.find((c) =>
        c.storage_keys.includes(readText(purgedFailed.masterKey)),
      );

      expect(purgedClaim).toBeDefined();
      await queryAs(
        pool,
        "service_role",
        "SELECT public.complete_media_purge_claim($1::uuid, $2::uuid, 'purged', NULL)",
        [token, readRequiredRow(purgedClaim).claim_id],
      );

      await expect(
        pool.query(
          `UPDATE public.media_assets
              SET status = 'deleted', deleted_at = now(), purge_after = now() + interval '35 days'
            WHERE id = $1`,
          [claimedFailed.id],
        ),
      ).rejects.toMatchObject({ code: "55P03" });

      const delPurged = await pool.query(
        `UPDATE public.media_assets
            SET status = 'deleted', deleted_at = now(), purge_after = now() + interval '35 days'
          WHERE id = $1
          RETURNING status, purged_at`,
        [purgedFailed.id],
      );

      expect(readColumn(delPurged.rows[0], "status")).toBe("deleted");
      expect(readColumn(delPurged.rows[0], "purged_at")).not.toBeNull();
    });

    it("Fix round Note 9: open_media_purge_run records a superseded running run as failed with failure_code, never completed", async () => {
      const open1 = await queryAs(
        pool,
        "service_role",
        "SELECT public.open_media_purge_run(300) AS res",
      );

      const run1Id = readText(readColumn(open1.rows[0], "res", "run_id"));

      await queryAs(
        pool,
        "service_role",
        "SELECT public.open_media_purge_run(300) AS res",
      );

      const run1 = await pool.query(
        "SELECT status, finished_at, failure_code FROM public.media_purge_runs WHERE id = $1",
        [run1Id],
      );

      expect(readColumn(run1.rows[0], "status")).toBe("failed");
      expect(readColumn(run1.rows[0], "finished_at")).not.toBeNull();
      expect(readColumn(run1.rows[0], "failure_code")).toBe(
        "superseded_while_running",
      );
    });

    it("Fix round Note 5: declare_media_finalize refuses variant keys outside <tenant_id>/<content_hash>", async () => {
      const asset = await insertAsset({ status: "uploading" });
      const hash = "f1".repeat(32);
      const gen = randomUUID();
      const masterKey = `${tenantA}/${hash}/${gen}`;

      const badVariant = await queryAs(
        pool,
        "service_role",
        `SELECT public.declare_media_finalize(
           $1::uuid, $2::uuid, $3, $4, $5::jsonb, 'image/jpeg', 1000, 320, 240, now()
         )`,
        [
          tenantA,
          asset.id,
          hash,
          masterKey,
          JSON.stringify({
            w320: {
              key: `${tenantB}/${hash}/${gen}-w320`,
              width: 320,
              height: 240,
              byte_size: 400,
              mime_type: "image/jpeg",
            },
          }),
        ],
      );

      expect(badVariant.code).toBe("22023");
    });

    async function rpc(statement: string, params: unknown[] = []) {
      const result = await queryAs(pool, "service_role", statement, params);
      expect(result.code, result.message).toBeNull();

      return readRequiredRow(result.rows[0]).res;
    }

    const runRecord = z.looseObject({
      run_id: z.string(),
      fencing_token: z.string(),
    });

    const purgeBatch = z.looseObject({ claims: claimList });
    const finalizeResult = z.looseObject({ outcome: z.string() });

    const openRun = () =>
      rpc("SELECT public.open_media_purge_run(300) AS res").then((result) =>
        runRecord.parse(result),
      );

    type Claim = z.infer<typeof claimList>[number];

    const claimGenerations = (token: string, limit: number) =>
      rpc("SELECT public.claim_media_generation_purges($1, $2, $3) AS res", [
        token,
        limit,
        tenantB,
      ]).then((result) => purgeBatch.parse(result));

    const complete = (token: string, claim: Claim, failed = false) =>
      rpc("SELECT public.complete_media_purge_claim($1, $2, $3, $4) AS res", [
        token,
        claim.claim_id,
        failed ? "failed" : "purged",
        failed ? "invalid_storage_key_prefix" : null,
      ]);

    it("round 2: four-argument publication belongs only to the legacy master", async () => {
      const legacy = await insertAsset({
        status: "uploading",
        generation: null,
      });

      const current = await insertAsset({ status: "uploading" });

      const publishLegacy = (id: string) =>
        rpc("SELECT public.publish_media_finalize($1,$2,$3,now()) AS res", [
          tenantA,
          id,
          legacy.hash,
        ]).then((result) => finalizeResult.parse(result));

      expect((await publishLegacy(legacy.id)).outcome).toBe("published");
      expect((await publishLegacy(legacy.id)).outcome).toBe("ready");
      expect((await publishLegacy(current.id)).outcome).toBe("mismatch");
      expect(
        (
          await pool.query(
            "SELECT status FROM public.media_assets WHERE id=$1",
            [current.id],
          )
        ).rows,
      ).toEqual([{ status: "uploading" }]);
    });

    it("round 2: the ready answer requires the verified winning key", async () => {
      const asset = await insertAsset({ status: "uploading" });

      const publish = (key: string) =>
        rpc("SELECT public.publish_media_finalize($1,$2,$3,now(),$4) AS res", [
          tenantA,
          asset.id,
          asset.hash,
          key,
        ]).then((result) => finalizeResult.parse(result));

      expect((await publish(readText(asset.masterKey))).outcome).toBe(
        "published",
      );
      expect((await publish(readText(asset.masterKey))).outcome).toBe("ready");

      const overtaken = await publish(
        `${tenantA}/${asset.hash}/${randomUUID()}`,
      );

      expect(overtaken).toEqual({ outcome: "mismatch", status: "ready" });
      await expect(
        rpc("SELECT public.publish_media_finalize($1,$2,$3,now()) AS res", [
          tenantA,
          asset.id,
          asset.hash,
        ]).then((result) => finalizeResult.parse(result)),
      ).resolves.toEqual({ outcome: "mismatch", status: "ready" });
    });

    it("round 2: a later sweep removes a late write to an old generation that lost its last holder", async () => {
      const asset = await insertAsset({
        tenantId: tenantB,
        status: "uploading",
        generation: null,
      });

      const key = readText(asset.masterKey);
      await pool.query(
        "UPDATE public.media_storage_generations SET created_at=clock_timestamp()-interval '1 day' WHERE master_key=$1",
        [key],
      );
      const nextKey = `${key}/${randomUUID()}`;
      expect(
        (
          await rpc(
            "SELECT public.declare_media_finalize($1,$2,$3,$4,'{}'::jsonb,'image/jpeg',1000,320,240,now()) AS res",
            [tenantB, asset.id, asset.hash, nextKey],
          ).then((result) => finalizeResult.parse(result))
        ).outcome,
      ).toBe("declared");

      const directory = await mkdtemp(path.join(tmpdir(), "media-purge-"));
      const object = path.join(directory, "master");

      const sweep = async () => {
        const run = await openRun();
        const { claims } = await claimGenerations(run.fencing_token, 50);
        const claim = claims.find((c) => c.storage_keys.includes(key));

        if (claim) {
          await rm(object, { force: true });
        }

        const reads = await Promise.allSettled(claim ? [readFile(object)] : []);

        expect(reads).toMatchObject(
          claim ? [{ status: "rejected", reason: { code: "ENOENT" } }] : [],
        );

        if (claim) {
          await complete(run.fencing_token, claim);
        }

        return Boolean(claim);
      };

      try {
        await expect(sweep()).resolves.toBe(true);
        await expect(sweep()).resolves.toBe(false);
        await writeFile(object, "bytes from the overtaken upload");
        await expect(readFile(object, "utf-8")).resolves.toBe(
          "bytes from the overtaken upload",
        );

        const fence = await pool.query(
          "UPDATE public.media_storage_generations SET claimed_at=clock_timestamp()-interval '2 hours' WHERE master_key=$1 RETURNING id",
          [key],
        );

        expect(fence.rowCount).toBe(1);
        await expect(sweep()).resolves.toBe(true);
        await expect(readFile(object)).rejects.toMatchObject({
          code: "ENOENT",
        });
        expect(
          (
            await pool.query(
              "SELECT state FROM public.media_storage_generations WHERE master_key=$1",
              [key],
            )
          ).rows,
        ).toEqual([{ state: "purged" }]);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });

    it("round 2: fifty failed keys cannot consume the next batch ahead of a never-tried key", async () => {
      await pool.query(
        `INSERT INTO public.media_storage_generations
        (tenant_id,content_hash,master_key,created_at)
        SELECT $1,repeat(md5(i::text),2),'invalid/' || i,clock_timestamp()-interval '3 days'
        FROM generate_series(1,50) i`,
        [tenantB],
      );
      const first = await openRun();
      const batch = await claimGenerations(first.fencing_token, 50);
      expect(batch.claims).toHaveLength(50);

      for (const claim of batch.claims) {
        await complete(first.fencing_token, claim, true);
      }

      await rpc(
        "SELECT public.finish_media_purge_run($1,'completed',$2::jsonb,null) AS res",
        [first.fencing_token, JSON.stringify({ failedStorageCalls: 50 })],
      );
      expect(
        (
          await pool.query(
            "SELECT failed_storage_calls FROM public.media_purge_runs WHERE id=$1",
            [first.run_id],
          )
        ).rows,
      ).toEqual([{ failed_storage_calls: 50 }]);
      const freshKey = `${tenantB}/${"f".repeat(64)}`;
      await pool.query(
        `INSERT INTO public.media_storage_generations
        (tenant_id,content_hash,master_key,created_at) VALUES ($1,$2,$3,clock_timestamp()-interval '2 days')`,
        [tenantB, "f".repeat(64), freshKey],
      );
      await pool.query(
        "UPDATE public.media_storage_generations SET claimed_at=clock_timestamp()-interval '1 day' WHERE tenant_id=$1 AND last_failed_at IS NOT NULL",
        [tenantB],
      );
      const next = await openRun();
      const fresh = await claimGenerations(next.fencing_token, 1);
      expect(fresh.claims).toHaveLength(1);
      expect(readRequiredRow(fresh.claims[0]).storage_keys).toContain(freshKey);
    });

    it("records the version of the application that finished a purge, and none for an earlier application", async () => {
      const finish = async (counts: JsonBodyObject) => {
        const run = await openRun();
        await rpc(
          "SELECT public.finish_media_purge_run($1,'completed',$2::jsonb,null) AS res",
          [run.fencing_token, JSON.stringify(counts)],
        );

        const { rows } = await pool.query<{
          status: string;
          purged_count: number;
          app_profile: number | null;
        }>(
          "SELECT status, purged_count, app_profile FROM public.media_purge_runs WHERE id=$1",
          [run.run_id],
        );

        return rows;
      };

      await expect(finish({ purged: 2, appProfile: 3 })).resolves.toEqual([
        { status: "completed", purged_count: 2, app_profile: 3 },
      ]);
      await expect(finish({ purged: 2 })).resolves.toEqual([
        { status: "completed", purged_count: 2, app_profile: null },
      ]);
    });

    it("round 2: a finisher blocked behind takeover cannot overwrite the superseded history", async () => {
      const run = await openRun();
      const opener = await pool.connect();
      const finisher = await pool.connect();

      try {
        await opener.query("BEGIN");
        await opener.query("SET LOCAL ROLE service_role");
        await opener.query("SELECT public.open_media_purge_run(300)");
        await finisher.query("BEGIN");
        await finisher.query("SET LOCAL ROLE service_role");
        await finisher.query("SET LOCAL statement_timeout='10s'");

        const pid = readInteger(
          readColumn(
            (await finisher.query("SELECT pg_backend_pid() AS pid")).rows[0],
            "pid",
          ),
        );

        const finishing = (async () => {
          try {
            await finisher.query(
              "SELECT public.finish_media_purge_run($1,'completed','{}',null)",
              [run.fencing_token],
            );

            return "completed";
          } catch (error) {
            return isRecord(error) ? error.code : undefined;
          }
        })();

        await expect
          .poll(async () =>
            readInteger(
              readColumn(
                (
                  await pool.query(
                    "SELECT cardinality(pg_blocking_pids($1)) AS blockers",
                    [pid],
                  )
                ).rows[0],
                "blockers",
              ),
            ),
          )
          .toBeGreaterThan(0);
        await opener.query("COMMIT");
        await expect(finishing).resolves.toBe("40001");
        expect(
          (
            await pool.query(
              "SELECT status,failure_code FROM public.media_purge_runs WHERE id=$1",
              [run.run_id],
            )
          ).rows,
        ).toEqual([
          { status: "failed", failure_code: "superseded_while_running" },
        ]);
      } finally {
        await opener.query("ROLLBACK");
        await finisher.query("ROLLBACK");
        opener.release();
        finisher.release();
      }
    });

    it("notes: a failed generation still gets a claim while never-tried generations fill every batch, and a clean pass clears its failure", async () => {
      const failedHash = "e".repeat(64);
      const failedKey = `${tenantB}/${failedHash}`;
      await pool.query(
        `INSERT INTO public.media_storage_generations
        (tenant_id,content_hash,master_key,created_at,last_failed_at,last_failure_code)
        VALUES ($1,$2,$3,clock_timestamp()-interval '30 days',clock_timestamp()-interval '1 day','storage_purge_failed')`,
        [tenantB, failedHash, failedKey],
      );

      const inflow = await pool.query<{ master_key: string }>(
        `INSERT INTO public.media_storage_generations
        (tenant_id,content_hash,master_key,created_at)
        SELECT $1::uuid,s.h,$1::text || '/' || s.h,clock_timestamp()-interval '3 days'
          FROM (SELECT repeat(md5('notes-inflow-' || i),2) AS h FROM generate_series(1,50) i) s
        RETURNING master_key`,
        [tenantB],
      );

      const inflowKeys = new Set(inflow.rows.map((row) => row.master_key));
      expect(inflowKeys.size).toBe(50);

      const run = await openRun();
      const { claims } = await claimGenerations(run.fencing_token, 50);
      expect(claims).toHaveLength(50);

      const failedClaim = claims.find((c) =>
        c.storage_keys.includes(failedKey),
      );

      expect(failedClaim).toBeDefined();
      expect(
        claims.filter(
          (c) =>
            c.storage_keys[0] !== undefined &&
            inflowKeys.has(c.storage_keys[0]),
        ).length,
      ).toBeGreaterThanOrEqual(40);

      await complete(run.fencing_token, readRequiredRow(failedClaim));
      expect(
        (
          await pool.query(
            `SELECT state,last_failure_code,last_failed_at,claimed_at IS NOT NULL AS fenced
               FROM public.media_storage_generations WHERE master_key=$1`,
            [failedKey],
          )
        ).rows,
      ).toEqual([
        {
          state: "active",
          last_failure_code: null,
          last_failed_at: null,
          fenced: true,
        },
      ]);
    });

    it("notes: an earlier build's legacy declaration is not refused between the passes of a generation that lost its last holder", async () => {
      const hash = "7".repeat(64);

      const lost = await insertAsset({
        tenantId: tenantB,
        status: "uploading",
        contentHash: hash,
        generation: null,
      });

      const key = readText(lost.masterKey);
      expect(key).toBe(`${tenantB}/${hash}`);
      await pool.query(
        "UPDATE public.media_storage_generations SET created_at=clock_timestamp()-interval '1 day' WHERE master_key=$1",
        [key],
      );

      const declare = (assetId: string, masterKey: string) =>
        rpc(
          "SELECT public.declare_media_finalize($1,$2,$3,$4,'{}'::jsonb,'image/jpeg',1000,320,240,now()) AS res",
          [tenantB, assetId, hash, masterKey],
        ).then((result) => finalizeResult.parse(result));

      expect((await declare(lost.id, `${key}/${randomUUID()}`)).outcome).toBe(
        "declared",
      );

      const first = await openRun();

      const firstClaim = (
        await claimGenerations(first.fencing_token, 50)
      ).claims.find((c) => c.storage_keys.includes(key));

      expect(firstClaim).toBeDefined();
      await complete(first.fencing_token, readRequiredRow(firstClaim));

      const earlier = await insertAsset({
        tenantId: tenantB,
        status: "uploading",
        contentHash: null,
      });

      expect((await declare(earlier.id, key)).outcome).toBe("declared");
      expect(
        (
          await pool.query(
            "SELECT state,claimed_at FROM public.media_storage_generations WHERE master_key=$1",
            [key],
          )
        ).rows,
      ).toEqual([{ state: "active", claimed_at: null }]);
      expect(
        (
          await rpc(
            "SELECT public.publish_media_finalize($1,$2,$3,now()) AS res",
            [tenantB, earlier.id, hash],
          ).then((result) => finalizeResult.parse(result))
        ).outcome,
      ).toBe("published");

      const second = await openRun();
      expect(
        (await claimGenerations(second.fencing_token, 50)).claims.some((c) =>
          c.storage_keys.includes(key),
        ),
      ).toBe(false);
    });
  },
);
