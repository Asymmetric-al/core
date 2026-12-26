import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import type { QueryResult } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";
import { KEPT_GIVING } from "./crm-kept-giving-layer";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  feeFund,
  inTx,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";
import {
  readText,
  readInteger,
  readPostedLines,
  readRow,
  readRowId,
} from "./postgres-result";
import { restoreMonthLayers, unwindMonthLayers } from "./giving-month-layers";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

const MIGRATION =
  "supabase/migrations/20270183010000_al2681_donor_giving_summary.sql";

const UPKEEP =
  "supabase/migrations/20270187010000_al2681_donor_giving_upkeep.sql";

const BACKFILL =
  "supabase/migrations/20270196010000_al2681_donor_giving_backfill.sql";

const ZERO_ROWS =
  "supabase/migrations/20270197010000_al2681_donor_giving_zero_rows.sql";

const MONTHS =
  "supabase/migrations/20270211010000_al2681_giving_month_upkeep.sql";

const TABLE = "private.donor_giving";
const SNAPSHOT = "private.compute_donor_giving_snapshot(uuid,uuid[])";
const REBUILD = "private.rebuild_donor_giving(uuid,uuid,integer)";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const REQUEST_ROLES = [
  "anon",
  "authenticated",
  "service_role",
  "tenant_guard",
] as const;

