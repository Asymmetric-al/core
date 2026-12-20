import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import {
  readColumn,
  readRequiredRow,
  readText,
} from "../../../fixtures/pg-results";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

type Claim = {
  claim_id: string;
  content_hash: string;
  storage_keys: string[];
  deleted_count: number;
  declared_failed_count: number;
};

type Batch = {
  scanned: number;
  skipped_live_use: number;
  skipped_shared: number;
  claims: Claim[];
};

type Stored = { hash: string; generation: string; masterKey: string };

const randomHash = () =>
  `${randomUUID()}${randomUUID()}`.replaceAll("-", "").slice(0, 64);

describe.skipIf(!ADMIN_URL)(
  "AL-2679 clause 1099: the delayed purge keeps a storage generation another asset of the organization still holds under the same hash, and claims it once every holder is deleted and due (real stack, the purge commands called as service_role)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const inTransaction = async (body: (tenant: string) => Promise<void>) => {
      const tenant = randomUUID();
      await db.query("begin");

      try {
        await db.query(
          `insert into public.tenants (id, name, slug, status)
           values ($1, $2, $3, 'active')`,
          [
            tenant,
            `Shared generation ${tenant.slice(0, 8)}`,
            `mp-shared-${tenant.slice(0, 8)}`,
          ],
        );
        await body(tenant);
      } finally {
        await db.query("rollback");
      }
    };

    const asService = async <T>(sql: string, params: unknown[] = []) => {
      await db.query("savepoint service");

      try {
        await db.query("set local role service_role");
        const { rows } = await db.query<{ res: T }>(sql, params);
        await db.query("reset role");
        await db.query("release savepoint service");

        return readRequiredRow(rows[0]).res;
      } catch (error) {
        await db.query("rollback to savepoint service");
        throw error;
      }
    };

    const insertAsset = async (
      tenant: string,
      status: "ready" | "contained" | "uploading" | "deleted",
      stored: Stored,
    ) => {
      const id = randomUUID();
      await db.query(
        `insert into public.media_assets (
           id, tenant_id, status, declared_byte_size, declared_mime_type,
           mime_type, content_hash, generation, master_key, variants,
           byte_size, width, height, deleted_at, purge_after
         ) values (
           $1, $2, $3, 2048, 'image/jpeg', 'image/jpeg', $4, $5, $6, $7::jsonb,
           2048, 640, 480,
           case when $3 = 'deleted' then now() - interval '40 days' end,
           case when $3 = 'deleted' then now() - interval '5 days' end
         )`,
        [
          id,
          tenant,
          status,
          stored.hash,
          stored.generation,
          stored.masterKey,
          JSON.stringify({ w320: { key: `${stored.masterKey}-w320` } }),
        ],
      );
      await db.query(
        `insert into public.media_storage_generations (
           tenant_id, content_hash, generation, master_key, variants, state
         ) values ($1, $2, $3, $4, $5::jsonb, 'active')
         on conflict (tenant_id, content_hash, generation) do nothing`,
        [
          tenant,
          stored.hash,
          stored.generation,
          stored.masterKey,
          JSON.stringify({ w320: { key: `${stored.masterKey}-w320` } }),
        ],
      );

      return id;
    };

    const deleteAndMakeDue = (asset: string) =>
      db.query(
        `update public.media_assets
            set status = 'deleted',
                deleted_at = now() - interval '40 days',
                purge_after = now() - interval '5 days'
          where id = $1`,
        [asset],
      );

    const stored = (tenant: string, hash = randomHash()): Stored => {
      const generation = randomUUID();

      return {
        hash,
        generation,
        masterKey: `${tenant}/${hash}/${generation}`,
      };
    };

    const generationState = async (tenant: string, of: Stored) =>
      (
        await db.query(
          `select state from public.media_storage_generations
            where tenant_id = $1 and content_hash = $2 and generation = $3`,
          [tenant, of.hash, of.generation],
        )
      ).rows.map((row) => readText(readColumn(row, "state")));

    const claimRowsFor = async (tenant: string, of: Stored) =>
      (
        await db.query<{ storage_keys: string[] }>(
          `select c.storage_keys from public.media_purge_claims as c
             join public.media_storage_generations as g on g.id = c.generation_id
            where c.tenant_id = $1 and g.content_hash = $2 and g.generation = $3`,
          [tenant, of.hash, of.generation],
        )
      ).rows;

    const openRun = async () =>
      (
        await asService<{ fencing_token: string }>(
          "select public.open_media_purge_run(300) as res",
        )
      ).fencing_token;

    const claim = (token: string, tenant: string) =>
      asService<Batch>(
        "select public.claim_media_generation_purges($1::uuid, 50, $2::uuid) as res",
        [token, tenant],
      );

    it.each(["ready", "contained", "uploading"] as const)(
      "claims nothing while a %s asset holds the generation of a deleted and due asset, claims the same hash's other generation in that batch, and claims the shared one once its holder is deleted and due too",
      (holderStatus) =>
        inTransaction(async (tenant) => {
          const shared = stored(tenant);
          const otherGeneration = stored(tenant, shared.hash);
          await insertAsset(tenant, "deleted", shared);
          const holder = await insertAsset(tenant, holderStatus, shared);
          await insertAsset(tenant, "deleted", otherGeneration);
          const token = await openRun();

          const first = await claim(token, tenant);
          expect(
            first.claims.flatMap((c) => c.storage_keys),
            "the held generation's objects stay unclaimed",
          ).not.toContain(shared.masterKey);
          expect(first.claims.map((c) => c.storage_keys)).toEqual([
            [otherGeneration.masterKey, `${otherGeneration.masterKey}-w320`],
          ]);
          await expect(generationState(tenant, shared)).resolves.toEqual([
            "active",
          ]);
          await expect(claimRowsFor(tenant, shared)).resolves.toEqual([]);

          await deleteAndMakeDue(holder);
          const second = await claim(token, tenant);
          expect(second.claims).toHaveLength(1);
          expect(second.claims[0]).toMatchObject({
            content_hash: shared.hash,
            storage_keys: [shared.masterKey, `${shared.masterKey}-w320`],
            deleted_count: 2,
            declared_failed_count: 0,
          });
          await expect(generationState(tenant, shared)).resolves.toEqual([
            "claimed",
          ]);
          await expect(claimRowsFor(tenant, shared)).resolves.toHaveLength(1);
        }),
    );
  },
);
