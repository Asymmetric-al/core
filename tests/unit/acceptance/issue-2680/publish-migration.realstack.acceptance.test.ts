import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { Replay } from "../issue-2674/privileges-harness";
import { ADMIN_URL, IN_MIGRATE_JOB, migration } from "./harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

function blockOf(text: string, marker: "Check" | "Down") {
  const lines = text.split("\n");
  const start = lines.indexOf(`-- ${marker} begins`);
  const end = lines.indexOf(`-- ${marker} ends`);
  if (start < 0 || end < start) {
    throw new Error(`missing ${marker} block in migration header`);
  }
  return lines
    .slice(start + 1, end)
    .map((line) => line.replace(/^-- ?/, ""))
    .join("\n")
    .trim();
}

function stripTx(sql: string) {
  return sql
    .replace(/^\s*BEGIN;\s*/i, "")
    .replace(/\s*COMMIT;\s*(SELECT\s+pg_notify\([^)]*\);\s*)?$/i, "")
    .trim();
}

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 pull request 3: publish migrations replay, Recovery checks, second-run failure and Down round-trip (real stack)",
  () => {
    let replay: Replay;
    let tablesSql: string;
    let commandsSql: string;

    beforeAll(async () => {
      const tablesFile = migration("_wp7_3_publish_tables");
      const commandsFile = migration("_wp7_3_publish_commands");
      tablesSql = readFileSync(tablesFile, "utf8");
      commandsSql = readFileSync(commandsFile, "utf8");
      const version = /(\d{14})_/.exec(tablesFile)![1]!;
      replay = new Replay(ADMIN_URL!, false);
      await replay.build((file) => file >= version);
    }, 600_000);

    afterAll(async () => {
      await replay?.close();
    });

    it("Recovery checks return false before and true after applying both migrations, second runs fail cleanly, and Down restores prior state inside a rolled-back transaction", async () => {
      const tablesCheck = blockOf(tablesSql, "Check");
      const commandsCheck = blockOf(commandsSql, "Check");
      const tablesDown = stripTx(blockOf(tablesSql, "Down"));
      const commandsDown = stripTx(blockOf(commandsSql, "Down"));

      const db = await replay.db();

      expect((await db.query(tablesCheck)).rows[0].committed).toBe(false);
      expect((await db.query(commandsCheck)).rows[0].committed).toBe(false);

      await db.query(tablesSql);
      expect((await db.query(tablesCheck)).rows[0].committed).toBe(true);
      expect((await db.query(commandsCheck)).rows[0].committed).toBe(false);

      await expect(db.query(tablesSql)).rejects.toMatchObject({
        code: "42P07",
      });
      await db.query("rollback").catch(() => undefined);

      await db.query(commandsSql);
      expect((await db.query(commandsCheck)).rows[0].committed).toBe(true);

      await expect(db.query(commandsSql)).rejects.toMatchObject({
        code: "42723",
      });
      await db.query("rollback").catch(() => undefined);

      const tx = new pg.Client({ connectionString: replay.url });
      await tx.connect();
      try {
        await tx.query("begin");
        await tx.query(commandsDown);
        expect((await tx.query(commandsCheck)).rows[0].committed).toBe(false);
        expect((await tx.query(tablesCheck)).rows[0].committed).toBe(true);
        await tx.query(tablesDown);
        expect((await tx.query(tablesCheck)).rows[0].committed).toBe(false);
        await tx.query("rollback");
      } finally {
        await tx.end().catch(() => undefined);
      }

      expect((await db.query(tablesCheck)).rows[0].committed).toBe(true);
      expect((await db.query(commandsCheck)).rows[0].committed).toBe(true);
    }, 120_000);

    it("A7(a) and B4: on its own applied replay, documents both 23514 Down refusals and destructive table drop, and proves each 23514 constraint independently", async () => {
      expect(tablesSql).toContain("release_id IS NOT NULL");
      expect(tablesSql).toContain("status = 'contained'");
      expect(tablesSql).toContain("23514");
      const unwrappedHeader = tablesSql.replace(/\r?\n--\s*/g, " ");
      expect(unwrappedHeader).toMatch(
        /drops\s+site_release_heads,\s+site_releases,\s+publish_intents,\s+and\s+publication_reach_defaults\s+with\s+their\s+rows/i,
      );

      const tablesFile = migration("_wp7_3_publish_tables");
      const version = /(\d{14})_/.exec(tablesFile)![1]!;
      const commandsDown = stripTx(blockOf(commandsSql, "Down"));
      const tablesDown = stripTx(blockOf(tablesSql, "Down"));
      const tablesCheck = blockOf(tablesSql, "Check");
      const commandsCheck = blockOf(commandsSql, "Check");

      const ownReplay = new Replay(ADMIN_URL!, false);
      try {
        await ownReplay.build((file) => file >= version);
        const db = await ownReplay.db();
        await db.query(tablesSql);
        await db.query(commandsSql);
        expect((await db.query(tablesCheck)).rows[0].committed).toBe(true);
        expect((await db.query(commandsCheck)).rows[0].committed).toBe(true);

        const tenantId = randomUUID();
        const siteId = randomUUID();
        const userId = randomUUID();
        const assignmentId = randomUUID();
        const intentId = randomUUID();
        const releaseId = randomUUID();
        const assetId = randomUUID();
        const pageDocId = randomUUID();
        const pageVerId = randomUUID();

        await db.query(
          "insert into public.tenants (id, name, slug, status) values ($1, 'Down Test Org', $2, 'active')",
          [tenantId, `down-org-${tenantId.slice(0, 8)}`],
        );
        await db.query(
          "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'Site', true, 'active')",
          [siteId, tenantId],
        );
        await db.query("insert into auth.users (id, email) values ($1, $2)", [
          userId,
          `down-${userId.slice(0, 8)}@example.test`,
        ]);
        await db.query(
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
        await db.query(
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
        await db.query(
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

        const tx1 = new pg.Client({ connectionString: ownReplay.url });
        await tx1.connect();
        try {
          await tx1.query("begin");
          await tx1.query(
            `insert into public.media_uses (tenant_id, asset_id, release_id, created_by)
             values ($1, $2, $3, $4)`,
            [tenantId, assetId, releaseId, userId],
          );
          await tx1.query(commandsDown);
          await expect(tx1.query(tablesDown)).rejects.toMatchObject({
            code: "23514",
            constraint: "media_use_subject",
          });
          await tx1.query("rollback");
        } finally {
          await tx1.end().catch(() => undefined);
        }

        const tx2 = new pg.Client({ connectionString: ownReplay.url });
        await tx2.connect();
        try {
          await tx2.query("begin");
          await tx2.query(
            "update public.media_assets set status = 'contained' where tenant_id = $1 and id = $2",
            [tenantId, assetId],
          );
          await tx2.query(commandsDown);
          await expect(tx2.query(tablesDown)).rejects.toMatchObject({
            code: "23514",
            constraint: "media_assets_status_check",
          });
          await tx2.query("rollback");
        } finally {
          await tx2.end().catch(() => undefined);
        }

        expect((await db.query(tablesCheck)).rows[0].committed).toBe(true);
        expect((await db.query(commandsCheck)).rows[0].committed).toBe(true);
      } finally {
        await ownReplay.close();
      }
    }, 600_000);

    it("M1: T and C take every required table lock NOWAIT in one retry loop at start, stop with 55P03 when busy, never escalate locks after $locks$, and never deadlock a live writer", async () => {
      expect(tablesSql).toContain("DO $locks$");
      expect(tablesSql).toContain("wp7_3_publish_tables_busy");
      expect(tablesSql).toContain("NOWAIT");
      expect(commandsSql).toContain("DO $locks$");
      expect(commandsSql).toContain("wp7_3_publish_commands_busy");
      expect(commandsSql).toContain("NOWAIT");

      const tablesFile = migration("_wp7_3_publish_tables");
      const version = /(\d{14})_/.exec(tablesFile)![1]!;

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

      const readHeldLocks = async (client: pg.Client) => {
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
          if (rank > (map.get(row.rel) ?? 0)) map.set(row.rel, rank);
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
        observer: pg.Client,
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
          if (r && (r.wait_event === "PgSleep" || r.blockers > 0)) return true;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return false;
      };

      const own = new Replay(ADMIN_URL!, false);
      try {
        await own.build((file) => file >= version);
        const observer = await own.db();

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
          const tx = new pg.Client({ connectionString: own.url });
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
              if (!existingBefore.has(rel)) continue;
              const beforeRank = afterLocks.get(rel) ?? 0;
              if (rank > beforeRank) {
                escalations.push(`${rel}: ${beforeRank} -> ${rank}`);
              }
            }
            expect(
              escalations,
              `${label} escalated locks after $locks$`,
            ).toEqual([]);
            await tx.query("ROLLBACK");
          } finally {
            await tx.end().catch(() => undefined);
          }
        };

        await checkNoEscalation("T", tablesSql);

        const s1 = new pg.Client({ connectionString: own.url });
        const s2 = new pg.Client({ connectionString: own.url });
        await s1.connect();
        await s2.connect();
        try {
          await s1.query("BEGIN");
          await s1.query("LOCK TABLE public.media_uses IN ACCESS SHARE MODE");
          const s2Pid = (
            await s2.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
          ).rows[0]!.pid;
          const migratingT = s2.query(tablesSql).then(
            () => ({
              ok: true as const,
              code: null as string | null,
              message: "",
            }),
            (err: { code?: string; message?: string }) => ({
              ok: false as const,
              code: err.code ?? null,
              message: err.message ?? String(err),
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

        await checkNoEscalation("C", commandsSql);

        const c1 = new pg.Client({ connectionString: own.url });
        const c2 = new pg.Client({ connectionString: own.url });
        await c1.connect();
        await c2.connect();
        try {
          await c1.query("BEGIN");
          await c1.query("LOCK TABLE public.funds IN ROW EXCLUSIVE MODE");
          const c2Pid = (
            await c2.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
          ).rows[0]!.pid;
          const migratingC = c2.query(commandsSql).then(
            () => ({
              ok: true as const,
              code: null as string | null,
              message: "",
            }),
            (err: { code?: string; message?: string }) => ({
              ok: false as const,
              code: err.code ?? null,
              message: err.message ?? String(err),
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

        const busyHolder = new pg.Client({ connectionString: own.url });
        const busyRunner = new pg.Client({ connectionString: own.url });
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
      } finally {
        await own.close();
      }
    }, 600_000);
  },
);