const upBody = (file = MIGRATION) => {
  const sql = readFileSync(file, "utf-8");

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

const downBody = (file = MIGRATION) =>
  /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m
    .exec(readFileSync(file, "utf-8"))?.[1]
    ?.replaceAll(/^-- ?/gm, "");

type Books = { entity: string; currency: string; fund: string; fee: string };

type Line = { amount: number; fee?: boolean; fund?: string };

type Gift = { id: string; lines: string[] };

type Summary = {
  donor_id: string;
  currency: string;
  designated_cents: string;
  fee_cover_cents: string;
  gift_count: string;
  named_designated_cents: string;
  named_fee_cover_cents: string;
  named_gift_count: string;
  last_gift_date: string | null;
  last_gift_id: string | null;
  last_designated_cents: string | null;
  last_fee_cover_cents: string | null;
  named_last_gift_date: string | null;
  named_last_gift_id: string | null;
  named_last_designated_cents: string | null;
  named_last_fee_cover_cents: string | null;
  ready: boolean;
};

const COLUMNS = `donor_id::text, currency, designated_cents::text, fee_cover_cents::text, gift_count::text,
  named_designated_cents::text, named_fee_cover_cents::text, named_gift_count::text,
  last_gift_date::text, last_gift_id::text, last_designated_cents::text, last_fee_cover_cents::text,
  named_last_gift_date::text, named_last_gift_id::text, named_last_designated_cents::text,
  named_last_fee_cover_cents::text, ready`;

const zero = (donor: string, currency: string): Summary => ({
  donor_id: donor,
  currency,
  designated_cents: "0",
  fee_cover_cents: "0",
  gift_count: "0",
  named_designated_cents: "0",
  named_fee_cover_cents: "0",
  named_gift_count: "0",
  last_gift_date: null,
  last_gift_id: null,
  last_designated_cents: null,
  last_fee_cover_cents: null,
  named_last_gift_date: null,
  named_last_gift_id: null,
  named_last_designated_cents: null,
  named_last_fee_cover_cents: null,
  ready: true,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 private donor giving summary, scoped reducer and owner rebuild",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    let clock = 0;

    async function usd(side: Side): Promise<Books> {
      return {
        entity: side.entity,
        currency: "usd",
        fund: side.fund,
        fee: await feeFund(db, side),
      };
    }

    async function cad(side: Side): Promise<Books> {
      await role(db, null);
      await db.query(
        "ALTER TABLE public.legal_entities DROP CONSTRAINT IF EXISTS legal_entities_currency_check",
      );

      const entity = randomUUID();
      await db.query(
        `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         VALUES ($1, $2, 'Canadian entity', 'US', 'cad', 'Canadian Legal Inc.')`,
        [entity, side.tenant],
      );

      const fund = readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility, currency)
           VALUES ($1, $2, 'Canadian fund', 'direct_link_only', 'cad') RETURNING id`,
            [side.tenant, entity],
          )
        ).rows[0],
      );

      const fee = readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, system_purpose, currency)
           VALUES ($1, $2, 'Canadian fee cover', 'fee_cover', 'cad') RETURNING id`,
            [side.tenant, entity],
          )
        ).rows[0],
      );

      return { entity, currency: "cad", fund, fee };
    }

    async function secondFund(side: Side) {
      return readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility)
           VALUES ($1, $2, 'Second fund', 'direct_link_only') RETURNING id`,
            [side.tenant, side.entity],
          )
        ).rows[0],
      );
    }

    async function donor(side: Side, id: string = randomUUID()) {
      await role(db, null);
      const party = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Giving fixture')",
        [party, side.tenant],
      );
      await db.query(
        "INSERT INTO public.donors (id, tenant_id, party_id, name) VALUES ($1, $2, $3, 'Giving fixture')",
        [id, side.tenant, party],
      );

      return id;
    }

    async function post(
      side: Side,
      books: Books,
      donorId: string,
      date: string,
      lines: Line[],
      options: { anonymous?: boolean; imported?: boolean; id?: string } = {},
    ): Promise<Gift> {
      await role(db, null);
      const id = options.id ?? randomUUID();
      const amount = lines.reduce((sum, l) => sum + l.amount, 0);

      const fee = lines
        .filter((l) => l.fee)
        .reduce((sum, l) => sum + l.amount, 0);

      await db.query(
        `INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
           amount,fee_cover_amount_cents,currency,gift_date,is_anonymous,recorded_outside_asym,import_batch_id,
           receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
         VALUES($1,$2,$1::uuid::text,$3,$4,$5,$6,$7,$8,$9::date,$10,$11,$12,$13,$13,$14)`,
        [
          id,
          side.tenant,
          options.imported ? "import" : "manual",
          donorId,
          books.entity,
          amount,
          fee,
          books.currency,
          date,
          options.anonymous ?? false,
          options.imported ?? false,
          options.imported ? randomUUID() : null,
          options.imported ? "recorded_outside_asym" : "issuer_tax_id_missing",
          options.imported ? "import" : "human",
        ],
      );

      const { rows } = await db.query(
        `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,
           fund_id,amount,is_fee_cover)
         SELECT $1,$2,$3,$4,a.n,a.fund,a.amount,a.fee
           FROM jsonb_to_recordset($5::jsonb) AS a(n integer,fund uuid,amount bigint,fee boolean)
         RETURNING id,line_number`,
        [
          side.tenant,
          id,
          books.entity,
          books.currency,
          JSON.stringify(
            lines.map((l, i) => ({
              n: i + 1,
              fund: l.fee ? books.fee : (l.fund ?? books.fund),
              amount: l.amount,
              fee: l.fee ?? false,
            })),
          ),
        ],
      );

      await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
      await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

      return {
        id,
        lines: readPostedLines(rows)
          .sort((a, b) => a.line_number - b.line_number)
          .map((row) => row.id),
      };
    }

    async function entry(
      side: Side,
      books: Books,
      gift: string,
      line: string | null,
      cents: number,
      kind = cents < 0 ? "refund_reversal" : "refund_reinstatement",
    ) {
      if (line === null) {
        await allowOlderEntriesWithoutLine(db);
      }

      await role(db, null);
      clock += 1;
      await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
           currency,entry_kind,amount_delta_cents,source_key,created_at,effective_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,gen_random_uuid()::text,
           now()+make_interval(secs=>$8),now()+make_interval(secs=>$8))`,
        [
          side.tenant,
          gift,
          line,
          books.entity,
          books.currency,
          kind,
          cents,
          clock,
        ],
      );
    }

    async function successor(
      side: Side,
      gift: string,
      actor: Staff,
      action: string,
      anonymous: boolean | null = null,
    ) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gift_successors(tenant_id,posted_gift_id,revision,previous_id,command_id,
           command_digest,action,is_anonymous,reason,actor_user_id,actor_assignment_id)
         SELECT $1::uuid,$2::uuid,COALESCE(max(s.revision),0)+1,(array_agg(s.id ORDER BY s.revision DESC))[1],
           gen_random_uuid(),decode(repeat('01',32),'hex'),$3::text,$4::boolean,'Reviewed fixture',$5::uuid,$6::uuid
           FROM public.posted_gift_successors AS s WHERE s.tenant_id=$1 AND s.posted_gift_id=$2`,
        [side.tenant, gift, action, anonymous, actor.user, actor.assignment],
      );
    }

    async function ledger() {
      const { A, B } = await seedTwoTenants(db);
      const dollars = await usd(A);
      const loonies = await cad(A);
      const second = await secondFund(A);
      const finance = await staff(db, A, "finance");
      const [tieLow, tieHigh] = [randomUUID(), randomUUID()].sort();
      const giver = await donor(A);
      const empty = await donor(A);

      const plain = await post(A, dollars, giver, "2026-01-10", [
        { amount: 5000 },
      ]);

      const split = await post(A, dollars, giver, "2026-02-10", [
        { amount: 6000 },
        { amount: 4000, fund: second },
        { amount: 300, fee: true },
      ]);

      await entry(A, dollars, split.id, readText(split.lines[0]), -1000);

      const refunded = await post(A, dollars, giver, "2026-05-30", [
        { amount: 3000 },
        { amount: 200, fee: true },
      ]);

      await entry(A, dollars, refunded.id, readText(refunded.lines[0]), -3000);
      await entry(A, dollars, refunded.id, readText(refunded.lines[1]), -200);

      const hidden = await post(
        A,
        dollars,
        giver,
        "2026-04-20",
        [{ amount: 2500 }, { amount: 100, fee: true }],
        { anonymous: true },
      );

      const corrected = await post(A, dollars, giver, "2026-03-01", [
        { amount: 700 },
      ]);

      await successor(A, corrected.id, finance, "anonymity_correction", true);

      const high = await post(
        A,
        dollars,
        giver,
        "2026-04-01",
        [{ amount: 1100 }],
        { id: tieHigh },
      );

      const low = await post(
        A,
        dollars,
        giver,
        "2026-04-01",
        [{ amount: 1200 }],
        { id: tieLow },
      );

      const historic = await post(
        A,
        dollars,
        giver,
        "2026-01-20",
        [
          { amount: 8000 },
          { amount: 2000, fund: second },
          { amount: 300, fee: true },
        ],
        { imported: true },
      );

      await entry(A, dollars, historic.id, null, -1500);
      await entry(A, dollars, historic.id, readText(historic.lines[2]), -50);

      const voided = await post(
        A,
        dollars,
        giver,
        "2026-05-15",
        [{ amount: 4000 }],
        { imported: true },
      );

      await successor(A, voided.id, finance, "imported_void");
      await entry(A, dollars, voided.id, null, -4000, "correction_delta");

      const canadian = await post(A, loonies, giver, "2026-03-15", [
        { amount: 7000 },
        { amount: 250, fee: true },
      ]);

      const canadianHidden = await post(
        A,
        loonies,
        giver,
        "2026-05-01",
        [{ amount: 500 }],
        { anonymous: true },
      );

      const otherDollars = await usd(B);
      const otherGiver = await donor(B);
      const otherEmpty = await donor(B);

      const otherGift = await post(B, otherDollars, otherGiver, "2026-05-20", [
        { amount: 4000 },
        { amount: 150, fee: true },
      ]);

      return {
        A,
        B,
        dollars,
        giver,
        empty,
        otherGiver,
        otherEmpty,
        gifts: {
          plain,
          split,
          refunded,
          hidden,
          corrected,
          high,
          low,
          historic,
          voided,
          canadian,
          canadianHidden,
          otherGift,
        },
      };
    }

    async function rebuild(
      tenant: string,
      after: string | null = null,
      size = 200,
    ) {
      await role(db, null);

      const { rows } = await db.query<{ last: string | null }>(
        "SELECT private.rebuild_donor_giving($1::uuid, $2::uuid, $3::integer)::text AS last",
        [tenant, after, size],
      );

      return must(rows[0]).last;
    }

    async function rebuildAll(tenant: string, size = 200) {
      const returned: (string | null)[] = [];
      let after: string | null = null;

      do {
        after = await rebuild(tenant, after, size);
        returned.push(after);
      } while (after !== null && returned.length < 100);

      return returned;
    }

    async function summaries(tenant: string) {
      await role(db, null);

      return (
        await db.query<Summary>(
          `SELECT ${COLUMNS} FROM private.donor_giving WHERE tenant_id = $1 ORDER BY donor_id, currency`,
          [tenant],
        )
      ).rows;
    }

    async function stamped(tenant: string) {
      await role(db, null);

      return (
        await db.query<Summary & { updated_at: string }>(
          `SELECT ${COLUMNS}, updated_at::text FROM private.donor_giving WHERE tenant_id = $1 ORDER BY donor_id, currency`,
          [tenant],
        )
      ).rows;
    }

    async function summary(tenant: string, donorId: string, currency: string) {
      return (await summaries(tenant)).find(
        (r) => r.donor_id === donorId && r.currency === currency,
      );
    }

    it("creates the private table with no row of its own, forced under row security with no policy, owned by postgres and closed to every request role (D-18, AL-2681: the upkeep migration adds the four ledger triggers and the zero-rows migration a ready row at zero for each new donor, so a row without a posted gift in its currency is always such a row)", () =>
      inTx(db, async () => {
        await role(db, null);

        const { rows } = await db.query(
          `SELECT pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
             c.relacl::text AS acl,
             (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
             (SELECT count(*)::int FROM private.donor_giving d WHERE NOT EXISTS (
                SELECT 1 FROM public.posted_gifts g
                 WHERE g.tenant_id = d.tenant_id AND g.donor_id = d.donor_id AND g.currency = d.currency)
                AND NOT (d.ready AND d.designated_cents = 0 AND d.fee_cover_cents = 0 AND d.gift_count = 0
                  AND d.named_designated_cents = 0 AND d.named_fee_cover_cents = 0 AND d.named_gift_count = 0
                  AND d.last_gift_date IS NULL AND d.last_gift_id IS NULL AND d.last_designated_cents IS NULL
                  AND d.last_fee_cover_cents IS NULL AND d.named_last_gift_date IS NULL AND d.named_last_gift_id IS NULL
                  AND d.named_last_designated_cents IS NULL AND d.named_last_fee_cover_cents IS NULL)) AS rows
           FROM pg_class c WHERE c.oid = to_regclass($1)`,
          [TABLE],
        );

        expect(rows).toEqual([
          {
            owner: "postgres",
            rls: true,
            forced: true,
            acl: "{postgres=arwdDxtm/postgres}",
            policies: 0,
            rows: 0,
          },
        ]);

        const triggers = await db.query(
          `SELECT t.tgname FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
            WHERE NOT t.tgisinternal AND p.prosrc ~ 'donor_giving' AND (t.tgtype & 1) = 0 ORDER BY 1`,
        );

        expect(
          triggers.rows,
          "D-18, AL-2681: the zero-rows migration adds the statement trigger on donors; D-18, AL-2671: the CRM kept giving migration adds one on this table and one on donors",
        ).toEqual(
          [
            "donor_giving_crm_giving",
            "donors_crm_giving",
            "donors_donor_giving",
            "posted_gift_entries_donor_giving",
            "posted_gift_lines_donor_giving",
            "posted_gift_successors_donor_giving",
            "posted_gifts_donor_giving",
          ].map((tgname) => ({ tgname })),
        );

        const rowTriggers = await db.query(
          `SELECT t.tgname, t.tgtype::int AS type FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
            WHERE NOT t.tgisinternal AND p.prosrc ~ 'donor_giving' AND (t.tgtype & 1) = 1 ORDER BY 1`,
        );

        expect(
          rowTriggers.rows,
          "the row triggers are the zero-rows migration's BEFORE DELETE on donors and, D-18, AL-2671, the CRM kept giving migration's AFTER UPDATE on donors",
        ).toEqual([
          { tgname: "donors_crm_giving_update", type: 17 },
          { tgname: "donors_donor_giving_delete", type: 11 },
        ]);

        for (const name of REQUEST_ROLES) {
          const privileges = await db.query(
            `SELECT has_table_privilege($1, $2, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS table_access,
               has_function_privilege($1, $3, 'EXECUTE') AS snapshot,
               has_function_privilege($1, $4, 'EXECUTE') AS rebuild`,
            [name, TABLE, SNAPSHOT, REBUILD],
          );

          expect(privileges.rows, name).toEqual([
            { table_access: false, snapshot: false, rebuild: false },
          ]);
        }
      }));

    it("keeps the exact columns, keys, checks and four sort indexes", () =>
      inTx(db, async () => {
        await role(db, null);

        const columns = await db.query(
          `SELECT a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
               || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END
               || COALESCE(' default ' || pg_get_expr(d.adbin, d.adrelid), '') AS col
             FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
            WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
          [TABLE],
        );

        expect(columns.rows.map((r) => readRow(r).col)).toEqual([
          "tenant_id uuid not null",
          "donor_id uuid not null",
          "currency text not null",
          "designated_cents bigint not null default 0",
          "fee_cover_cents bigint not null default 0",
          "gift_count bigint not null default 0",
          "named_designated_cents bigint not null default 0",
          "named_fee_cover_cents bigint not null default 0",
          "named_gift_count bigint not null default 0",
          "last_gift_date date",
          "last_gift_id uuid",
          "last_designated_cents bigint",
          "last_fee_cover_cents bigint",
          "named_last_gift_date date",
          "named_last_gift_id uuid",
          "named_last_designated_cents bigint",
          "named_last_fee_cover_cents bigint",
          "ready boolean not null default false",
          "updated_at timestamp with time zone not null default clock_timestamp()",
        ]);

        const keys = await db.query(
          `SELECT conname, contype, convalidated, pg_get_constraintdef(oid) AS def
             FROM pg_constraint WHERE conrelid = to_regclass($1) AND contype IN ('p', 'f') ORDER BY conname`,
          [TABLE],
        );

        expect(keys.rows).toEqual([
          {
            conname: "donor_giving_donor_fkey",
            contype: "f",
            convalidated: true,
            def: "FOREIGN KEY (tenant_id, donor_id) REFERENCES donors(tenant_id, id) ON DELETE RESTRICT",
          },
          {
            conname: "donor_giving_pkey",
            contype: "p",
            convalidated: true,
            def: "PRIMARY KEY (tenant_id, donor_id, currency)",
          },
          {
            conname: "donor_giving_tenant_id_fkey",
            contype: "f",
            convalidated: true,
            def: "FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT",
          },
        ]);

        const indexes = await db.query(
          `SELECT pg_get_indexdef(i.indexrelid) AS def FROM pg_index i
            WHERE i.indrelid = to_regclass($1) AND NOT i.indisprimary AND i.indisvalid ORDER BY 1`,
          [TABLE],
        );

        expect(indexes.rows.map((r) => readRow(r).def)).toEqual([
          "CREATE INDEX donor_giving_given_idx ON private.donor_giving USING btree (tenant_id, currency, ((designated_cents + fee_cover_cents)) NULLS FIRST, donor_id)",
          "CREATE INDEX donor_giving_last_gift_idx ON private.donor_giving USING btree (tenant_id, currency, COALESCE(last_gift_date, '-infinity'::date) NULLS FIRST, donor_id)",
          "CREATE INDEX donor_giving_named_given_idx ON private.donor_giving USING btree (tenant_id, currency, ((named_designated_cents + named_fee_cover_cents)) NULLS FIRST, donor_id)",
          "CREATE INDEX donor_giving_named_last_gift_idx ON private.donor_giving USING btree (tenant_id, currency, COALESCE(named_last_gift_date, '-infinity'::date) NULLS FIRST, donor_id)",
        ]);
      }));

    it("keeps the reducer and the rebuild at their owner, marks and owner-only EXECUTE", () =>
      inTx(db, async () => {
        await role(db, null);

        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS signature, pg_get_userbyid(p.proowner) AS owner, l.lanname,
             p.provolatile, p.proparallel, p.prosecdef, p.proconfig, p.proacl::text AS acl,
             pg_get_function_arguments(p.oid) AS arguments, pg_get_function_result(p.oid) AS result
           FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
           WHERE p.oid IN (to_regprocedure($1), to_regprocedure($2)) ORDER BY 1`,
          [SNAPSHOT, REBUILD],
        );

        expect(rows).toEqual([
          {
            signature: "private.compute_donor_giving_snapshot(uuid,uuid[])",
            owner: "postgres",
            lanname: "sql",
            provolatile: "s",
            proparallel: "u",
            prosecdef: false,
            proconfig: ['search_path=""'],
            acl: "{postgres=X/postgres}",
            arguments: "p_tenant_id uuid, p_donor_ids uuid[]",
            result:
              "TABLE(donor_id uuid, currency text, designated_cents bigint, fee_cover_cents bigint, gift_count bigint, named_designated_cents bigint, named_fee_cover_cents bigint, named_gift_count bigint, last_gift_date date, last_gift_id uuid, last_designated_cents bigint, last_fee_cover_cents bigint, named_last_gift_date date, named_last_gift_id uuid, named_last_designated_cents bigint, named_last_fee_cover_cents bigint)",
          },
          {
            signature: "private.rebuild_donor_giving(uuid,uuid,integer)",
            owner: "postgres",
            lanname: "plpgsql",
            provolatile: "v",
            proparallel: "u",
            prosecdef: false,
            proconfig: ['search_path=""', "plan_cache_mode=force_custom_plan"],
            acl: "{postgres=X/postgres}",
            arguments:
              "p_tenant_id uuid, p_after_donor_id uuid DEFAULT NULL::uuid, p_batch_size integer DEFAULT 200",
            result: "uuid",
          },
        ]);
      }));

    it("refuses direct reads, writes and both functions to anon, authenticated, service_role and tenant_guard", () =>
      inTx(db, async () => {
        const { A, giver } = await ledger();
        await rebuildAll(A.tenant);

        const statements: [string, unknown[]][] = [
          ["SELECT * FROM private.donor_giving", []],
          [
            "INSERT INTO private.donor_giving (tenant_id, donor_id, currency) VALUES ($1, $2, 'eur')",
            [A.tenant, giver],
          ],
          [
            "UPDATE private.donor_giving SET designated_cents = 1 WHERE tenant_id = $1",
            [A.tenant],
          ],
          ["DELETE FROM private.donor_giving WHERE tenant_id = $1", [A.tenant]],
          ["SELECT private.rebuild_donor_giving($1, NULL, 10)", [A.tenant]],
          [
            "SELECT * FROM private.compute_donor_giving_snapshot($1, ARRAY[$2::uuid])",
            [A.tenant, giver],
          ],
        ];

        for (const name of REQUEST_ROLES) {
          for (const [sql, params] of statements) {
            await role(db, name);
            const result = await attempt(db, sql, params);
            await role(db, null);
            expect(result, `${name}: ${sql}`).toMatchObject({
              ok: false,
              code: "42501",
            });
          }
        }

        const before = await summaries(A.tenant);
        expect(before.length).toBeGreaterThan(0);
        await expect(summaries(A.tenant)).resolves.toEqual(before);
      }));

    it("writes exact all-gift and named parts, counts and winning last gifts per currency, with explicit zero rows (D-18, AL-2681: the other organization keeps the rows its own ledger writes maintain, untouched by this rebuild)", () =>
      inTx(db, async () => {
        const f = await ledger();
        const other = await stamped(f.B.tenant);
        await rebuildAll(f.A.tenant);

        await expect(summary(f.A.tenant, f.giver, "usd")).resolves.toEqual({
          donor_id: f.giver,
          currency: "usd",
          designated_cents: "28000",
          fee_cover_cents: "650",
          gift_count: "7",
          named_designated_cents: "24800",
          named_fee_cover_cents: "550",
          named_gift_count: "5",
          last_gift_date: "2026-04-20",
          last_gift_id: f.gifts.hidden.id,
          last_designated_cents: "2500",
          last_fee_cover_cents: "100",
          named_last_gift_date: "2026-04-01",
          named_last_gift_id: f.gifts.high.id,
          named_last_designated_cents: "1100",
          named_last_fee_cover_cents: "0",
          ready: true,
        });

        await expect(summary(f.A.tenant, f.giver, "cad")).resolves.toEqual({
          donor_id: f.giver,
          currency: "cad",
          designated_cents: "7500",
          fee_cover_cents: "250",
          gift_count: "2",
          named_designated_cents: "7000",
          named_fee_cover_cents: "250",
          named_gift_count: "1",
          last_gift_date: "2026-05-01",
          last_gift_id: f.gifts.canadianHidden.id,
          last_designated_cents: "500",
          last_fee_cover_cents: "0",
          named_last_gift_date: "2026-03-15",
          named_last_gift_id: f.gifts.canadian.id,
          named_last_designated_cents: "7000",
          named_last_fee_cover_cents: "250",
          ready: true,
        });

        await expect(summary(f.A.tenant, f.empty, "usd")).resolves.toEqual(
          zero(f.empty, "usd"),
        );
        await expect(summary(f.A.tenant, f.empty, "cad")).resolves.toEqual(
          zero(f.empty, "cad"),
        );
        await expect(summaries(f.A.tenant)).resolves.toHaveLength(4);
        await expect(stamped(f.B.tenant)).resolves.toEqual(other);
      }));

    it("matches an independent recompute from the refundable balances in both organizations, and a rebuild of one never touches the other (D-18, AL-2681: the other organization's maintained rows stay exactly as its ledger writes left them)", () =>
      inTx(db, async () => {
        const f = await ledger();
        const tenants = [f.A.tenant, f.B.tenant];

        const other = await stamped(f.B.tenant);
        await rebuildAll(f.A.tenant);
        await expect(stamped(f.B.tenant)).resolves.toEqual(other);

        const first = await stamped(f.A.tenant);
        expect(first.length).toBeGreaterThan(0);
        await db.query("SELECT pg_sleep(0.01)");
        await rebuildAll(f.B.tenant);

        await expect(stamped(f.A.tenant)).resolves.toEqual(first);

        await expect(summary(f.B.tenant, f.otherGiver, "usd")).resolves.toEqual(
          {
            ...zero(f.otherGiver, "usd"),
            designated_cents: "4000",
            fee_cover_cents: "150",
            gift_count: "1",
            named_designated_cents: "4000",
            named_fee_cover_cents: "150",
            named_gift_count: "1",
            last_gift_date: "2026-05-20",
            last_gift_id: f.gifts.otherGift.id,
            last_designated_cents: "4000",
            last_fee_cover_cents: "150",
            named_last_gift_date: "2026-05-20",
            named_last_gift_id: f.gifts.otherGift.id,
            named_last_designated_cents: "4000",
            named_last_fee_cover_cents: "150",
          },
        );
        await expect(summary(f.B.tenant, f.otherEmpty, "usd")).resolves.toEqual(
          zero(f.otherEmpty, "usd"),
        );

        const { rows } = await db.query(
          `WITH parts AS MATERIALIZED (
             SELECT g.tenant_id, g.donor_id, g.currency, g.id, g.gift_date, st.is_anonymous AS hidden,
                    COALESCE(sum(b.cents) FILTER (WHERE NOT l.is_fee_cover), 0)::bigint AS d,
                    COALESCE(sum(b.cents) FILTER (WHERE l.is_fee_cover), 0)::bigint AS f
               FROM public.posted_gifts g
               JOIN private.posted_gift_revision_state st ON st.tenant_id = g.tenant_id AND st.posted_gift_id = g.id
               CROSS JOIN LATERAL private.posted_refundable_balances(g.tenant_id, g.id) b
               JOIN public.posted_gift_lines l ON l.id = b.posted_gift_line_id
              WHERE g.tenant_id = ANY($1::uuid[])
              GROUP BY g.tenant_id, g.donor_id, g.currency, g.id, g.gift_date, st.is_anonymous
           ), positive AS (
             SELECT * FROM parts WHERE d + f > 0
           ), expected AS (
             SELECT k.tenant_id, k.donor_id, k.currency,
                    COALESCE((SELECT sum(p.d) FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency)), 0)::bigint AS d,
                    COALESCE((SELECT sum(p.f) FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency)), 0)::bigint AS f,
                    (SELECT count(*) FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency))::bigint AS n,
                    COALESCE((SELECT sum(p.d) FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency) AND NOT p.hidden), 0)::bigint AS nd,
                    COALESCE((SELECT sum(p.f) FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency) AND NOT p.hidden), 0)::bigint AS nf,
                    (SELECT count(*) FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency) AND NOT p.hidden)::bigint AS nn,
                    (SELECT ROW(p.gift_date, p.id, p.d, p.f)::text FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency)
                      ORDER BY p.gift_date DESC, p.id DESC LIMIT 1) AS last,
                    (SELECT ROW(p.gift_date, p.id, p.d, p.f)::text FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency) AND NOT p.hidden
                      ORDER BY p.gift_date DESC, p.id DESC LIMIT 1) AS named_last
               FROM (SELECT DISTINCT tenant_id, donor_id, currency FROM parts) k
           ), stored AS (
             SELECT tenant_id, donor_id, currency, designated_cents AS d, fee_cover_cents AS f, gift_count AS n,
                    named_designated_cents AS nd, named_fee_cover_cents AS nf, named_gift_count AS nn,
                    CASE WHEN gift_count > 0 THEN ROW(last_gift_date, last_gift_id, last_designated_cents, last_fee_cover_cents)::text END AS last,
                    CASE WHEN named_gift_count > 0 THEN ROW(named_last_gift_date, named_last_gift_id, named_last_designated_cents, named_last_fee_cover_cents)::text END AS named_last
               FROM private.donor_giving WHERE tenant_id = ANY($1::uuid[]) AND (gift_count > 0 OR EXISTS (
                 SELECT 1 FROM public.posted_gifts g WHERE g.tenant_id = donor_giving.tenant_id
                   AND g.donor_id = donor_giving.donor_id AND g.currency = donor_giving.currency))
           )
           SELECT 'missing' AS side, * FROM (TABLE expected EXCEPT ALL TABLE stored) a
           UNION ALL SELECT 'extra', * FROM (TABLE stored EXCEPT ALL TABLE expected) b`,
          [tenants],
        );

        expect(rows).toEqual([]);

        const covered = await db.query(
          `SELECT count(*)::int AS keys FROM (SELECT DISTINCT tenant_id, donor_id, currency FROM public.posted_gifts
             WHERE tenant_id = ANY($1::uuid[])) k`,
          [tenants],
        );

        expect(readRow(covered.rows[0]).keys).toBe(3);
      }));

    it("replaces stale and damaged rows from the current ledger, moving both last gifts back after a full refund", () =>
      inTx(db, async () => {
        const f = await ledger();
        await rebuildAll(f.A.tenant);

        await role(db, null);
        await db.query(
          `UPDATE private.donor_giving SET designated_cents = 999999, named_designated_cents = 0, ready = false
            WHERE tenant_id = $1 AND donor_id = $2 AND currency = 'cad'`,
          [f.A.tenant, f.giver],
        );

        await entry(
          f.A,
          f.dollars,
          f.gifts.hidden.id,
          readText(f.gifts.hidden.lines[0]),
          -2500,
        );
        await entry(
          f.A,
          f.dollars,
          f.gifts.hidden.id,
          readText(f.gifts.hidden.lines[1]),
          -100,
        );

        await rebuildAll(f.A.tenant);

        await expect(summary(f.A.tenant, f.giver, "usd")).resolves.toEqual({
          donor_id: f.giver,
          currency: "usd",
          designated_cents: "25500",
          fee_cover_cents: "550",
          gift_count: "6",
          named_designated_cents: "24800",
          named_fee_cover_cents: "550",
          named_gift_count: "5",
          last_gift_date: "2026-04-01",
          last_gift_id: f.gifts.high.id,
          last_designated_cents: "1100",
          last_fee_cover_cents: "0",
          named_last_gift_date: "2026-04-01",
          named_last_gift_id: f.gifts.high.id,
          named_last_designated_cents: "1100",
          named_last_fee_cover_cents: "0",
          ready: true,
        });

        await expect(
          summary(f.A.tenant, f.giver, "cad"),
        ).resolves.toMatchObject({
          designated_cents: "7500",
          named_designated_cents: "7000",
          ready: true,
        });
      }));

    it("pages donors in key order, returns the last key of each batch and null at the end, and is idempotent (D-18, AL-2681: donor creation now writes each donor's row, so the rows are removed first to page donors that predate it, as a backfill meets them)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        await usd(A);
        await usd(B);

        const keys = [
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ].sort();

        for (const key of keys) {
          await donor(A, key);
        }

        const outsider = await donor(B);

        const predating = await db.query(
          "DELETE FROM private.donor_giving WHERE tenant_id = ANY($1::uuid[])",
          [[A.tenant, B.tenant]],
        );

        expect(predating.rowCount).toBe(keys.length + 1);
        await expect(rebuild(A.tenant, null, 2)).resolves.toBe(keys[1]);
        expect((await summaries(A.tenant)).map((r) => r.donor_id)).toEqual(
          keys.slice(0, 2),
        );

        await expect(rebuild(A.tenant, keys[1], 2)).resolves.toBe(keys[3]);
        await expect(rebuild(A.tenant, keys[3], 2)).resolves.toBe(keys[4]);
        await expect(rebuild(A.tenant, keys[4], 2)).resolves.toBeNull();
        await expect(rebuild(A.tenant, keys[4], 1000)).resolves.toBeNull();

        const once = await summaries(A.tenant);
        expect(once).toEqual(keys.map((key) => zero(key, "usd")));

        await expect(rebuildAll(A.tenant, 1)).resolves.toEqual([...keys, null]);
        await expect(summaries(A.tenant)).resolves.toEqual(once);
        await expect(rebuildAll(A.tenant, 3)).resolves.toEqual([
          keys[2],
          keys[4],
          null,
        ]);
        await expect(summaries(A.tenant)).resolves.toEqual(once);

        await expect(summaries(B.tenant)).resolves.toEqual([]);
        await expect(rebuildAll(B.tenant)).resolves.toEqual([outsider, null]);
      }));

    it("refuses a missing or unknown organization and a batch size outside 1 to 1000", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        await role(db, null);

        const cases: [unknown, unknown][] = [
          [null, 200],
          [randomUUID(), 200],
          [A.tenant, 0],
          [A.tenant, 1001],
          [A.tenant, -1],
          [A.tenant, null],
        ];

        for (const [tenant, size] of cases) {
          const result = await attempt(
            db,
            "SELECT private.rebuild_donor_giving($1::uuid, NULL, $2::integer)",
            [tenant, size],
          );

          expect(result, `${String(tenant)} ${String(size)}`).toMatchObject({
            ok: false,
            code: "22023",
          });
        }

        await expect(rebuild(A.tenant, null, 1)).resolves.toBeNull();
        await expect(rebuild(A.tenant, null, 1000)).resolves.toBeNull();
      }));

    it("refuses negative parts, named parts above the whole, a last gift without gifts, an infinite date and a donor of another organization (D-18, AL-2681: the accepted row uses a currency with no legal entity, because the donor already has its usd row from creation)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const mine = await donor(A);
        const theirs = await donor(B);
        await role(db, null);

        const gift = randomUUID();

        const cases: [
          string,
          Record<string, string | number | null>,
          string,
        ][] = [
          ["23514", { designated_cents: -1 }, "donor_giving_designated_check"],
          ["23514", { fee_cover_cents: -1 }, "donor_giving_fee_cover_check"],
          ["23514", { gift_count: -1 }, "donor_giving_gift_count_check"],
          [
            "23514",
            { designated_cents: 100, named_designated_cents: 101 },
            "donor_giving_named_designated_check",
          ],
          [
            "23514",
            { fee_cover_cents: 10, named_fee_cover_cents: 11 },
            "donor_giving_named_fee_cover_check",
          ],
          [
            "23514",
            {
              designated_cents: 100,
              gift_count: 1,
              named_gift_count: 2,
              last_gift_date: "2026-01-01",
              last_gift_id: gift,
              last_designated_cents: 100,
              last_fee_cover_cents: 0,
            },
            "donor_giving_named_gift_count_check",
          ],
          [
            "23514",
            {
              last_gift_date: "2026-01-01",
              last_gift_id: gift,
              last_designated_cents: 0,
              last_fee_cover_cents: 0,
            },
            "donor_giving_last_gift_check",
          ],
          [
            "23514",
            {
              designated_cents: 100,
              gift_count: 1,
              last_gift_date: "infinity",
              last_gift_id: gift,
              last_designated_cents: 100,
              last_fee_cover_cents: 0,
            },
            "donor_giving_last_gift_check",
          ],
          [
            "23514",
            {
              designated_cents: 100,
              gift_count: 1,
              last_gift_date: "2026-01-01",
              last_gift_id: gift,
              last_designated_cents: -1,
              last_fee_cover_cents: 0,
            },
            "donor_giving_last_gift_check",
          ],
          [
            "23514",
            {
              designated_cents: 100,
              gift_count: 1,
              last_gift_date: "2026-01-01",
              last_gift_id: null,
              last_designated_cents: 100,
              last_fee_cover_cents: 0,
            },
            "donor_giving_last_gift_check",
          ],
          [
            "23514",
            {
              designated_cents: 100,
              gift_count: 1,
              named_designated_cents: 100,
              named_gift_count: 1,
              last_gift_date: "2026-01-01",
              last_gift_id: gift,
              last_designated_cents: 100,
              last_fee_cover_cents: 0,
              named_last_gift_date: "-infinity",
              named_last_gift_id: gift,
              named_last_designated_cents: 100,
              named_last_fee_cover_cents: 0,
            },
            "donor_giving_named_last_gift_check",
          ],
          [
            "23514",
            {
              designated_cents: 100,
              gift_count: 1,
              named_designated_cents: 100,
              named_gift_count: 1,
              last_gift_date: "2026-01-01",
              last_gift_id: gift,
              last_designated_cents: 100,
              last_fee_cover_cents: 0,
              named_last_gift_date: "2026-01-02",
              named_last_gift_id: gift,
              named_last_designated_cents: 100,
              named_last_fee_cover_cents: 0,
            },
            "donor_giving_last_gift_order_check",
          ],
          ["23514", { currency: "USD" }, "donor_giving_currency_check"],
          ["23503", { donor_id: theirs }, "donor_giving_donor_fkey"],
        ];

        for (const [code, values, constraint] of cases) {
          const row = {
            tenant_id: A.tenant,
            donor_id: mine,
            currency: "usd",
            ...values,
          };

          const names = Object.keys(row);

          const result = await attempt(
            db,
            `INSERT INTO private.donor_giving (${names.join(", ")})
             VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
            Object.values(row),
          );

          expect(result, constraint).toMatchObject({
            ok: false,
            code,
            constraint,
          });
        }

        const accepted = await attempt(
          db,
          `INSERT INTO private.donor_giving (tenant_id, donor_id, currency, designated_cents, gift_count,
             last_gift_date, last_gift_id, last_designated_cents, last_fee_cover_cents)
           VALUES ($1, $2, 'eur', 100, 1, '2026-01-01', $3, 100, 0) RETURNING ready`,
          [A.tenant, mine, gift],
        );

        expect(accepted).toMatchObject({ ok: true, rows: [{ ready: false }] });

        const donorDelete = await attempt(
          db,
          "DELETE FROM public.donors WHERE id = $1",
          [mine],
        );

        expect(donorDelete).toMatchObject({
          ok: false,
          code: "23503",
          constraint: "donor_giving_donor_fkey",
        });
      }));

    it("locks each batch's rows before it reads any line, entry or successor of the ledger (D-18, AL-2681: the settings are reset only after the rebuild returns, so cleanup on an aborted transaction never hides the rebuild's own error)", () =>
      inTx(db, async () => {
        const f = await ledger();

        const logged: { text: string; relations: string[]; lock: boolean }[] =
          [];

        type Node = {
          "Node Type": string;
          "Relation Name"?: string;
        };

        function flat(value: unknown): Node[] {
          const row = readRow(value);
          const children = row.Plans ?? [];

          if (!Array.isArray(children)) {
            throw new TypeError("Expected child plans");
          }

          const relation = row["Relation Name"];
          const node: Node = { "Node Type": readText(row["Node Type"]) };

          if (relation !== undefined) {
            node["Relation Name"] = readText(relation);
          }

          return [node, ...children.flatMap(flat)];
        }

        const collect = ({ message }: { message?: string }) => {
          if (message?.includes('"Query Text"')) {
            const parsed = readRow(
              JSON.parse(message.slice(message.indexOf("{"))),
            );

            const nodes = flat(parsed.Plan);
            logged.push({
              text: readText(parsed["Query Text"]),
              relations: nodes
                .map((n) => n["Relation Name"])
                .filter((n): n is string => Boolean(n)),
              lock: nodes.some(
                (n) =>
                  n["Node Type"] === "LockRows" &&
                  nodes.some((m) => m["Relation Name"] === "donor_giving"),
              ),
            });
          }
        };

        await role(db, null);
        await db.query(`LOAD 'auto_explain';
          SET LOCAL auto_explain.log_analyze=on; SET LOCAL auto_explain.log_timing=off;
          SET LOCAL auto_explain.log_nested_statements=on; SET LOCAL auto_explain.log_format='json';
          SET LOCAL client_min_messages='log'; SET LOCAL auto_explain.log_min_duration=0`);
        db.on("notice", collect);

        let rebuilt = false;

        try {
          await db.query("SELECT private.rebuild_donor_giving($1, NULL, 200)", [
            f.A.tenant,
          ]);
          rebuilt = true;
        } finally {
          db.off("notice", collect);

          if (rebuilt) {
            await db.query(
              "SET LOCAL auto_explain.log_min_duration=-1; SET LOCAL client_min_messages='notice'",
            );
          }
        }

        const lock = logged.findIndex((s) => s.lock);
        expect(
          lock,
          JSON.stringify(logged.map((s) => s.text)),
        ).toBeGreaterThanOrEqual(0);

        const ledgerReads = logged.flatMap((s, i) =>
          s.relations.some((r) =>
            [
              "posted_gift_lines",
              "posted_gift_entries",
              "posted_gift_successors",
            ].includes(r),
          )
            ? [{ ...s, i }]
            : [],
        );

        expect(ledgerReads.length).toBeGreaterThan(0);
        expect(ledgerReads.filter((s) => s.i < lock)).toEqual([]);
      }));

    it("waits for a writer holding a donor's row and then replaces what that writer committed (D-18, AL-2681: a server-side lock timeout bounds the waiting rebuild, and cleanup releases the writer, settles the pending rebuild and rolls back, so a failed step never hangs or hides its own error; clients connect and the organizations are seeded and committed inside the protected block)", async () => {
      const other = new Client({ connectionString: ADMIN_URL });
      const watcher = new Client({ connectionString: ADMIN_URL });
      let fx: Awaited<ReturnType<typeof seedTwoTenants>> | undefined;
      let key = "";

      try {
        await other.connect();
        await watcher.connect();
        await role(db, null);
        await db.query("BEGIN");

        try {
          const seeded = await seedTwoTenants(db);
          await usd(seeded.A);
          key = await donor(seeded.A);
          await expect(rebuild(seeded.A.tenant)).resolves.toBe(key);
          await db.query("COMMIT");
          fx = seeded;
        } catch (error) {
          await db.query("ROLLBACK");
          throw error;
        }

        const tenant = fx.A.tenant;

        await other.query("BEGIN");
        await other.query(
          "SELECT 1 FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = $2 FOR UPDATE",
          [tenant, key],
        );

        await db.query("BEGIN");

        try {
          await db.query("SET LOCAL lock_timeout = '300ms'");

          const timedOut = await attempt(
            db,
            "SELECT private.rebuild_donor_giving($1, NULL, 200)",
            [tenant],
          );

          expect(timedOut).toMatchObject({ ok: false, code: "55P03" });
        } finally {
          await db.query("ROLLBACK");
        }

        await other.query(
          `UPDATE private.donor_giving SET designated_cents = 999, named_designated_cents = 999, ready = false
            WHERE tenant_id = $1 AND donor_id = $2`,
          [tenant, key],
        );

        const pid = readInteger(
          readRow((await db.query("SELECT pg_backend_pid() AS pid")).rows[0])
            .pid,
        );

        await db.query("BEGIN");
        await db.query("SET LOCAL lock_timeout = '60s'");

        let pending: Promise<QueryResult> | undefined;

        try {
          pending = db.query(
            "SELECT private.rebuild_donor_giving($1, NULL, 200)::text AS last",
            [tenant],
          );

          let waiting = false;

          for (let tries = 0; tries < 200 && !waiting; tries += 1) {
            const { rows } = await watcher.query<{
              wait_event_type: string | null;
            }>("SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1", [
              pid,
            ]);

            waiting = rows[0]?.wait_event_type === "Lock";
          }

          expect(waiting).toBe(true);
          await other.query("COMMIT");
          expect(readRow((await pending).rows[0]).last).toBe(key);
          await expect(summary(tenant, key, "usd")).resolves.toEqual(
            zero(key, "usd"),
          );
        } finally {
          await other.query("ROLLBACK").catch(() => undefined);
          await pending?.catch(() => undefined);
          await db.query("ROLLBACK");
        }
      } finally {
        await other.query("ROLLBACK").catch(() => undefined);
        await other.end().catch(() => undefined);
        await watcher.end().catch(() => undefined);

        if (fx) {
          await role(db, null);
          await db.query(
            "DELETE FROM private.donor_giving WHERE tenant_id = ANY($1::uuid[])",
            [[fx.A.tenant, fx.B.tenant]],
          );
          await removeTwoTenants(db, fx);
        }
      }
    });

    it("drops exactly the table, its keys and indexes and both functions on Down, and reapplies Up to the same catalog (D-18, AL-2681: the zero-rows, backfill and upkeep migrations' Downs run first and their Ups last, newest outermost, because their check, triggers and functions depend on this table; the giving month migration is outermost of all, its Down first and its Up last, because its upkeep takes the upkeep's row type; D-18, AL-2671: the CRM kept giving migration's Down runs before them all and its Up after them all, because its trigger is on this table)", () =>
      inTx(db, async () => {
        await role(db, null);

        const catalog = async () =>
          must(
            (
              await db.query<{ objects: string[] | null }>(
                `SELECT array_agg(x ORDER BY x) AS objects FROM (
                 SELECT 'class ' || c.oid::regclass::text || ' ' || c.relkind::text || ' ' || pg_get_userbyid(c.relowner)
                        || ' ' || COALESCE(c.relacl::text, '') || ' ' || c.relrowsecurity::text || c.relforcerowsecurity::text
                   FROM pg_class c WHERE c.relnamespace IN ('public'::regnamespace, 'private'::regnamespace)
                 UNION ALL
                 SELECT 'proc ' || p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner) || ' '
                        || COALESCE(p.proacl::text, '') || ' ' || md5(pg_get_functiondef(p.oid))
                   FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.prokind = 'f'
                 UNION ALL
                 SELECT 'constraint ' || con.conrelid::regclass::text || ' ' || con.conname || ' ' || pg_get_constraintdef(con.oid)
                        || ' ' || con.convalidated::text
                   FROM pg_constraint con WHERE con.connamespace IN ('public'::regnamespace, 'private'::regnamespace)
                 UNION ALL
                 SELECT 'trigger ' || t.tgrelid::regclass::text || ' '
                        || CASE WHEN t.tgisinternal THEN COALESCE((SELECT con.conname FROM pg_constraint con WHERE con.oid = t.tgconstraint), '')
                                ELSE t.tgname END || ' ' || t.tgfoid::regproc::text || ' ' || t.tgtype::text
                   FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                  WHERE c.relnamespace IN ('public'::regnamespace, 'private'::regnamespace)
                 UNION ALL
                 SELECT 'type ' || t.oid::regtype::text FROM pg_type t
                  WHERE t.typnamespace IN ('public'::regnamespace, 'private'::regnamespace)
                 UNION ALL
                 SELECT 'policy ' || pol.polrelid::regclass::text || ' ' || pol.polname FROM pg_policy pol
               ) s(x)`,
              )
            ).rows[0],
          ).objects;

        const maintainer = "proc private.maintain_donor_giving(";
        await db.query(KEPT_GIVING.laterDown);
        const withKept = must(await catalog());
        await db.query(KEPT_GIVING.down);
        const layered = must(await catalog());
        await unwindMonthLayers(db);
        const withMonths = must(await catalog());
        const monthsDown = downBody(MONTHS);
        expect(monthsDown).toBeTruthy();
        await db.query(must(monthsDown));
        const live = must(await catalog());
        expect(
          live.filter((x) => !x.startsWith(maintainer)),
          "the giving month Down removes only its own objects and gives the upkeep's maintainer back",
        ).toEqual(
          withMonths.filter(
            (x) => !x.includes("giving_month") && !x.startsWith(maintainer),
          ),
        );
        const ours = live.filter((x) => x.includes("donor_giving"));

        expect(ours.length).toBeGreaterThanOrEqual(10);
        expect(ours.some((x) => /^trigger (public\.)?donors /.test(x))).toBe(
          true,
        );

        const zeroRowsDown = downBody(ZERO_ROWS);
        const backfillDown = downBody(BACKFILL);
        const upkeepDown = downBody(UPKEEP);
        const down = downBody();
        expect(zeroRowsDown).toBeTruthy();
        expect(backfillDown).toBeTruthy();
        expect(upkeepDown).toBeTruthy();
        expect(down).toBeTruthy();
        await db.query(must(zeroRowsDown));
        await db.query(must(backfillDown));
        await db.query(must(upkeepDown));
        await db.query(must(down));

        await expect(catalog()).resolves.toEqual(
          live.filter((x) => !x.includes("donor_giving")),
        );

        const gone = await db.query(
          "SELECT to_regclass($1) AS t, to_regprocedure($2) AS s, to_regprocedure($3) AS r",
          [TABLE, SNAPSHOT, REBUILD],
        );

        expect(gone.rows).toEqual([{ t: null, s: null, r: null }]);

        await db.query(upBody());
        await db.query(upBody(UPKEEP));
        await db.query(upBody(BACKFILL));
        await db.query(upBody(ZERO_ROWS));
        await expect(catalog()).resolves.toEqual(live);
        await db.query(upBody(MONTHS));
        await expect(catalog()).resolves.toEqual(withMonths);
        await restoreMonthLayers(db);
        await expect(catalog()).resolves.toEqual(layered);
        await db.query(KEPT_GIVING.up);
        await expect(catalog()).resolves.toEqual(withKept);
      }));
  },
);
