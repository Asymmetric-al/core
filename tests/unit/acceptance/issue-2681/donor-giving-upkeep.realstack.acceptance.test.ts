import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { KEPT_GIVING } from "./crm-kept-giving-layer";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  feeFund,
  inTx,
  removeTwoTenants,
  role,
  seedTwoTenants,
  unwindGiftDateAtPayment,
} from "./wp8a-rest2a-harness";
import type { Fixture, Line, Side } from "./wp8a-rest2a-harness";

import { postingKit } from "./donor-giving-posting-harness";
import { restoreMonthLayers, unwindMonthLayers } from "./giving-month-layers";
import {
  readBlockingPids,
  readInteger,
  readPostedLines,
  readRow,
  readRowId,
  readText,
} from "./postgres-result";
import type { Tables } from "@asym/database/types";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

const UPKEEP =
  "supabase/migrations/20270187010000_al2681_donor_giving_upkeep.sql";

const SUMMARY =
  "supabase/migrations/20270183010000_al2681_donor_giving_summary.sql";

const BACKFILL =
  "supabase/migrations/20270196010000_al2681_donor_giving_backfill.sql";

const ZERO_ROWS =
  "supabase/migrations/20270197010000_al2681_donor_giving_zero_rows.sql";

const NET_POSTING =
  "supabase/migrations/20270181010000_al2681_net_initial_receipt_posting.sql";

const MONTHS =
  "supabase/migrations/20270211010000_al2681_giving_month_upkeep.sql";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const LEDGER = [
  "public.posted_gifts",
  "public.posted_gift_lines",
  "public.posted_gift_entries",
  "public.posted_gift_successors",
] as const;

const PARTS =
  "private.donor_giving_gift_parts(uuid,uuid[],uuid[],uuid[],uuid[],uuid[])";

const LAST = "private.donor_giving_last_gift(uuid,uuid,text,boolean)";

const MAINTAIN =
  "private.maintain_donor_giving(uuid,uuid[],uuid[],uuid[],uuid[],uuid[])";

const FUNCTIONS = [
  [PARTS, false, "s"],
  [LAST, false, "s"],
  [MAINTAIN, false, "v"],
  ["private.donor_giving_after_gifts()", true, "v"],
  ["private.donor_giving_after_lines()", true, "v"],
  ["private.donor_giving_after_entries()", true, "v"],
  ["private.donor_giving_after_successors()", true, "v"],
] as const;

const REQUEST_ROLES = [
  "anon",
  "authenticated",
  "service_role",
  "tenant_guard",
] as const;

