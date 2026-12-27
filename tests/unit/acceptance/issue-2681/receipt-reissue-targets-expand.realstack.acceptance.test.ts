import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import type { Json } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  isLoopbackDatabaseUrl,
  psqlConnection,
} from "../../../../scripts/lib/psql.mjs";
import {
  ADMIN_URL,
  GUARD_TEST_REVOKES,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  giftIntake,
  giftOf,
  inTx,
  launch,
  outcomeOf,
  pay,
  pidOf,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
  worker,
} from "./wp8a-rest2a-harness";
import type { GiftOptions, Side, Staff } from "./wp8a-rest2a-harness";
import {
  readBoolean,
  readDueReceipts,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const MIGRATION_FILE =
  "20270186010000_al2681_receipt_reissue_targets_expand.sql";

const MIGRATION_PATH = path.resolve(
  process.cwd(),
  "supabase/migrations",
  MIGRATION_FILE,
);

const TAX_ID = "99-0011223";
const HASH_A = "a".repeat(64);

async function openChunkedReplay(adminUrl: string, stopBefore: string) {
  if (!isLoopbackDatabaseUrl(adminUrl)) {
    throw new Error("A local database is required for migration replay");
  }

  const directory = path.resolve("supabase/migrations");

  const files = readdirSync(directory)
    .filter((file) => /^\d{14}_.+\.sql$/.test(file))
    .sort();

  const foundation = files.indexOf("20260214090000_foundation_1_schema.sql");
  const stop = files.indexOf(stopBefore);

  if (foundation === -1 || stop <= foundation) {
    throw new Error("Missing migration replay boundary");
  }

  const url = new URL(adminUrl);

  const prefix = url.pathname
    .slice(1)
    .replaceAll(/[^a-zA-Z0-9-]/g, "")
    .slice(0, 16);

  const name = `${prefix}-reissue-${randomUUID()}`;
  url.pathname = `/${name}`;
  const { connection, env } = psqlConnection(url.href);

  const psqlPath = (filePath: string) =>
    filePath.replaceAll("\\", "/").replaceAll("'", "''");

  const runScript = (script: string) => {
    const result = spawnSync(
      process.env.PSQL_BIN || "psql",
      [connection, "-Xq", "-v", "ON_ERROR_STOP=1", "-f", "-"],
      { encoding: "utf-8", env, input: script },
    );

    if (result.error) {
      throw result.error;
    }

    if (result.status !== 0) {
      throw new Error(result.stderr);
    }

    return result.stderr;
  };

  const includeLine = (filePath: string) => `\\i '${psqlPath(filePath)}'`;

  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  let created = false;

  const close = async () => {
    try {
      if (created) {
        await admin.query(`DROP DATABASE "${name}"`);
      }
    } finally {
      await admin.end();
    }
  };

  try {
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    created = true;

    const lines = [
      "SET synchronous_commit = off;",
      includeLine(path.resolve("scripts/sql/supabase-compat-bootstrap.sql")),
      ...files
        .slice(0, foundation)
        .map((file) => includeLine(path.join(directory, file))),
      "BEGIN;",
      includeLine(path.join(directory, readText(files[foundation]))),
      "COMMIT;",
      ...files
        .slice(foundation + 1, stop)
        .map((file) => includeLine(path.join(directory, file))),
      "",
    ];

    runScript(lines.join("\n"));

    return {
      url: url.href,
      apply: (file: string) =>
        runScript(`${includeLine(path.join(directory, file))}\n`),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

function extractDownSql() {
  const sql = readFileSync(MIGRATION_PATH, "utf-8");

  const match =
    /^-- Down begins\r?\n-- BEGIN;\r?\n([\s\S]+?)\r?\n-- COMMIT;\r?\n-- Down ends$/m.exec(
      sql,
    );

  expect(match, "migration must contain inline Down block").not.toBeNull();

  return readText(match?.[1]).replaceAll(/^-- ?/gm, "");
}

async function catalogSnapshot(client: Client) {
  const table = readRows(
    (
      await client.query(
        `SELECT pg_get_userbyid(c.relowner) AS owner,
              c.relrowsecurity AS rls,
              c.relforcerowsecurity AS forced,
              coalesce(array_agg(a::text ORDER BY a::text) FILTER (WHERE a IS NOT NULL), ARRAY[]::text[]) AS acl
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN LATERAL unnest(c.relacl) AS a ON true
        WHERE n.nspname = 'private' AND c.relname = 'receipt_reissues'
        GROUP BY c.relowner, c.relrowsecurity, c.relforcerowsecurity`,
      )
    ).rows,
  )[0];

  const columns = readRows(
    (
      await client.query(
        `SELECT a.attname AS name,
              pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
              a.attnotnull AS not_null,
              pg_get_expr(d.adbin, d.adrelid) AS default_expr
         FROM pg_attribute a
         LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE a.attrelid = 'private.receipt_reissues'::regclass
          AND a.attnum > 0
          AND NOT a.attisdropped
        ORDER BY a.attname`,
      )
    ).rows,
  );

  const constraints = readRows(
    (
      await client.query(
        `SELECT conname AS name,
              contype AS type,
              convalidated AS validated,
              pg_get_constraintdef(oid) AS def
         FROM pg_constraint
        WHERE conrelid = 'private.receipt_reissues'::regclass
        ORDER BY conname`,
      )
    ).rows,
  );

  const indexes = readRows(
    (
      await client.query(
        `SELECT indexname AS name, indexdef AS def
         FROM pg_indexes
        WHERE schemaname = 'private' AND tablename = 'receipt_reissues'
        ORDER BY indexname`,
      )
    ).rows,
  );

  const triggers = readRows(
    (
      await client.query(
        `SELECT tgname AS name, pg_get_triggerdef(oid) AS def
         FROM pg_trigger
        WHERE tgrelid = 'private.receipt_reissues'::regclass
          AND NOT tgisinternal
        ORDER BY tgname`,
      )
    ).rows,
  );

  const functions = readRows(
    (
      await client.query(
        `SELECT p.oid::regprocedure::text AS sig,
              pg_get_userbyid(p.proowner) AS owner,
              p.provolatile AS volatile,
              p.proparallel AS parallel,
              p.prosecdef AS secdef,
              p.proconfig AS config,
              p.proacl::text[] AS acl,
              p.prosrc AS src
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'private'
          AND p.proname IN (
            'process_receipt_reissues',
            'due_receipt_reissues',
            'register_reissued_receipt_delivery',
            'validate_receipt_reissue_refs'
          )
        ORDER BY sig`,
      )
    ).rows,
  );

  return { table, columns, constraints, indexes, triggers, functions };
}

describe.skipIf(!ADMIN_URL)(
  "AL-2681 receipt reissue targets expand (real stack, two organizations)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in receipt reissue suite");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function setupOrg(client: Client, side: Side) {
      await role(client, null);
      await client.query(
        "UPDATE public.legal_entities SET tax_id = $2 WHERE id = $1",
        [side.entity, TAX_ID],
      );
      const finance = await staff(client, side, "finance");
      const missionaryId = await worker(client, side, "standard");

      const partyId = readText(
        readRow(
          (
            await client.query(
              "SELECT party_id FROM public.missionaries WHERE tenant_id = $1 AND id = $2",
              [side.tenant, missionaryId],
            )
          ).rows[0],
        ).party_id,
      );

      const workerFundId = readRowId(
        (
          await client.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
           VALUES ($1, $2, 'Worker Support Fund', $3, 'direct_link_only')
           RETURNING id`,
            [side.tenant, side.entity, missionaryId],
          )
        ).rows[0],
      );

      return { side, finance, missionaryId, partyId, workerFundId };
    }

    async function approveGift(
      client: Client,
      finance: Staff,
      side: Side,
      options: GiftOptions,
    ) {
      const intake = await giftIntake(client, side, options);
      await pay(client, intake);
      const staged = await giftOf(client, intake.donationId);
      const stagedId = readStagedGift(staged).id;
      await role(client, null);

      const rev = readText(
        readRow(
          (
            await client.query(
              "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
              [stagedId],
            )
          ).rows[0],
        ).updated_at,
      );

      const approved = await asCaller(
        client,
        finance,
        "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
        [side.tenant, stagedId, rev, randomUUID(), "Approved for receipt test"],
      );

      expect(outcomeOf(approved)).toMatchObject({ duplicate: false });
      await role(client, null);

      const posted = readRow(
        (
          await client.query(
            "SELECT id, donor_id FROM public.posted_gifts WHERE tenant_id = $1 AND staged_gift_id = $2",
            [side.tenant, stagedId],
          )
        ).rows[0],
      );

      const fact = readRow(
        (
          await client.query(
            "SELECT id FROM public.gift_receipt_facts WHERE tenant_id = $1 AND posted_gift_id = $2 ORDER BY facts_version DESC LIMIT 1",
            [side.tenant, posted.id],
          )
        ).rows[0],
      );

      return {
        donationId: intake.donationId,
        stagedId,
        postedId: readText(posted.id),
        donorId: readText(posted.donor_id),
        firstFactId: readText(fact.id),
      };
    }

    async function appendFact(
      client: Client,
      baseFactId: string,
      reason: "refund" | "correction" | "worker_restricted",
      amountCents: number,
      label?: string,
    ) {
      await role(client, null);

      const linesExpr = label
        ? "jsonb_set(jsonb_set(f.lines_snapshot, '{0,amount_cents}', to_jsonb($3::bigint)), '{0,label}', to_jsonb($4::text))"
        : "jsonb_set(f.lines_snapshot, '{0,amount_cents}', to_jsonb($3::bigint))";

      const params = label
        ? [baseFactId, reason, amountCents, label]
        : [baseFactId, reason, amountCents];

      const row = readRow(
        (
          await client.query(
            `INSERT INTO public.gift_receipt_facts (
             tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number,
             facts_version, fact_reason, donor_legal_name, donor_address,
             issuer_legal_name, issuer_country_code, issuer_tax_id, currency,
             gift_date, total_amount_cents, tax_deductible_amount_cents,
             issued_at, lines_snapshot
           )
           SELECT f.tenant_id, f.posted_gift_id, f.legal_entity_id, f.donor_id, f.receipt_number,
                  (SELECT max(x.facts_version) + 1 FROM public.gift_receipt_facts x
                    WHERE x.tenant_id = f.tenant_id AND x.posted_gift_id = f.posted_gift_id),
                  $2, f.donor_legal_name, f.donor_address,
                  f.issuer_legal_name, f.issuer_country_code, f.issuer_tax_id, f.currency,
                  f.gift_date, $3::bigint, $3::bigint,
                  f.issued_at, ${linesExpr}
             FROM public.gift_receipt_facts f
            WHERE f.id = $1
            RETURNING id`,
            params,
          )
        ).rows[0],
      );

      return readText(row.id);
    }

    async function markFileReady(client: Client, factsId: string) {
      await role(client, null);
      await client.query(
        `UPDATE public.gift_receipt_files
            SET status = 'ready',
                pending_reason = NULL,
                sha256 = $2,
                byte_size = 64,
                rendered_at = clock_timestamp(),
                prior_delivery_checked_at = coalesce(prior_delivery_checked_at, clock_timestamp())
          WHERE facts_id = $1`,
        [factsId, HASH_A],
      );
    }

    async function insertReceiptLog(
      client: Client,
      params: {
        tenantId: string;
        stagedGiftId: string;
        donorId: string;
        key?: string;
        purpose?: string;
        status?: string;
        metadata?: Record<string, Json | undefined>;
      },
    ) {
      await role(client, null);
      const key = params.key ?? `receipt-test-${randomUUID()}`;

      const res = await attempt(
        client,
        `INSERT INTO public.email_send_logs (
           tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
           staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
         )
         VALUES ($1, $2, gen_random_uuid()::text, $3, 'staged_gift', $4, $4, 'donor', $5, $6,
                 '{"allowed":true}'::jsonb, $7, $8::jsonb)
         RETURNING id`,
        [
          params.tenantId,
          key,
          params.purpose ?? "receipt",
          params.stagedGiftId,
          params.donorId,
          params.status ?? "pending",
          HASH_A,
          JSON.stringify(params.metadata ?? {}),
        ],
      );

      return res;
    }

    async function clearProducedTargets(client: Client, tenantIds: string[]) {
      await role(client, null);

      const cleared = readRows(
        (
          await client.query(
            `DELETE FROM private.receipt_reissues
            WHERE tenant_id = ANY($1::uuid[]) AND previous_facts_id IS NULL
            RETURNING mail_disposition, completed_at IS NOT NULL AS completed`,
            [tenantIds],
          )
        ).rows,
      );

      expect(cleared.length).toBeGreaterThan(0);

      for (const row of cleared) {
        expect(
          [null, "superseded"],
          "D-18, AL-2681 RC1-9: a produced target is released to mail, no longer held",
        ).toContain(row.mail_disposition);
        expect(row.completed).toBe(true);
      }
    }

    async function tryInSavepoint(
      client: Client,
      name: string,
      sql: string,
      params: unknown[] = [],
    ) {
      await client.query(`SAVEPOINT ${name}`);

      try {
        return await attempt(client, sql, params);
      } finally {
        await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
        await client.query(`RELEASE SAVEPOINT ${name}`);
      }
    }

    it("verifies catalog columns, keys, validated constraints, indexes, trigger, RLS, and function marks, and accepts all valid row shapes while refusing every forbidden shape", () =>
      inTx(db, async () => {
        const snap = await catalogSnapshot(db);

        expect(snap.table).toEqual({
          owner: "postgres",
          rls: true,
          forced: true,
          acl: ["postgres=arwdDxtm/postgres"],
        });

        const colMap = new Map(snap.columns.map((c) => [c.name, c]));

        expect(colMap.get("id")).toMatchObject({
          type: "uuid",
          not_null: true,
        });
        expect(String(colMap.get("id")?.default_expr)).toContain(
          "gen_random_uuid()",
        );
        expect(colMap.get("previous_facts_id")).toMatchObject({
          type: "uuid",
          not_null: false,
        });
        expect(colMap.get("successor_facts_id")).toMatchObject({
          type: "uuid",
          not_null: false,
        });
        expect(colMap.get("mail_reason")).toMatchObject({
          type: "text",
          not_null: true,
          default_expr: "'label'::text",
        });
        expect(colMap.get("next_attempt_at")).toMatchObject({
          type: "timestamp with time zone",
          not_null: false,
        });
        expect(colMap.get("failure_count")).toMatchObject({
          type: "integer",
          not_null: true,
          default_expr: "0",
        });
        expect(colMap.get("reason_code")).toMatchObject({
          type: "text",
          not_null: false,
        });
        expect(colMap.get("primary_delivery_id")).toMatchObject({
          type: "uuid",
          not_null: false,
        });

        const conMap = new Map(snap.constraints.map((c) => [c.name, c]));

        expect(conMap.get("receipt_reissues_pkey")).toMatchObject({
          type: "p",
          validated: true,
          def: "PRIMARY KEY (id)",
        });
        expect(
          conMap.get("receipt_reissues_previous_facts_id_key"),
        ).toMatchObject({
          type: "u",
          validated: true,
          def: "UNIQUE (previous_facts_id)",
        });
        expect(
          conMap.get("receipt_reissues_successor_facts_id_key"),
        ).toMatchObject({
          type: "u",
          validated: true,
          def: "UNIQUE (successor_facts_id)",
        });
        expect(
          conMap.get("receipt_reissues_primary_delivery_id_key"),
        ).toMatchObject({
          type: "u",
          validated: true,
          def: "UNIQUE (primary_delivery_id)",
        });

        for (const name of [
          "receipt_reissues_tenant_id_fkey",
          "receipt_reissues_tenant_id_previous_facts_id_fkey",
          "receipt_reissues_tenant_id_successor_facts_id_fkey",
          "receipt_reissues_posted_gift_fk",
          "receipt_reissues_primary_delivery_fk",
          "receipt_reissues_mail_disposition_check",
          "receipt_reissues_mail_reason_check",
          "receipt_reissues_failure_count_check",
          "receipt_reissues_reason_code_check",
          "receipt_reissues_next_attempt_at_check",
          "receipt_reissues_facts_reference_check",
          "receipt_reissues_distinct_facts_check",
          "receipt_reissues_label_requires_predecessor_check",
          "receipt_reissues_mail_only_completed_check",
          "receipt_reissues_delivery_requires_successor_check",
        ]) {
          expect(conMap.get(name), name).toMatchObject({ validated: true });
        }

        expect(
          conMap.get("receipt_reissues_successor_completed_check"),
        ).toBeUndefined();

        const idxMap = new Map(
          snap.indexes.map((i) => [i.name, String(i.def)]),
        );

        expect(idxMap.get("receipt_reissues_waiting")).toContain(
          "requested_at, previous_facts_id",
        );
        expect(idxMap.get("receipt_reissues_gift")).toContain(
          "tenant_id, posted_gift_id",
        );
        expect(idxMap.get("receipt_reissues_due_unlinked")).toContain(
          "next_attempt_at NULLS FIRST, id",
        );
        expect(idxMap.get("receipt_reissues_gift_current")).toContain(
          "tenant_id, posted_gift_id, id",
        );

        expect(snap.triggers.map((t) => t.name)).toContain(
          "receipt_reissues_validate_refs",
        );

        const fnMap = new Map(snap.functions.map((f) => [f.sig, f]));

        expect(
          fnMap.get("private.process_receipt_reissues(integer)"),
        ).toMatchObject({
          owner: "postgres",
          volatile: "v",
          parallel: "u",
          secdef: false,
          config: ['search_path=""'],
          acl: ["postgres=X/postgres"],
        });
        expect(
          fnMap.get("private.due_receipt_reissues(integer)"),
        ).toMatchObject({
          owner: "postgres",
          volatile: "v",
          parallel: "u",
          secdef: false,
          config: ['search_path=""'],
          acl: ["postgres=X/postgres"],
        });
        expect(
          fnMap.get("private.register_reissued_receipt_delivery()"),
        ).toMatchObject({
          owner: "postgres",
          volatile: "v",
          parallel: "u",
          secdef: true,
          config: ['search_path=""'],
          acl: ["postgres=X/postgres"],
        });
        expect(
          fnMap.get("private.validate_receipt_reissue_refs()"),
        ).toMatchObject({
          owner: "postgres",
          volatile: "v",
          parallel: "u",
          secdef: true,
          config: ['search_path=""'],
          acl: ["postgres=X/postgres"],
        });

        const fx = await seedTwoTenants(db);
        const orgA = await setupOrg(db, fx.A);
        const orgB = await setupOrg(db, fx.B);

        const giftA1 = await approveGift(db, orgA.finance, fx.A, {
          lines: [{ fund: fx.A.fund, amount: 5000 }],
        });

        const giftA2 = await approveGift(db, orgA.finance, fx.A, {
          lines: [{ fund: fx.A.fund, amount: 6000 }],
        });

        const giftA3 = await approveGift(db, orgA.finance, fx.A, {
          lines: [{ fund: fx.A.fund, amount: 7000 }],
        });

        const giftB1 = await approveGift(db, orgB.finance, fx.B, {
          lines: [{ fund: fx.B.fund, amount: 8000 }],
        });

        const a2v2 = await appendFact(
          db,
          giftA2.firstFactId,
          "worker_restricted",
          6000,
        );

        const a3v2 = await appendFact(db, giftA3.firstFactId, "refund", 4500);

        const a3v3 = await appendFact(
          db,
          giftA3.firstFactId,
          "correction",
          4000,
        );

        const b1v2 = await appendFact(db, giftB1.firstFactId, "refund", 5000);
        await clearProducedTargets(db, [fx.A.tenant, fx.B.tenant]);

        const deliveryA3 = await insertReceiptLog(db, {
          tenantId: fx.A.tenant,
          stagedGiftId: giftA3.stagedId,
          donorId: giftA3.donorId,
        });

        expect(deliveryA3.ok, deliveryA3.message).toBe(true);
        const deliveryA3Id = readRowId(deliveryA3.rows[0]);

        const deliveryA1 = await insertReceiptLog(db, {
          tenantId: fx.A.tenant,
          stagedGiftId: giftA1.stagedId,
          donorId: giftA1.donorId,
        });

        expect(deliveryA1.ok, deliveryA1.message).toBe(true);
        const deliveryA1Id = readRowId(deliveryA1.rows[0]);

        const updatedLogA3 = await insertReceiptLog(db, {
          tenantId: fx.A.tenant,
          stagedGiftId: giftA3.stagedId,
          donorId: giftA3.donorId,
          purpose: "updated_receipt",
        });

        expect(updatedLogA3.ok, updatedLogA3.message).toBe(true);
        const updatedLogA3Id = readRowId(updatedLogA3.rows[0]);

        const pendingLabel = await attempt(
          db,
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id)
           VALUES ($1, $2, $3)
           RETURNING id, mail_reason, failure_count`,
          [fx.A.tenant, giftA1.postedId, giftA1.firstFactId],
        );

        expect(pendingLabel.ok, pendingLabel.message).toBe(true);
        expect(pendingLabel.rows[0]).toMatchObject({
          mail_reason: "label",
          failure_count: 0,
        });

        const completedLabel = await attempt(
          db,
          `INSERT INTO private.receipt_reissues (
             tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
             completed_at, mail_reason, mail_disposition
           )
           VALUES ($1, $2, $3, $4, clock_timestamp(), 'label', 'staff')
           RETURNING id`,
          [fx.A.tenant, giftA2.postedId, giftA2.firstFactId, a2v2],
        );

        expect(completedLabel.ok, completedLabel.message).toBe(true);

        const reopenedLabel = await tryInSavepoint(
          db,
          "sp_shape4_reopened",
          `UPDATE private.receipt_reissues
              SET completed_at = NULL
            WHERE id = $1
            RETURNING id, previous_facts_id, successor_facts_id, completed_at`,
          [readRow(completedLabel.rows[0]).id],
        );

        expect(reopenedLabel.ok, reopenedLabel.message).toBe(true);
        expect(reopenedLabel.rows[0]).toEqual({
          id: readRow(completedLabel.rows[0]).id,
          previous_facts_id: giftA2.firstFactId,
          successor_facts_id: a2v2,
          completed_at: null,
        });

        const firstDelivery = await attempt(
          db,
          `INSERT INTO private.receipt_reissues (
             tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
             completed_at, mail_reason, mail_disposition, next_attempt_at,
             failure_count, reason_code, primary_delivery_id
           )
           VALUES ($1, $2, NULL, $3, clock_timestamp(), 'first', 'held',
                   clock_timestamp() + interval '30 minutes', 3, 'sender_missing', $4)
           RETURNING id`,
          [fx.A.tenant, giftA3.postedId, giftA3.firstFactId, deliveryA3Id],
        );

        expect(firstDelivery.ok, firstDelivery.message).toBe(true);

        const moneyDelivery = await attempt(
          db,
          `INSERT INTO private.receipt_reissues (
             tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
             completed_at, mail_reason, mail_disposition, failure_count, reason_code
           )
           VALUES ($1, $2, NULL, $3, clock_timestamp(), 'money', 'superseded', 10, 'receipt_superseded')
           RETURNING id`,
          [fx.A.tenant, giftA3.postedId, a3v2],
        );

        expect(moneyDelivery.ok, moneyDelivery.message).toBe(true);

        const sourceDelivery = await attempt(
          db,
          `INSERT INTO private.receipt_reissues (
             tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
             completed_at, mail_reason, mail_disposition
           )
           VALUES ($1, $2, NULL, $3, clock_timestamp(), 'source_correction', 'review')
           RETURNING id`,
          [fx.B.tenant, giftB1.postedId, b1v2],
        );

        expect(sourceDelivery.ok, sourceDelivery.message).toBe(true);

        for (const disposition of [
          "automatic",
          "staff",
          "uncertain",
          "ineligible",
          "opened",
          "held",
          "superseded",
          "not_due",
          "satisfied",
          "review",
          null,
        ]) {
          const checkDisp = await tryInSavepoint(
            db,
            "sp_disp_ok",
            `UPDATE private.receipt_reissues SET mail_disposition = $2 WHERE id = $1`,
            [readRow(sourceDelivery.rows[0]).id, disposition],
          );

          expect(checkDisp.ok, String(disposition)).toBe(true);
        }

        const neitherRef = await tryInSavepoint(
          db,
          "sp_neither",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id, successor_facts_id, completed_at, mail_reason)
           VALUES ($1, $2, NULL, NULL, clock_timestamp(), 'first')`,
          [fx.A.tenant, giftA3.postedId],
        );

        expect(neitherRef).toMatchObject({
          ok: false,
          code: "23514",
          constraint: "receipt_reissues_facts_reference_check",
        });

        const selfRef = await tryInSavepoint(
          db,
          "sp_self_ref",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id, successor_facts_id, completed_at)
           VALUES ($1, $2, $3, $3, clock_timestamp())`,
          [fx.A.tenant, giftA3.postedId, a3v3],
        );

        expect(selfRef).toMatchObject({ ok: false, code: "23514" });

        const uncompletedTarget = await tryInSavepoint(
          db,
          "sp_uncompleted",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id, successor_facts_id, completed_at, mail_reason)
           VALUES ($1, $2, NULL, $3, NULL, 'first')`,
          [fx.A.tenant, giftA3.postedId, a3v3],
        );

        expect(uncompletedTarget).toMatchObject({
          ok: false,
          code: "23514",
          constraint: "receipt_reissues_mail_only_completed_check",
        });

        const nullPrevExplicitLabel = await tryInSavepoint(
          db,
          "sp_null_prev_label_explicit",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id, successor_facts_id, completed_at, mail_reason)
           VALUES ($1, $2, NULL, $3, clock_timestamp(), 'label')`,
          [fx.A.tenant, giftA3.postedId, a3v3],
        );

        expect(nullPrevExplicitLabel).toMatchObject({
          ok: false,
          code: "23514",
          constraint: "receipt_reissues_label_requires_predecessor_check",
        });

        const nullPrevDefaultLabel = await tryInSavepoint(
          db,
          "sp_null_prev_label_default",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id, successor_facts_id, completed_at)
           VALUES ($1, $2, NULL, $3, clock_timestamp())`,
          [fx.A.tenant, giftA3.postedId, a3v3],
        );

        expect(nullPrevDefaultLabel).toMatchObject({
          ok: false,
          code: "23514",
          constraint: "receipt_reissues_label_requires_predecessor_check",
        });

        const updateNullPrevToLabel = await tryInSavepoint(
          db,
          "sp_update_null_prev_label",
          `UPDATE private.receipt_reissues SET mail_reason = 'label' WHERE id = $1`,
          [readRow(firstDelivery.rows[0]).id],
        );

        expect(updateNullPrevToLabel).toMatchObject({
          ok: false,
          code: "23514",
          constraint: "receipt_reissues_label_requires_predecessor_check",
        });

        const clearPrevOnLabel = await tryInSavepoint(
          db,
          "sp_clear_prev_label",
          `UPDATE private.receipt_reissues SET previous_facts_id = NULL WHERE id = $1`,
          [readRow(completedLabel.rows[0]).id],
        );

        expect(clearPrevOnLabel).toMatchObject({
          ok: false,
          code: "23514",
          constraint: "receipt_reissues_label_requires_predecessor_check",
        });

        const deliveryWithoutTarget = await tryInSavepoint(
          db,
          "sp_delivery_no_target",
          `UPDATE private.receipt_reissues SET primary_delivery_id = $2 WHERE id = $1`,
          [readRow(pendingLabel.rows[0]).id, deliveryA1Id],
        );

        expect(deliveryWithoutTarget).toMatchObject({
          ok: false,
          code: "23514",
        });

        const prevOtherGift = await tryInSavepoint(
          db,
          "sp_prev_other_gift",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id)
           VALUES ($1, $2, $3)`,
          [fx.A.tenant, giftA1.postedId, a3v3],
        );

        expect(prevOtherGift).toMatchObject({ ok: false, code: "23514" });

        const succOtherGift = await tryInSavepoint(
          db,
          "sp_succ_other_gift",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id, successor_facts_id, completed_at, mail_reason)
           VALUES ($1, $2, NULL, $3, clock_timestamp(), 'money')`,
          [fx.A.tenant, giftA1.postedId, a3v3],
        );

        expect(succOtherGift).toMatchObject({ ok: false, code: "23514" });

        const mixedTwoGifts = await tryInSavepoint(
          db,
          "sp_mixed_gifts",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id, successor_facts_id, completed_at)
           VALUES ($1, $2, $3, $4, clock_timestamp())`,
          [fx.A.tenant, giftA3.postedId, a3v3, giftA2.firstFactId],
        );

        expect(mixedTwoGifts).toMatchObject({ ok: false, code: "23514" });

        const crossTenantFact = await tryInSavepoint(
          db,
          "sp_cross_tenant",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id, successor_facts_id, completed_at, mail_reason)
           VALUES ($1, $2, NULL, $3, clock_timestamp(), 'money')`,
          [fx.A.tenant, giftA3.postedId, giftB1.firstFactId],
        );

        expect(crossTenantFact.ok).toBe(false);
        expect(["23503", "23514"]).toContain(crossTenantFact.code);

        const backwardVersion = await tryInSavepoint(
          db,
          "sp_backward_ver",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id, successor_facts_id, completed_at)
           VALUES ($1, $2, $3, $4, clock_timestamp())`,
          [fx.A.tenant, giftA3.postedId, a3v3, giftA3.firstFactId],
        );

        expect(backwardVersion).toMatchObject({ ok: false, code: "23514" });

        const wrongGiftDelivery = await tryInSavepoint(
          db,
          "sp_wrong_gift_delivery",
          `INSERT INTO private.receipt_reissues (
             tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
             completed_at, mail_reason, primary_delivery_id
           )
           VALUES ($1, $2, NULL, $3, clock_timestamp(), 'money', $4)`,
          [fx.A.tenant, giftA3.postedId, a3v3, deliveryA1Id],
        );

        expect(wrongGiftDelivery).toMatchObject({ ok: false, code: "23514" });

        const wrongPurposeDelivery = await tryInSavepoint(
          db,
          "sp_wrong_purpose_delivery",
          `INSERT INTO private.receipt_reissues (
             tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
             completed_at, mail_reason, primary_delivery_id
           )
           VALUES ($1, $2, NULL, $3, clock_timestamp(), 'money', $4)`,
          [fx.A.tenant, giftA3.postedId, a3v3, updatedLogA3Id],
        );

        expect(wrongPurposeDelivery).toMatchObject({
          ok: false,
          code: "23514",
        });

        const badReason = await tryInSavepoint(
          db,
          "sp_bad_reason",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, successor_facts_id, completed_at, mail_reason)
           VALUES ($1, $2, $3, clock_timestamp(), 'manual')`,
          [fx.A.tenant, giftA3.postedId, a3v3],
        );

        expect(badReason).toMatchObject({
          ok: false,
          code: "23514",
          constraint: "receipt_reissues_mail_reason_check",
        });

        const nullReason = await tryInSavepoint(
          db,
          "sp_null_reason",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, successor_facts_id, completed_at, mail_reason)
           VALUES ($1, $2, $3, clock_timestamp(), NULL)`,
          [fx.A.tenant, giftA3.postedId, a3v3],
        );

        expect(nullReason).toMatchObject({ ok: false, code: "23502" });

        const badDisposition = await tryInSavepoint(
          db,
          "sp_bad_disp",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, successor_facts_id, completed_at, mail_reason, mail_disposition)
           VALUES ($1, $2, $3, clock_timestamp(), 'money', 'sent')`,
          [fx.A.tenant, giftA3.postedId, a3v3],
        );

        expect(badDisposition).toMatchObject({
          ok: false,
          code: "23514",
          constraint: "receipt_reissues_mail_disposition_check",
        });

        for (const badCount of [-1, 11]) {
          const res = await tryInSavepoint(
            db,
            "sp_bad_count",
            `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, successor_facts_id, completed_at, mail_reason, failure_count)
             VALUES ($1, $2, $3, clock_timestamp(), 'money', $4)`,
            [fx.A.tenant, giftA3.postedId, a3v3, badCount],
          );

          expect(res).toMatchObject({
            ok: false,
            code: "23514",
            constraint: "receipt_reissues_failure_count_check",
          });
        }

        for (const badCode of [
          "giver@example.test",
          "Raw Error Message",
          "",
          "a",
          "a".repeat(65),
        ]) {
          const res = await tryInSavepoint(
            db,
            "sp_bad_code",
            `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, successor_facts_id, completed_at, mail_reason, reason_code)
             VALUES ($1, $2, $3, clock_timestamp(), 'money', $4)`,
            [fx.A.tenant, giftA3.postedId, a3v3, badCode],
          );

          expect(res).toMatchObject({
            ok: false,
            code: "23514",
            constraint: "receipt_reissues_reason_code_check",
          });
        }

        for (const badTime of ["infinity", "-infinity"]) {
          const res = await tryInSavepoint(
            db,
            "sp_bad_time",
            `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, successor_facts_id, completed_at, mail_reason, next_attempt_at)
             VALUES ($1, $2, $3, clock_timestamp(), 'money', $4::timestamptz)`,
            [fx.A.tenant, giftA3.postedId, a3v3, badTime],
          );

          expect(res).toMatchObject({
            ok: false,
            code: "23514",
            constraint: "receipt_reissues_next_attempt_at_check",
          });
        }

        const dupSuccessor = await tryInSavepoint(
          db,
          "sp_dup_succ",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id, successor_facts_id, completed_at, mail_reason)
           VALUES ($1, $2, NULL, $3, clock_timestamp(), 'money')`,
          [fx.A.tenant, giftA3.postedId, a3v2],
        );

        expect(dupSuccessor).toMatchObject({ ok: false, code: "23505" });

        const dupPrevious = await tryInSavepoint(
          db,
          "sp_dup_prev",
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id)
           VALUES ($1, $2, $3)`,
          [fx.A.tenant, giftA1.postedId, giftA1.firstFactId],
        );

        expect(dupPrevious).toMatchObject({ ok: false, code: "23505" });

        const dupDelivery = await tryInSavepoint(
          db,
          "sp_dup_delivery",
          `INSERT INTO private.receipt_reissues (
             tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
             completed_at, mail_reason, primary_delivery_id
           )
           VALUES ($1, $2, NULL, $3, clock_timestamp(), 'money', $4)`,
          [fx.A.tenant, giftA3.postedId, a3v3, deliveryA3Id],
        );

        expect(dupDelivery).toMatchObject({ ok: false, code: "23505" });
      }));

    it("upgrades populated pre-migration rows preserving values, backfills identities, converges on reapply, rolls back to base catalog in a rolled-back transaction, and completes upgraded label rows", async () => {
      expect(existsSync(MIGRATION_PATH), MIGRATION_FILE).toBe(true);
      const replay = await openChunkedReplay(ADMIN_URL, MIGRATION_FILE);
      const client = new Client({ connectionString: replay.url });

      try {
        await client.connect();
        const fx = await seedTwoTenants(client);
        await client.query("BEGIN");
        const orgA = await setupOrg(client, fx.A);
        const orgB = await setupOrg(client, fx.B);

        const pendingA = await approveGift(client, orgA.finance, fx.A, {
          lines: [{ fund: orgA.workerFundId, amount: 2500 }],
        });

        const completedA = await approveGift(client, orgA.finance, fx.A, {
          lines: [{ fund: fx.A.fund, amount: 3000 }],
        });

        const pendingB = await approveGift(client, orgB.finance, fx.B, {
          lines: [{ fund: orgB.workerFundId, amount: 4000 }],
        });

        const completedASucc = await appendFact(
          client,
          completedA.firstFactId,
          "worker_restricted",
          3000,
        );

        await client.query(
          "UPDATE public.parties SET do_not_publish = true WHERE id = ANY($1::uuid[])",
          [[orgA.partyId, orgB.partyId]],
        );
        await client.query(
          `INSERT INTO private.receipt_reissues (
               tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
               requested_at, completed_at, mail_disposition
             )
             VALUES ($1, $2, $3, $4, timestamptz '2026-12-01T12:00:00Z',
                     timestamptz '2026-12-01T12:05:00Z', 'staff')`,
          [
            fx.A.tenant,
            completedA.postedId,
            completedA.firstFactId,
            completedASucc,
          ],
        );

        for (const statement of GUARD_TEST_REVOKES) {
          await client.query(statement);
        }

        await client.query("COMMIT");

        const beforeRows = (
          await client.query(
            `SELECT tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
                      requested_at, completed_at, mail_disposition
                 FROM private.receipt_reissues
                ORDER BY previous_facts_id`,
          )
        ).rows;

        expect(beforeRows).toHaveLength(3);
        const baseCatalog = await catalogSnapshot(client);

        replay.apply(MIGRATION_FILE);

        const afterFirstRows = readRows(
          (
            await client.query(
              `SELECT id, tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
                      requested_at, completed_at, mail_disposition, mail_reason,
                      next_attempt_at, failure_count, reason_code, primary_delivery_id
                 FROM private.receipt_reissues
                ORDER BY previous_facts_id`,
            )
          ).rows,
        );

        expect(afterFirstRows).toHaveLength(3);
        expect(new Set(afterFirstRows.map((row) => readRowId(row))).size).toBe(
          3,
        );

        for (const [index, row] of afterFirstRows.entries()) {
          expect(row).toMatchObject({
            ...beforeRows[index],
            mail_reason: "label",
            next_attempt_at: null,
            failure_count: 0,
            reason_code: null,
            primary_delivery_id: null,
          });
        }

        const afterFirstCatalog = await catalogSnapshot(client);

        replay.apply(MIGRATION_FILE);

        const afterSecondRows = (
          await client.query(
            `SELECT id, tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
                      requested_at, completed_at, mail_disposition, mail_reason,
                      next_attempt_at, failure_count, reason_code, primary_delivery_id
                 FROM private.receipt_reissues
                ORDER BY previous_facts_id`,
          )
        ).rows;

        expect(afterSecondRows).toEqual(afterFirstRows);
        await expect(catalogSnapshot(client)).resolves.toEqual(
          afterFirstCatalog,
        );

        const downSql = extractDownSql();

        await inTx(client, async () => {
          await client.query(downSql);
          const rolledBackCatalog = await catalogSnapshot(client);
          expect(rolledBackCatalog).toEqual(baseCatalog);

          const restoredRows = (
            await client.query(
              `SELECT tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
                        requested_at, completed_at, mail_disposition
                   FROM private.receipt_reissues
                  ORDER BY previous_facts_id`,
            )
          ).rows;

          expect(restoredRows).toEqual(beforeRows);
        });

        await inTx(client, async () => {
          const extraFact = await appendFact(
            client,
            completedA.firstFactId,
            "refund",
            2000,
          );

          await client.query(
            `INSERT INTO private.receipt_reissues (
                 tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
                 completed_at, mail_reason
               )
               VALUES ($1, $2, NULL, $3, clock_timestamp(), 'money')`,
            [fx.A.tenant, completedA.postedId, extraFact],
          );

          const refused = await tryInSavepoint(
            client,
            "sp_down_refused",
            downSql,
          );

          expect(refused).toMatchObject({ ok: false, code: "55000" });
        });

        const idByPrev = new Map(
          afterFirstRows.map((row) => [row.previous_facts_id, readRowId(row)]),
        );

        await client.query("SELECT private.process_receipt_reissues(25)");

        const completedRows = readRows(
          (
            await client.query(
              `SELECT id, previous_facts_id, successor_facts_id, completed_at
                 FROM private.receipt_reissues
                WHERE previous_facts_id = ANY($1::uuid[])
                ORDER BY previous_facts_id`,
              [[pendingA.firstFactId, pendingB.firstFactId]],
            )
          ).rows,
        );

        expect(completedRows).toHaveLength(2);

        for (const row of completedRows) {
          expect(row.id).toBe(idByPrev.get(row.previous_facts_id));
          expect(row.successor_facts_id).toBeTruthy();
          expect(row.completed_at).toBeTruthy();
        }
      } finally {
        await client.end();
        await replay.close();
      }
    }, 420_000);

    it("refuses label rows without a predecessor and keeps predecessor-less rows disabled across first, money, and source_correction", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const orgA = await setupOrg(db, fx.A);
        const orgB = await setupOrg(db, fx.B);

        const giftFirst = await approveGift(db, orgA.finance, fx.A, {
          lines: [{ fund: fx.A.fund, amount: 5000 }],
        });

        const giftMoney = await approveGift(db, orgA.finance, fx.A, {
          lines: [{ fund: fx.A.fund, amount: 6000 }],
        });

        const giftCorrection = await approveGift(db, orgB.finance, fx.B, {
          lines: [{ fund: fx.B.fund, amount: 7000 }],
        });

        const giftLabelNullPrev = await approveGift(db, orgA.finance, fx.A, {
          lines: [{ fund: fx.A.fund, amount: 8000 }],
        });

        const moneySucc = await appendFact(
          db,
          giftMoney.firstFactId,
          "refund",
          4200,
        );

        const correctionSucc = await appendFact(
          db,
          giftCorrection.firstFactId,
          "correction",
          6500,
        );

        const safeLabelSucc = await appendFact(
          db,
          giftLabelNullPrev.firstFactId,
          "worker_restricted",
          8000,
        );

        await clearProducedTargets(db, [fx.A.tenant, fx.B.tenant]);

        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM private.receipt_reissues WHERE tenant_id = ANY($1::uuid[])",
                  [[fx.A.tenant, fx.B.tenant]],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);

        for (const factId of [
          giftFirst.firstFactId,
          moneySucc,
          correctionSucc,
          safeLabelSucc,
        ]) {
          await markFileReady(db, factId);
        }

        const insertedDisabled = (
          await db.query(
            `INSERT INTO private.receipt_reissues (
               tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
               completed_at, mail_reason, mail_disposition
             )
             VALUES
               ($1, $2, NULL, $3, clock_timestamp(), 'first', NULL),
               ($1, $4, NULL, $5, clock_timestamp(), 'money', NULL),
               ($6, $7, NULL, $8, clock_timestamp(), 'source_correction', NULL)
             RETURNING id, successor_facts_id`,
            [
              fx.A.tenant,
              giftFirst.postedId,
              giftFirst.firstFactId,
              giftMoney.postedId,
              moneySucc,
              fx.B.tenant,
              giftCorrection.postedId,
              correctionSucc,
            ],
          )
        ).rows;

        expect(insertedDisabled).toHaveLength(3);

        await db.query("SELECT private.process_receipt_reissues(25)");

        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  `SELECT count(*)::int AS n
                 FROM public.gift_receipt_facts
                WHERE posted_gift_id = ANY($1::uuid[])
                  AND fact_reason = 'worker_restricted'`,
                  [
                    [
                      giftFirst.postedId,
                      giftMoney.postedId,
                      giftCorrection.postedId,
                    ],
                  ],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);

        const dueDisabled = readDueReceipts(
          readRow(
            (await db.query("SELECT private.due_receipt_reissues(200) AS due"))
              .rows[0],
          ).due,
        );

        const disabledIds = new Set([
          giftFirst.firstFactId,
          moneySucc,
          correctionSucc,
        ]);

        expect(
          dueDisabled.filter((row) => disabledIds.has(row.facts_id)),
        ).toEqual([]);

        for (const target of [
          {
            label: "first",
            tenantId: fx.A.tenant,
            stagedId: giftFirst.stagedId,
            donorId: giftFirst.donorId,
            factsId: giftFirst.firstFactId,
          },
          {
            label: "money",
            tenantId: fx.A.tenant,
            stagedId: giftMoney.stagedId,
            donorId: giftMoney.donorId,
            factsId: moneySucc,
          },
          {
            label: "source_correction",
            tenantId: fx.B.tenant,
            stagedId: giftCorrection.stagedId,
            donorId: giftCorrection.donorId,
            factsId: correctionSucc,
          },
        ]) {
          const openDisabled = await tryInSavepoint(
            db,
            `sp_open_disabled_${target.label}`,
            `INSERT INTO public.email_send_logs (
               tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
               staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
             )
             VALUES ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
                     '{"allowed":true}'::jsonb, $5,
                     jsonb_build_object('restriction_reissue', $6::text, 'receipt_facts_id', $6::text))`,
            [
              target.tenantId,
              `receipt-reissue/${target.factsId}`,
              target.stagedId,
              target.donorId,
              HASH_A,
              target.factsId,
            ],
          );

          expect(openDisabled, target.label).toMatchObject({
            ok: false,
            code: "40001",
          });
        }

        const explicitNullPrevLabel = await tryInSavepoint(
          db,
          "sp_null_prev_label_mail_explicit",
          `INSERT INTO private.receipt_reissues (
             tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
             requested_at, completed_at, mail_reason, mail_disposition
           )
           VALUES ($1, $2, NULL, $3, timestamptz '2026-01-01T00:00:00Z',
                   clock_timestamp(), 'label', NULL)`,
          [fx.A.tenant, giftLabelNullPrev.postedId, safeLabelSucc],
        );

        expect(explicitNullPrevLabel).toMatchObject({
          ok: false,
          code: "23514",
          constraint: "receipt_reissues_label_requires_predecessor_check",
        });

        const defaultNullPrevLabel = await tryInSavepoint(
          db,
          "sp_null_prev_label_mail_default",
          `INSERT INTO private.receipt_reissues (
             tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
             requested_at, completed_at, mail_disposition
           )
           VALUES ($1, $2, NULL, $3, timestamptz '2026-01-01T00:00:00Z',
                   clock_timestamp(), NULL)`,
          [fx.A.tenant, giftLabelNullPrev.postedId, safeLabelSucc],
        );

        expect(defaultNullPrevLabel).toMatchObject({
          ok: false,
          code: "23514",
          constraint: "receipt_reissues_label_requires_predecessor_check",
        });

        const dueWithoutNullPrevLabel = readDueReceipts(
          readRow(
            (await db.query("SELECT private.due_receipt_reissues(200) AS due"))
              .rows[0],
          ).due,
        );

        expect(
          dueWithoutNullPrevLabel.filter(
            (row) => row.facts_id === safeLabelSucc,
          ),
        ).toEqual([]);

        const openNullPrevLabelRefused = await tryInSavepoint(
          db,
          "sp_open_null_prev_label_refused",
          `INSERT INTO public.email_send_logs (
             tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
             staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
           )
           VALUES ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
                   '{"allowed":true}'::jsonb, $5,
                   jsonb_build_object('restriction_reissue', $6::text, 'receipt_facts_id', $6::text))`,
          [
            fx.A.tenant,
            `receipt-reissue/${safeLabelSucc}`,
            giftLabelNullPrev.stagedId,
            giftLabelNullPrev.donorId,
            HASH_A,
            safeLabelSucc,
          ],
        );

        expect(openNullPrevLabelRefused).toMatchObject({
          ok: false,
          code: "40001",
        });

        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.email_send_logs WHERE tenant_id = $1 AND staged_gift_id = $2",
                  [fx.A.tenant, giftLabelNullPrev.stagedId],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
      }));

    it("serves predecessor-bearing rows through due_receipt_reissues and register_reissued_receipt_delivery identically for label and money reasons", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const orgA = await setupOrg(db, fx.A);

        const giftPrevLabel = await approveGift(db, orgA.finance, fx.A, {
          lines: [{ fund: fx.A.fund, amount: 8500 }],
        });

        const giftPrevMoney = await approveGift(db, orgA.finance, fx.A, {
          lines: [{ fund: fx.A.fund, amount: 9000 }],
        });

        const prevLabelSucc = await appendFact(
          db,
          giftPrevLabel.firstFactId,
          "worker_restricted",
          8500,
        );

        const prevMoneySucc = await appendFact(
          db,
          giftPrevMoney.firstFactId,
          "worker_restricted",
          9000,
        );

        await markFileReady(db, prevLabelSucc);
        await markFileReady(db, prevMoneySucc);

        const prevLabelRowId = readRowId(
          (
            await db.query(
              `INSERT INTO private.receipt_reissues (
               tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
               requested_at, completed_at, mail_reason, mail_disposition
             )
             VALUES ($1, $2, $3, $4, timestamptz '2026-01-01T00:00:00Z',
                     clock_timestamp(), 'label', NULL)
             RETURNING id`,
              [
                fx.A.tenant,
                giftPrevLabel.postedId,
                giftPrevLabel.firstFactId,
                prevLabelSucc,
              ],
            )
          ).rows[0],
        );

        const prevMoneyRowId = readRowId(
          (
            await db.query(
              `INSERT INTO private.receipt_reissues (
               tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
               requested_at, completed_at, mail_reason, mail_disposition
             )
             VALUES ($1, $2, $3, $4, timestamptz '2026-01-01T00:00:00Z',
                     clock_timestamp(), 'money', NULL)
             RETURNING id`,
              [
                fx.A.tenant,
                giftPrevMoney.postedId,
                giftPrevMoney.firstFactId,
                prevMoneySucc,
              ],
            )
          ).rows[0],
        );

        const dueWithPredecessor = readDueReceipts(
          readRow(
            (await db.query("SELECT private.due_receipt_reissues(200) AS due"))
              .rows[0],
          ).due,
        );

        expect(dueWithPredecessor).toContainEqual({
          tenant_id: fx.A.tenant,
          staged_gift_id: giftPrevLabel.stagedId,
          facts_id: prevLabelSucc,
        });
        expect(dueWithPredecessor).toContainEqual({
          tenant_id: fx.A.tenant,
          staged_gift_id: giftPrevMoney.stagedId,
          facts_id: prevMoneySucc,
        });

        for (const pair of [
          {
            name: "label",
            rowId: prevLabelRowId,
            gift: giftPrevLabel,
            succId: prevLabelSucc,
          },
          {
            name: "money_with_predecessor",
            rowId: prevMoneyRowId,
            gift: giftPrevMoney,
            succId: prevMoneySucc,
          },
        ]) {
          const touchedAt = readBoolean(
            readRow(
              (
                await db.query(
                  "SELECT requested_at > timestamptz '2026-01-01T00:00:00Z' AS updated FROM private.receipt_reissues WHERE id = $1",
                  [pair.rowId],
                )
              ).rows[0],
            ).updated,
          );

          expect(touchedAt, pair.name).toBe(true);

          const wrongKey = await tryInSavepoint(
            db,
            `sp_wrong_key_${pair.name}`,
            `INSERT INTO public.email_send_logs (
               tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
               staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
             )
             VALUES ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
                     '{"allowed":true}'::jsonb, $5,
                     jsonb_build_object('restriction_reissue', $6::text, 'receipt_facts_id', $6::text))`,
            [
              fx.A.tenant,
              `receipt-reissue/wrong-${pair.succId}`,
              pair.gift.stagedId,
              pair.gift.donorId,
              HASH_A,
              pair.succId,
            ],
          );

          expect(wrongKey, `${pair.name}: wrongKey`).toMatchObject({
            ok: false,
            code: "40001",
          });

          const wrongFactsMeta = await tryInSavepoint(
            db,
            `sp_wrong_meta_${pair.name}`,
            `INSERT INTO public.email_send_logs (
               tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
               staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
             )
             VALUES ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
                     '{"allowed":true}'::jsonb, $5,
                     jsonb_build_object('restriction_reissue', $6::text, 'receipt_facts_id', $7::text))`,
            [
              fx.A.tenant,
              `receipt-reissue/${pair.succId}`,
              pair.gift.stagedId,
              pair.gift.donorId,
              HASH_A,
              pair.succId,
              pair.gift.firstFactId,
            ],
          );

          expect(wrongFactsMeta, `${pair.name}: wrongFactsMeta`).toMatchObject({
            ok: false,
            code: "40001",
          });

          const senderMissing = await tryInSavepoint(
            db,
            `sp_sender_missing_${pair.name}`,
            `INSERT INTO public.email_send_logs (
               tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
               staged_gift_id, recipient_kind, recipient_id, status, error_code, consent, request_digest, metadata
             )
             VALUES ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'not_sent', 'sender_missing',
                     '{"allowed":true}'::jsonb, $5,
                     jsonb_build_object('restriction_reissue', $6::text, 'receipt_facts_id', $6::text))`,
            [
              fx.A.tenant,
              `receipt-reissue/${pair.succId}`,
              pair.gift.stagedId,
              pair.gift.donorId,
              HASH_A,
              pair.succId,
            ],
          );

          expect(senderMissing, `${pair.name}: senderMissing`).toMatchObject({
            ok: false,
            code: "40001",
          });

          await db.query(`SAVEPOINT sp_newer_fact_${pair.name}`);

          try {
            await appendFact(db, pair.gift.firstFactId, "correction", 5100);

            const supersededOpen = await attempt(
              db,
              `INSERT INTO public.email_send_logs (
                 tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
                 staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
               )
               VALUES ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
                       '{"allowed":true}'::jsonb, $5,
                       jsonb_build_object('restriction_reissue', $6::text, 'receipt_facts_id', $6::text))`,
              [
                fx.A.tenant,
                `receipt-reissue/${pair.succId}`,
                pair.gift.stagedId,
                pair.gift.donorId,
                HASH_A,
                pair.succId,
              ],
            );

            expect(
              supersededOpen,
              `${pair.name}: supersededOpen`,
            ).toMatchObject({
              ok: false,
              code: "40001",
            });
          } finally {
            await db.query(`ROLLBACK TO SAVEPOINT sp_newer_fact_${pair.name}`);
            await db.query(`RELEASE SAVEPOINT sp_newer_fact_${pair.name}`);
          }

          const opened = await insertReceiptLog(db, {
            tenantId: fx.A.tenant,
            stagedGiftId: pair.gift.stagedId,
            donorId: pair.gift.donorId,
            key: `receipt-reissue/${pair.succId}`,
            metadata: {
              restriction_reissue: pair.succId,
              receipt_facts_id: pair.succId,
            },
          });

          expect(opened.ok, `${pair.name}: ${opened.message}`).toBe(true);

          expect(
            (
              await db.query(
                "SELECT mail_disposition FROM private.receipt_reissues WHERE id = $1",
                [pair.rowId],
              )
            ).rows,
            pair.name,
          ).toEqual([{ mail_disposition: "opened" }]);
        }
      }));

    it.each(["financial_first", "label_first"] as const)(
      "serializes a label pass and a financial write on the same gift without deadlock (%s) while leaving another gift unblocked",
      async (order) => {
        const fx = await seedTwoTenants(db);
        const s1 = new Client({ connectionString: ADMIN_URL });
        const s2 = new Client({ connectionString: ADMIN_URL });
        const s3 = new Client({ connectionString: ADMIN_URL });

        try {
          await Promise.all([s1.connect(), s2.connect(), s3.connect()]);
          await db.query("BEGIN");
          const orgA = await setupOrg(db, fx.A);
          const orgB = await setupOrg(db, fx.B);

          const giftA = await approveGift(db, orgA.finance, fx.A, {
            lines: [{ fund: orgA.workerFundId, amount: 5000 }],
          });

          const giftB = await approveGift(db, orgB.finance, fx.B, {
            lines: [{ fund: fx.B.fund, amount: 4000 }],
          });

          await db.query(
            "UPDATE public.parties SET do_not_publish = true WHERE id = $1",
            [orgA.partyId],
          );

          for (const statement of GUARD_TEST_REVOKES) {
            await db.query(statement);
          }

          await db.query("COMMIT");

          const financialInsertSql = `
            INSERT INTO public.gift_receipt_facts (
              tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number,
              facts_version, fact_reason, donor_legal_name, donor_address,
              issuer_legal_name, issuer_country_code, issuer_tax_id, currency,
              gift_date, total_amount_cents, tax_deductible_amount_cents,
              issued_at, lines_snapshot
            )
            SELECT tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number,
                   facts_version + 1, 'refund', donor_legal_name, donor_address,
                   issuer_legal_name, issuer_country_code, issuer_tax_id, currency,
                   gift_date, 3500, 3500, issued_at,
                   jsonb_set(jsonb_set(lines_snapshot, '{0,amount_cents}', '3500'), '{0,label}', to_jsonb('Former Name'::text))
              FROM public.gift_receipt_facts
             WHERE tenant_id = $1 AND posted_gift_id = $2
             ORDER BY facts_version DESC
             LIMIT 1
            RETURNING id`;

          const otherGiftWrite = async () => {
            await s3.query("BEGIN");
            await s3.query("SET LOCAL lock_timeout = '2s'");
            await s3.query(
              "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 2681))",
              [giftB.postedId],
            );

            const inserted = await launch(s3, financialInsertSql, [
              fx.B.tenant,
              giftB.postedId,
            ]);

            await s3.query(inserted.ok ? "COMMIT" : "ROLLBACK");

            return inserted;
          };

          const writeFinancialChangeFirst = async () => {
            const workerPid = await pidOf(s2);
            await s1.query("BEGIN");
            await s1.query("SET LOCAL lock_timeout = '5s'");
            await s1.query(
              "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 2681))",
              [giftA.postedId],
            );

            const insertedA = await launch(s1, financialInsertSql, [
              fx.A.tenant,
              giftA.postedId,
            ]);

            expect(
              insertedA.ok,
              insertedA.ok ? undefined : insertedA.message,
            ).toBe(true);

            await s2.query("BEGIN");
            await s2.query("SET LOCAL lock_timeout = '5s'");

            const workerPending = launch(
              s2,
              "SELECT private.process_receipt_reissues(25)",
            );

            const waited = await blockedBy(db, workerPid);
            expect(waited).toBe(true);

            const unrelated = await otherGiftWrite();
            expect(
              unrelated.ok,
              unrelated.ok ? undefined : unrelated.message,
            ).toBe(true);

            const queueTouch = await launch(
              s1,
              "UPDATE private.receipt_reissues SET requested_at = clock_timestamp() WHERE tenant_id = $1 AND posted_gift_id = $2",
              [fx.A.tenant, giftA.postedId],
            );

            expect(
              queueTouch.ok,
              queueTouch.ok ? undefined : queueTouch.message,
            ).toBe(true);
            await s1.query("COMMIT");

            const workerResult = await workerPending;
            await s2.query(workerResult.ok ? "COMMIT" : "ROLLBACK");
            expect(
              workerResult.ok,
              workerResult.ok ? undefined : workerResult.message,
            ).toBe(true);
          };

          const processLabelFirst = async () => {
            const financialPid = await pidOf(s2);
            await s1.query("BEGIN");
            await s1.query("SET LOCAL lock_timeout = '5s'");

            const firstPass = await launch(
              s1,
              "SELECT private.process_receipt_reissues(25)",
            );

            expect(
              firstPass.ok,
              firstPass.ok ? undefined : firstPass.message,
            ).toBe(true);

            await s2.query("BEGIN");
            await s2.query("SET LOCAL lock_timeout = '5s'");

            const financialPending = (async () => {
              const lockRes = await launch(
                s2,
                "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 2681))",
                [giftA.postedId],
              );

              if (!lockRes.ok) {
                return lockRes;
              }

              const touchRes = await launch(
                s2,
                "UPDATE private.receipt_reissues SET requested_at = clock_timestamp() WHERE tenant_id = $1 AND posted_gift_id = $2",
                [fx.A.tenant, giftA.postedId],
              );

              if (!touchRes.ok) {
                return touchRes;
              }

              return await launch(s2, financialInsertSql, [
                fx.A.tenant,
                giftA.postedId,
              ]);
            })();

            const waited = await blockedBy(db, financialPid);
            expect(waited).toBe(true);

            const unrelated = await otherGiftWrite();
            expect(
              unrelated.ok,
              unrelated.ok ? undefined : unrelated.message,
            ).toBe(true);

            await s1.query("COMMIT");

            const financialResult = await financialPending;
            await s2.query(financialResult.ok ? "COMMIT" : "ROLLBACK");
            expect(
              financialResult.ok,
              financialResult.ok ? undefined : financialResult.message,
            ).toBe(true);
          };

          await (order === "financial_first"
            ? writeFinancialChangeFirst()
            : processLabelFirst());

          await db.query("SELECT private.process_receipt_reissues(25)");

          const headA = readRows(
            (
              await db.query(
                `SELECT fact_reason, total_amount_cents::int AS cents, lines_snapshot->0->>'label' AS label
                 FROM public.gift_receipt_facts
                WHERE tenant_id = $1 AND posted_gift_id = $2
                ORDER BY facts_version DESC
                LIMIT 1`,
                [fx.A.tenant, giftA.postedId],
              )
            ).rows,
          )[0];

          expect(headA).toEqual({
            fact_reason: "worker_restricted",
            cents: 3500,
            label: "Project",
          });

          const headB = readRows(
            (
              await db.query(
                `SELECT fact_reason, total_amount_cents::int AS cents
                 FROM public.gift_receipt_facts
                WHERE tenant_id = $1 AND posted_gift_id = $2
                ORDER BY facts_version DESC
                LIMIT 1`,
                [fx.B.tenant, giftB.postedId],
              )
            ).rows,
          )[0];

          expect(headB).toEqual({ fact_reason: "refund", cents: 3500 });
        } finally {
          await Promise.allSettled([
            s1.query("ROLLBACK").catch(() => undefined),
            s2.query("ROLLBACK").catch(() => undefined),
            s3.query("ROLLBACK").catch(() => undefined),
          ]);
          await Promise.allSettled([s1.end(), s2.end(), s3.end()]);
          await removeTwoTenants(db, fx);
        }
      },
    );

    it.each(["head_needs_reissue", "head_already_safe"] as const)(
      "keeps a Party publication edit racing the label worker succeeding and completes the reopened row without overwriting its successor (%s)",
      async (scenario) => {
        const fx = await seedTwoTenants(db);
        const s1 = new Client({ connectionString: ADMIN_URL });
        const s2 = new Client({ connectionString: ADMIN_URL });
        const s3 = new Client({ connectionString: ADMIN_URL });

        try {
          await Promise.all([s1.connect(), s2.connect(), s3.connect()]);
          await db.query("BEGIN");
          const orgA = await setupOrg(db, fx.A);
          const orgB = await setupOrg(db, fx.B);

          const giftA = await approveGift(db, orgA.finance, fx.A, {
            lines: [{ fund: orgA.workerFundId, amount: 5000 }],
          });

          const giftB = await approveGift(db, orgB.finance, fx.B, {
            lines: [{ fund: fx.B.fund, amount: 4000 }],
          });

          await db.query(
            `UPDATE public.parties
                SET security_level = 'restricted',
                    public_alias = 'Alias One',
                    do_not_publish = false
              WHERE id = $1`,
            [orgA.partyId],
          );

          for (const statement of GUARD_TEST_REVOKES) {
            await db.query(statement);
          }

          await db.query("COMMIT");

          const initialQueue = (
            await db.query(
              `SELECT id, previous_facts_id, successor_facts_id, completed_at
                 FROM private.receipt_reissues
                WHERE tenant_id = $1 AND posted_gift_id = $2
                  AND previous_facts_id IS NOT NULL`,
              [fx.A.tenant, giftA.postedId],
            )
          ).rows;

          expect(initialQueue).toHaveLength(1);
          expect(initialQueue[0]).toMatchObject({
            previous_facts_id: giftA.firstFactId,
            successor_facts_id: null,
            completed_at: null,
          });
          const q1Id = readRowId(initialQueue[0]);

          const client2Pid = await pidOf(s2);
          await s1.query("BEGIN");
          await s1.query("SET LOCAL lock_timeout = '5s'");

          const workerPass = await launch(
            s1,
            "SELECT private.process_receipt_reissues(25)",
          );

          expect(
            workerPass.ok,
            workerPass.ok ? undefined : workerPass.message,
          ).toBe(true);

          const heldRow = readRow(
            (
              await s1.query(
                `SELECT id, successor_facts_id, completed_at
                 FROM private.receipt_reissues
                WHERE id = $1`,
                [q1Id],
              )
            ).rows[0],
          );

          expect(heldRow.successor_facts_id).toBeTruthy();
          expect(heldRow.completed_at).toBeTruthy();
          const v2Id = readText(heldRow.successor_facts_id);

          await s2.query("BEGIN");
          await s2.query("SET LOCAL lock_timeout = '5s'");

          const publicationPending = launch(
            s2,
            "UPDATE public.parties SET do_not_publish = true WHERE id = $1",
            [orgA.partyId],
          );

          const waited = await blockedBy(db, client2Pid);
          expect(waited).toBe(true);

          await s3.query("BEGIN");
          await s3.query("SET LOCAL lock_timeout = '2s'");
          await s3.query(
            "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 2681))",
            [giftB.postedId],
          );

          const otherGiftRes = await launch(
            s3,
            `INSERT INTO public.gift_receipt_facts (
               tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number,
               facts_version, fact_reason, donor_legal_name, donor_address,
               issuer_legal_name, issuer_country_code, issuer_tax_id, currency,
               gift_date, total_amount_cents, tax_deductible_amount_cents,
               issued_at, lines_snapshot
             )
             SELECT tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number,
                    facts_version + 1, 'refund', donor_legal_name, donor_address,
                    issuer_legal_name, issuer_country_code, issuer_tax_id, currency,
                    gift_date, 3000, 3000, issued_at,
                    jsonb_set(lines_snapshot, '{0,amount_cents}', '3000')
               FROM public.gift_receipt_facts
              WHERE tenant_id = $1 AND posted_gift_id = $2
              ORDER BY facts_version DESC
              LIMIT 1
             RETURNING id`,
            [fx.B.tenant, giftB.postedId],
          );

          await s3.query(otherGiftRes.ok ? "COMMIT" : "ROLLBACK");
          expect(
            otherGiftRes.ok,
            otherGiftRes.ok ? undefined : otherGiftRes.message,
          ).toBe(true);

          await s1.query("COMMIT");

          const publicationResult = await publicationPending;
          await s2.query(publicationResult.ok ? "COMMIT" : "ROLLBACK");
          expect(
            publicationResult.ok,
            publicationResult.ok ? undefined : publicationResult.message,
          ).toBe(true);

          const reopenedRow = readRows(
            (
              await db.query(
                `SELECT id, previous_facts_id, successor_facts_id, completed_at
                 FROM private.receipt_reissues
                WHERE id = $1`,
                [q1Id],
              )
            ).rows,
          )[0];

          expect(reopenedRow).toEqual({
            id: q1Id,
            previous_facts_id: giftA.firstFactId,
            successor_facts_id: v2Id,
            completed_at: null,
          });

          if (scenario === "head_already_safe") {
            await db.query(
              "UPDATE public.parties SET do_not_publish = false WHERE id = $1",
              [orgA.partyId],
            );
          }

          const headNeedsReissue = readBoolean(
            readRow(
              (
                await db.query(
                  `SELECT private.receipt_facts_need_reissue(f) AS needs
                 FROM public.gift_receipt_facts f
                WHERE f.id = $1`,
                  [v2Id],
                )
              ).rows[0],
            ).needs,
          );

          expect(headNeedsReissue).toBe(scenario === "head_needs_reissue");

          await db.query("SELECT private.process_receipt_reissues(25)");

          const afterPassRow = readRow(
            (
              await db.query(
                `SELECT id, previous_facts_id, successor_facts_id, completed_at
                 FROM private.receipt_reissues
                WHERE id = $1`,
                [q1Id],
              )
            ).rows[0],
          );

          expect(afterPassRow.previous_facts_id).toBe(giftA.firstFactId);
          expect(afterPassRow.successor_facts_id).toBe(v2Id);
          expect(afterPassRow.completed_at).toBeTruthy();

          const headAfterFirstPass = readRows(
            (
              await db.query(
                `SELECT id, facts_version::int AS version
                 FROM public.gift_receipt_facts
                WHERE tenant_id = $1 AND posted_gift_id = $2
                ORDER BY facts_version DESC
                LIMIT 1`,
                [fx.A.tenant, giftA.postedId],
              )
            ).rows,
          )[0];

          expect(headAfterFirstPass).toEqual({ id: v2Id, version: 2 });

          const headQueueRows = (
            await db.query(
              `SELECT id, previous_facts_id, successor_facts_id, completed_at
                 FROM private.receipt_reissues
                WHERE tenant_id = $1 AND posted_gift_id = $2 AND previous_facts_id = $3`,
              [fx.A.tenant, giftA.postedId, v2Id],
            )
          ).rows;

          const reissueHead = async () => {
            expect(headQueueRows).toHaveLength(1);
            expect(headQueueRows[0]).toMatchObject({
              previous_facts_id: v2Id,
              successor_facts_id: null,
              completed_at: null,
            });

            await db.query("SELECT private.process_receipt_reissues(25)");

            const finalHead = readRows(
              (
                await db.query(
                  `SELECT facts_version::int AS version, fact_reason, lines_snapshot->0->>'label' AS label
                   FROM public.gift_receipt_facts
                  WHERE tenant_id = $1 AND posted_gift_id = $2
                  ORDER BY facts_version DESC
                  LIMIT 1`,
                  [fx.A.tenant, giftA.postedId],
                )
              ).rows,
            )[0];

            expect(finalHead).toEqual({
              version: 3,
              fact_reason: "worker_restricted",
              label: "Project",
            });
          };

          const verifyUnchangedHead = () => {
            expect(headQueueRows).toHaveLength(0);
          };

          if (scenario === "head_needs_reissue") {
            await reissueHead();
          } else {
            verifyUnchangedHead();
          }

          const openRows = readInteger(
            readRow(
              (
                await db.query(
                  `SELECT count(*)::int AS n
                 FROM private.receipt_reissues
                WHERE tenant_id = $1 AND posted_gift_id = $2 AND completed_at IS NULL`,
                  [fx.A.tenant, giftA.postedId],
                )
              ).rows[0],
            ).n,
          );

          expect(openRows).toBe(0);
        } finally {
          await Promise.allSettled([
            s1.query("ROLLBACK").catch(() => undefined),
            s2.query("ROLLBACK").catch(() => undefined),
            s3.query("ROLLBACK").catch(() => undefined),
          ]);
          await Promise.allSettled([s1.end(), s2.end(), s3.end()]);
          await removeTwoTenants(db, fx);
        }
      },
    );

    it("denies direct table DML and private helper execution to anon, authenticated, service_role, and tenant_guard, and isolates tenant A's reissue pass from tenant B", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const orgA = await setupOrg(db, fx.A);
        const orgB = await setupOrg(db, fx.B);

        const giftA = await approveGift(db, orgA.finance, fx.A, {
          lines: [{ fund: orgA.workerFundId, amount: 2500 }],
        });

        const giftB = await approveGift(db, orgB.finance, fx.B, {
          lines: [{ fund: fx.B.fund, amount: 3000 }],
        });

        await clearProducedTargets(db, [fx.A.tenant, fx.B.tenant]);

        await db.query(
          "UPDATE public.parties SET do_not_publish = true WHERE id = $1",
          [orgA.partyId],
        );

        const bMoneyRow = readRow(
          (
            await db.query(
              `INSERT INTO private.receipt_reissues (
               tenant_id, posted_gift_id, previous_facts_id, successor_facts_id,
               completed_at, mail_reason, mail_disposition
             )
             VALUES ($1, $2, NULL, $3, clock_timestamp(), 'money', 'held')
             RETURNING id, mail_disposition, requested_at, completed_at, primary_delivery_id`,
              [fx.B.tenant, giftB.postedId, giftB.firstFactId],
            )
          ).rows[0],
        );

        for (const grantee of [
          "anon",
          "authenticated",
          "service_role",
          "tenant_guard",
        ] as const) {
          const queries = [
            "SELECT * FROM private.receipt_reissues LIMIT 1",
            `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, successor_facts_id, completed_at)
             VALUES ('${fx.A.tenant}', '${giftA.postedId}', '${giftA.firstFactId}', now())`,
            "UPDATE private.receipt_reissues SET mail_disposition = 'held'",
            "DELETE FROM private.receipt_reissues",
            "SELECT private.process_receipt_reissues(1)",
            "SELECT private.due_receipt_reissues(1)",
            "SELECT private.scan_receipt_reissue_rollout(1)",
            `SELECT private.reissue_delivery_disposition('${fx.A.tenant}', '${giftA.stagedId}', '${giftA.donorId}')`,
          ];

          for (const sql of queries) {
            await db.query("SAVEPOINT sp_acl");

            try {
              await role(db, grantee);
              const res = await attempt(db, sql);
              expect(res, `${grantee}: ${sql}`).toMatchObject({
                ok: false,
                code: "42501",
              });
            } finally {
              await db.query("ROLLBACK TO SAVEPOINT sp_acl");
              await db.query("RELEASE SAVEPOINT sp_acl");
              await role(db, null);
            }
          }

          for (const fnSig of [
            "private.process_receipt_reissues(integer)",
            "private.due_receipt_reissues(integer)",
            "private.register_reissued_receipt_delivery()",
            "private.validate_receipt_reissue_refs()",
            "private.enqueue_worker_receipt_reissues()",
            "private.scan_receipt_reissue_rollout(integer)",
            "private.queue_financial_receipt_reissue()",
            "private.reissue_delivery_disposition(uuid,uuid,uuid)",
          ]) {
            const allowed = readBoolean(
              readRow(
                (
                  await db.query(
                    "SELECT has_function_privilege($1, $2::regprocedure, 'EXECUTE') AS allowed",
                    [grantee, fnSig],
                  )
                ).rows[0],
              ).allowed,
            );

            expect(allowed, `${grantee} -> ${fnSig}`).toBe(false);
          }
        }

        await db.query("SELECT private.process_receipt_reissues(25)");

        const safeA = readRowId(
          (
            await db.query(
              `SELECT id FROM public.gift_receipt_facts
              WHERE tenant_id = $1 AND posted_gift_id = $2
              ORDER BY facts_version DESC LIMIT 1`,
              [fx.A.tenant, giftA.postedId],
            )
          ).rows[0],
        );

        await markFileReady(db, safeA);

        const crossTenantOpen = await tryInSavepoint(
          db,
          "sp_cross_open",
          `INSERT INTO public.email_send_logs (
             tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
             staged_gift_id, recipient_kind, recipient_id, status, consent, request_digest, metadata
           )
           VALUES ($1, $2, gen_random_uuid()::text, 'receipt', 'staged_gift', $3, $3, 'donor', $4, 'pending',
                   '{"allowed":true}'::jsonb, $5,
                   jsonb_build_object('restriction_reissue', $6::text, 'receipt_facts_id', $6::text))`,
          [
            fx.A.tenant,
            `receipt-reissue/${giftB.firstFactId}`,
            giftA.stagedId,
            giftA.donorId,
            HASH_A,
            giftB.firstFactId,
          ],
        );

        expect(crossTenantOpen).toMatchObject({ ok: false, code: "40001" });

        const dueA = readDueReceipts(
          readRow(
            (await db.query("SELECT private.due_receipt_reissues(200) AS due"))
              .rows[0],
          ).due,
        );

        expect(dueA).toContainEqual(
          expect.objectContaining({ tenant_id: fx.A.tenant, facts_id: safeA }),
        );
        expect(dueA.some((row) => row.tenant_id === fx.B.tenant)).toBe(false);

        const openedA = await insertReceiptLog(db, {
          tenantId: fx.A.tenant,
          stagedGiftId: giftA.stagedId,
          donorId: giftA.donorId,
          key: `receipt-reissue/${safeA}`,
          metadata: {
            restriction_reissue: safeA,
            receipt_facts_id: safeA,
          },
        });

        expect(openedA.ok, openedA.message).toBe(true);

        const bAfter = readRows(
          (
            await db.query(
              `SELECT id, mail_disposition, requested_at, completed_at, primary_delivery_id
               FROM private.receipt_reissues
              WHERE id = $1`,
              [bMoneyRow.id],
            )
          ).rows,
        )[0];

        expect(bAfter).toEqual(bMoneyRow);
      }));

    it("keeps previous-release label insert, upsert, process, due, and open statements working against the expanded table", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const orgA = await setupOrg(db, fx.A);

        const giftA = await approveGift(db, orgA.finance, fx.A, {
          lines: [{ fund: orgA.workerFundId, amount: 2500 }],
        });

        const firstUpsert = await attempt(
          db,
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id)
           VALUES ($1, $2, $3)
           ON CONFLICT (previous_facts_id) DO UPDATE SET completed_at = NULL
           RETURNING id, mail_reason`,
          [fx.A.tenant, giftA.postedId, giftA.firstFactId],
        );

        expect(firstUpsert.ok, firstUpsert.message).toBe(true);
        expect(firstUpsert.rows[0]).toMatchObject({ mail_reason: "label" });
        const rowId = readRowId(firstUpsert.rows[0]);

        await db.query(
          "UPDATE private.receipt_reissues SET completed_at = clock_timestamp() WHERE previous_facts_id = $1",
          [giftA.firstFactId],
        );

        const reopenUpsert = await attempt(
          db,
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id)
           VALUES ($1, $2, $3)
           ON CONFLICT (previous_facts_id) DO UPDATE SET completed_at = NULL
           RETURNING id, completed_at`,
          [fx.A.tenant, giftA.postedId, giftA.firstFactId],
        );

        expect(reopenUpsert.ok, reopenUpsert.message).toBe(true);
        expect(reopenUpsert.rows[0]).toEqual({ id: rowId, completed_at: null });

        const doNothing = await attempt(
          db,
          `INSERT INTO private.receipt_reissues (tenant_id, posted_gift_id, previous_facts_id)
           VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING`,
          [fx.A.tenant, giftA.postedId, giftA.firstFactId],
        );

        expect(doNothing.ok, doNothing.message).toBe(true);

        await db.query(
          "UPDATE public.parties SET do_not_publish = true WHERE id = $1",
          [orgA.partyId],
        );

        await db.query("SAVEPOINT sp_prev_release_fns");

        try {
          await db.query(`
            CREATE OR REPLACE FUNCTION private.process_receipt_reissues(p_limit integer) RETURNS void
            LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $fn$
            DECLARE
              fact public.gift_receipt_facts%ROWTYPE;
              task private.receipt_reissues%ROWTYPE;
              next_id uuid;
            BEGIN
              FOR task IN SELECT q.* FROM private.receipt_reissues q WHERE q.completed_at IS NULL
                   ORDER BY q.posted_gift_id, q.previous_facts_id LIMIT p_limit FOR UPDATE SKIP LOCKED LOOP
                PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(task.posted_gift_id::text, 2681));
                SELECT f.* INTO STRICT fact FROM public.gift_receipt_facts f
                  WHERE (f.tenant_id, f.posted_gift_id) = (task.tenant_id, task.posted_gift_id) ORDER BY f.facts_version DESC LIMIT 1;
                IF fact.id <> task.previous_facts_id THEN
                  UPDATE private.receipt_reissues SET completed_at = clock_timestamp() WHERE previous_facts_id = task.previous_facts_id;
                  CONTINUE;
                END IF;
                INSERT INTO public.gift_receipt_facts(tenant_id, posted_gift_id, legal_entity_id, donor_id, receipt_number, facts_version, fact_reason,
                    donor_legal_name, donor_address, issuer_legal_name, issuer_country_code, issuer_tax_id, currency, gift_date,
                    total_amount_cents, tax_deductible_amount_cents, issued_at, lines_snapshot)
                VALUES(fact.tenant_id, fact.posted_gift_id, fact.legal_entity_id, fact.donor_id, fact.receipt_number, fact.facts_version + 1, 'worker_restricted',
                    fact.donor_legal_name, fact.donor_address, fact.issuer_legal_name, fact.issuer_country_code, fact.issuer_tax_id, fact.currency, fact.gift_date,
                    fact.total_amount_cents, fact.tax_deductible_amount_cents, fact.issued_at, private.publication_safe_receipt_lines(fact.tenant_id, fact.lines_snapshot))
                RETURNING id INTO next_id;
                UPDATE private.receipt_reissues SET successor_facts_id = next_id, completed_at = clock_timestamp() WHERE previous_facts_id = task.previous_facts_id;
              END LOOP;
            END $fn$;

            CREATE OR REPLACE FUNCTION private.due_receipt_reissues(p_limit integer) RETURNS jsonb
            LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $fn$
            DECLARE task record; decision text; due jsonb := '[]'::jsonb;
            BEGIN
              FOR task IN SELECT q.previous_facts_id, q.tenant_id, q.successor_facts_id, g.staged_gift_id, f.donor_id
                  FROM private.receipt_reissues q JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
                  JOIN public.gift_receipt_facts f ON (f.tenant_id, f.id) = (q.tenant_id, q.successor_facts_id)
                  WHERE (q.mail_disposition IS NULL OR q.mail_disposition = 'uncertain')
                    AND EXISTS(SELECT 1 FROM public.gift_receipt_files r WHERE (r.tenant_id, r.facts_id) = (f.tenant_id, f.id) AND r.status = 'ready')
                  ORDER BY (q.mail_disposition IS NOT DISTINCT FROM 'uncertain'), q.requested_at, q.previous_facts_id LIMIT p_limit FOR UPDATE OF q SKIP LOCKED LOOP
                IF authz.receipt_version_obsolete(task.tenant_id, task.staged_gift_id, task.successor_facts_id::text) THEN
                  decision := 'ineligible';
                ELSE
                  decision := private.reissue_delivery_disposition(task.tenant_id, task.staged_gift_id, task.donor_id);
                END IF;
                IF decision = 'automatic' THEN
                  due := due || jsonb_build_object('tenant_id', task.tenant_id, 'staged_gift_id', task.staged_gift_id, 'facts_id', task.successor_facts_id);
                  UPDATE private.receipt_reissues SET mail_disposition = NULL, requested_at = clock_timestamp() WHERE previous_facts_id = task.previous_facts_id;
                ELSIF decision = 'uncertain' THEN
                  UPDATE private.receipt_reissues SET mail_disposition = 'uncertain', requested_at = clock_timestamp() WHERE previous_facts_id = task.previous_facts_id;
                ELSE
                  UPDATE private.receipt_reissues SET mail_disposition = COALESCE(decision, 'ineligible') WHERE previous_facts_id = task.previous_facts_id;
                END IF;
              END LOOP;
              RETURN due;
            END $fn$;

            CREATE OR REPLACE FUNCTION private.register_reissued_receipt_delivery() RETURNS trigger
            LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $fn$
            DECLARE target private.receipt_reissues%ROWTYPE;
            BEGIN
              IF NEW.status = 'not_sent' AND NEW.error_code = 'sender_missing' THEN
                RAISE EXCEPTION 'Sender is not connected for receipt reissue.' USING ERRCODE = '40001';
              END IF;
              SELECT q.* INTO target
                FROM private.receipt_reissues q JOIN public.posted_gifts g ON (g.tenant_id, g.id) = (q.tenant_id, q.posted_gift_id)
                WHERE q.tenant_id = NEW.tenant_id AND q.successor_facts_id::text = NEW.metadata->>'restriction_reissue'
                  AND g.staged_gift_id = NEW.staged_gift_id FOR UPDATE OF q;
              IF NOT FOUND OR NEW.idempotency_key IS DISTINCT FROM 'receipt-reissue/' || target.successor_facts_id::text
                  OR (NEW.status IN ('pending', 'submitting') AND NEW.metadata->>'receipt_facts_id' IS DISTINCT FROM target.successor_facts_id::text)
                  OR authz.receipt_version_obsolete(NEW.tenant_id, NEW.staged_gift_id, target.successor_facts_id::text)
                  OR EXISTS(SELECT 1 FROM public.gift_receipt_facts f WHERE (f.tenant_id, f.posted_gift_id) = (target.tenant_id, target.posted_gift_id)
                     AND f.facts_version > (SELECT a.facts_version FROM public.gift_receipt_facts a WHERE a.id = target.successor_facts_id))
                  OR private.reissue_delivery_disposition(NEW.tenant_id, NEW.staged_gift_id, NEW.recipient_id) IS DISTINCT FROM 'automatic' THEN
                RAISE EXCEPTION 'Receipt reissue is no longer due.' USING ERRCODE = '40001';
              END IF;
              UPDATE private.receipt_reissues SET mail_disposition = 'opened' WHERE previous_facts_id = target.previous_facts_id;
              RETURN NEW;
            END $fn$;
          `);

          await db.query("SELECT private.process_receipt_reissues(25)");

          const succId = readText(
            readRow(
              (
                await db.query(
                  "SELECT successor_facts_id FROM private.receipt_reissues WHERE id = $1",
                  [rowId],
                )
              ).rows[0],
            ).successor_facts_id,
          );

          expect(succId).toBeTruthy();
          await markFileReady(db, succId);

          const due = readDueReceipts(
            readRow(
              (
                await db.query(
                  "SELECT private.due_receipt_reissues(200) AS due",
                )
              ).rows[0],
            ).due,
          );

          expect(due).toContainEqual(
            expect.objectContaining({ facts_id: succId }),
          );

          const opened = await insertReceiptLog(db, {
            tenantId: fx.A.tenant,
            stagedGiftId: giftA.stagedId,
            donorId: giftA.donorId,
            key: `receipt-reissue/${succId}`,
            metadata: {
              restriction_reissue: succId,
              receipt_facts_id: succId,
            },
          });

          expect(opened.ok, opened.message).toBe(true);
          expect(
            (
              await db.query(
                "SELECT mail_disposition FROM private.receipt_reissues WHERE id = $1",
                [rowId],
              )
            ).rows,
          ).toEqual([{ mail_disposition: "opened" }]);
        } finally {
          await db.query("ROLLBACK TO SAVEPOINT sp_prev_release_fns");
          await db.query("RELEASE SAVEPOINT sp_prev_release_fns");
        }
      }));
  },
);
