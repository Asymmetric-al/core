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
  },
);
