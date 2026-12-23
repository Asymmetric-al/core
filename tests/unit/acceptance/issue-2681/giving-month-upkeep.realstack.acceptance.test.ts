import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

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
  staff,
  unwindGiftDateAtPayment,
} from "./wp8a-rest2a-harness";
import type { Fixture, Line, Side } from "./wp8a-rest2a-harness";

import { postingKit } from "./donor-giving-posting-harness";
import { restoreMonthLayers, unwindMonthLayers } from "./giving-month-layers";
import {
  readBoolean,
  readBlockingPids,
  readInteger,
  readPostedLines,
  readRow,
  readRowId,
  readText,
} from "./postgres-result";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

const MONTHS =
  "supabase/migrations/20270211010000_al2681_giving_month_upkeep.sql";

const UPKEEP =
  "supabase/migrations/20270187010000_al2681_donor_giving_upkeep.sql";

const NET_POSTING =
  "supabase/migrations/20270181010000_al2681_net_initial_receipt_posting.sql";

const RETURNED_GIFT_ROLLBACK =
  "supabase/migrations/rollback_20270202010000_al2681_returned_gift_closing_state.sql";

const RETURNED_GIFT_ROLLBACKS = readdirSync("supabase/migrations")
  .filter((name) =>
    /^rollback_\d{14}_al2681_returned_gift_closing_[a-z_]+\.sql$/.test(name),
  )
  .sort()
  .reverse()
  .map((name) => `supabase/migrations/${name}`);

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const MAINTAIN =
  "private.maintain_donor_giving(uuid,uuid[],uuid[],uuid[],uuid[],uuid[])";

const MONTH_MAINTAIN =
  "private.maintain_giving_month(uuid,private.donor_giving_change[])";

const FUNCTIONS = [
  ["private.giving_month_shard(uuid)", "i", ['search_path=""']],
  [
    "private.compute_giving_month_bucket(uuid,text,date,smallint)",
    "s",
    ['search_path=""', "plan_cache_mode=force_custom_plan"],
  ],
  [MONTH_MAINTAIN, "v", ['search_path=""']],
  [
    "private.rebuild_giving_month_bucket(uuid,text,date,smallint)",
    "v",
    ['search_path=""', "plan_cache_mode=force_custom_plan"],
  ],
  [
    "private.rebuild_giving_month(uuid,text,date,smallint,integer)",
    "v",
    ['search_path=""'],
  ],
  ["private.check_giving_month_coverage(uuid)", "s", ['search_path=""']],
] as const;

const REQUEST_ROLES = [
  "anon",
  "authenticated",
  "service_role",
  "tenant_guard",
] as const;

const read = (file: string) => readFileSync(file, "utf-8");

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

const shardOf = (id: string) => Number.parseInt(id.slice(0, 2), 16) % 16;

const idOn = (shard: number) =>
  (Math.floor(Math.random() * 16) * 16 + shard).toString(16).padStart(2, "0") +
  randomUUID().slice(2);

type Books = { entity: string; currency: string; fund: string; fee: string };

type Gift = { id: string; lines: string[] };

type Bucket = {
  currency: string;
  month: string;
  shard: number;
  d: string;
  f: string;
  n: string;
  nd: string | null;
  ready: boolean;
  at: string;
};

const LAW = `
  WITH gifts AS MATERIALIZED (
    SELECT g.tenant_id, g.donor_id, g.currency, g.id, g.gift_date, st.is_void
      FROM public.posted_gifts g
      JOIN private.posted_gift_revision_state st ON st.tenant_id = g.tenant_id AND st.posted_gift_id = g.id
     WHERE g.tenant_id = ANY($1::uuid[])
  ), parts AS MATERIALIZED (
    SELECT g.tenant_id, g.currency,
           to_char(g.gift_date, 'YYYY-MM') || '-01' AS month,
           get_byte(uuid_send(g.donor_id), 0) % 16 AS shard,
           COALESCE((SELECT sum(c.effective_amount_cents) FROM private.posted_gift_current_lines c
                      WHERE c.tenant_id = g.tenant_id AND c.posted_gift_id = g.id), 0)::bigint AS d,
           CASE WHEN g.is_void THEN 0 ELSE COALESCE((
             SELECT sum(GREATEST(0, l.amount + COALESCE((SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e
                      WHERE e.tenant_id = l.tenant_id AND e.posted_gift_line_id = l.id), 0)))
               FROM public.posted_gift_lines l
              WHERE l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id AND l.is_fee_cover), 0) END::bigint AS f
      FROM gifts g
  ), expected AS (
    SELECT tenant_id, currency, month, shard,
           COALESCE(sum(d) FILTER (WHERE d + f > 0), 0)::bigint AS d,
           COALESCE(sum(f) FILTER (WHERE d + f > 0), 0)::bigint AS f,
           count(*) FILTER (WHERE d + f > 0)::bigint AS n,
           count(*) FILTER (WHERE d > 0 AND d + f > 0)::bigint AS nd,
           true AS ready
      FROM parts GROUP BY 1, 2, 3, 4
  ), stored AS (
    SELECT tenant_id, currency, month_start::text, shard::int, designated_cents, fee_cover_cents, gift_count,
           designated_gift_count, ready
      FROM private.giving_month WHERE tenant_id = ANY($1::uuid[])
  )
  SELECT 'missing' AS side, x.* FROM (TABLE expected EXCEPT ALL TABLE stored) x
  UNION ALL
  SELECT 'extra', y.* FROM (TABLE stored EXCEPT ALL TABLE expected) y
  ORDER BY 2, 3, 4, 5, 1`;

