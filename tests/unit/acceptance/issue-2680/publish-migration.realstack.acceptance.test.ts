import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, migration } from "./harness";
import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import { ROOT, Replay } from "../issue-2674/privileges-harness";
import { readColumn, readRequiredRow } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

function checkBlockOf(text: string) {
  const lines = text.split("\n");
  const start = lines.indexOf("-- Check begins");
  const end = lines.indexOf("-- Check ends");

  if (start === -1 || end < start) {
    throw new Error("missing Check block in migration header");
  }

  return lines
    .slice(start + 1, end)
    .map((line) => line.replace(/^-- ?/, ""))
    .join("\n")
    .trim();
}

function rollbackFilePath() {
  const migDir = path.join(ROOT, "supabase/migrations");

  const found = readdirSync(migDir).filter((f) =>
    /^rollback_\d{14}_wp7_3_publish\.sql$/.test(f),
  );

  expect(
    found,
    "expected one standalone rollback_<version>_wp7_3_publish.sql file",
  ).toHaveLength(1);

  return path.join(migDir, found[0]!);
}

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 pull request 3: publish migrations replay, M1 upfront NOWAIT locks, Recovery checks, second-run failure and M2 standalone rollback (real stack)",
  () => {
    let replay: Replay;
    let tablesFile: string;
    let commandsFile: string;
    let tablesVersion: string;
    let commandsVersion: string;
    let tablesSql: string;
    let commandsSql: string;

    beforeAll(async () => {
      tablesFile = migration("_wp7_3_publish_tables");
      commandsFile = migration("_wp7_3_publish_commands");
      tablesSql = readFileSync(tablesFile, "utf-8");
      commandsSql = readFileSync(commandsFile, "utf-8");
      tablesVersion = /(\d{14})_/.exec(tablesFile)![1]!;
      commandsVersion = /(\d{14})_/.exec(commandsFile)![1]!;
      replay = new Replay(ADMIN_URL, false);
      await replay.build((file) => file >= tablesVersion);
    }, 600_000);

    afterAll(async () => {
      await replay?.close();
    });

    it("M1: T and C take every required table lock NOWAIT in one retry loop at start, stop with 55P03 when busy, never escalate locks after $locks$, and never deadlock a live writer", async () => {
      expect(tablesSql).toContain("DO $locks$");
      expect(tablesSql).toContain("wp7_3_publish_tables_busy");
      expect(tablesSql).toContain("NOWAIT");
      expect(commandsSql).toContain("DO $locks$");
      expect(commandsSql).toContain("wp7_3_publish_commands_busy");
      expect(commandsSql).toContain("NOWAIT");

      const lockRank: Record<string, number> = {
        AccessShareLock: 1,
        RowShareLock: 2,
        RowExclusiveLock: 3,
        ShareUpdateExclusiveLock: 4,
        ShareLock: 5,
        ShareRowExclusiveLock: 6,
        ExclusiveLock: 7,
        AccessExclusiveLock: 8,
      };

      const readHeldLocks = async (client: Client) => {
        const res = await client.query<{ rel: string; mode: string }>(
          `SELECT n.nspname || '.' || c.relname AS rel, l.mode
             FROM pg_catalog.pg_locks AS l
             JOIN pg_catalog.pg_class AS c ON c.oid = l.relation
             JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
            WHERE l.pid = pg_catalog.pg_backend_pid()
              AND l.locktype = 'relation'
              AND l.granted
              AND c.relkind IN ('r', 'p')
              AND n.nspname IN ('public', 'private', 'authz', 'auth')`,
        );

        const map = new Map<string, number>();

        for (const row of res.rows) {
          const rank = lockRank[row.mode] ?? 0;

          if (rank > (map.get(row.rel) ?? 0)) {
            map.set(row.rel, rank);
          }
        }

        return map;
      };

      const extractLocksAndRest = (sql: string) => {
        const start = sql.indexOf("DO $locks$");
        const end = sql.indexOf("$locks$;", start) + "$locks$;".length;
        const locksBlock = sql.slice(start, end);

        const rest = sql
          .slice(end)
          .replace(/\s*COMMIT;\s*(SELECT\s+pg_notify\([^)]*\);\s*)?$/i, "")
          .trim();

        return { locksBlock, rest };
      };

      const waitForSleepOrBlock = async (
        observer: Client,
        pid: number,
        deadlineMs: number,
      ) => {
        const start = Date.now();

        while (Date.now() - start < deadlineMs) {
          const r = (
            await observer.query<{
              wait_event: string | null;
              blockers: number;
            }>(
              "SELECT wait_event, cardinality(pg_catalog.pg_blocking_pids(pid)) AS blockers FROM pg_catalog.pg_stat_activity WHERE pid = $1",
              [pid],
            )
          ).rows[0];

          if (r && (r.wait_event === "PgSleep" || r.blockers > 0)) {
            return true;
          }

          await new Promise((resolve) => {
            setTimeout(resolve, 25);
          });
        }

        return false;
      };

      const observer = await replay.db();
      const tablesCheck = checkBlockOf(tablesSql);
      const commandsCheck = checkBlockOf(commandsSql);
      expect(
        readColumn((await observer.query(tablesCheck)).rows[0], "committed"),
      ).toBe(false);
      expect(
        readColumn((await observer.query(commandsCheck)).rows[0], "committed"),
      ).toBe(false);

      const checkNoEscalation = async (label: string, sql: string) => {
        const existingBefore = new Set(
          (
            await observer.query<{ rel: string }>(
              `SELECT n.nspname || '.' || c.relname AS rel
                 FROM pg_catalog.pg_class AS c
                 JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
                WHERE c.relkind IN ('r', 'p')
                  AND n.nspname IN ('public', 'private', 'authz', 'auth')`,
            )
          ).rows.map((r) => r.rel),
        );

        const { locksBlock, rest } = extractLocksAndRest(sql);
        const tx = new Client({ connectionString: replay.url });
        await tx.connect();

        try {
          await tx.query("BEGIN");
          await tx.query("SET LOCAL lock_timeout = '5s'");
          await tx.query(locksBlock);
          const afterLocks = await readHeldLocks(tx);
          await tx.query(rest);
          const afterRest = await readHeldLocks(tx);
          const escalations: string[] = [];

          for (const [rel, rank] of afterRest.entries()) {
            if (!existingBefore.has(rel)) {
              continue;
            }

            const beforeRank = afterLocks.get(rel) ?? 0;

            if (rank > beforeRank) {
              escalations.push(`${rel}: ${beforeRank} -> ${rank}`);
            }
          }

          expect(escalations, `${label} escalated locks after $locks$`).toEqual(
            [],
          );
          await tx.query("ROLLBACK");
        } finally {
          await tx.end().catch(() => undefined);
        }
      };

      const preDeleteMediaState = (
        await observer.query(
          `SELECT pg_catalog.pg_get_functiondef(p.oid) AS definition,
                  pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                  ARRAY(
                    SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END
                           || ':' || x.privilege_type || ':' || x.is_grantable || ':' || x.grantor::regrole::text
                      FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS x
                     ORDER BY 1
                  ) AS acl
             FROM pg_catalog.pg_proc AS p
            WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.delete_media_asset(uuid,uuid)')`,
        )
      ).rows[0] as { definition: string; owner: string; acl: string[] };

      expect(preDeleteMediaState).toBeTruthy();

      const preFundsColAcls = (
        await observer.query(
          `SELECT a.attname::text AS name,
                  ARRAY(
                    SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END
                           || ':' || x.privilege_type || ':' || x.is_grantable || ':' || x.grantor::regrole::text
                      FROM pg_catalog.aclexplode(a.attacl) AS x
                     ORDER BY 1
                  ) AS acl
             FROM pg_catalog.pg_attribute AS a
            WHERE a.attrelid = 'public.funds'::regclass
              AND a.attnum > 0
              AND NOT a.attisdropped
              AND a.attacl IS NOT NULL
            ORDER BY 1`,
        )
      ).rows;

      await checkNoEscalation("T", tablesSql);

      const s1 = new Client({ connectionString: replay.url });
      const s2 = new Client({ connectionString: replay.url });
      await s1.connect();
      await s2.connect();

      try {
        await s1.query("BEGIN");
        await s1.query("LOCK TABLE public.media_uses IN ACCESS SHARE MODE");

        const s2Pid = readRequiredRow(
          (await s2.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
            .rows[0],
        ).pid;

        const migratingT = s2.query(tablesSql).then(
          () => ({
            ok: true as const,
            code: null as string | null,
            message: "",
          }),
          (error: { code?: string; message?: string }) => ({
            ok: false as const,
            code: error.code ?? null,
            message: error.message ?? String(error),
          }),
        );

        const observedT = await waitForSleepOrBlock(observer, s2Pid, 5000);
        expect(observedT).toBe(true);
        await s1.query(
          "LOCK TABLE public.tenants IN ROW EXCLUSIVE MODE NOWAIT",
        );
        await s1.query("COMMIT");
        const resT = await migratingT;
        expect(resT.ok, `${resT.code} ${resT.message}`).toBe(true);
      } finally {
        await s1.query("ROLLBACK").catch(() => undefined);
        await s2.query("ROLLBACK").catch(() => undefined);
        await s1.end().catch(() => undefined);
        await s2.end().catch(() => undefined);
      }

      expect(
        readColumn((await observer.query(tablesCheck)).rows[0], "committed"),
      ).toBe(true);
      expect(
        readColumn((await observer.query(commandsCheck)).rows[0], "committed"),
      ).toBe(false);

      await expect(observer.query(tablesSql)).rejects.toMatchObject({
        code: "42P07",
      });
      await observer.query("rollback").catch(() => undefined);

      await checkNoEscalation("C", commandsSql);

      const c1 = new Client({ connectionString: replay.url });
      const c2 = new Client({ connectionString: replay.url });
      await c1.connect();
      await c2.connect();

      try {
        await c1.query("BEGIN");
        await c1.query("LOCK TABLE public.funds IN ROW EXCLUSIVE MODE");

        const c2Pid = readRequiredRow(
          (await c2.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
            .rows[0],
        ).pid;

        const migratingC = c2.query(commandsSql).then(
          () => ({
            ok: true as const,
            code: null as string | null,
            message: "",
          }),
          (error: { code?: string; message?: string }) => ({
            ok: false as const,
            code: error.code ?? null,
            message: error.message ?? String(error),
          }),
        );

        const observedC = await waitForSleepOrBlock(observer, c2Pid, 5000);
        expect(observedC).toBe(true);
        await c1.query(
          "LOCK TABLE public.parties IN ROW EXCLUSIVE MODE NOWAIT",
        );
        await c1.query("COMMIT");
        const resC = await migratingC;
        expect(resC.ok, `${resC.code} ${resC.message}`).toBe(true);
      } finally {
        await c1.query("ROLLBACK").catch(() => undefined);
        await c2.query("ROLLBACK").catch(() => undefined);
        await c1.end().catch(() => undefined);
        await c2.end().catch(() => undefined);
      }

      expect(
        readColumn((await observer.query(commandsCheck)).rows[0], "committed"),
      ).toBe(true);

      await expect(observer.query(commandsSql)).rejects.toMatchObject({
        code: "42723",
      });
      await observer.query("rollback").catch(() => undefined);

      const busyHolder = new Client({ connectionString: replay.url });
      const busyRunner = new Client({ connectionString: replay.url });
      await busyHolder.connect();
      await busyRunner.connect();

      try {
        await busyHolder.query("BEGIN");
        await busyHolder.query(
          "LOCK TABLE public.media_uses IN ACCESS SHARE MODE",
        );
        const { locksBlock: tLocks } = extractLocksAndRest(tablesSql);
        await expect(
          busyRunner.query(
            `BEGIN; SET LOCAL lock_timeout = '5s'; ${tLocks} ROLLBACK;`,
          ),
        ).rejects.toMatchObject({
          code: "55P03",
          message: "wp7_3_publish_tables_busy",
        });
        await busyRunner.query("ROLLBACK").catch(() => undefined);
        await busyHolder.query("ROLLBACK");

        await busyHolder.query("BEGIN");
        await busyHolder.query(
          "LOCK TABLE public.parties IN ROW EXCLUSIVE MODE",
        );
        const { locksBlock: cLocks } = extractLocksAndRest(commandsSql);
        await expect(
          busyRunner.query(
            `BEGIN; SET LOCAL lock_timeout = '5s'; ${cLocks} ROLLBACK;`,
          ),
        ).rejects.toMatchObject({
          code: "55P03",
          message: "wp7_3_publish_commands_busy",
        });
        await busyRunner.query("ROLLBACK").catch(() => undefined);
        await busyHolder.query("ROLLBACK");
      } finally {
        await busyHolder.query("ROLLBACK").catch(() => undefined);
        await busyRunner.query("ROLLBACK").catch(() => undefined);
        await busyHolder.end().catch(() => undefined);
        await busyRunner.end().catch(() => undefined);
      }

      const downFile = rollbackFilePath();
      const downSql = readFileSync(downFile, "utf-8");
      const downBase = path.basename(downFile);
      expect(downSql.startsWith("\\set ON_ERROR_STOP on")).toBe(true);
      expect(downSql).toContain("DO $locks$");
      expect(downSql).toContain("wp7_3_publish_down_busy");
      expect(downSql).toContain("wp7_3_publish_down_refused");
      expect(downSql).toContain("wp7_3_publish_down_live_media_uses");
      expect(downSql).toContain("wp7_3_publish_down_contained_media");
      expect(downSql).toMatch(/no release/i);
      expect(downSql).toMatch(/preview rebuild/i);
      expect(downSql).toContain(
        `psql "$DB" -X -v ON_ERROR_STOP=1 -f supabase/migrations/${downBase}`,
      );
      const unwrappedDown = downSql.replaceAll(/\r?\n--\s*/g, " ");
      expect(unwrappedDown).toMatch(
        /site_release_heads,\s+site_releases,\s+publish_intents,\s+and\s+publication_reach_defaults/i,
      );
      expect(tablesSql).not.toContain("-- Down begins");
      expect(commandsSql).not.toContain("-- Down begins");
      expect(tablesSql).toContain(`supabase/migrations/${downBase}`);
      expect(commandsSql).toContain(`supabase/migrations/${downBase}`);

      await observer.query(
        "CREATE SCHEMA IF NOT EXISTS supabase_migrations; CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text PRIMARY KEY);",
      );
      await observer.query("TRUNCATE supabase_migrations.schema_migrations");
      await observer.query(
        "INSERT INTO supabase_migrations.schema_migrations (version) VALUES ($1), ($2)",
        [tablesVersion, commandsVersion],
      );

      const psqlBin = process.env.PSQL_BIN?.trim() || "psql";
      const { connection, env } = psqlConnection(replay.url);

      const runDownPsql = () =>
        spawnSync(psqlBin, [connection, "-X", "-f", downFile], {
          encoding: "utf-8",
          env,
          timeout: 30_000,
        });

      await observer.query(
        "INSERT INTO supabase_migrations.schema_migrations (version) VALUES ('20991231000000')",
      );
      const laterRes = runDownPsql();
      expect(laterRes.error).toBeUndefined();
      expect(laterRes.status).not.toBe(0);
      expect(laterRes.stderr).toMatch(/wp7_3_publish_down_refused/);
      expect(laterRes.stdout).not.toMatch(/pg_notify|COMMIT/);
      expect(
        readColumn((await observer.query(tablesCheck)).rows[0], "committed"),
      ).toBe(true);
      expect(
        readColumn((await observer.query(commandsCheck)).rows[0], "committed"),
      ).toBe(true);
      await observer.query(
        "DELETE FROM supabase_migrations.schema_migrations WHERE version = '20991231000000'",
      );

      const downBusyHolder = new Client({ connectionString: replay.url });
      await downBusyHolder.connect();

      try {
        await downBusyHolder.query("BEGIN");
        await downBusyHolder.query(
          "LOCK TABLE public.media_uses IN ACCESS SHARE MODE",
        );
        const busyRes = runDownPsql();
        expect(busyRes.error).toBeUndefined();
        expect(busyRes.status).not.toBe(0);
        expect(busyRes.stderr).toMatch(/wp7_3_publish_down_busy/);
        expect(busyRes.stdout).not.toMatch(/pg_notify|COMMIT/);
      } finally {
        await downBusyHolder.query("ROLLBACK").catch(() => undefined);
        await downBusyHolder.end().catch(() => undefined);
      }

      const tenantId = randomUUID();
      const siteId = randomUUID();
      const userId = randomUUID();
      const assignmentId = randomUUID();
      const intentId = randomUUID();
      const releaseId = randomUUID();
      const assetId = randomUUID();
      const pageDocId = randomUUID();
      const pageVerId = randomUUID();

      await observer.query(
        "insert into public.tenants (id, name, slug, status) values ($1, 'Down Test Org', $2, 'active')",
        [tenantId, `down-org-${tenantId.slice(0, 8)}`],
      );
      await observer.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Site', true, 'active')",
        [siteId, tenantId],
      );
      await observer.query(
        "insert into auth.users (id, email) values ($1, $2)",
        [userId, `down-${userId.slice(0, 8)}@example.test`],
      );
      await observer.query(
        `insert into public.media_assets
           (id, tenant_id, status, declared_byte_size, declared_mime_type, mime_type, content_hash, master_key, byte_size, width, height, created_by)
         values ($1, $2, 'ready', 128, 'image/png', 'image/png', $3, $4, 128, 10, 10, $5)`,
        [
          assetId,
          tenantId,
          "a".repeat(64),
          `tenants/${tenantId}/${assetId}`,
          userId,
        ],
      );
      await observer.query(
        `insert into public.publish_intents
           (id, tenant_id, site_id, requested_by, assignment_id, resolved_reach, locale,
            page_doc_id, page_version_id, page_path, expected_page_head_revision,
            subject_kind, status, expires_at, fulfilled_at, fulfil_digest)
         values ($1, $2, $3, $4, $5, 'listed', 'en', $6, $7, '/down-img', 0,
                 'standard', 'fulfilled', now() + interval '5 minutes', now(), $8)`,
        [
          intentId,
          tenantId,
          siteId,
          userId,
          assignmentId,
          pageDocId,
          pageVerId,
          "b".repeat(64),
        ],
      );
      await observer.query(
        `insert into public.site_releases
           (id, tenant_id, site_id, intent_id, doc_kind, doc_id, doc_version_id,
            locale, path, subject_kind, reach, content_digest, body,
            published_by, published_by_assignment_id)
         values ($1, $2, $3, $4, 'page', $5, $6, 'en', '/down-img', 'standard',
                 'listed', $7, '{}'::jsonb, $8, $9)`,
        [
          releaseId,
          tenantId,
          siteId,
          intentId,
          pageDocId,
          pageVerId,
          "b".repeat(64),
          userId,
          assignmentId,
        ],
      );

      await observer.query(
        `insert into public.media_uses (tenant_id, asset_id, release_id, created_by)
         values ($1, $2, $3, $4)`,
        [tenantId, assetId, releaseId, userId],
      );
      const liveUseRes = runDownPsql();
      expect(liveUseRes.error).toBeUndefined();
      expect(liveUseRes.status).not.toBe(0);
      expect(liveUseRes.stderr).toMatch(/wp7_3_publish_down_live_media_uses/);
      expect(liveUseRes.stdout).not.toMatch(/pg_notify|COMMIT/);
      await observer.query(
        "delete from public.media_uses where tenant_id = $1 and asset_id = $2",
        [tenantId, assetId],
      );

      await observer.query(
        "update public.media_assets set status = 'contained' where tenant_id = $1 and id = $2",
        [tenantId, assetId],
      );
      const containedRes = runDownPsql();
      expect(containedRes.error).toBeUndefined();
      expect(containedRes.status).not.toBe(0);
      expect(containedRes.stderr).toMatch(/wp7_3_publish_down_contained_media/);
      expect(containedRes.stdout).not.toMatch(/pg_notify|COMMIT/);
      await observer.query(
        "update public.media_assets set status = 'ready' where tenant_id = $1 and id = $2",
        [tenantId, assetId],
      );

      const cleanDown = runDownPsql();
      expect(cleanDown.error).toBeUndefined();
      expect(cleanDown.status, cleanDown.stderr).toBe(0);

      expect(
        readColumn((await observer.query(tablesCheck)).rows[0], "committed"),
      ).toBe(false);
      expect(
        readColumn((await observer.query(commandsCheck)).rows[0], "committed"),
      ).toBe(false);

      const remainingLedger = (
        await observer.query<{ version: string }>(
          "SELECT version FROM supabase_migrations.schema_migrations WHERE version IN ($1, $2)",
          [tablesVersion, commandsVersion],
        )
      ).rows;

      expect(remainingLedger).toEqual([]);

      const postDeleteMediaState = (
        await observer.query(
          `SELECT pg_catalog.pg_get_functiondef(p.oid) AS definition,
                  pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                  ARRAY(
                    SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END
                           || ':' || x.privilege_type || ':' || x.is_grantable || ':' || x.grantor::regrole::text
                      FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS x
                     ORDER BY 1
                  ) AS acl
             FROM pg_catalog.pg_proc AS p
            WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.delete_media_asset(uuid,uuid)')`,
        )
      ).rows[0] as { definition: string; owner: string; acl: string[] };

      expect(postDeleteMediaState).toEqual(preDeleteMediaState);

      const postFundsColAcls = (
        await observer.query(
          `SELECT a.attname::text AS name,
                  ARRAY(
                    SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END
                           || ':' || x.privilege_type || ':' || x.is_grantable || ':' || x.grantor::regrole::text
                      FROM pg_catalog.aclexplode(a.attacl) AS x
                     ORDER BY 1
                  ) AS acl
             FROM pg_catalog.pg_attribute AS a
            WHERE a.attrelid = 'public.funds'::regclass
              AND a.attnum > 0
              AND NOT a.attisdropped
              AND a.attacl IS NOT NULL
            ORDER BY 1`,
        )
      ).rows;

      expect(postFundsColAcls).toEqual(preFundsColAcls);

      const leftoverTriggers = (
        await observer.query<{ tgname: string }>(
          `SELECT tgname
             FROM pg_catalog.pg_trigger
            WHERE tgname LIKE '%withdraw_site_releases%'
              AND NOT tgisinternal`,
        )
      ).rows;

      expect(leftoverTriggers).toEqual([]);

      await observer.query(tablesSql);
      await observer.query(commandsSql);
      expect(
        readColumn((await observer.query(tablesCheck)).rows[0], "committed"),
      ).toBe(true);
      expect(
        readColumn((await observer.query(commandsCheck)).rows[0], "committed"),
      ).toBe(true);
    }, 600_000);
  },
);