const OURS =
  /private\.(donor_giving_(gift_parts|last_gift|after_\w+)\(|donor_giving_change\b|maintain_donor_giving\()|_donor_giving private\.donor_giving_after_/;

const read = (file: string) => readFileSync(file, "utf-8");

const shardOf = (id: string) => Number.parseInt(id.slice(0, 2), 16) % 16;

const upOf = (file: string) => {
  const sql = read(file);

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

const downOf = (file: string) => {
  const body =
    /^-- Down begins\n(?:-- BEGIN;\n)?([\s\S]+?)\n(?:-- COMMIT;\n)?-- Down ends$/m
      .exec(read(file))?.[1]
      ?.replaceAll(/^-- ?/gm, "");

  if (!body) {
    throw new Error(`${file} has no Down block`);
  }

  return body;
};

type Books = { entity: string; currency: string; fund: string; fee: string };

type Gift = { id: string; lines: string[] };

const LAW = `
  WITH gifts AS MATERIALIZED (
    SELECT g.tenant_id, g.donor_id, g.currency, g.id, g.gift_date, st.is_void, st.is_anonymous
      FROM public.posted_gifts g
      JOIN private.posted_gift_revision_state st ON st.tenant_id = g.tenant_id AND st.posted_gift_id = g.id
     WHERE g.tenant_id = ANY($1::uuid[])
  ), parts AS MATERIALIZED (
    SELECT g.*,
           COALESCE((SELECT sum(c.effective_amount_cents) FROM private.posted_gift_current_lines c
                      WHERE c.tenant_id = g.tenant_id AND c.posted_gift_id = g.id), 0)::bigint AS d,
           CASE WHEN g.is_void THEN 0 ELSE COALESCE((
             SELECT sum(GREATEST(0, l.amount + COALESCE((SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e
                      WHERE e.tenant_id = l.tenant_id AND e.posted_gift_line_id = l.id), 0)))
               FROM public.posted_gift_lines l
              WHERE l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id AND l.is_fee_cover), 0) END::bigint AS f
      FROM gifts g
  ), positive AS (
    SELECT * FROM parts WHERE d + f > 0
  ), keys AS (
    SELECT DISTINCT tenant_id, donor_id, currency FROM gifts
    UNION
    SELECT d.tenant_id, d.id, le.currency
      FROM public.donors d JOIN public.legal_entities le ON le.tenant_id = d.tenant_id
     WHERE $2::boolean AND d.tenant_id = ANY($1::uuid[])
  ), expected AS (
    SELECT k.tenant_id, k.donor_id, k.currency,
           COALESCE((SELECT sum(p.d) FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency)), 0)::bigint AS d,
           COALESCE((SELECT sum(p.f) FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency)), 0)::bigint AS f,
           (SELECT count(*) FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency))::bigint AS n,
           COALESCE((SELECT sum(p.d) FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency) AND NOT p.is_anonymous), 0)::bigint AS nd,
           COALESCE((SELECT sum(p.f) FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency) AND NOT p.is_anonymous), 0)::bigint AS nf,
           (SELECT count(*) FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency) AND NOT p.is_anonymous)::bigint AS nn,
           (SELECT ROW(p.gift_date, p.id, p.d, p.f)::text FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency)
             ORDER BY p.gift_date DESC, p.id DESC LIMIT 1) AS last,
           (SELECT ROW(p.gift_date, p.id, p.d, p.f)::text FROM positive p WHERE (p.tenant_id, p.donor_id, p.currency) = (k.tenant_id, k.donor_id, k.currency) AND NOT p.is_anonymous
             ORDER BY p.gift_date DESC, p.id DESC LIMIT 1) AS named_last,
           true AS ready
      FROM keys k
  ), stored AS (
    SELECT tenant_id, donor_id, currency, designated_cents, fee_cover_cents, gift_count,
           named_designated_cents, named_fee_cover_cents, named_gift_count,
           NULLIF(ROW(last_gift_date, last_gift_id, last_designated_cents, last_fee_cover_cents)::text, '(,,,)'),
           NULLIF(ROW(named_last_gift_date, named_last_gift_id, named_last_designated_cents, named_last_fee_cover_cents)::text, '(,,,)'),
           ready
      FROM private.donor_giving WHERE tenant_id = ANY($1::uuid[])
  )
  SELECT 'missing' AS side, x.* FROM (TABLE expected EXCEPT ALL TABLE stored) x
  UNION ALL
  SELECT 'extra', y.* FROM (TABLE stored EXCEPT ALL TABLE expected) y
  ORDER BY 2, 3, 4, 1`;

const ROWS = `SELECT donor_id::text, currency, designated_cents::text, fee_cover_cents::text, gift_count::text,
    named_designated_cents::text, named_fee_cover_cents::text, named_gift_count::text,
    last_gift_date::text, last_gift_id::text, last_designated_cents::text, last_fee_cover_cents::text,
    named_last_gift_date::text, named_last_gift_id::text, named_last_designated_cents::text,
    named_last_fee_cover_cents::text, ready, updated_at::text
  FROM private.donor_giving WHERE tenant_id = $1 ORDER BY donor_id, currency`;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 donor giving upkeep: ledger triggers keep every row equal to its rebuild",
  { timeout: 300_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    let clock = 0;

    async function law(tenants: string[], zeros = true, q = db) {
      await role(q, null);

      return (
        await q.query<{ side: "missing" | "extra"; donor_id: string }>(LAW, [
          tenants,
          zeros,
        ])
      ).rows;
    }

    async function holds(tenants: string[], zeros = true, q = db) {
      await expect(
        law(tenants, zeros, q),
        "D-18, AL-2681: every donor has a ready row in each currency of its organization from creation, so the law counts those keys too",
      ).resolves.toEqual([]);
    }

    async function rowsOf(tenant: string, q = db) {
      await role(q, null);

      return (
        await q.query<Record<string, string | boolean | null>>(ROWS, [tenant])
      ).rows;
    }

    async function rowOf(tenant: string, donorId: string, currency = "usd") {
      return (await rowsOf(tenant)).find(
        (r) => r.donor_id === donorId && r.currency === currency,
      );
    }

    const {
      resultOf,
      world,
      stage,
      revisionOfStage,
      approve,
      autoPost,
      event,
      directCorrections,
      correct,
    } = postingKit(db);

    async function linesOf(gift: string) {
      return (
        await db.query(
          "select id from public.posted_gift_lines where posted_gift_id=$1 order by line_number",
          [gift],
        )
      ).rows.map((r) => readRowId(r));
    }

    async function usd(side: Side): Promise<Books> {
      return {
        entity: side.entity,
        currency: "usd",
        fund: side.fund,
        fee: await feeFund(db, side),
      };
    }

    async function cad(side: Side, q = db, relax = true): Promise<Books> {
      await role(q, null);

      if (relax) {
        await q.query(
          "ALTER TABLE public.legal_entities DROP CONSTRAINT IF EXISTS legal_entities_currency_check",
        );
      }

      const entity = randomUUID();
      await q.query(
        `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         VALUES ($1, $2, 'Canadian entity', 'US', 'cad', 'Canadian Legal Inc.')`,
        [entity, side.tenant],
      );

      const fund = readRowId(
        (
          await q.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility, currency)
           VALUES ($1, $2, 'Canadian fund', 'direct_link_only', 'cad') RETURNING id`,
            [side.tenant, entity],
          )
        ).rows[0],
      );

      const fee = readRowId(
        (
          await q.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, system_purpose, currency)
           VALUES ($1, $2, 'Canadian fee cover', 'fee_cover', 'cad') RETURNING id`,
            [side.tenant, entity],
          )
        ).rows[0],
      );

      return { entity, currency: "cad", fund, fee };
    }

    async function donor(side: Side, q = db) {
      await role(q, null);
      const id = randomUUID();
      const party = randomUUID();
      await q.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Upkeep fixture')",
        [party, side.tenant],
      );
      await q.query(
        "INSERT INTO public.donors (id, tenant_id, party_id, name) VALUES ($1, $2, $3, 'Upkeep fixture')",
        [id, side.tenant, party],
      );

      return id;
    }

    async function header(
      side: Side,
      books: Books,
      donorId: string,
      date: string,
      amount: number,
      options: {
        anonymous?: boolean;
        imported?: boolean;
        id?: string;
        fee?: number;
      } = {},
      q = db,
    ) {
      await role(q, null);
      const id = options.id ?? randomUUID();
      await q.query(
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
          options.fee ?? 0,
          books.currency,
          date,
          options.anonymous ?? false,
          options.imported ?? false,
          options.imported ? randomUUID() : null,
          options.imported ? "recorded_outside_asym" : "issuer_tax_id_missing",
          options.imported ? "import" : "human",
        ],
      );

      return id;
    }

    async function lines(
      side: Side,
      books: Books,
      gift: string,
      list: (Line & { n?: number })[],
      q = db,
    ) {
      await role(q, null);

      const { rows } = await q.query(
        `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,
           fund_id,amount,is_fee_cover)
         SELECT $1,$2,$3,$4,a.n,a.fund,a.amount,a.fee
           FROM jsonb_to_recordset($5::jsonb) AS a(n integer,fund uuid,amount bigint,fee boolean)
         RETURNING id,line_number`,
        [
          side.tenant,
          gift,
          books.entity,
          books.currency,
          JSON.stringify(
            list.map((l, i) => ({
              n: l.n ?? i + 1,
              fund: l.fee ? books.fee : (l.fund ?? books.fund),
              amount: l.amount,
              fee: l.fee ?? false,
            })),
          ),
        ],
      );

      return readPostedLines(rows)
        .sort((a, b) => a.line_number - b.line_number)
        .map((row) => row.id);
    }

    async function post(
      side: Side,
      books: Books,
      donorId: string,
      date: string,
      list: Line[],
      options: { anonymous?: boolean; imported?: boolean; id?: string } = {},
    ): Promise<Gift> {
      const amount = list.reduce((sum, l) => sum + l.amount, 0);

      const fee = list
        .filter((l) => l.fee)
        .reduce((sum, l) => sum + l.amount, 0);

      const id = await header(side, books, donorId, date, amount, {
        ...options,
        fee,
      });

      const ids = await lines(side, books, id, list);
      await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
      await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

      return { id, lines: ids };
    }

    async function entry(
      side: Side,
      books: Books,
      gift: string,
      line: string | null,
      cents: number,
      kind = cents < 0 ? "refund_reversal" : "refund_reinstatement",
    ) {
      await role(db, null);

      if (line === null) {
        await allowOlderEntriesWithoutLine(db);
      }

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

    async function triggers(enabled: boolean) {
      await role(db, null);

      const deferred = (
        await db.query(
          `SELECT quote_ident(n.nspname) || '.' || quote_ident(c.conname) AS name
             FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
            WHERE c.condeferred ORDER BY 1`,
        )
      ).rows.map((r) => readText(readRow(r).name));

      await db.query("SET CONSTRAINTS ALL IMMEDIATE");

      for (const table of LEDGER) {
        const name = `${table.split(".")[1]}_donor_giving`;
        await db.query(
          `ALTER TABLE ${table} ${enabled ? "ENABLE" : "DISABLE"} TRIGGER ${name}`,
        );
      }

      await db.query(`SET CONSTRAINTS ${deferred.join(", ")} DEFERRED`);
    }

    it("installs exactly four AFTER INSERT statement triggers with transition rows on the ledger, each calling an owner-only definer entry (D-18, AL-2681: the zero-rows migration adds a fifth on donors and one BEFORE DELETE row trigger, pinned apart; D-18, AL-2671: the CRM kept giving migration adds one after an update of private.donor_giving, one more on donors and one AFTER UPDATE row trigger on donors)", () =>
      inTx(db, async () => {
        await role(db, null);

        const found = await db.query(
          `SELECT c.oid::regclass::text AS "table", t.tgname AS name, t.tgfoid::regprocedure::text AS fn,
                  t.tgtype::int AS type, t.tgenabled::text AS enabled, t.tgnewtable AS new_rows, t.tgoldtable AS old_rows
             FROM pg_trigger t
             JOIN pg_class c ON c.oid = t.tgrelid
             JOIN pg_proc p ON p.oid = t.tgfoid
            WHERE NOT t.tgisinternal AND p.prosrc ~ 'donor_giving' AND (t.tgtype & 1) = 0
            ORDER BY 1, t.tgname`,
        );

        expect(found.rows).toEqual([
          {
            table: "donors",
            name: "donors_crm_giving",
            fn: "private.crm_donor_giving_after_donors()",
            type: 4,
            enabled: "O",
            new_rows: "new_rows",
            old_rows: null,
          },
          ...[
            ["donors", "private.donor_giving_after_donors()"],
            ["posted_gift_entries", "private.donor_giving_after_entries()"],
            ["posted_gift_lines", "private.donor_giving_after_lines()"],
            [
              "posted_gift_successors",
              "private.donor_giving_after_successors()",
            ],
            ["posted_gifts", "private.donor_giving_after_gifts()"],
          ].map(([table, fn]) => ({
            table,
            name: `${table}_donor_giving`,
            fn,
            type: 4,
            enabled: "O",
            new_rows: "new_rows",
            old_rows: null,
          })),
          {
            table: "private.donor_giving",
            name: "donor_giving_crm_giving",
            fn: "private.crm_donor_giving_after_donor_giving()",
            type: 16,
            enabled: "O",
            new_rows: "new_rows",
            old_rows: null,
          },
        ]);

        const rowLevel = await db.query(
          `SELECT c.oid::regclass::text AS "table", t.tgname AS name, t.tgfoid::regprocedure::text AS fn,
                  t.tgtype::int AS type, t.tgenabled::text AS enabled, t.tgnewtable AS new_rows, t.tgoldtable AS old_rows
             FROM pg_trigger t
             JOIN pg_class c ON c.oid = t.tgrelid
             JOIN pg_proc p ON p.oid = t.tgfoid
            WHERE NOT t.tgisinternal AND p.prosrc ~ 'donor_giving' AND (t.tgtype & 1) = 1
            ORDER BY t.tgname COLLATE "C"`,
        );

        expect(rowLevel.rows).toEqual([
          {
            table: "donors",
            name: "donors_crm_giving_update",
            fn: "private.crm_donor_giving_after_donor_update()",
            type: 17,
            enabled: "O",
            new_rows: null,
            old_rows: null,
          },
          {
            table: "donors",
            name: "donors_donor_giving_delete",
            fn: "private.donor_giving_before_donor_delete()",
            type: 11,
            enabled: "O",
            new_rows: null,
            old_rows: null,
          },
        ]);

        for (const [signature, definer, volatility] of FUNCTIONS) {
          const marks = await db.query(
            `SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer, p.provolatile::text AS volatility,
                    p.proparallel::text AS parallel, p.proconfig AS config, p.proacl::text AS acl
               FROM pg_proc p WHERE p.oid = $1::regprocedure`,
            [signature],
          );

          expect(marks.rows, signature).toEqual([
            {
              owner: "postgres",
              definer,
              volatility,
              parallel: "u",
              config: ['search_path=""'],
              acl: "{postgres=X/postgres}",
            },
          ]);

          for (const name of REQUEST_ROLES) {
            const allowed = await db.query(
              "SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok",
              [name, signature],
            );

            expect(allowed.rows, `${name} ${signature}`).toEqual([
              { ok: false },
            ]);
          }
        }

        const tenant = randomUUID();

        for (const name of REQUEST_ROLES) {
          await role(db, name);

          for (const call of [
            `SELECT * FROM private.donor_giving_gift_parts('${tenant}', '{}', '{}', '{}', '{}', '{}')`,
            `SELECT * FROM private.donor_giving_last_gift('${tenant}', '${tenant}', 'usd', false)`,
            `SELECT private.maintain_donor_giving('${tenant}', '{}', '{}', '{}', '{}', '{}')`,
          ]) {
            await expect(
              attempt(db, call),
              `${name} ${call}`,
            ).resolves.toMatchObject({
              ok: false,
              code: "42501",
            });
          }

          await role(db, null);
        }
      }));

    it("refuses null arrays and null elements in the reducer, the winner search and the maintainer", () =>
      inTx(db, async () => {
        await role(db, null);
        const t = randomUUID();

        for (const call of [
          `SELECT * FROM private.donor_giving_gift_parts('${t}', NULL, '{}', '{}', '{}', '{}')`,
          `SELECT * FROM private.donor_giving_gift_parts('${t}', '{}', '{}', '{}', ARRAY[NULL]::uuid[], '{}')`,
          `SELECT * FROM private.donor_giving_gift_parts(NULL, '{}', '{}', '{}', '{}', '{}')`,
          `SELECT * FROM private.donor_giving_last_gift('${t}', NULL, 'usd', false)`,
          `SELECT private.maintain_donor_giving('${t}', ARRAY[NULL]::uuid[], '{}', '{}', '{}', '{}')`,
          `SELECT private.maintain_donor_giving(NULL, '{}', '{}', '{}', '{}', '{}')`,
        ]) {
          await expect(attempt(db, call), call).resolves.toMatchObject({
            ok: false,
            code: "22004",
          });
        }
      }));

    it.each(["auto_post", "approve_and_post"] as const)(
      "maintains the donor's row from a %s posting through the worker and the staff command, first touch and ready key alike, and leaves the other organization alone",
      (lane) =>
        inTx(db, async () => {
          const w = await world();
          const control = await stage(w.B, w.adminB);
          await approve(control);
          await holds([w.A.tenant, w.B.tenant]);
          const other = await rowsOf(w.B.tenant);
          expect(other).toHaveLength(1);

          const first = await stage(w.A, w.admin);

          const gift =
            lane === "auto_post"
              ? await autoPost(first)
              : (await approve(first)).posted_gift_id;

          await holds([w.A.tenant, w.B.tenant]);

          await expect(
            rowOf(w.A.tenant, first.giver.id),
          ).resolves.toMatchObject({
            designated_cents: "9900",
            fee_cover_cents: "100",
            gift_count: "1",
            named_designated_cents: "9900",
            named_gift_count: "1",
            last_gift_id: gift,
            last_designated_cents: "9900",
            last_fee_cover_cents: "100",
            named_last_gift_id: gift,
            ready: true,
          });

          const second = await stage(w.A, w.admin, {
            giver: first.giver,
            lines: [{ amount: 2500 }],
          });

          await (lane === "auto_post" ? approve(second) : autoPost(second));

          await holds([w.A.tenant, w.B.tenant]);

          await expect(
            rowOf(w.A.tenant, first.giver.id),
          ).resolves.toMatchObject({
            designated_cents: "12400",
            fee_cover_cents: "100",
            gift_count: "2",
          });

          await expect(rowsOf(w.B.tenant)).resolves.toEqual(other);
        }),
    );

    it("books a pre-post partial refund at posting, its failure after confirmation, and a later full refund that restores the earlier winner", () =>
      inTx(db, async () => {
        const w = await world();
        const s = await stage(w.A, w.admin);

        const refund = await event(s, "refund", "succeeded", 3000);
        expect(refund.reduced).toMatchObject({
          outcome: "awaiting_staff_posting",
        });
        await holds([w.A.tenant, w.B.tenant]);

        const gift = (await approve(s)).posted_gift_id;
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, s.giver.id)).resolves.toMatchObject({
          designated_cents: "6930",
          fee_cover_cents: "70",
          gift_count: "1",
        });

        await event(s, "refund", "failed", 3000, refund.id);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, s.giver.id)).resolves.toMatchObject({
          designated_cents: "9900",
          fee_cover_cents: "100",
        });

        const later = await stage(w.A, w.admin, { giver: s.giver });
        const laterGift = await autoPost(later);
        await holds([w.A.tenant, w.B.tenant]);

        const ordered: [string, string] = [gift, laterGift];
        ordered.sort();
        const winner = ordered[1];
        const loser = winner === gift ? laterGift : gift;
        const loserStage = winner === gift ? later : s;
        const winnerStage = winner === gift ? s : later;

        expect((await rowOf(w.A.tenant, s.giver.id))?.last_gift_id).toBe(
          winner,
        );

        await event(winnerStage, "refund", "succeeded", 10_000);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, s.giver.id)).resolves.toMatchObject({
          designated_cents: "9900",
          fee_cover_cents: "100",
          gift_count: "1",
          last_gift_id: loser,
          named_last_gift_id: loser,
        });

        expect(loserStage.giver.id).toBe(s.giver.id);
      }));

    it("follows post-post partial, fee-bearing and failed refunds and both dispute outcomes", () =>
      inTx(db, async () => {
        const w = await world();
        const s = await stage(w.A, w.admin);
        const gift = (await approve(s)).posted_gift_id;
        await holds([w.A.tenant, w.B.tenant]);

        await event(s, "refund", "succeeded", 1001);
        await holds([w.A.tenant, w.B.tenant]);

        const failing = await event(s, "refund", "succeeded", 2000);
        await holds([w.A.tenant, w.B.tenant]);
        await event(s, "refund", "failed", 2000, failing.id);
        await holds([w.A.tenant, w.B.tenant]);

        const before = await rowOf(w.A.tenant, s.giver.id);
        expect(Number(before?.fee_cover_cents)).toBeLessThan(100);

        const disputed = await stage(w.A, w.admin, { giver: s.giver });
        const disputedGift = (await approve(disputed)).posted_gift_id;
        await holds([w.A.tenant, w.B.tenant]);

        const dispute = `dp_${randomUUID().replaceAll("-", "")}`;
        await event(disputed, "dispute", "lost", 10_000, dispute);
        await holds([w.A.tenant, w.B.tenant]);
        const updatedAt: unknown = expect.any(String);

        await expect(rowOf(w.A.tenant, s.giver.id)).resolves.toMatchObject({
          ...before,
          updated_at: updatedAt,
          last_gift_id: gift,
        });

        await event(disputed, "dispute", "won", 10_000, dispute);
        await holds([w.A.tenant, w.B.tenant]);
        expect((await rowOf(w.A.tenant, s.giver.id))?.gift_count).toBe("2");

        await event(s, "refund", "succeeded", 10_000 - 1001);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, s.giver.id)).resolves.toMatchObject({
          designated_cents: "9900",
          fee_cover_cents: "100",
          gift_count: "1",
          last_gift_id: disputedGift,
        });
      }));

    it("applies amount, fund, designation and anonymity corrections in both directions, through approval and directly", () =>
      inTx(db, async () => {
        const w = await world();
        const s = await stage(w.A, w.admin);
        const gift = (await approve(s)).posted_gift_id;

        const earlier = await stage(w.A, w.admin, {
          giver: s.giver,
          lines: [{ amount: 700 }],
        });

        const earlierGift = (await approve(earlier)).posted_gift_id;
        await holds([w.A.tenant, w.B.tenant]);

        const requested = await asCaller(
          db,
          w.admin,
          "select public.request_contribution_change($1,'anonymity_correction',$2,$3,true,$4,false) r",
          [
            gift,
            { anonymous: true, reviewedRevision: 0 },
            "Donor privacy",
            randomUUID(),
          ],
        );

        expect(requested.ok, requested.message).toBe(true);

        const decided = await asCaller(
          db,
          w.other,
          "select public.decide_contribution_change_request($1,'approve',$2,true) r",
          [readRowId(resultOf(requested)), "Reviewed decision"],
        );

        expect(decided.ok, decided.message).toBe(true);
        expect(resultOf(decided).status).toBe("approved");
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, s.giver.id)).resolves.toMatchObject({
          designated_cents: "10600",
          gift_count: "2",
          named_designated_cents: "700",
          named_fee_cover_cents: "0",
          named_gift_count: "1",
          named_last_gift_id: earlierGift,
        });

        await directCorrections(w.admin);
        await correct(w.admin, gift, "anonymity_correction", {
          anonymous: false,
        });
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, s.giver.id)).resolves.toMatchObject({
          named_designated_cents: "10600",
          named_gift_count: "2",
        });

        await correct(w.admin, gift, "amount_correction", {
          amountCents: 6000,
        });
        await holds([w.A.tenant, w.B.tenant]);
        await correct(w.admin, gift, "amount_correction", {
          amountCents: 11_000,
        });
        await holds([w.A.tenant, w.B.tenant]);

        const [line] = await linesOf(gift);

        const fund = readRowId(
          (
            await db.query(
              "insert into public.funds(tenant_id,legal_entity_id,name,public_visibility) values($1,$2,'Replacement designation','direct_link_only') returning id",
              [w.A.tenant, w.A.entity],
            )
          ).rows[0],
        );

        const unchanged = await rowOf(w.A.tenant, s.giver.id);
        await correct(w.admin, gift, "fund_correction", {
          lineId: line,
          fundId: fund,
        });
        await correct(w.admin, gift, "designation_correction", {
          lineId: line,
          designation: "Emergency relief",
        });
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, s.giver.id)).resolves.toEqual(unchanged);
      }));

    it("voids an imported gift through the correction command, restoring the earlier winner, after header and lines written as an import writes them", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const d = await donor(w.A);

        const older = await post(w.A, books, d, "2026-01-05", [
          { amount: 1500 },
        ]);

        const imported = await header(w.A, books, d, "2026-02-05", 4200, {
          imported: true,
        });

        await holds([w.A.tenant, w.B.tenant]);
        expect((await rowOf(w.A.tenant, d))?.last_gift_id).toBe(older.id);

        await lines(w.A, books, imported, [{ amount: 4200 }]);
        await holds([w.A.tenant, w.B.tenant]);
        expect((await rowOf(w.A.tenant, d))?.last_gift_id).toBe(imported);

        await directCorrections(w.admin);
        await correct(w.admin, imported, "imported_void", {});
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, d)).resolves.toMatchObject({
          designated_cents: "1500",
          gift_count: "1",
          last_gift_id: older.id,
          named_last_gift_id: older.id,
        });
      }));

    it("keeps split lines written in one statement or several exact, and a duplicate command changes nothing", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const d = await donor(w.A);

        const together = await post(w.A, books, d, "2026-03-01", [
          { amount: 4000 },
          { amount: 2000 },
          { amount: 250, fee: true },
        ]);

        await holds([w.A.tenant, w.B.tenant]);

        const apart = await header(w.A, books, d, "2026-03-02", 6300, {
          fee: 300,
        });

        await holds([w.A.tenant, w.B.tenant]);

        for (const [n, amount, fee] of [
          [1, 3000, false],
          [2, 3000, false],
          [3, 300, true],
        ] as const) {
          await lines(w.A, books, apart, [{ n, amount, fee }]);
          await holds([w.A.tenant, w.B.tenant]);
        }

        await role(db, null);
        const both = [...together.lines.slice(0, 2), ...(await linesOf(apart))];
        await db.query(
          `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
             currency,entry_kind,amount_delta_cents,source_key)
           SELECT l.tenant_id,l.posted_gift_id,l.id,l.legal_entity_id,l.currency,'refund_reversal',-100,gen_random_uuid()::text
             FROM public.posted_gift_lines l WHERE l.id = ANY($1::uuid[])`,
          [both],
        );
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, d)).resolves.toMatchObject({
          designated_cents: String(6000 + 6000 - 400),
          fee_cover_cents: "450",
          gift_count: "2",
          last_gift_id: apart,
        });

        const s = await stage(w.A, w.admin);
        const key = randomUUID();
        const seen = await revisionOfStage(s);
        const posted = await approve(s, key, db, seen);
        const after = await rowOf(w.A.tenant, s.giver.id);
        const again = await approve(s, key, db, seen);
        expect(again).toMatchObject({
          posted_gift_id: posted.posted_gift_id,
          duplicate: true,
        });
        await expect(rowOf(w.A.tenant, s.giver.id)).resolves.toEqual(after);

        await directCorrections(w.admin);
        const correction = randomUUID();
        await correct(
          w.admin,
          posted.posted_gift_id,
          "amount_correction",
          { amountCents: 9000 },
          correction,
        );
        const corrected = await rowOf(w.A.tenant, s.giver.id);

        const replay = await asCaller(
          db,
          w.admin,
          "select public.correct_posted_gift($1,0,$2,'amount_correction',$3,'Reviewed correction',true) r",
          [posted.posted_gift_id, correction, { amountCents: 9000 }],
        );

        expect(replay.ok, replay.message).toBe(true);
        await expect(rowOf(w.A.tenant, s.giver.id)).resolves.toEqual(corrected);
        await holds([w.A.tenant, w.B.tenant]);
      }));

    it("takes the greatest gift ID among gifts of one day, refreshes a surviving winner's parts and moves on when it stops counting", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const d = await donor(w.A);

        const ids: [string, string, string] = [
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ];

        ids.sort();
        const day = "2026-06-01";

        const gifts: Record<string, Gift> = {};

        for (const id of [ids[1], ids[2], ids[0]]) {
          gifts[id] = await post(
            w.A,
            books,
            d,
            day,
            [{ amount: 1000 }, { amount: 50, fee: true }],
            { id },
          );
          await holds([w.A.tenant, w.B.tenant]);
        }

        expect((await rowOf(w.A.tenant, d))?.last_gift_id).toBe(ids[2]);

        await entry(
          w.A,
          books,
          ids[2],
          must(must(gifts[ids[2]]).lines[0]),
          -400,
        );
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, d)).resolves.toMatchObject({
          last_gift_id: ids[2],
          last_designated_cents: "600",
          last_fee_cover_cents: "50",
        });

        await entry(w.A, books, ids[0], must(must(gifts[ids[0]]).lines[0]), -1);
        await holds([w.A.tenant, w.B.tenant]);

        await entry(
          w.A,
          books,
          ids[2],
          must(must(gifts[ids[2]]).lines[0]),
          -600,
        );
        await entry(
          w.A,
          books,
          ids[2],
          must(must(gifts[ids[2]]).lines[1]),
          -50,
        );
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, d)).resolves.toMatchObject({
          gift_count: "2",
          last_gift_id: ids[1],
          last_designated_cents: "1000",
        });
      }));

    it("moves only the named winner when the latest gift turns anonymous, and moves it back", () =>
      inTx(db, async () => {
        const w = await world();
        const first = await stage(w.A, w.admin);
        const firstGift = (await approve(first)).posted_gift_id;

        const second = await stage(w.A, w.admin, {
          giver: first.giver,
          lines: [{ amount: 3300 }],
        });

        const secondGift = (await approve(second)).posted_gift_id;
        const pair: [string, string] = [firstGift, secondGift];
        pair.sort();
        const [low, high] = pair;

        await directCorrections(w.admin);
        await correct(w.admin, high, "anonymity_correction", {
          anonymous: true,
        });
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, first.giver.id)).resolves.toMatchObject({
          last_gift_id: high,
          named_last_gift_id: low,
          gift_count: "2",
          named_gift_count: "1",
        });

        await correct(w.admin, high, "anonymity_correction", {
          anonymous: false,
        });
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, first.giver.id)).resolves.toMatchObject({
          last_gift_id: high,
          named_last_gift_id: high,
          named_gift_count: "2",
        });
      }));

    it("searches past more than 100 consecutive excluded gifts for all gifts and for named gifts", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const d = await donor(w.A);

        const oldest = await post(w.A, books, d, "2020-01-01", [
          { amount: 900 },
        ]);

        await role(db, null);

        const bulk = async (
          count: number,
          from: string,
          anonymous: boolean,
        ) => {
          const { rows } = await db.query<Pick<Tables<"posted_gifts">, "id">>(
            `INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
               amount,fee_cover_amount_cents,currency,gift_date,is_anonymous,recorded_outside_asym,import_batch_id,
               receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
             SELECT x.id,$1,x.id::text,'manual',$2,$3,500,0,'usd',$5::date + x.n,$6,false,NULL,
                    'issuer_tax_id_missing','issuer_tax_id_missing','human'
               FROM (SELECT gen_random_uuid() AS id, n FROM generate_series(1,$4::int) n) x
             RETURNING id`,
            [w.A.tenant, d, books.entity, count, from, anonymous],
          );

          const ids = rows.map((r) => r.id);
          await db.query(
            `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
             SELECT $1,g,$2,'usd',1,$3,500 FROM unnest($4::uuid[]) g`,
            [w.A.tenant, books.entity, books.fund, ids],
          );

          return ids;
        };

        const hidden = await bulk(101, "2021-01-01", true);
        await holds([w.A.tenant, w.B.tenant]);
        const voided = await bulk(101, "2022-01-01", false);
        await holds([w.A.tenant, w.B.tenant]);

        await db.query(
          `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
             currency,entry_kind,amount_delta_cents,source_key)
           SELECT l.tenant_id,l.posted_gift_id,l.id,l.legal_entity_id,l.currency,'refund_reversal',-500,gen_random_uuid()::text
             FROM public.posted_gift_lines l WHERE l.posted_gift_id = ANY($1::uuid[])`,
          [voided],
        );
        await holds([w.A.tenant, w.B.tenant]);
        await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
        await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

        const newest = await header(w.A, books, d, "2023-01-01", 2000, {
          imported: true,
        });

        await lines(w.A, books, newest, [{ amount: 2000 }]);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, d)).resolves.toMatchObject({
          gift_count: "103",
          named_gift_count: "2",
          last_gift_id: newest,
          named_last_gift_id: newest,
        });

        await directCorrections(w.admin);
        await correct(w.admin, newest, "imported_void", {});
        await holds([w.A.tenant, w.B.tenant]);

        const latestHidden = readRowId(
          (
            await db.query(
              "select id::text from public.posted_gifts where id = any($1::uuid[]) order by gift_date desc, id desc limit 1",
              [hidden],
            )
          ).rows[0],
        );

        await expect(rowOf(w.A.tenant, d)).resolves.toMatchObject({
          gift_count: "102",
          named_gift_count: "1",
          last_gift_id: latestHidden,
          named_last_gift_id: oldest.id,
          named_last_designated_cents: "900",
        });
      }));

    async function historyLedger() {
      const w = await world();
      const books = await usd(w.A);
      const gifts: Gift[] = [];
      const donors: string[] = [];

      for (let i = 0; i < 10; i += 1) {
        const d = await donor(w.A);
        donors.push(d);

        const g = await post(
          w.A,
          books,
          d,
          `2026-01-${String(10 + i)}`,
          [{ amount: 8000 }, { amount: 2000 }, { amount: 300, fee: true }],
          { imported: true },
        );

        await entry(w.A, books, g.id, null, -1500);
        gifts.push(g);
      }

      await holds([w.A.tenant, w.B.tenant]);

      const replayProbe = () =>
        db.query(
          `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
             currency,entry_kind,amount_delta_cents,source_key,created_at,effective_at)
           SELECT l.tenant_id,l.posted_gift_id,l.id,l.legal_entity_id,l.currency,'refund_reversal',-100,
                  'replay-probe-'||l.id, now()+interval '1 hour', now()+interval '1 hour'
             FROM public.posted_gift_lines l
            WHERE l.posted_gift_id = ANY($1::uuid[]) AND l.line_number = 1`,
          [gifts.map((g) => g.id)],
        );

      return { w, books, gifts, donors, replayProbe };
    }

    it("fails the law for a maintainer that reads this statement's entries inside the historical replay, and holds with the shipped one", () =>
      inTx(db, async () => {
        const { w, donors, replayProbe } = await historyLedger();

        await role(db, null);

        const shipped = readText(
          readRow(
            (
              await db.query(
                "SELECT pg_get_functiondef($1::regprocedure) AS def",
                [PARTS],
              )
            ).rows[0],
          ).def,
        );

        const blind = shipped.replace(
          "private.historic_designated_balances(g.tenant_id, g.id, p_excluded_entries)",
          "private.historic_designated_balances(g.tenant_id, g.id, '{}'::uuid[])",
        );

        expect(blind).not.toBe(shipped);

        await db.query("SAVEPOINT blind_replay");
        await db.query(blind);
        await replayProbe();

        const broken = await law([w.A.tenant]);
        expect([...new Set(broken.map((r) => r.donor_id))].sort()).toEqual(
          [...donors].sort(),
        );
        expect(new Set(broken.map((r) => r.side))).toEqual(
          new Set(["missing", "extra"]),
        );
        await db.query("ROLLBACK TO SAVEPOINT blind_replay");

        expect(
          readRow(
            (
              await db.query(
                "SELECT md5(pg_get_functiondef($1::regprocedure)) = md5($2) AS shipped",
                [PARTS, shipped],
              )
            ).rows[0],
          ).shipped,
        ).toBe(true);

        await replayProbe();
        await holds([w.A.tenant, w.B.tenant]);
      }));

    it("calibrates the law: a cent off, a swapped tied winner, a fee repeated per split, a dropped named filter and a header counted twice all fail it", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const d = await donor(w.A);
        const [low, high] = [randomUUID(), randomUUID()].sort();

        await post(w.A, books, d, "2026-07-01", [{ amount: 1200 }], {
          id: low,
        });

        const tied = await post(
          w.A,
          books,
          d,
          "2026-07-01",
          [{ amount: 1000 }, { amount: 700 }, { amount: 90, fee: true }],
          { id: high },
        );

        await post(w.A, books, d, "2026-05-01", [{ amount: 400 }], {
          anonymous: true,
        });

        await holds([w.A.tenant, w.B.tenant]);
        expect((await rowOf(w.A.tenant, d))?.last_gift_id).toBe(high);

        const mutations: [string, string][] = [
          ["a cent off", "designated_cents = designated_cents + 1"],
          [
            "a swapped tied winner",
            `last_gift_id = '${low}', last_designated_cents = 1200, last_fee_cover_cents = 0,
             named_last_gift_id = '${low}', named_last_designated_cents = 1200, named_last_fee_cover_cents = 0`,
          ],
          [
            "a fee repeated per split",
            `fee_cover_cents = fee_cover_cents + 2 * 90, named_fee_cover_cents = named_fee_cover_cents + 2 * 90,
             last_fee_cover_cents = 3 * 90, named_last_fee_cover_cents = 3 * 90`,
          ],
          [
            "a dropped named filter",
            `named_designated_cents = designated_cents, named_fee_cover_cents = fee_cover_cents,
             named_gift_count = gift_count`,
          ],
          [
            "a header counted twice",
            `designated_cents = designated_cents + 1790, gift_count = gift_count + 1,
             named_designated_cents = named_designated_cents + 1790, named_gift_count = named_gift_count + 1`,
          ],
        ];

        for (const [label, change] of mutations) {
          await db.query("SAVEPOINT calibrate");
          await db.query(
            `UPDATE private.donor_giving SET ${change} WHERE tenant_id = $1 AND donor_id = $2 AND currency = 'usd'`,
            [w.A.tenant, d],
          );

          const broken = await law([w.A.tenant]);
          expect(
            broken.map((r) => [r.side, r.donor_id]),
            label,
          ).toEqual([
            ["extra", d],
            ["missing", d],
          ]);
          await db.query("ROLLBACK TO SAVEPOINT calibrate");
        }

        expect(tied.lines).toHaveLength(3);
        await holds([w.A.tenant, w.B.tenant]);
      }));

    it("fills an unready or missing row from the whole ledger once, adds a ready row's delta, and fails closed instead of clamping (D-18, AL-2681: donor creation writes a ready row at zero, so the missing row is deleted and the unready row is written over it)", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const unready = await donor(w.A);
        const missing = await donor(w.A);

        await triggers(false);
        await post(w.A, books, unready, "2026-01-01", [{ amount: 1000 }]);
        await post(w.A, books, missing, "2026-01-01", [
          { amount: 1000 },
          { amount: 40, fee: true },
        ]);
        await triggers(true);

        await role(db, null);

        const created = await db.query(
          "DELETE FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = ANY($2::uuid[]) AND ready AND gift_count = 0",
          [w.A.tenant, [unready, missing]],
        );

        expect(created.rowCount).toBe(2);
        await db.query(
          `INSERT INTO private.donor_giving (tenant_id, donor_id, currency, designated_cents, gift_count,
             last_gift_date, last_gift_id, last_designated_cents, last_fee_cover_cents, ready)
           VALUES ($1, $2, 'usd', 777, 3, '2025-01-01', gen_random_uuid(), 777, 0, false)`,
          [w.A.tenant, unready],
        );

        await post(w.A, books, unready, "2026-02-01", [{ amount: 500 }]);
        await post(w.A, books, missing, "2026-02-01", [{ amount: 600 }]);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, unready)).resolves.toMatchObject({
          designated_cents: "1500",
          gift_count: "2",
          ready: true,
        });
        await expect(rowOf(w.A.tenant, missing)).resolves.toMatchObject({
          designated_cents: "1600",
          fee_cover_cents: "40",
          gift_count: "2",
          ready: true,
        });

        const ready = await rowOf(w.A.tenant, missing);

        const added = await post(w.A, books, missing, "2026-03-01", [
          { amount: 250 },
        ]);

        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, missing)).resolves.toMatchObject({
          designated_cents: String(Number(ready?.designated_cents) + 250),
          gift_count: "3",
          last_gift_id: added.id,
        });

        await db.query(
          "UPDATE private.donor_giving SET designated_cents = 0, named_designated_cents = 0 WHERE tenant_id = $1 AND donor_id = $2",
          [w.A.tenant, missing],
        );

        const refused = await attempt(
          db,
          `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
             currency,entry_kind,amount_delta_cents,source_key)
           VALUES($1,$2,$3,$4,'usd','refund_reversal',-100,gen_random_uuid()::text)`,
          [w.A.tenant, added.id, added.lines[0], books.entity],
        );

        expect(refused).toMatchObject({ ok: false, code: "23514" });
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.posted_gift_entries WHERE posted_gift_id = $1",
                  [added.id],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
      }));

    it("keeps the posting and correction bodies of the previous release working, with the law holding after them", () =>
      inTx(db, async () => {
        const w = await world();
        const s = await stage(w.A, w.admin);
        await event(s, "refund", "succeeded", 3000);
        const auto = await stage(w.A, w.admin, { giver: s.giver });

        await role(db, null);
        await db.query("SAVEPOINT previous_release");
        await unwindGiftDateAtPayment(db);
        await db.query(downOf(NET_POSTING));

        const restored = await db.query(
          "SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = 'public.staged_gifts'::regclass AND tgname = ANY($1)",
          [
            [
              "staged_gifts_finish_disputes",
              "staged_gifts_finish_preposted_refunds",
            ],
          ],
        );

        expect(readRow(restored.rows[0]).n).toBe(2);

        const gift = (await approve(s)).posted_gift_id;
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, s.giver.id)).resolves.toMatchObject({
          designated_cents: "6930",
          fee_cover_cents: "70",
        });

        await autoPost(auto);
        await holds([w.A.tenant, w.B.tenant]);

        await directCorrections(w.admin);
        await correct(w.admin, gift, "amount_correction", {
          amountCents: 5000,
        });
        await correct(w.admin, gift, "anonymity_correction", {
          anonymous: true,
        });
        await holds([w.A.tenant, w.B.tenant]);

        await db.query("ROLLBACK TO SAVEPOINT previous_release");
      }));

    it("marks a stored row not ready when the upkeep is applied again after a Down and a write, so a later full refund of that write is recorded and the row is filled from the whole ledger, not refused with 23514 for a figure that missed the write (D-18, AL-2681: the giving month migration's Down runs first and its Up last, because its upkeep takes this migration's row type)", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const books = await usd(fx.A);
        const d = await donor(fx.A);
        await post(fx.A, books, d, "2026-01-01", [{ amount: 1000 }]);
        await expect(rowOf(fx.A.tenant, d)).resolves.toMatchObject({
          designated_cents: "1000",
          ready: true,
        });

        await role(db, null);
        await unwindMonthLayers(db);
        await db.query(downOf(MONTHS));
        await db.query(downOf(UPKEEP));

        const missed = await post(fx.A, books, d, "2026-02-01", [
          { amount: 500 },
        ]);

        await db.query(upOf(UPKEEP));
        await db.query(upOf(MONTHS));
        await restoreMonthLayers(db);

        await expect(
          rowOf(fx.A.tenant, d),
          "the Up cannot trust a row filled before its triggers' break",
        ).resolves.toMatchObject({ designated_cents: "1000", ready: false });

        const refunded = await attempt(
          db,
          `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
             currency,entry_kind,amount_delta_cents,source_key)
           VALUES($1,$2,$3,$4,'usd','refund_reversal',-500,gen_random_uuid()::text)`,
          [fx.A.tenant, missed.id, missed.lines[0], books.entity],
        );

        expect(
          refunded,
          "a refund of the write the stale figure missed is not refused",
        ).toMatchObject({ ok: true });
        await expect(rowOf(fx.A.tenant, d)).resolves.toMatchObject({
          designated_cents: "1000",
          gift_count: "1",
          ready: true,
        });
        await holds([fx.A.tenant, fx.B.tenant]);
      }));

    it("does not backfill: a gift posted before the triggers exist has no stored row after the Up until its donor's first write, which fills the row from the whole ledger (D-18, AL-2681: the giving month migration's Down runs first and its Up last, because its upkeep takes this migration's row type)", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const books = await usd(fx.A);

        await role(db, null);
        await unwindMonthLayers(db);
        await db.query(downOf(MONTHS));
        await db.query(downOf(UPKEEP));
        const d = await donor(fx.A);
        await db.query(
          "DELETE FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = $2",
          [fx.A.tenant, d],
        );
        await post(fx.A, books, d, "2026-01-01", [{ amount: 800 }]);
        await db.query(upOf(UPKEEP));
        await db.query(upOf(MONTHS));
        await restoreMonthLayers(db);

        await expect(
          rowOf(fx.A.tenant, d),
          "the Up writes no row for a gift posted before it",
        ).resolves.toBeUndefined();
        expect(
          (await law([fx.A.tenant])).map((r) => [r.side, r.donor_id]),
        ).toEqual([["missing", d]]);

        await post(fx.A, books, d, "2026-03-01", [{ amount: 200 }]);
        await expect(rowOf(fx.A.tenant, d)).resolves.toMatchObject({
          designated_cents: "1000",
          gift_count: "2",
          ready: true,
        });
        await holds([fx.A.tenant, fx.B.tenant]);
      }));

    it("drops exactly its triggers, functions and row type on Down, restores the summary's reducer and rebuild, and reapplies Up to the same catalog (D-18, AL-2681: the zero-rows and backfill migrations' Downs run first and their Ups last, newest outermost, because the backfill closes this migration's row type and the zero-rows triggers write this table; the giving month migration is outermost of all, because its upkeep takes this row type and this migration's maintainer calls it; D-18, AL-2671: the CRM kept giving migration's Down runs before them all and its Up after them all, because its trigger is on private.donor_giving)", () =>
      inTx(db, async () => {
        await role(db, null);

        const catalog = async () =>
          must(
            (
              await db.query<{ objects: string[] | null }>(
                `SELECT array_agg(x ORDER BY x) AS objects FROM (
                 SELECT 'class ' || c.oid::regclass::text || ' ' || c.relkind::text || ' ' || pg_get_userbyid(c.relowner)
                        || ' ' || COALESCE(c.relacl::text, '')
                   FROM pg_class c WHERE c.relnamespace IN ('public'::regnamespace, 'private'::regnamespace)
                 UNION ALL
                 SELECT 'proc ' || p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner) || ' '
                        || COALESCE(p.proacl::text, '') || ' ' || md5(pg_get_functiondef(p.oid))
                   FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.prokind = 'f'
                 UNION ALL
                 SELECT 'trigger ' || t.tgrelid::regclass::text || ' ' || t.tgname || ' ' || t.tgfoid::regproc::text
                        || ' ' || t.tgtype::text || ' ' || t.tgenabled::text
                   FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                  WHERE NOT t.tgisinternal AND c.relnamespace IN ('public'::regnamespace, 'private'::regnamespace)
                 UNION ALL
                 SELECT 'type ' || t.oid::regtype::text || ' ' || pg_get_userbyid(t.typowner) FROM pg_type t
                  WHERE t.typnamespace IN ('public'::regnamespace, 'private'::regnamespace)
               ) s(x)`,
              )
            ).rows[0],
          ).objects;

        const reducer =
          /^proc private\.(compute_donor_giving_snapshot|rebuild_donor_giving)\(/;

        const months = "giving_month";
        const maintainer = "proc private.maintain_donor_giving(";
        await db.query(KEPT_GIVING.laterDown);
        const withKept = must(await catalog());
        await db.query(KEPT_GIVING.down);
        const layered = must(await catalog());
        await unwindMonthLayers(db);
        const withMonths = must(await catalog());
        await db.query(downOf(MONTHS));
        const full = must(await catalog());
        expect(
          full.filter((x) => !x.startsWith(maintainer)),
          "the giving month Down removes only its own objects and gives the maintainer back",
        ).toEqual(
          withMonths.filter(
            (x) => !x.includes(months) && !x.startsWith(maintainer),
          ),
        );
        expect(full.filter((x) => x.startsWith(maintainer))).toHaveLength(1);
        expect(full.filter((x) => x.startsWith(maintainer))).not.toEqual(
          withMonths.filter((x) => x.startsWith(maintainer)),
        );

        const zeroRows = [
          "proc private.donor_giving_after_donors(",
          "proc private.donor_giving_before_donor_delete(",
          "trigger donors donors_donor_giving ",
          "trigger donors donors_donor_giving_delete ",
        ];

        expect(
          zeroRows.map((p) => full.filter((x) => x.startsWith(p)).length),
        ).toEqual([1, 1, 1, 1]);
        await db.query(downOf(ZERO_ROWS));
        const live = must(await catalog());
        expect(live).toEqual(
          full.filter((x) => !zeroRows.some((p) => x.startsWith(p))),
        );
        const ours = live.filter((x) => OURS.test(x));
        expect(ours.filter((x) => x.startsWith("trigger "))).toHaveLength(4);
        expect(ours.filter((x) => x.startsWith("proc "))).toHaveLength(7);
        expect(ours.filter((x) => x.startsWith("type "))).toHaveLength(2);

        await db.query(downOf(BACKFILL));
        const unwound = must(await catalog());
        expect(unwound).toEqual(
          live.filter(
            (x) => !x.startsWith("proc private.check_donor_giving_coverage("),
          ),
        );
        await db.query(downOf(UPKEEP));
        const down = must(await catalog());

        expect(down.filter((x) => !reducer.test(x))).toEqual(
          unwound.filter((x) => !OURS.test(x) && !reducer.test(x)),
        );
        expect(down.filter((x) => reducer.test(x))).toHaveLength(2);
        expect(down.filter((x) => reducer.test(x))).not.toEqual(
          unwound.filter((x) => reducer.test(x)),
        );

        await db.query(downOf(SUMMARY));
        await db.query(upOf(SUMMARY));
        await expect(catalog()).resolves.toEqual(down);

        await db.query(upOf(UPKEEP));
        await expect(catalog()).resolves.toEqual(unwound);
        await db.query(upOf(BACKFILL));
        await expect(catalog()).resolves.toEqual(live);
        await db.query(upOf(ZERO_ROWS));
        await expect(catalog()).resolves.toEqual(full);
        await db.query(upOf(MONTHS));
        await expect(catalog()).resolves.toEqual(withMonths);
        await restoreMonthLayers(db);
        await expect(catalog()).resolves.toEqual(layered);
        await db.query(KEPT_GIVING.up);
        await expect(catalog()).resolves.toEqual(withKept);
      }));

    it("refuses its own Down with 2BP01 while the giving month migration's objects exist and leaves the maintainer and the row type in place, as the giving month migration's header tells the operator: that migration is rolled back first and applied again last", () =>
      inTx(db, async () => {
        await role(db, null);

        const present = async () =>
          (
            await db.query<{
              maintainer: boolean;
              change: boolean;
              months: boolean;
            }>(
              `SELECT to_regprocedure($1) IS NOT NULL AS maintainer,
                      to_regtype('private.donor_giving_change') IS NOT NULL AS change,
                      to_regclass('private.giving_month') IS NOT NULL AS months`,
              [MAINTAIN],
            )
          ).rows[0];

        await expect(present()).resolves.toEqual({
          maintainer: true,
          change: true,
          months: true,
        });

        const refused = await attempt(db, downOf(UPKEEP));
        expect(refused).toMatchObject({ ok: false, code: "2BP01" });
        expect(refused.message).toContain("donor_giving_change");
        await expect(
          present(),
          "the refused Down changed nothing",
        ).resolves.toEqual({
          maintainer: true,
          change: true,
          months: true,
        });

        const months = read(MONTHS);

        const monthHeader = months
          .slice(0, months.indexOf("-- Down begins"))
          .replaceAll(/\n-- ?/g, " ");

        for (const sentence of [
          "Roll this file back before 20270187010000",
          "apply them again in the order 20270187010000, then this file",
          "2BP01",
        ]) {
          expect(monthHeader, "the header names the rollback order").toContain(
            sentence,
          );
        }
      }));

    describe("two clients", () => {
      async function committed<T>(fn: () => Promise<T>) {
        await db.query("BEGIN");

        try {
          const result = await fn();
          await db.query("COMMIT");

          return result;
        } catch (error) {
          await db.query("ROLLBACK");
          throw error;
        }
      }

      async function committedWorld() {
        return await committed(async () => {
          const fx = await seedTwoTenants(db);
          const books = await usd(fx.A);

          return { fx, books };
        });
      }

      async function cleanup(fx: Fixture, clients: Client[]) {
        for (const c of clients) {
          await c.query("ROLLBACK").catch(() => undefined);
          await c.end().catch(() => undefined);
        }

        await role(db, null);
        await db.query(
          "DELETE FROM private.donor_giving WHERE tenant_id = ANY($1::uuid[])",
          [[fx.A.tenant, fx.B.tenant]],
        );
        await removeTwoTenants(db, fx);
      }

      async function open(n: number) {
        const list = Array.from(
          { length: n },
          () => new Client({ connectionString: ADMIN_URL }),
        );

        for (const c of list) {
          await c.connect();
        }

        return await Promise.all(
          list.map(async (c) => ({
            c,
            pid: readInteger(
              readRow((await c.query("SELECT pg_backend_pid() AS pid")).rows[0])
                .pid,
            ),
          })),
        );
      }

      async function waitsOn(watcher: Client, pid: number, on: number) {
        for (let i = 0; i < 400; i += 1) {
          const blockers = readBlockingPids(
            readRow(
              (await watcher.query("SELECT pg_blocking_pids($1) AS b", [pid]))
                .rows[0],
            ).b,
          );

          if (blockers.includes(on)) {
            return true;
          }

          await new Promise((resolve) => {
            setTimeout(resolve, 25);
          });
        }

        return false;
      }

      async function begin(c: Client) {
        await c.query("BEGIN");
        await c.query("SET LOCAL lock_timeout = '10s'");
      }

      async function give(
        c: Client,
        side: Side,
        books: Books,
        donorId: string,
        date: string,
        amount: number,
      ) {
        const id = await header(side, books, donorId, date, amount, {}, c);

        return {
          id,
          lines: () => lines(side, books, id, [{ amount }], c),
        };
      }

      it("makes an Up wait for a rebuild left open across it and fail with 55P03 at its own lock wait, leaving no trigger, so the row that rebuild made ready is marked not ready by the Up that follows and a later full refund of a write made in the break is recorded and filled from the whole ledger (D-18, AL-2681: the giving month migration is unwound before the backfill and its Up is restored in finally after the backfill's, newest outermost, then the month table is rebuilt for every organization with posted gifts and its coverage is complete for the fixture)", async () => {
        const { fx, books } = await committedWorld();
        const [open1] = await open(1);

        if (!open1) {
          throw new Error("Expected 1 open database sessions");
        }

        const a = open1.c;
        const fixture = [fx.A.tenant, fx.B.tenant];
        let monthsDown = false;
        let backfillDown = false;
        let upkeepDown = false;

        let found: { tenant_id: string; donor_id: string; currency: string }[] =
          [];

        let restoreError: unknown;
        let monthCoverage: { tenant: string; complete: boolean }[] = [];

        try {
          const d = await committed(async () => {
            const id = await donor(fx.A);
            await post(fx.A, books, id, "2026-01-01", [{ amount: 1000 }]);
            await db.query(
              "DELETE FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = $2",
              [fx.A.tenant, id],
            );

            return id;
          });

          found = (
            await db.query<(typeof found)[number]>(
              "SELECT tenant_id, donor_id, currency FROM private.donor_giving WHERE ready AND NOT tenant_id = ANY($1::uuid[])",
              [fixture],
            )
          ).rows;

          await committed(async () => {
            await unwindMonthLayers(db);
            await db.query(downOf(MONTHS));
            await db.query(downOf(BACKFILL));
            await db.query(downOf(UPKEEP));
          });
          monthsDown = true;
          backfillDown = true;
          upkeepDown = true;

          await a.query("BEGIN");
          await a.query("SELECT private.rebuild_donor_giving($1, NULL, 200)", [
            fx.A.tenant,
          ]);
          expect(
            (
              await a.query(
                "SELECT designated_cents::text AS cents, ready FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = $2",
                [fx.A.tenant, d],
              )
            ).rows,
          ).toEqual([{ cents: "1000", ready: true }]);

          const missed = await committed(() =>
            post(fx.A, books, d, "2026-02-01", [{ amount: 500 }]),
          );

          await db.query("BEGIN");
          const blocked = await attempt(db, upOf(UPKEEP));
          await db.query("ROLLBACK");

          expect(
            blocked,
            "the Up waits for the open rebuild's writes to the table and stops at its own lock wait",
          ).toMatchObject({ ok: false, code: "55P03" });
          expect(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'posted_gifts_donor_giving'",
              )
            ).rows,
          ).toEqual([{ n: 0 }]);

          await a.query("COMMIT");
          await committed(() => db.query(upOf(UPKEEP)));
          upkeepDown = false;

          await expect(
            rowOf(fx.A.tenant, d),
            "the row the open rebuild made ready before the triggers existed is not trusted",
          ).resolves.toMatchObject({ designated_cents: "1000", ready: false });

          await committed(async () => {
            const refunded = await attempt(
              db,
              `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
                 currency,entry_kind,amount_delta_cents,source_key)
               VALUES($1,$2,$3,$4,'usd','refund_reversal',-500,gen_random_uuid()::text)`,
              [fx.A.tenant, missed.id, missed.lines[0], books.entity],
            );

            expect(
              refunded,
              "a refund of the write made in the break is not refused",
            ).toMatchObject({ ok: true });
          });

          await expect(rowOf(fx.A.tenant, d)).resolves.toMatchObject({
            designated_cents: "1000",
            gift_count: "1",
            ready: true,
          });
          await holds(fixture);
        } finally {
          await a.query("ROLLBACK").catch(() => undefined);
          await a.end().catch(() => undefined);
          await db.query("ROLLBACK").catch(() => undefined);
          await role(db, null);

          if (upkeepDown) {
            await committed(() => db.query(upOf(UPKEEP)));
          }

          if (backfillDown) {
            await committed(() => db.query(upOf(BACKFILL)));
          }

          if (monthsDown) {
            await committed(async () => {
              await db.query(upOf(MONTHS));
              await restoreMonthLayers(db);
            });
          }

          try {
            await committed(async () => {
              const tenants = (
                await db.query<{ id: string }>(
                  "SELECT DISTINCT tenant_id::text AS id FROM public.posted_gifts ORDER BY 1",
                )
              ).rows;

              for (const { id } of tenants) {
                let cursor: [string | null, string | null, number | null] = [
                  null,
                  null,
                  null,
                ];

                let ended = false;

                for (let i = 0; i < 1000 && !ended; i += 1) {
                  const next = (
                    await db.query<{
                      currency: string;
                      month: string;
                      shard: number;
                    }>(
                      "SELECT currency, month_start::text AS month, shard::int AS shard FROM private.rebuild_giving_month($1, $2, $3::date, $4::smallint, 16)",
                      [id, ...cursor],
                    )
                  ).rows[0];

                  if (next) {
                    cursor = [next.currency, next.month, next.shard];
                  } else {
                    ended = true;
                  }
                }

                if (!ended) {
                  throw new Error(`the month rebuild of ${id} did not end`);
                }
              }
            });
            monthCoverage = (
              await db.query<(typeof monthCoverage)[number]>(
                'SELECT t.id::text AS tenant, c.complete FROM unnest($1::uuid[]) AS t(id), private.check_giving_month_coverage(t.id) AS c ORDER BY t.id::text COLLATE "C"',
                [fixture],
              )
            ).rows;
          } catch (error) {
            restoreError = error;
          }

          await db.query(
            `UPDATE private.donor_giving AS g SET ready = true
               FROM jsonb_to_recordset($1::jsonb) AS k(tenant_id uuid, donor_id uuid, currency text)
              WHERE (g.tenant_id, g.donor_id, g.currency) = (k.tenant_id, k.donor_id, k.currency) AND NOT g.ready`,
            [JSON.stringify(found)],
          );
          await cleanup(fx, []);
        }

        expect(
          restoreError,
          "the month rebuild in finally ends without an error",
        ).toBeUndefined();
        expect(
          monthCoverage,
          "the month table is rebuilt and complete for both organizations of the fixture, read before the cleanup",
        ).toEqual(
          [...fixture].sort().map((tenant) => ({ tenant, complete: true })),
        );
      });

      it("serializes two gifts of one donor without a lost update, lets an unrelated donor pass, and survives a failed first transaction (D-18, AL-2681: the unrelated donor is on another month shard than the first, so the same-month month bucket row cannot make it wait)", async () => {
        const { fx, books } = await committedWorld();
        const [one, two, watch] = await open(3);

        if (!one || !two || !watch) {
          throw new Error("Expected 3 open database sessions");
        }

        const [c1, c2, watcher] = [one.c, two.c, watch.c];

        try {
          const d = await donor(fx.A);
          let unrelated = await donor(fx.A);

          for (let i = 0; i < 64 && shardOf(unrelated) === shardOf(d); i += 1) {
            unrelated = await donor(fx.A);
          }

          expect(
            shardOf(unrelated),
            "the unrelated donor's month bucket is another row",
          ).not.toBe(shardOf(d));
          const fresh = await donor(fx.A);

          await begin(c1);
          await (await give(c1, fx.A, books, d, "2026-04-01", 1000)).lines();
          await begin(c2);
          const g2 = await give(c2, fx.A, books, d, "2026-04-02", 2000);
          const second = g2.lines();
          await expect(waitsOn(watcher, two.pid, one.pid)).resolves.toBe(true);
          await c1.query("COMMIT");
          await second;
          await c2.query("COMMIT");
          await holds([fx.A.tenant, fx.B.tenant]);
          await expect(rowOf(fx.A.tenant, d)).resolves.toMatchObject({
            designated_cents: "3000",
            gift_count: "2",
            last_gift_id: g2.id,
          });

          await begin(c1);
          await (await give(c1, fx.A, books, d, "2026-04-03", 300)).lines();
          await begin(c2);
          await c2.query("SET LOCAL lock_timeout = '1s'");
          await (
            await give(c2, fx.A, books, unrelated, "2026-04-03", 400)
          ).lines();
          await c2.query("COMMIT");
          await c1.query("COMMIT");
          await holds([fx.A.tenant, fx.B.tenant]);

          await begin(c1);
          await (await give(c1, fx.A, books, fresh, "2026-04-04", 500)).lines();
          await begin(c2);
          const g6 = await give(c2, fx.A, books, fresh, "2026-04-05", 600);
          const waiting = g6.lines();
          await expect(waitsOn(watcher, two.pid, one.pid)).resolves.toBe(true);
          await c1.query("ROLLBACK");
          await waiting;
          await c2.query("COMMIT");
          await holds([fx.A.tenant, fx.B.tenant]);
          await expect(rowOf(fx.A.tenant, fresh)).resolves.toMatchObject({
            designated_cents: "600",
            gift_count: "1",
            last_gift_id: g6.id,
          });
        } finally {
          await cleanup(fx, [c1, c2, watcher]);
        }
      });

      it("counts one gift once when two clients run the same posting command", async () => {
        const { w, s } = await committed(async () => {
          const fixture = await world();

          return { w: fixture, s: await stage(fixture.A, fixture.admin) };
        });

        const [one, two, watch] = await open(3);

        if (!one || !two || !watch) {
          throw new Error("Expected 3 open database sessions");
        }

        const [c1, c2, watcher] = [one.c, two.c, watch.c];

        try {
          const key = randomUUID();
          await begin(c1);
          const first = await approve(s, key, c1);
          await begin(c2);
          const again = approve(s, key, c2);
          await expect(waitsOn(watcher, two.pid, one.pid)).resolves.toBe(true);
          await c1.query("COMMIT");
          await expect(again).resolves.toMatchObject({
            posted_gift_id: first.posted_gift_id,
            duplicate: true,
          });
          await c2.query("COMMIT");
          await holds([w.A.tenant, w.B.tenant]);
          await expect(rowOf(w.A.tenant, s.giver.id)).resolves.toMatchObject({
            designated_cents: "9900",
            gift_count: "1",
          });
        } finally {
          await cleanup(w, [c1, c2, watcher]);
        }
      });

      async function rebuild(c: Client, tenant: string) {
        let after: string | null = null;
        let last: string | null = null;

        do {
          last = after;
          after = must(
            (
              await c.query<{ last: string | null }>(
                "SELECT private.rebuild_donor_giving($1, $2, 200)::text AS last",
                [tenant, after],
              )
            ).rows[0],
          ).last;
        } while (after !== null);

        return last;
      }

      it("runs a rebuild and a posting in either order without a lost update or a deadlock", async () => {
        const { fx, books } = await committedWorld();
        const [one, two, watch] = await open(3);

        if (!one || !two || !watch) {
          throw new Error("Expected 3 open database sessions");
        }

        const [c1, c2, watcher] = [one.c, two.c, watch.c];

        try {
          const d = await donor(fx.A);
          await committed(() =>
            post(fx.A, books, d, "2026-04-01", [{ amount: 1000 }]),
          );

          await begin(c1);
          await rebuild(c1, fx.A.tenant);
          await begin(c2);

          const posting = (
            await give(c2, fx.A, books, d, "2026-04-02", 700)
          ).lines();

          await expect(waitsOn(watcher, two.pid, one.pid)).resolves.toBe(true);
          await c1.query("COMMIT");
          await posting;
          await c2.query("COMMIT");
          await holds([fx.A.tenant, fx.B.tenant], true);

          await begin(c1);
          await (await give(c1, fx.A, books, d, "2026-04-03", 800)).lines();
          await begin(c2);
          const rebuilding = rebuild(c2, fx.A.tenant);
          await expect(waitsOn(watcher, two.pid, one.pid)).resolves.toBe(true);
          await c1.query("COMMIT");
          await rebuilding;
          await c2.query("COMMIT");
          await holds([fx.A.tenant, fx.B.tenant], true);
          await expect(rowOf(fx.A.tenant, d)).resolves.toMatchObject({
            designated_cents: "2500",
            gift_count: "3",
          });
        } finally {
          await cleanup(fx, [c1, c2, watcher]);
        }
      });

      it("restarts a waiting rebuild that meets a currency created after it locked, and keeps what a later writer of that key commits", async () => {
        const { fx, books } = await committedWorld();
        const [hold, build, write, watch] = await open(4);

        if (!hold || !build || !write || !watch) {
          throw new Error("Expected 4 open database sessions");
        }

        const [holder, rebuilder, writer, watcher] = [
          hold.c,
          build.c,
          write.c,
          watch.c,
        ];

        await role(db, null);

        const check = (
          await db.query<{ def: string }>(
            `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
              WHERE conrelid = 'public.legal_entities'::regclass AND conname = 'legal_entities_currency_check'`,
          )
        ).rows[0]?.def;

        expect(check).toBeTruthy();
        let entity: string | undefined;

        try {
          const sortedDonors: [string, string] = [
            await donor(fx.A),
            await donor(fx.A),
          ];

          sortedDonors.sort();
          const [d, d2] = sortedDonors;
          await committed(() =>
            post(fx.A, books, d, "2026-04-01", [{ amount: 1000 }]),
          );
          await committed(() =>
            post(fx.A, books, d2, "2026-04-01", [{ amount: 2000 }]),
          );
          await holds([fx.A.tenant, fx.B.tenant]);

          await db.query(
            "ALTER TABLE public.legal_entities DROP CONSTRAINT legal_entities_currency_check",
          );

          await begin(holder);
          await holder.query(
            "SELECT 1 FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = $2 AND currency = 'usd' FOR UPDATE",
            [fx.A.tenant, d2],
          );

          await begin(rebuilder);

          const rebuilding = rebuilder.query(
            "SELECT private.rebuild_donor_giving($1, NULL, 200)::text AS last",
            [fx.A.tenant],
          );

          await expect(waitsOn(watcher, build.pid, hold.pid)).resolves.toBe(
            true,
          );

          const loonies = await committed(() => cad(fx.A, db, false));
          entity = loonies.entity;
          await committed(() =>
            post(fx.A, loonies, d, "2026-04-02", [
              { amount: 3000 },
              { amount: 30, fee: true },
            ]),
          );

          await begin(writer);

          const later = await give(
            writer,
            fx.A,
            loonies,
            d,
            "2026-04-03",
            4000,
          );

          await later.lines();

          await holder.query("COMMIT");
          await expect(waitsOn(watcher, build.pid, write.pid)).resolves.toBe(
            true,
          );
          await writer.query("COMMIT");
          expect(readRow((await rebuilding).rows[0]).last).toBe(d2);
          await rebuilder.query("COMMIT");

          await holds([fx.A.tenant, fx.B.tenant], true);
          await expect(rowOf(fx.A.tenant, d, "cad")).resolves.toMatchObject({
            designated_cents: "7000",
            fee_cover_cents: "30",
            gift_count: "2",
            last_gift_id: later.id,
          });
        } finally {
          for (const c of [holder, rebuilder, writer, watcher]) {
            await c.query("ROLLBACK").catch(() => undefined);
          }

          await role(db, null);
          await db.query(
            "DELETE FROM private.donor_giving WHERE tenant_id = ANY($1::uuid[])",
            [[fx.A.tenant, fx.B.tenant]],
          );

          const restoreCheck = async (valid: boolean) => {
            const present = readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'public.legal_entities'::regclass AND conname = 'legal_entities_currency_check'",
                  )
                ).rows[0],
              ).n,
            );

            if (present === 0 && check) {
              await db.query(
                `ALTER TABLE public.legal_entities ADD CONSTRAINT legal_entities_currency_check ${check}${valid ? "" : " NOT VALID"}`,
              );
            }
          };

          try {
            await committed(async () => {
              for (const table of [
                "public.posted_gift_entries",
                "public.posted_gift_lines",
                "public.posted_gifts",
              ]) {
                const guard = `${table.split(".")[1]}_no_mutate`;

                const mode = must(
                  (
                    await db.query<{ mode: string }>(
                      "SELECT tgenabled::text AS mode FROM pg_trigger WHERE tgrelid = $1::regclass AND tgname = $2",
                      [table, guard],
                    )
                  ).rows[0],
                ).mode;

                expect(mode).toBe("A");
                await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ${guard}`);
                await db.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [
                  fx.A.tenant,
                ]);
                await db.query(
                  `ALTER TABLE ${table} ENABLE ALWAYS TRIGGER ${guard}`,
                );
              }

              if (entity) {
                await db.query(
                  "DELETE FROM public.funds WHERE legal_entity_id = $1",
                  [entity],
                );
                await db.query(
                  "DELETE FROM public.legal_entities WHERE id = $1",
                  [entity],
                );
              }

              await restoreCheck(true);
            });
          } finally {
            await restoreCheck(false);
          }

          await cleanup(fx, [holder, rebuilder, writer, watcher]);
        }
      });
    });

    it("books the same receipt facts, ledger entries and successors with the triggers on and off across posting, refund and correction (AL-695: without the entry numbers, because a refund books its lines in the order of their random ids)", () =>
      inTx(db, async () => {
        const w = await world();
        const s = await stage(w.A, w.admin);
        const approveKey = randomUUID();
        const refundId = `re_${randomUUID().replaceAll("-", "")}`;
        const amountKey = randomUUID();
        const anonymityKey = randomUUID();

        await directCorrections(w.admin);

        const books = async () => {
          await role(db, null);

          const text = (
            await db.query<{ x: string | null }>(
              `SELECT 'fact ' || (to_jsonb(f) - ARRAY['id','created_at','issued_at','dating_fact_source_digest'])::text AS x
                 FROM public.gift_receipt_facts f WHERE f.tenant_id = ANY($1::uuid[])
               UNION ALL
               SELECT 'entry ' || l.line_number::text || ' ' || (to_jsonb(e) - ARRAY['id','created_at','entry_number'])::text
                 FROM public.posted_gift_entries e
                 LEFT JOIN public.posted_gift_lines l ON l.id = e.posted_gift_line_id
                WHERE e.tenant_id = ANY($1::uuid[])
               UNION ALL
               SELECT 'successor ' || s.revision::text || ' ' || (to_jsonb(s) - 'created_at')::text
                 FROM public.posted_gift_successors s WHERE s.tenant_id = ANY($1::uuid[])
               ORDER BY 1`,
              [[w.A.tenant, w.B.tenant]],
            )
          ).rows.map((r) => r.x);

          const names = new Map<string, string>();
          const supplied = new Set<string>([amountKey, anonymityKey]);

          return text.map((x) =>
            must(x).replaceAll(
              /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
              (id) => {
                if (supplied.has(id)) {
                  return id;
                }

                const known = names.get(id);

                if (known !== undefined) {
                  return known;
                }

                const name = `id${names.size}`;
                names.set(id, name);

                return name;
              },
            ),
          );
        };

        const found: Record<string, string[]> = {};

        for (const enabled of [true, false]) {
          await db.query("SAVEPOINT parity");

          if (!enabled) {
            await triggers(false);
          }

          const gift = (await approve(s, approveKey)).posted_gift_id;
          await event(s, "refund", "succeeded", 1000, refundId);
          await correct(
            w.admin,
            gift,
            "amount_correction",
            { amountCents: 5000 },
            amountKey,
          );
          await correct(
            w.admin,
            gift,
            "anonymity_correction",
            { anonymous: true },
            anonymityKey,
          );

          if (enabled) {
            await holds([w.A.tenant, w.B.tenant]);
          }

          found[enabled ? "on" : "off"] = await books();
          await db.query("ROLLBACK TO SAVEPOINT parity");
        }

        expect(
          must(found.on).filter((x) => x.startsWith("fact ")).length,
        ).toBeGreaterThan(0);
        expect(
          must(found.on).filter((x) => x.startsWith("entry ")).length,
        ).toBeGreaterThan(0);
        const booked = found.on;

        if (booked === undefined) {
          throw new Error(
            "the books with the upkeep on were not read, so their successors cannot be compared",
          );
        }

        const successors = booked.filter((x) => x.startsWith("successor "));

        expect(successors).toHaveLength(2);
        expect(
          successors.map((x) => /"command_id": "([^"]+)"/.exec(x)?.[1]),
          "the command ids the test supplies stay literal, so a successor booked under another command id fails",
        ).toEqual([amountKey, anonymityKey]);

        const ownName = (x: string | undefined) =>
          x?.match(/"id": "(id\d+)"/)?.[1];

        const previousName = (x: string | undefined) =>
          x?.match(/"previous_id": (null|"id\d+")/)?.[1];

        expect(
          previousName(successors[1]),
          "the second successor's predecessor link is compared, normalized as the id of the first successor it points to",
        ).toBe(`"${ownName(successors[0])}"`);
        expect(found.on).toEqual(found.off);
      }));

    it("fills a key again from the whole ledger when a new line lands on a gift whose history is replayed, and the law fails without that path", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const d = await donor(w.A);

        const gift = await header(w.A, books, d, "2026-02-01", 10_300, {
          imported: true,
          fee: 300,
        });

        await lines(w.A, books, gift, [
          { amount: 8000 },
          { amount: 300, fee: true },
        ]);
        await entry(w.A, books, gift, null, -1500);
        expect((await rowOf(w.A.tenant, d))?.ready).toBe(true);

        const late = async () => {
          await lines(w.A, books, gift, [{ amount: 2000, n: 3 }]);
          await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
          await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);
        };

        await role(db, null);

        const shipped = readText(
          readRow(
            (
              await db.query(
                "SELECT pg_get_functiondef($1::regprocedure) AS def",
                [MAINTAIN],
              )
            ).rows[0],
          ).def,
        );

        const exact = shipped.replace(
          "pg_catalog.cardinality(p_new_lines) > 0 AND COALESCE(b.replayed, false) AS inexact",
          "false AS inexact",
        );

        expect(exact).not.toBe(shipped);

        await db.query("SAVEPOINT replayed_line");
        await db.query(exact);
        await late();
        expect(
          (await law([w.A.tenant, w.B.tenant])).map((r) => [
            r.side,
            r.donor_id,
          ]),
        ).toEqual([
          ["extra", d],
          ["missing", d],
        ]);
        await db.query("ROLLBACK TO SAVEPOINT replayed_line");

        await late();
        await holds([w.A.tenant, w.B.tenant]);
        await expect(rowOf(w.A.tenant, d)).resolves.toMatchObject({
          gift_count: "1",
          fee_cover_cents: "300",
          ready: true,
        });
      }));

    it("gives up a rebuild batch with 40001 on the fifth attempt when a new currency appears after every lock, and writes nothing", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const d = await donor(w.A);
        await post(w.A, books, d, "2026-03-01", [{ amount: 900 }]);
        await holds([w.A.tenant, w.B.tenant]);
        const before = await rowsOf(w.A.tenant);

        await role(db, null);
        await db.query("SAVEPOINT appearing");
        await db.query("CREATE SEQUENCE private.donor_giving_test_attempts");
        await db.query(`CREATE OR REPLACE FUNCTION private.compute_donor_giving_snapshot(p_tenant_id uuid, p_donor_ids uuid[])
          RETURNS TABLE(donor_id uuid, currency text, designated_cents bigint, fee_cover_cents bigint, gift_count bigint,
            named_designated_cents bigint, named_fee_cover_cents bigint, named_gift_count bigint,
            last_gift_date date, last_gift_id uuid, last_designated_cents bigint, last_fee_cover_cents bigint,
            named_last_gift_date date, named_last_gift_id uuid, named_last_designated_cents bigint,
            named_last_fee_cover_cents bigint)
          LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
            SELECT u.d, 'q' || pg_catalog.chr(97 + (c.n / 26) % 26) || pg_catalog.chr(97 + c.n % 26),
                   0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint, 0::bigint,
                   NULL::date, NULL::uuid, NULL::bigint, NULL::bigint, NULL::date, NULL::uuid, NULL::bigint, NULL::bigint
              FROM pg_catalog.unnest(p_donor_ids) AS u(d)
             CROSS JOIN (SELECT pg_catalog.nextval('private.donor_giving_test_attempts')::int AS n) AS c
          $$`);

        const gaveUp = await attempt(
          db,
          "SELECT private.rebuild_donor_giving($1, NULL, 200)",
          [w.A.tenant],
        );

        expect(gaveUp).toMatchObject({ ok: false, code: "40001" });
        expect(
          (
            await db.query(
              "SELECT last_value::int AS n FROM private.donor_giving_test_attempts",
            )
          ).rows,
        ).toEqual([{ n: 5 }]);
        await expect(rowsOf(w.A.tenant)).resolves.toEqual(before);
        await db.query("ROLLBACK TO SAVEPOINT appearing");

        await holds([w.A.tenant, w.B.tenant]);
      }));

    it("reports the added statements and buffers of one posting and one refund with the triggers on and off", () =>
      inTx(db, async () => {
        const w = await world();
        const posting = await stage(w.A, w.admin);
        const refunded = await stage(w.A, w.admin);
        await approve(refunded);

        type Logged = {
          "Query Text": string;
          Plan: ReturnType<typeof readRow>;
        };

        const COMMANDS = new Set([
          "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
          "select public.reduce_deferred_refund($1,$2) r",
        ]);

        async function measure(
          run: () => ReturnType<typeof approve> | ReturnType<typeof event>,
        ) {
          const logged: Logged[] = [];

          const collect = ({ message }: { message?: string }) => {
            if (message?.includes('"Query Text"')) {
              const notice = readRow(
                JSON.parse(message.slice(message.indexOf("{"))),
              );

              logged.push({
                "Query Text": readText(notice["Query Text"]),
                Plan: readRow(notice.Plan),
              });
            }
          };

          await role(db, null);
          await db.query(`LOAD 'auto_explain';
            SET LOCAL auto_explain.log_analyze=on; SET LOCAL auto_explain.log_timing=off;
            SET LOCAL auto_explain.log_buffers=on; SET LOCAL auto_explain.log_nested_statements=on;
            SET LOCAL auto_explain.log_format='json'; SET LOCAL client_min_messages='log';
            SET LOCAL auto_explain.log_min_duration=0`);
          db.on("notice", collect);

          try {
            await run();
          } finally {
            db.off("notice", collect);
            await db.query(
              "SET LOCAL auto_explain.log_min_duration=-1; SET LOCAL client_min_messages='notice'",
            );
          }

          const command = logged.findIndex((l) =>
            COMMANDS.has(l["Query Text"].trim()),
          );

          expect(command).toBeGreaterThanOrEqual(0);

          const nested = logged.slice(0, command);
          const plan = must(logged[command]).Plan;

          return {
            statements: nested.length + 1,
            ledgerTriggerStatements: nested.filter((l) =>
              l["Query Text"].includes("donor_giving"),
            ).length,
            sharedHit: Number(plan["Shared Hit Blocks"] ?? 0),
            sharedRead: Number(plan["Shared Read Blocks"] ?? 0),
            sharedDirtied: Number(plan["Shared Dirtied Blocks"] ?? 0),
          };
        }

        const results: Record<string, Awaited<ReturnType<typeof measure>>> = {};

        for (const [label, run] of [
          ["posting", () => approve(posting)],
          ["refund", () => event(refunded, "refund", "succeeded", 1000)],
        ] as const) {
          for (const enabled of [true, false]) {
            for (const pass of ["warm", "measured"]) {
              await db.query("SAVEPOINT cost");

              if (!enabled) {
                await triggers(false);
              }

              if (pass === "warm") {
                await run();
              } else {
                results[`${label} ${enabled ? "on" : "off"}`] =
                  await measure(run);
              }

              await db.query("ROLLBACK TO SAVEPOINT cost");
            }
          }
        }

        console.info(`donor giving upkeep cost ${JSON.stringify(results)}`);

        for (const label of ["posting", "refund"]) {
          const on = must(results[`${label} on`]);
          const off = must(results[`${label} off`]);
          expect(on.statements, label).toBeGreaterThan(off.statements);
          expect(on.ledgerTriggerStatements, label).toBeGreaterThan(0);
          expect(off.ledgerTriggerStatements, label).toBe(0);
        }
      }));
  },
);