const BUCKETS = `SELECT currency, month_start::text AS month, shard::int AS shard, designated_cents::text AS d,
    fee_cover_cents::text AS f, gift_count::text AS n, designated_gift_count::text AS nd, ready, updated_at::text AS at
  FROM private.giving_month WHERE tenant_id = $1 ORDER BY currency, month_start, shard`;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 giving month upkeep: every month bucket equals the posted ledger after every write, and the owner can rebuild and check it",
  { timeout: 300_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const {
      world,
      giver,
      stage,
      revisionOfStage,
      approve,
      autoPost,
      event,
      directCorrections,
      correct,
    } = postingKit(db);

    async function coverage(tenant: string, q = db) {
      await role(q, null);

      const row = readRow(
        (
          await q.query(
            "SELECT * FROM private.check_giving_month_coverage($1)",
            [tenant],
          )
        ).rows[0],
      );

      return {
        complete: readBoolean(row.complete),
        expected: Number(row.expected_buckets),
        stored: Number(row.stored_buckets),
        missing: Number(row.missing_buckets),
        extra: Number(row.extra_buckets),
        unready: Number(row.unready_buckets),
        mismatched: Number(row.mismatched_buckets),
      };
    }

    async function law(tenants: string[], q = db) {
      await role(q, null);

      return (
        await q.query<{ side: "missing" | "extra"; month: string }>(LAW, [
          tenants,
        ])
      ).rows;
    }

    async function holds(tenants: string[], q = db) {
      await expect(
        law(tenants, q),
        "every month bucket equals an independent recompute of the posted ledger",
      ).resolves.toEqual([]);

      for (const tenant of tenants) {
        await expect(
          coverage(tenant, q),
          `the bucket law is complete for organization ${tenant}`,
        ).resolves.toMatchObject({
          complete: true,
          missing: 0,
          extra: 0,
          unready: 0,
        });
      }
    }

    async function bucketsOf(tenant: string, q = db) {
      await role(q, null);

      return (await q.query<Bucket>(BUCKETS, [tenant])).rows;
    }

    async function bucket(
      tenant: string,
      month: string,
      shard: number,
      currency = "usd",
    ) {
      return (await bucketsOf(tenant)).find(
        (b) =>
          b.month === month && b.shard === shard && b.currency === currency,
      );
    }

    async function rebuild(tenant: string, q = db) {
      await role(q, null);

      let cursor: [string | null, string | null, number | null] = [
        null,
        null,
        null,
      ];

      for (let i = 0; i < 200; i += 1) {
        const next = (
          await q.query<{ currency: string; month: string; shard: number }>(
            "SELECT currency, month_start::text AS month, shard::int AS shard FROM private.rebuild_giving_month($1, $2, $3::date, $4::smallint, 16)",
            [tenant, ...cursor],
          )
        ).rows[0];

        if (!next) {
          return;
        }

        cursor = [next.currency, next.month, next.shard];
      }

      throw new Error("the rebuild did not end");
    }

    async function giftMonth(gift: string) {
      return must(
        (
          await db.query<{ month: string; donor: string }>(
            "SELECT to_char(gift_date, 'YYYY-MM') || '-01' AS month, donor_id::text AS donor FROM public.posted_gifts WHERE id = $1",
            [gift],
          )
        ).rows[0],
      );
    }

    async function usd(side: Side, q = db): Promise<Books> {
      return {
        entity: side.entity,
        currency: "usd",
        fund: side.fund,
        fee: await feeFund(q, side),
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

    async function donor(side: Side, shard?: number, q = db) {
      await role(q, null);
      const id = shard === undefined ? randomUUID() : idOn(shard);
      const party = randomUUID();
      await q.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Month fixture')",
        [party, side.tenant],
      );
      await q.query(
        "INSERT INTO public.donors (id, tenant_id, party_id, name) VALUES ($1, $2, $3, 'Month fixture')",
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
      options: { imported?: boolean; fee?: number } = {},
      q = db,
    ) {
      await role(q, null);
      const id = randomUUID();
      await q.query(
        `INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
           amount,fee_cover_amount_cents,currency,gift_date,is_anonymous,recorded_outside_asym,import_batch_id,
           receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
         VALUES($1,$2,$1::uuid::text,$3,$4,$5,$6,$7,$8,$9::date,false,$10,$11,$12,$12,$13)`,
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
      options: { imported?: boolean } = {},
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

    async function entries(
      side: Side,
      books: Books,
      list: {
        gift: string;
        line: string | null | undefined;
        cents: number;
        kind?: string;
        at?: string;
      }[],
    ) {
      await role(db, null);

      if (list.some((item) => item.line === null)) {
        await allowOlderEntriesWithoutLine(db);
      }

      await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
           currency,entry_kind,amount_delta_cents,source_key,created_at,effective_at)
         SELECT $1,a.gift,a.line,$2,$3,a.kind,a.cents,gen_random_uuid()::text,
                COALESCE(a.at, clock_timestamp()),COALESCE(a.at, clock_timestamp())
           FROM jsonb_to_recordset($4::jsonb) AS a(gift uuid,line uuid,cents bigint,kind text,at timestamptz)`,
        [
          side.tenant,
          books.entity,
          books.currency,
          JSON.stringify(
            list.map((e) => ({
              ...e,
              kind:
                e.kind ??
                (e.cents < 0 ? "refund_reversal" : "refund_reinstatement"),
              at: e.at ?? null,
            })),
          ),
        ],
      );
    }

    it("creates private.giving_month owned by postgres, under forced row security with no policy and no request-role privilege, keyed by organization, currency, month and shard with a restricting key to its organization", () =>
      inTx(db, async () => {
        await role(db, null);

        const table = await db.query(
          `SELECT pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
                  c.relacl::text AS acl, (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
                  (SELECT count(*)::int FROM pg_index i WHERE i.indrelid = c.oid) AS indexes,
                  (SELECT pg_get_constraintdef(k.oid) FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'p') AS pkey,
                  (SELECT k.confdeltype::text FROM pg_constraint k
                    WHERE k.conrelid = c.oid AND k.contype = 'f' AND k.confrelid = 'public.tenants'::regclass) AS on_delete
             FROM pg_class c WHERE c.oid = 'private.giving_month'::regclass`,
        );

        expect(table.rows).toEqual([
          {
            owner: "postgres",
            rls: true,
            force: true,
            acl: "{postgres=arwdDxtm/postgres}",
            policies: 0,
            indexes: 1,
            pkey: "PRIMARY KEY (tenant_id, currency, month_start, shard)",
            on_delete: "r",
          },
        ]);

        for (const name of REQUEST_ROLES) {
          expect(
            readRow(
              (
                await db.query(
                  "SELECT has_table_privilege($1, 'private.giving_month', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS t",
                  [name],
                )
              ).rows[0],
            ).t,
            `${name} holds no privilege on the month table`,
          ).toBe(false);

          await role(db, name);
          await expect(
            attempt(db, "SELECT count(*) FROM private.giving_month"),
            `${name} cannot read the month table`,
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await role(db, null);
        }
      }));

    it("adds six owner-only invoker functions with the marks they were written with, keeps private.maintain_donor_giving owned by postgres with its marks and grant, and refuses every request role with 42501", () =>
      inTx(db, async () => {
        await role(db, null);

        for (const [signature, volatility, config] of FUNCTIONS) {
          const marks = await db.query(
            `SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer, p.provolatile::text AS volatility,
                    p.proparallel::text AS parallel, p.proconfig AS config, p.proacl::text AS acl
               FROM pg_proc p WHERE p.oid = $1::regprocedure`,
            [signature],
          );

          expect(marks.rows, signature).toEqual([
            {
              owner: "postgres",
              definer: false,
              volatility,
              parallel: "u",
              config: [...config],
              acl: "{postgres=X/postgres}",
            },
          ]);

          for (const name of REQUEST_ROLES) {
            expect(
              readRow(
                (
                  await db.query(
                    "SELECT has_function_privilege($1, $2::regprocedure, 'EXECUTE') AS x",
                    [name, signature],
                  )
                ).rows[0],
              ).x,
              `${name} cannot execute ${signature}`,
            ).toBe(false);
          }
        }

        const tenant = randomUUID();

        for (const name of REQUEST_ROLES) {
          for (const call of [
            `SELECT * FROM private.check_giving_month_coverage('${tenant}')`,
            `SELECT * FROM private.rebuild_giving_month('${tenant}')`,
            `SELECT private.rebuild_giving_month_bucket('${tenant}', 'usd', '2026-01-01', 0::smallint)`,
          ]) {
            await role(db, name);
            await expect(
              attempt(db, call),
              `${name}: ${call}`,
            ).resolves.toMatchObject({
              ok: false,
              code: "42501",
            });
            await role(db, null);
          }
        }

        const replaced = await db.query(
          `SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer, p.provolatile::text AS volatility,
                  p.proparallel::text AS parallel, p.proconfig AS config, p.proacl::text AS acl,
                  strpos(pg_get_functiondef(p.oid), 'PERFORM private.maintain_giving_month(p_tenant_id, v_changes);') > 0 AS calls
             FROM pg_proc p WHERE p.oid = $1::regprocedure`,
          [MAINTAIN],
        );

        expect(
          replaced.rows,
          "the replaced maintainer keeps its owner, marks and grant, and hands its changes to the month upkeep",
        ).toEqual([
          {
            owner: "postgres",
            definer: false,
            volatility: "v",
            parallel: "u",
            config: ['search_path=""'],
            acl: "{postgres=X/postgres}",
            calls: true,
          },
        ]);
      }));

    it("refuses an unknown organization, a bad currency, a month that is not a first day, a shard outside 0 to 15, a batch outside 1 to 16 and a partial cursor with 22023, and null inputs to the upkeep and the bucket reducer with 22004", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const t = fx.A.tenant;
        await role(db, null);

        for (const call of [
          `SELECT private.rebuild_giving_month_bucket('${randomUUID()}', 'usd', '2026-01-01', 0::smallint)`,
          `SELECT private.rebuild_giving_month_bucket('${t}', 'USD', '2026-01-01', 0::smallint)`,
          `SELECT private.rebuild_giving_month_bucket('${t}', NULL, '2026-01-01', 0::smallint)`,
          `SELECT private.rebuild_giving_month_bucket('${t}', 'usd', '2026-01-02', 0::smallint)`,
          `SELECT private.rebuild_giving_month_bucket('${t}', 'usd', 'infinity', 0::smallint)`,
          `SELECT private.rebuild_giving_month_bucket('${t}', 'usd', '2026-01-01', 16::smallint)`,
          `SELECT private.rebuild_giving_month_bucket('${t}', 'usd', '2026-01-01', (-1)::smallint)`,
          `SELECT * FROM private.rebuild_giving_month('${randomUUID()}')`,
          `SELECT * FROM private.rebuild_giving_month('${t}', NULL, NULL, NULL, 0)`,
          `SELECT * FROM private.rebuild_giving_month('${t}', NULL, NULL, NULL, 17)`,
          `SELECT * FROM private.rebuild_giving_month('${t}', 'usd', NULL, NULL, 1)`,
          `SELECT * FROM private.rebuild_giving_month('${t}', NULL, '2026-01-01', 3::smallint, 1)`,
          `SELECT * FROM private.check_giving_month_coverage('${randomUUID()}')`,
          `SELECT * FROM private.check_giving_month_coverage(NULL)`,
        ]) {
          await expect(attempt(db, call), call).resolves.toMatchObject({
            ok: false,
            code: "22023",
          });
        }

        for (const call of [
          `SELECT private.maintain_giving_month(NULL, '{}')`,
          `SELECT private.maintain_giving_month('${t}', NULL)`,
          `SELECT * FROM private.compute_giving_month_bucket('${t}', 'usd', NULL, 0::smallint)`,
        ]) {
          await expect(attempt(db, call), call).resolves.toMatchObject({
            ok: false,
            code: "22004",
          });
        }

        await expect(
          attempt(
            db,
            "INSERT INTO private.giving_month (tenant_id, currency, month_start, shard) VALUES ($1, 'usd', '2026-01-15', 0)",
            [t],
          ),
          "the table refuses a month that is not a first day",
        ).resolves.toMatchObject({ ok: false, code: "23514" });
        await expect(bucketsOf(t)).resolves.toEqual([]);
      }));

    it.each([
      [
        "a cursor month that is not the first day of a month",
        "2026-03-15",
        0,
        "The cursor month must be the first day of a month.",
      ],
      [
        "a cursor shard outside 0 to 15",
        "2026-03-01",
        16,
        "The cursor shard must be between 0 and 15.",
      ],
    ] as const)(
      "refuses %s with 22023 and rebuilds nothing",
      (_label, month, shard, message) =>
        inTx(db, async () => {
          const w = await world();
          const books = await usd(w.A);
          await post(w.A, books, await donor(w.A, 3), "2026-03-05", [
            { amount: 700 },
          ]);
          await post(w.A, books, await donor(w.A, 9), "2026-04-06", [
            { amount: 800 },
          ]);
          await holds([w.A.tenant]);
          await db.query(
            "DELETE FROM private.giving_month WHERE tenant_id = $1 AND month_start = '2026-04-01'",
            [w.A.tenant],
          );

          const before = await bucketsOf(w.A.tenant);
          expect(before).toHaveLength(1);
          await role(db, null);

          await expect(
            attempt(
              db,
              "SELECT * FROM private.rebuild_giving_month($1, 'usd', $2::date, $3::smallint, 16)",
              [w.A.tenant, month, shard],
            ),
          ).resolves.toMatchObject({ ok: false, code: "22023", message });
          await expect(
            bucketsOf(w.A.tenant),
            "the April bucket after the cursor is not rebuilt",
          ).resolves.toEqual(before);
          await expect(coverage(w.A.tenant)).resolves.toMatchObject({
            complete: false,
            missing: 1,
          });
        }),
    );

    it.each(["auto_post", "approve_and_post"] as const)(
      "counts a split gift with fee cover once in the gift's month and the donor's shard from a %s posting, first touch and ready bucket alike, and leaves the other organization alone",
      (lane) =>
        inTx(db, async () => {
          const w = await world();
          const control = await stage(w.B, w.adminB);
          await approve(control);
          await holds([w.A.tenant, w.B.tenant]);
          const other = await bucketsOf(w.B.tenant);
          expect(other).toHaveLength(1);

          const first = await stage(w.A, w.admin);

          const gift =
            lane === "auto_post"
              ? await autoPost(first)
              : (await approve(first)).posted_gift_id;

          const { month, donor: giverId } = await giftMonth(gift);
          expect(giverId).toBe(first.giver.id);
          await holds([w.A.tenant, w.B.tenant]);
          await expect(
            bucket(w.A.tenant, month, shardOf(first.giver.id)),
          ).resolves.toMatchObject({
            d: "9900",
            f: "100",
            n: "1",
            ready: true,
          });

          const second = await stage(w.A, w.admin, {
            giver: first.giver,
            lines: [{ amount: 2500 }],
          });

          await (lane === "auto_post" ? approve(second) : autoPost(second));

          await holds([w.A.tenant, w.B.tenant]);
          await expect(
            bucket(w.A.tenant, month, shardOf(first.giver.id)),
          ).resolves.toMatchObject({
            d: "12400",
            f: "100",
            n: "2",
            ready: true,
          });
          await expect(bucketsOf(w.B.tenant)).resolves.toEqual(other);
        }),
    );

    it("follows a refund before posting, its failure after confirmation, a lost and a won dispute and a later full refund through the worker commands, with both laws holding after each", () =>
      inTx(db, async () => {
        const w = await world();
        const s = await stage(w.A, w.admin);
        const refund = await event(s, "refund", "succeeded", 3000);
        expect(refund.reduced).toMatchObject({
          outcome: "awaiting_staff_posting",
        });
        await expect(bucketsOf(w.A.tenant)).resolves.toEqual([]);

        const gift = (await approve(s)).posted_gift_id;
        const { month } = await giftMonth(gift);
        const shard = shardOf(s.giver.id);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(bucket(w.A.tenant, month, shard)).resolves.toMatchObject({
          d: "6930",
          f: "70",
          n: "1",
        });

        await event(s, "refund", "failed", 3000, refund.id);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(bucket(w.A.tenant, month, shard)).resolves.toMatchObject({
          d: "9900",
          f: "100",
          n: "1",
        });

        const disputed = await stage(w.A, w.admin, { giver: s.giver });
        await approve(disputed);
        const dispute = `dp_${randomUUID().replaceAll("-", "")}`;
        await event(disputed, "dispute", "lost", 10_000, dispute);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(bucket(w.A.tenant, month, shard)).resolves.toMatchObject({
          d: "9900",
          f: "100",
          n: "1",
        });

        await event(disputed, "dispute", "won", 10_000, dispute);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(bucket(w.A.tenant, month, shard)).resolves.toMatchObject({
          d: "19800",
          f: "200",
          n: "2",
        });

        await event(s, "refund", "succeeded", 10_000);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(bucket(w.A.tenant, month, shard)).resolves.toMatchObject({
          d: "9900",
          f: "100",
          n: "1",
          ready: true,
        });
      }));

    it("books a late refund, a lost and a won dispute and a failed refund in the gift's original month and never in the month they happen in, keeps a month emptied by a full refund as a ready zero row, and refuses UPDATE posted_gifts SET gift_date so no gift moves between months", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const d = await donor(w.A, 5);

        const jan = await post(w.A, books, d, "2026-01-15", [
          { amount: 1000 },
          { amount: 50, fee: true },
        ]);

        const feb = await post(w.A, books, d, "2026-02-10", [{ amount: 700 }]);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(
          bucket(w.A.tenant, "2026-01-01", 5),
        ).resolves.toMatchObject({
          d: "1000",
          f: "50",
          n: "1",
        });

        const february = await bucket(w.A.tenant, "2026-02-01", 5);
        expect(february).toMatchObject({ d: "700", f: "0", n: "1" });

        await entries(w.A, books, [
          { gift: jan.id, line: jan.lines[0], cents: -400, at: "2026-02-20" },
        ]);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(
          bucket(w.A.tenant, "2026-01-01", 5),
          "a refund made in February books against January",
        ).resolves.toMatchObject({ d: "600", f: "50", n: "1" });
        await expect(
          bucket(w.A.tenant, "2026-02-01", 5),
          "the month the refund happens in is not touched",
        ).resolves.toEqual(february);

        await entries(w.A, books, [
          {
            gift: feb.id,
            line: feb.lines[0],
            cents: -700,
            kind: "dispute_reversal",
            at: "2026-03-05",
          },
        ]);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(
          bucket(w.A.tenant, "2026-02-01", 5),
        ).resolves.toMatchObject({
          d: "0",
          f: "0",
          n: "0",
          ready: true,
        });

        await entries(w.A, books, [
          {
            gift: feb.id,
            line: feb.lines[0],
            cents: 700,
            kind: "dispute_reinstatement",
            at: "2026-03-20",
          },
          { gift: jan.id, line: jan.lines[0], cents: 400, at: "2026-03-21" },
        ]);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(
          bucket(w.A.tenant, "2026-02-01", 5),
        ).resolves.toMatchObject({
          d: "700",
          n: "1",
        });
        await expect(
          bucket(w.A.tenant, "2026-01-01", 5),
        ).resolves.toMatchObject({
          d: "1000",
          f: "50",
          n: "1",
        });

        await entries(w.A, books, [
          { gift: jan.id, line: jan.lines[0], cents: -1000 },
          { gift: jan.id, line: jan.lines[1], cents: -50 },
        ]);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(
          bucket(w.A.tenant, "2026-01-01", 5),
          "a month emptied by a full refund stays a ready row at zero",
        ).resolves.toMatchObject({ d: "0", f: "0", n: "0", ready: true });
        expect(
          (await bucketsOf(w.A.tenant)).map((b) => b.month),
          "no bucket exists for the months the reversals happened in",
        ).toEqual(["2026-01-01", "2026-02-01"]);

        const before = await bucketsOf(w.A.tenant);
        await expect(
          attempt(
            db,
            "UPDATE public.posted_gifts SET gift_date = '2026-05-01' WHERE id = $1",
            [feb.id],
          ),
          "a posted gift's date cannot be changed",
        ).resolves.toMatchObject({ ok: false });
        await expect(bucketsOf(w.A.tenant)).resolves.toEqual(before);
      }));

    it("moves only the month of amount_correction and imported_void, and leaves every bucket unwritten (same updated_at) for fund, designation and anonymity corrections in both directions, an anonymous gift staying in the month total", () =>
      inTx(db, async () => {
        const w = await world();
        const s = await stage(w.A, w.admin);
        const gift = (await approve(s)).posted_gift_id;
        const { month } = await giftMonth(gift);
        const shard = shardOf(s.giver.id);
        await directCorrections(w.admin);

        await correct(w.admin, gift, "amount_correction", {
          amountCents: 6000,
        });
        await holds([w.A.tenant, w.B.tenant]);

        const corrected = await bucket(w.A.tenant, month, shard);
        expect(corrected?.d).not.toBe("9900");

        const unchanged = await bucketsOf(w.A.tenant);
        await correct(w.admin, gift, "anonymity_correction", {
          anonymous: true,
        });
        await expect(
          bucketsOf(w.A.tenant),
          "an anonymous gift stays in its month and nothing is written",
        ).resolves.toEqual(unchanged);
        await correct(w.admin, gift, "anonymity_correction", {
          anonymous: false,
        });

        const fund = readRowId(
          (
            await db.query(
              "insert into public.funds(tenant_id,legal_entity_id,name,public_visibility) values($1,$2,'Replacement designation','direct_link_only') returning id",
              [w.A.tenant, w.A.entity],
            )
          ).rows[0],
        );

        const line = readRowId(
          (
            await db.query(
              "select id from public.posted_gift_lines where posted_gift_id=$1 order by line_number limit 1",
              [gift],
            )
          ).rows[0],
        );

        await correct(w.admin, gift, "fund_correction", {
          lineId: line,
          fundId: fund,
        });
        await correct(w.admin, gift, "designation_correction", {
          lineId: line,
          designation: "Emergency relief",
        });
        await expect(
          bucketsOf(w.A.tenant),
          "fund, designation and anonymity corrections write no month row",
        ).resolves.toEqual(unchanged);
        await holds([w.A.tenant, w.B.tenant]);

        const books = await usd(w.A);
        const d = await donor(w.A, 2);

        const imported = await header(w.A, books, d, "2026-03-05", 4200, {
          imported: true,
        });

        await lines(w.A, books, imported, [{ amount: 4200 }]);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(
          bucket(w.A.tenant, "2026-03-01", 2),
        ).resolves.toMatchObject({
          d: "4200",
          n: "1",
        });

        await correct(w.admin, imported, "imported_void", {});
        await holds([w.A.tenant, w.B.tenant]);
        await expect(
          bucket(w.A.tenant, "2026-03-01", 2),
        ).resolves.toMatchObject({
          d: "0",
          f: "0",
          n: "0",
          ready: true,
        });
        await expect(bucket(w.A.tenant, month, shard)).resolves.toEqual(
          corrected,
        );
      }));

    it("writes no month row when a staged gift is relinked to a donor on another shard before approval, credits the final donor's shard at approval, and refuses a relink after posting with 23514", () =>
      inTx(db, async () => {
        const w = await world();
        const finance = await staff(db, w.A, "finance");
        const s = await stage(w.A, w.admin);
        const original = shardOf(s.giver.id);
        let target = await giver(w.A);

        for (let i = 0; i < 64 && shardOf(target.id) === original; i += 1) {
          target = await giver(w.A);
        }

        expect(shardOf(target.id)).not.toBe(original);

        const relink = (revision: string) =>
          asCaller(
            db,
            finance,
            "SELECT public.relink_staged_gift_donor($1, $2, $3, $4::timestamptz, $5, $6) AS r",
            [
              w.A.tenant,
              s.stageId,
              target.id,
              revision,
              "Relink to the right donor",
              "contribution_hub",
            ],
          );

        const moved = await relink(await revisionOfStage(s));
        expect(moved.ok, moved.message).toBe(true);
        await expect(
          bucketsOf(w.A.tenant),
          "a relink before posting writes no month row",
        ).resolves.toEqual([]);

        const gift = (await approve(s)).posted_gift_id;
        const { month, donor: final } = await giftMonth(gift);
        expect(final).toBe(target.id);
        await holds([w.A.tenant, w.B.tenant]);
        expect(
          (await bucketsOf(w.A.tenant)).map((b) => [b.month, b.shard, b.d]),
        ).toEqual([[month, shardOf(target.id), "9900"]]);

        const refused = await relink(await revisionOfStage(s));
        expect(refused, "a posted gift is never relinked").toMatchObject({
          ok: false,
          code: "23514",
        });
      }));

    it("keeps one statement that reverses gifts of two months and two currencies exact, counts a duplicate posting command once and writes nothing for it", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const canadian = await cad(w.A);
        const d = await donor(w.A, 7);

        const jan = await post(w.A, books, d, "2026-01-03", [{ amount: 900 }]);
        const feb = await post(w.A, books, d, "2026-02-03", [{ amount: 800 }]);

        const cadJan = await post(w.A, canadian, d, "2026-01-04", [
          { amount: 600 },
          { amount: 30, fee: true },
        ]);

        await holds([w.A.tenant, w.B.tenant]);

        await role(db, null);
        await db.query(
          `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
             currency,entry_kind,amount_delta_cents,source_key)
           SELECT l.tenant_id,l.posted_gift_id,l.id,l.legal_entity_id,l.currency,'refund_reversal',-100,gen_random_uuid()::text
             FROM public.posted_gift_lines l WHERE l.id = ANY($1::uuid[])`,
          [[jan.lines[0], feb.lines[0], cadJan.lines[0]]],
        );
        await holds([w.A.tenant, w.B.tenant]);
        expect(
          (await bucketsOf(w.A.tenant)).map((b) => [
            b.currency,
            b.month,
            b.shard,
            b.d,
            b.f,
            b.n,
          ]),
        ).toEqual([
          ["cad", "2026-01-01", 7, "500", "30", "1"],
          ["usd", "2026-01-01", 7, "800", "0", "1"],
          ["usd", "2026-02-01", 7, "700", "0", "1"],
        ]);

        const s = await stage(w.A, w.admin);
        const key = randomUUID();
        const seen = await revisionOfStage(s);
        const posted = await approve(s, key, db, seen);
        const after = await bucketsOf(w.A.tenant);
        const again = await approve(s, key, db, seen);
        expect(again).toMatchObject({
          posted_gift_id: posted.posted_gift_id,
          duplicate: true,
        });
        await expect(
          bucketsOf(w.A.tenant),
          "a duplicate command changes no bucket",
        ).resolves.toEqual(after);
        await holds([w.A.tenant, w.B.tenant]);
      }));

    it("fills a bucket again from the whole ledger when a new line lands on a gift whose history is replayed, and the month law fails for an upkeep that adds that untrusted delta", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const d = await donor(w.A, 9);

        const gift = await header(w.A, books, d, "2026-02-01", 10_300, {
          imported: true,
          fee: 300,
        });

        const [first] = await lines(w.A, books, gift, [
          { amount: 8000 },
          { amount: 300, fee: true },
        ]);

        await entries(w.A, books, [{ gift, line: null, cents: -1500 }]);
        await holds([w.A.tenant, w.B.tenant]);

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
                [MONTH_MAINTAIN],
              )
            ).rows[0],
          ).def,
        );

        const trusting = shipped.replace(
          "IF v_bucket.inexact OR NOT v_bucket.ready THEN",
          "IF NOT v_bucket.ready THEN",
        );

        expect(trusting).not.toBe(shipped);

        await db.query("SAVEPOINT trusting_month");
        await db.query(trusting);
        await late();
        expect(
          (await law([w.A.tenant, w.B.tenant])).map((r) => [r.side, r.month]),
          "an upkeep that adds the replayed gift's delta drifts from the ledger",
        ).toEqual([
          ["extra", "2026-02-01"],
          ["missing", "2026-02-01"],
        ]);
        await db.query("ROLLBACK TO SAVEPOINT trusting_month");

        await late();
        await holds([w.A.tenant, w.B.tenant]);
        await entries(w.A, books, [{ gift, line: first, cents: -250 }]);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(
          bucket(w.A.tenant, "2026-02-01", 9),
        ).resolves.toMatchObject({
          f: "300",
          n: "1",
          ready: true,
        });
      }));

    it("calibrates the bucket law: a cent off, a wrong count, a designated gift count off by one or not known, a bucket not ready, a deleted bucket, an orphan bucket and a deleted or altered emptied month each fail it with both organizations read before the repair, and the rebuild repairs each", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const booksB = await usd(w.B);
        const d = await donor(w.A, 3);
        const e = await donor(w.A, 9);
        const b = await donor(w.B, 3);

        await post(w.A, books, d, "2026-04-05", [
          { amount: 1000 },
          { amount: 50, fee: true },
        ]);
        await post(w.A, books, e, "2026-04-06", [{ amount: 800 }]);

        const emptied = await post(w.A, books, d, "2026-05-07", [
          { amount: 300 },
        ]);

        await entries(w.A, books, [
          { gift: emptied.id, line: emptied.lines[0], cents: -300 },
        ]);
        await post(w.B, booksB, b, "2026-04-05", [{ amount: 400 }]);
        await holds([w.A.tenant, w.B.tenant]);

        const where = (month: string, shard: number) =>
          `WHERE tenant_id = '${w.A.tenant}' AND currency = 'usd' AND month_start = '${month}' AND shard = ${shard}`;

        const cases = [
          [
            "a cent off",
            `UPDATE private.giving_month SET designated_cents = designated_cents + 1 ${where("2026-04-01", 3)}`,
            { mismatched: 1 },
          ],
          [
            "a wrong count",
            `UPDATE private.giving_month SET gift_count = gift_count + 1 ${where("2026-04-01", 3)}`,
            { mismatched: 1 },
          ],
          [
            "a designated gift count off by one",
            `UPDATE private.giving_month SET designated_gift_count = designated_gift_count - 1 ${where("2026-04-01", 3)}`,
            { mismatched: 1 },
          ],
          [
            "a designated gift count not known",
            `UPDATE private.giving_month SET designated_gift_count = NULL ${where("2026-04-01", 3)}`,
            { unready: 1 },
          ],
          [
            "a bucket not ready",
            `UPDATE private.giving_month SET ready = false ${where("2026-04-01", 9)}`,
            { unready: 1 },
          ],
          [
            "a deleted bucket",
            `DELETE FROM private.giving_month ${where("2026-04-01", 9)}`,
            { missing: 1 },
          ],
          [
            "an orphan bucket",
            `INSERT INTO private.giving_month (tenant_id, currency, month_start, shard, ready) VALUES ('${w.A.tenant}', 'usd', '2026-09-01', 0, true)`,
            { extra: 1 },
          ],
          [
            "a deleted emptied month",
            `DELETE FROM private.giving_month ${where("2026-05-01", 3)}`,
            { missing: 1 },
          ],
          [
            "an altered emptied month",
            `UPDATE private.giving_month SET designated_cents = 5, gift_count = 1 ${where("2026-05-01", 3)}`,
            { mismatched: 1 },
          ],
        ] as const;

        for (const [label, tamper, gap] of cases) {
          await db.query("SAVEPOINT tamper");
          await db.query(tamper);

          expect(
            (await law([w.A.tenant, w.B.tenant])).length,
            `${label}: the independent law sees it`,
          ).toBeGreaterThan(0);
          await expect(coverage(w.A.tenant), label).resolves.toMatchObject({
            complete: false,
            missing: 0,
            extra: 0,
            unready: 0,
            mismatched: 0,
            ...gap,
          });
          await expect(
            coverage(w.B.tenant),
            `${label}: the other organization is read before the repair and stays complete`,
          ).resolves.toMatchObject({ complete: true });

          await rebuild(w.A.tenant);
          await holds([w.A.tenant, w.B.tenant]);
          await db.query("ROLLBACK TO SAVEPOINT tamper");
        }
      }));

    it("keeps the designated gift count apart from the gift count on every write: a refund of a gift's every designated line that keeps its covered fee takes it out of the first only, a gift of two designated lines counts once until neither has a cent, a lost dispute takes it out and a won one puts it back, and a refund of the kept fee takes the first gift out of the second", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const d = await donor(w.A, 7);

        const counts = async () => {
          const b = must(await bucket(w.A.tenant, "2026-03-01", 7));

          return { d: b.d, f: b.f, n: b.n, nd: b.nd, ready: b.ready };
        };

        const kept = await post(w.A, books, d, "2026-03-02", [
          { amount: 10_000 },
          { amount: 300, fee: true },
        ]);

        const split = await post(w.A, books, d, "2026-03-03", [
          { amount: 2000 },
          { amount: 3000 },
        ]);

        await holds([w.A.tenant, w.B.tenant]);
        await expect(counts()).resolves.toEqual({
          d: "15000",
          f: "300",
          n: "2",
          nd: "2",
          ready: true,
        });

        const steps = [
          [
            "every designated line refunded, the covered fee kept",
            [{ gift: kept.id, line: kept.lines[0], cents: -10_000 }],
            { d: "5000", f: "300", n: "2", nd: "1" },
          ],
          [
            "one of two designated lines refunded",
            [{ gift: split.id, line: split.lines[0], cents: -2000 }],
            { d: "3000", f: "300", n: "2", nd: "1" },
          ],
          [
            "the other designated line lost to a dispute",
            [
              {
                gift: split.id,
                line: split.lines[1],
                cents: -3000,
                kind: "dispute_reversal",
              },
            ],
            { d: "0", f: "300", n: "1", nd: "0" },
          ],
          [
            "the dispute won",
            [
              {
                gift: split.id,
                line: split.lines[1],
                cents: 3000,
                kind: "dispute_reinstatement",
              },
            ],
            { d: "3000", f: "300", n: "2", nd: "1" },
          ],
          [
            "the covered fee refunded too",
            [{ gift: kept.id, line: kept.lines[1], cents: -300 }],
            { d: "3000", f: "0", n: "1", nd: "1" },
          ],
        ] as const;

        for (const [label, list, figures] of steps) {
          await entries(w.A, books, [...list]);
          await expect(counts(), label).resolves.toEqual({
            ...figures,
            ready: true,
          });
          await holds([w.A.tenant, w.B.tenant]);
        }
      }));

    it("walks the rebuild one bucket per batch with its cursor, across shards and into the next month in (currency, month, shard) order, until it answers an empty batch, and leaves the bucket law complete", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const d = await donor(w.A, 3);
        const e = await donor(w.A, 9);

        await post(w.A, books, d, "2026-04-05", [
          { amount: 1000 },
          { amount: 50, fee: true },
        ]);
        await post(w.A, books, e, "2026-04-06", [{ amount: 800 }]);

        const emptied = await post(w.A, books, d, "2026-05-07", [
          { amount: 300 },
        ]);

        const [line] = emptied.lines;

        if (!line) {
          throw new Error("the May gift has no line");
        }

        await entries(w.A, books, [{ gift: emptied.id, line, cents: -300 }]);
        await role(db, null);
        await db.query(
          "DELETE FROM private.giving_month WHERE tenant_id = $1",
          [w.A.tenant],
        );

        const batch = async (
          cursor: [string | null, string | null, number | null],
        ) =>
          (
            await db.query<{ currency: string; month: string; shard: number }>(
              "SELECT currency, month_start::text AS month, shard::int AS shard FROM private.rebuild_giving_month($1, $2, $3::date, $4::smallint, 1)",
              [w.A.tenant, ...cursor],
            )
          ).rows;

        const walked: [string, string, number][] = [];

        let cursor: [string | null, string | null, number | null] = [
          null,
          null,
          null,
        ];

        for (let i = 0; i < 3; i += 1) {
          const [next] = await batch(cursor);

          if (!next) {
            break;
          }

          walked.push([next.currency, next.month, next.shard]);
          cursor = [next.currency, next.month, next.shard];
        }

        expect(walked).toEqual([
          ["usd", "2026-04-01", 3],
          ["usd", "2026-04-01", 9],
          ["usd", "2026-05-01", 3],
        ]);
        await expect(
          batch(cursor),
          "the batch after the last bucket is empty",
        ).resolves.toEqual([]);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(
          bucket(w.A.tenant, "2026-05-01", 3),
        ).resolves.toMatchObject({
          d: "0",
          n: "0",
          ready: true,
        });
      }));

    it("fails closed with 23514 and rolls the ledger entry back when a ready bucket would fall below zero, and fills an unready or missing bucket from the whole ledger on first touch without adding the delta twice", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const d = await donor(w.A, 3);
        const e = await donor(w.A, 9);

        const g = await post(w.A, books, d, "2026-04-05", [
          { amount: 1000 },
          { amount: 50, fee: true },
        ]);

        await post(w.A, books, e, "2026-04-06", [{ amount: 800 }]);
        await holds([w.A.tenant, w.B.tenant]);

        await db.query(
          "UPDATE private.giving_month SET designated_cents = 100 WHERE tenant_id = $1 AND month_start = '2026-04-01' AND shard = 3",
          [w.A.tenant],
        );

        const count = async () =>
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.posted_gift_entries WHERE posted_gift_id = $1",
                  [g.id],
                )
              ).rows[0],
            ).n,
          );

        const ledger = await count();

        const refused = await attempt(
          db,
          `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
             currency,entry_kind,amount_delta_cents,source_key)
           VALUES($1,$2,$3,$4,'usd','refund_reversal',-500,gen_random_uuid()::text)`,
          [w.A.tenant, g.id, g.lines[0], books.entity],
        );

        expect(refused, "never clamped").toMatchObject({
          ok: false,
          code: "23514",
        });
        await expect(
          count(),
          "the refund is rolled back with it",
        ).resolves.toBe(ledger);
        await rebuild(w.A.tenant);
        await holds([w.A.tenant, w.B.tenant]);

        await db.query(
          "UPDATE private.giving_month SET designated_cents = 999999, ready = false WHERE tenant_id = $1 AND month_start = '2026-04-01' AND shard = 3",
          [w.A.tenant],
        );
        await post(w.A, books, d, "2026-04-20", [{ amount: 200 }]);
        await expect(
          bucket(w.A.tenant, "2026-04-01", 3),
        ).resolves.toMatchObject({
          d: "1200",
          f: "50",
          n: "2",
          ready: true,
        });

        await db.query(
          "DELETE FROM private.giving_month WHERE tenant_id = $1 AND month_start = '2026-04-01' AND shard = 9",
          [w.A.tenant],
        );
        await post(w.A, books, e, "2026-04-21", [{ amount: 150 }]);
        await expect(
          bucket(w.A.tenant, "2026-04-01", 9),
        ).resolves.toMatchObject({
          d: "950",
          n: "2",
          ready: true,
        });
        await holds([w.A.tenant, w.B.tenant]);
      }));

    it("drops exactly its table and six functions on Down, restores private.maintain_donor_giving to the body 20270187010000 created, and reapplies Up to the same catalog", () =>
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
                   FROM pg_constraint con WHERE con.connamespace IN ('public'::regnamespace, 'private'::regnamespace)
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

        const ours = "giving_month";
        const maintainer = "proc private.maintain_donor_giving(";
        const layered = must(await catalog());
        await unwindMonthLayers(db);
        const live = must(await catalog());
        expect(
          live.filter((x) => x.includes(ours)).length,
        ).toBeGreaterThanOrEqual(17);

        await db.query("SAVEPOINT original_body");
        const upkeep = read(UPKEEP);

        const start = upkeep.indexOf(
          "CREATE FUNCTION private.maintain_donor_giving(",
        );

        const original = upkeep
          .slice(start, upkeep.indexOf("\nEND $$;", start) + "\nEND $$;".length)
          .replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION");

        await db.query(original);

        const restoredBody = [
          ...live.filter((x) => !x.startsWith(maintainer)),
          ...must(await catalog()).filter((x) => x.startsWith(maintainer)),
        ].sort();

        await db.query("ROLLBACK TO SAVEPOINT original_body");

        await db.query(downOf(MONTHS));
        const down = must(await catalog());
        expect(
          down,
          "the Down leaves every other object as it was and the maintainer exactly as 20270187010000 created it",
        ).toEqual(
          restoredBody.filter(
            (x) => !x.includes(ours) || x.startsWith(maintainer),
          ),
        );
        expect(down.filter((x) => x.startsWith(maintainer))).not.toEqual(
          live.filter((x) => x.startsWith(maintainer)),
        );

        await db.query(upOf(MONTHS));
        await expect(catalog()).resolves.toEqual(live);
        await restoreMonthLayers(db);
        await expect(catalog()).resolves.toEqual(layered);
      }));

    it("leaves the table empty after a Down, a write in the break and a second Up, so the bucket law is not complete; a refund before the rebuild fills its bucket on first touch and the rebuild makes the law complete", () =>
      inTx(db, async () => {
        const w = await world();
        const books = await usd(w.A);
        const d = await donor(w.A, 12);

        await post(w.A, books, d, "2026-06-03", [{ amount: 1000 }]);
        await holds([w.A.tenant, w.B.tenant]);

        await role(db, null);
        await unwindMonthLayers(db);
        await db.query(downOf(MONTHS));

        const missed = await post(w.A, books, d, "2026-07-04", [
          { amount: 500 },
        ]);

        await db.query(upOf(MONTHS));
        await restoreMonthLayers(db);

        await expect(bucketsOf(w.A.tenant)).resolves.toEqual([]);
        await expect(coverage(w.A.tenant)).resolves.toMatchObject({
          complete: false,
          expected: 2,
          stored: 0,
          missing: 2,
        });

        await entries(w.A, books, [
          { gift: missed.id, line: missed.lines[0], cents: -200 },
        ]);
        await expect(
          bucket(w.A.tenant, "2026-07-01", 12),
        ).resolves.toMatchObject({
          d: "300",
          n: "1",
          ready: true,
        });
        await expect(coverage(w.A.tenant)).resolves.toMatchObject({
          complete: false,
          missing: 1,
          mismatched: 0,
        });

        await rebuild(w.A.tenant);
        await rebuild(w.B.tenant);
        await holds([w.A.tenant, w.B.tenant]);
        await expect(
          bucket(w.A.tenant, "2026-06-01", 12),
        ).resolves.toMatchObject({
          d: "1000",
          n: "1",
        });
      }));

    it("keeps the previous release's posting and correction bodies (20270181010000 rolled back after 20270202010000 and every later returned gift closing change, newest first) working with both the donor and the month laws holding after each, inside one transaction that commits nothing", () =>
      inTx(db, async () => {
        const w = await world();
        const s = await stage(w.A, w.admin);
        await event(s, "refund", "succeeded", 3000);
        const auto = await stage(w.A, w.admin, { giver: s.giver });

        const donorLaw = async () => {
          for (const tenant of [w.A.tenant, w.B.tenant]) {
            expect(
              readRow(
                (
                  await db.query(
                    "SELECT complete FROM private.check_donor_giving_coverage($1)",
                    [tenant],
                  )
                ).rows[0],
              ).complete,
              `the donor law holds for ${tenant}`,
            ).toBe(true);
          }
        };

        await role(db, null);
        await db.query("SAVEPOINT previous_release");
        await unwindGiftDateAtPayment(db);
        expect(
          RETURNED_GIFT_ROLLBACKS.at(-1),
          "the returned gift closing rollbacks end with 20270202010000",
        ).toBe(RETURNED_GIFT_ROLLBACK);

        for (const file of RETURNED_GIFT_ROLLBACKS) {
          await db.query(upOf(file));
        }

        await db.query(downOf(NET_POSTING));

        const gift = (await approve(s)).posted_gift_id;
        await holds([w.A.tenant, w.B.tenant]);
        await donorLaw();

        await autoPost(auto);
        await holds([w.A.tenant, w.B.tenant]);
        await donorLaw();

        await directCorrections(w.admin);
        await correct(w.admin, gift, "amount_correction", {
          amountCents: 5000,
        });
        await correct(w.admin, gift, "anonymity_correction", {
          anonymous: true,
        });
        await holds([w.A.tenant, w.B.tenant]);
        await donorLaw();

        const { month } = await giftMonth(gift);
        await expect(
          bucket(w.A.tenant, month, shardOf(s.giver.id)),
        ).resolves.toMatchObject({ n: "2", ready: true });

        await db.query("ROLLBACK TO SAVEPOINT previous_release");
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

      async function cleanup(fx: Fixture | undefined, clients: Client[]) {
        for (const c of clients) {
          await c.query("ROLLBACK").catch(() => undefined);
          await c.end().catch(() => undefined);
        }

        await db.query("ROLLBACK").catch(() => undefined);

        if (!fx) {
          return;
        }

        await role(db, null);
        const tenants = [fx.A.tenant, fx.B.tenant];
        await db.query(
          "DELETE FROM private.donor_giving WHERE tenant_id = ANY($1::uuid[])",
          [tenants],
        );
        await removeTwoTenants(db, fx);

        const kept = (
          await db.query<{ id: string }>(
            "SELECT id::text AS id FROM public.tenants WHERE id = ANY($1::uuid[]) ORDER BY 1",
            [tenants],
          )
        ).rows;

        for (const { id } of kept) {
          await expect(
            coverage(id),
            `the bucket law stays complete after cleanup for the kept organization ${id}`,
          ).resolves.toMatchObject({ complete: true });
        }
      }

      async function open(n: number, into: Client[]) {
        const mine: Client[] = [];

        try {
          const opened: { c: Client; pid: number }[] = [];

          for (let i = 0; i < n; i += 1) {
            const c = new Client({ connectionString: ADMIN_URL });
            mine.push(c);
            await c.connect();
            opened.push({
              c,
              pid: readInteger(
                readRow(
                  (await c.query("SELECT pg_backend_pid() AS pid")).rows[0],
                ).pid,
              ),
            });
          }

          into.push(...mine);

          return opened;
        } catch (error) {
          for (const c of mine) {
            await c.end().catch(() => undefined);
          }

          throw error;
        }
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

      async function begin(c: Client, timeout = "10s") {
        await c.query("BEGIN");
        await c.query(`SET LOCAL lock_timeout = '${timeout}'`);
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

        return await lines(side, books, id, [{ amount }], c);
      }

      it("serializes two donors of one shard in one month without a lost update, lets a donor of another shard pass within a 1s lock wait, and undoes the ledger and both tables on a rollback", async () => {
        let seeded: Fixture | undefined;
        const clients: Client[] = [];

        try {
          const { fx, books } = await committedWorld();
          seeded = fx;
          const [one, two, watch] = await open(3, clients);

          if (!one || !two || !watch) {
            throw new Error("Expected 3 open database sessions");
          }

          const [c1, c2, watcher] = [one.c, two.c, watch.c];
          const d1 = await donor(fx.A, 4);
          const d2 = await donor(fx.A, 4);
          const d3 = await donor(fx.A, 11);

          await begin(c1);
          await give(c1, fx.A, books, d1, "2026-08-03", 1000);
          await begin(c2);
          const pending = give(c2, fx.A, books, d2, "2026-08-04", 2000);
          pending.catch(() => undefined);
          await expect(
            waitsOn(watcher, two.pid, one.pid),
            "the second donor of the shard waits on the first's bucket",
          ).resolves.toBe(true);
          await c1.query("COMMIT");
          await pending;
          await c2.query("COMMIT");
          await holds([fx.A.tenant, fx.B.tenant]);
          await expect(
            bucket(fx.A.tenant, "2026-08-01", 4),
          ).resolves.toMatchObject({
            d: "3000",
            n: "2",
          });

          await begin(c1);
          await give(c1, fx.A, books, d1, "2026-08-05", 300);
          await begin(c2, "1s");
          await give(c2, fx.A, books, d3, "2026-08-05", 400);
          await c2.query("COMMIT");
          await c1.query("COMMIT");
          await holds([fx.A.tenant, fx.B.tenant]);

          const donorRow = async () =>
            (
              await db.query<{ d: string; n: string }>(
                "SELECT designated_cents::text AS d, gift_count::text AS n FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = $2 AND currency = 'usd'",
                [fx.A.tenant, d2],
              )
            ).rows;

          const kept = await donorRow();
          await begin(c1);
          await give(c1, fx.A, books, d2, "2026-09-01", 900);
          await c1.query("ROLLBACK");
          await expect(
            bucket(fx.A.tenant, "2026-09-01", 4),
          ).resolves.toBeUndefined();
          await expect(donorRow()).resolves.toEqual(kept);
          expect(
            readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM public.posted_gifts WHERE tenant_id = $1 AND gift_date = '2026-09-01'",
                    [fx.A.tenant],
                  )
                ).rows[0],
              ).n,
            ),
          ).toBe(0);
          await holds([fx.A.tenant, fx.B.tenant]);
        } finally {
          await cleanup(seeded, clients);
        }
      });

      it("runs a bucket rebuild and a posting into that bucket in either order without a lost update or a deadlock", async () => {
        let seeded: Fixture | undefined;
        const clients: Client[] = [];

        const rebuildSql =
          "SELECT private.rebuild_giving_month_bucket($1, 'usd', '2026-10-01', 6::smallint)";

        try {
          const { fx, books } = await committedWorld();
          seeded = fx;
          const [one, two, watch] = await open(3, clients);

          if (!one || !two || !watch) {
            throw new Error("Expected 3 open database sessions");
          }

          const [c1, c2, watcher] = [one.c, two.c, watch.c];
          const d = await donor(fx.A, 6);
          await committed(() =>
            post(fx.A, books, d, "2026-10-02", [{ amount: 1000 }]),
          );

          await begin(c1);
          await give(c1, fx.A, books, d, "2026-10-10", 200);
          await begin(c2);
          const rebuilt = c2.query(rebuildSql, [fx.A.tenant]);
          rebuilt.catch(() => undefined);
          await expect(waitsOn(watcher, two.pid, one.pid)).resolves.toBe(true);
          await c1.query("COMMIT");
          await rebuilt;
          await c2.query("COMMIT");
          await holds([fx.A.tenant, fx.B.tenant]);
          await expect(
            bucket(fx.A.tenant, "2026-10-01", 6),
          ).resolves.toMatchObject({
            d: "1200",
            n: "2",
          });

          await begin(c1);
          await c1.query(rebuildSql, [fx.A.tenant]);
          await begin(c2);
          const posting = give(c2, fx.A, books, d, "2026-10-11", 300);
          posting.catch(() => undefined);
          await expect(waitsOn(watcher, two.pid, one.pid)).resolves.toBe(true);
          await c1.query("COMMIT");
          await posting;
          await c2.query("COMMIT");
          await holds([fx.A.tenant, fx.B.tenant]);
          await expect(
            bucket(fx.A.tenant, "2026-10-01", 6),
          ).resolves.toMatchObject({
            d: "1500",
            n: "3",
          });
        } finally {
          await cleanup(seeded, clients);
        }
      });

      it("lets the donor giving rebuild run within a 1s lock wait while a month rebuild holds its buckets", async () => {
        expect.hasAssertions();
        let seeded: Fixture | undefined;

        const clients: Client[] = [];

        try {
          const { fx, books } = await committedWorld();
          seeded = fx;
          const [one, two] = await open(2, clients);

          if (!one || !two) {
            throw new Error("Expected 2 open database sessions");
          }

          const [c1, c2] = [one.c, two.c];
          const d = await donor(fx.A, 1);
          const e = await donor(fx.A, 14);
          await committed(async () => {
            await post(fx.A, books, d, "2026-11-02", [{ amount: 500 }]);
            await post(fx.A, books, e, "2026-11-03", [{ amount: 600 }]);
          });

          await begin(c1);
          await c1.query(
            "SELECT * FROM private.rebuild_giving_month($1, NULL, NULL, NULL, 16)",
            [fx.A.tenant],
          );
          await begin(c2, "1s");
          await c2.query("SELECT private.rebuild_donor_giving($1, NULL, 200)", [
            fx.A.tenant,
          ]);
          await c2.query("COMMIT");
          await c1.query("COMMIT");
          await holds([fx.A.tenant, fx.B.tenant]);
        } finally {
          await cleanup(seeded, clients);
        }
      });

      it("makes one ledger statement over an existing bucket and a missing later bucket wait on the existing one before it creates the later one, so a rebuild that has locked the first and not yet filled it creates and locks the second without waiting and no write or rebuild deadlocks", async () => {
        let seeded: Fixture | undefined;
        const clients: Client[] = [];

        try {
          const { fx, books } = await committedWorld();
          seeded = fx;
          const [rebuilding, writing, watching] = await open(3, clients);

          if (!rebuilding || !writing || !watching) {
            throw new Error("three clients did not open");
          }

          const [a, b, watcher] = [rebuilding.c, writing.c, watching.c];
          const d = await donor(fx.A, 5);

          const [jan, feb] = await committed(async () => [
            await post(fx.A, books, d, "2027-01-04", [{ amount: 900 }]),
            await post(fx.A, books, d, "2027-02-04", [{ amount: 800 }]),
          ]);

          if (jan === undefined || feb === undefined) {
            throw new Error("two gifts were not posted");
          }

          await role(db, null);
          await db.query(
            "DELETE FROM private.giving_month WHERE tenant_id = $1 AND month_start = '2027-02-01'",
            [fx.A.tenant],
          );

          const rebuildOf = (month: string) =>
            `SELECT private.rebuild_giving_month_bucket($1, 'usd', '${month}', 5::smallint)`;

          await begin(a);
          expect(
            (
              await a.query(
                "SELECT ready FROM private.giving_month WHERE tenant_id = $1 AND currency = 'usd' AND month_start = '2027-01-01' AND shard = 5 FOR UPDATE",
                [fx.A.tenant],
              )
            ).rows,
            "the rebuild has locked the earlier bucket and not yet filled it",
          ).toEqual([{ ready: true }]);
          await begin(b);

          const pending = b.query(
            `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
               currency,entry_kind,amount_delta_cents,source_key)
             SELECT l.tenant_id,l.posted_gift_id,l.id,l.legal_entity_id,l.currency,'refund_reversal',-100,gen_random_uuid()::text
               FROM public.posted_gift_lines l WHERE l.id = ANY($1::uuid[])`,
            [[jan.lines[0], feb.lines[0]]],
          );

          pending.catch(() => undefined);
          await expect(
            waitsOn(watcher, writing.pid, rebuilding.pid),
            "the ledger statement waits on the earlier bucket the rebuild holds",
          ).resolves.toBe(true);

          await a.query("SET LOCAL lock_timeout = '500ms'");
          await expect(
            attempt(a, rebuildOf("2027-02-01"), [fx.A.tenant]),
            "the waiting statement has not created the later bucket, so the rebuild creates and locks it without waiting",
          ).resolves.toMatchObject({ ok: true });

          await a.query("COMMIT");
          await pending;
          await b.query("COMMIT");
          await holds([fx.A.tenant, fx.B.tenant]);
          expect(
            (await bucketsOf(fx.A.tenant)).map((x) => [x.month, x.shard, x.d]),
          ).toEqual([
            ["2027-01-01", 5, "800"],
            ["2027-02-01", 5, "700"],
          ]);
        } finally {
          await cleanup(seeded, clients);
        }
      });

      it("makes the Up wait for a ledger writer that is open and holds no donor giving row, so it stops with 55P03 at its 2s lock wait and changes nothing, while the Down already waits on the writer's key lock on its organization; each applies once the writer commits", async () => {
        let seeded: Fixture | undefined;
        const clients: Client[] = [];

        const monthCatalog = async () =>
          must(
            (
              await db.query<{ months: boolean; maintainer: string }>(
                `SELECT to_regclass('private.giving_month') IS NOT NULL AS months,
                      md5(pg_get_functiondef($1::regprocedure)) AS maintainer`,
                [MAINTAIN],
              )
            ).rows[0],
          );

        try {
          const { fx, books } = await committedWorld();
          seeded = fx;
          const [writing] = await open(1, clients);

          if (!writing) {
            throw new Error("the writer did not open");
          }

          const a = writing.c;
          const d = await donor(fx.A, 2);
          await role(db, null);
          const applied = await monthCatalog();

          const writerLocks = async () =>
            must(
              (
                await db.query<{ names: string[] | null }>(
                  `SELECT array_agg(DISTINCT c.relname::text ORDER BY c.relname::text) AS names
                   FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
                  WHERE l.pid = $1 AND c.relname IN ('donor_giving', 'posted_gifts', 'tenants')`,
                  [writing.pid],
                )
              ).rows[0],
            ).names;

          await begin(a);
          const gift = await header(fx.A, books, d, "2027-03-03", 600, {}, a);
          await expect(
            writerLocks(),
            "the writer holds a ledger table and its organization's key, and no donor giving lock",
          ).resolves.toEqual(["posted_gifts", "tenants"]);

          await db.query("BEGIN");
          const down = await attempt(db, downOf(MONTHS));
          const afterDown = await monthCatalog();
          await db.query("ROLLBACK");
          expect(
            down,
            "the Down waits for the open ledger writer and stops at its own lock wait",
          ).toMatchObject({ ok: false, code: "55P03" });
          expect(afterDown, "the Down changed nothing").toEqual(applied);

          const upkeep = read(UPKEEP);

          const start = upkeep.indexOf(
            "CREATE FUNCTION private.maintain_donor_giving(",
          );

          await db.query("BEGIN");
          await db.query(
            "ALTER TABLE private.giving_month RENAME TO giving_month_aside",
          );
          await db.query(
            "ALTER INDEX private.giving_month_pkey RENAME TO giving_month_aside_pkey",
          );

          for (const [fn] of FUNCTIONS) {
            await db.query(
              `ALTER FUNCTION ${fn} RENAME TO ${fn.slice("private.".length, fn.indexOf("("))}_aside`,
            );
          }

          await db.query(
            upkeep
              .slice(
                start,
                upkeep.indexOf("\nEND $$;", start) + "\nEND $$;".length,
              )
              .replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION"),
          );
          const removed = await monthCatalog();
          const up = await attempt(db, upOf(MONTHS));
          const afterUp = await monthCatalog();
          await db.query("ROLLBACK");
          expect(
            removed,
            "this file's objects are moved aside and the previous maintainer is back",
          ).toMatchObject({ months: false });
          expect(removed.maintainer).not.toBe(applied.maintainer);
          expect(
            up,
            "the Up waits for the open ledger writer and stops at its own lock wait",
          ).toMatchObject({ ok: false, code: "55P03" });
          expect(
            afterUp,
            "the Up changed nothing: the old maintainer and no month table",
          ).toEqual(removed);

          await lines(fx.A, books, gift, [{ amount: 600 }], a);
          await a.query("COMMIT");

          await db.query("BEGIN");
          const downAgain = await attempt(db, downOf(MONTHS));
          const upAgain = await attempt(db, upOf(MONTHS));
          await db.query("ROLLBACK");
          expect(downAgain).toMatchObject({ ok: true });
          expect(upAgain).toMatchObject({ ok: true });
          await expect(monthCatalog()).resolves.toEqual(applied);
          await holds([fx.A.tenant, fx.B.tenant]);
        } finally {
          await cleanup(seeded, clients);
        }
      });
    });
  },
);
