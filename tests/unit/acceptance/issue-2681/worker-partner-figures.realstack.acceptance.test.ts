import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  feeFund,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
  uniqueEmail,
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";
import {
  readBoolean,
  readInteger,
  readPostedLines,
  readRow,
  readRowId,
  readText,
} from "./postgres-result";

const MIGRATION =
  "supabase/migrations/20270194010000_al2681_worker_partner_figures.sql";

const LATER_MIGRATION =
  "supabase/migrations/20270200010000_al2681_worker_hidden_donor_rules.sql";

const HELPER = "private.worker_visible_donor_ids(uuid,uuid[])";
const PARTNERS = "public.missionary_own_partners(uuid[],integer,integer)";

const PAGE =
  "public.missionary_posted_lines_page(date,date,uuid,integer,integer)";

const READER = "public.missionary_posted_effective_lines(date)";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const PARTNER_RESULT =
  "TABLE(id uuid, tenant_id uuid, name text, email text, phone text, mobile text, work_phone text, preferred_contact text, avatar_url text, location text, type text, status text, giving_preferences jsonb, total_given bigint, first_gift_date date, last_gift_date timestamp with time zone, last_gift_amount bigint, gift_count integer, frequency text, joined_date date, tags text[], score numeric, address jsonb, website text, organization text, title text, birthday date, anniversary date, spouse text, notes text, has_active_pledge boolean, created_at timestamp with time zone, updated_at timestamp with time zone, donor_is_restricted_party boolean, named_to_worker boolean)";

const PAGE_RESULT =
  "TABLE(tenant_id uuid, posted_gift_id uuid, fund_id uuid, missionary_id uuid, legal_entity_id uuid, donor_id uuid, gift_date date, currency text, effective_amount_cents bigint, recorded_outside_asym boolean, posted_gift_line_id uuid, line_number integer, designation text, is_anonymous boolean, is_void boolean)";

const READER_RESULT =
  "TABLE(tenant_id uuid, posted_gift_id uuid, donation_id uuid, fund_id uuid, missionary_id uuid, legal_entity_id uuid, donor_id uuid, is_anonymous boolean, gift_date date, currency text, effective_amount_cents bigint, fee_cover_amount_cents bigint, recorded_outside_asym boolean, posted_at timestamp with time zone)";

const OWNER_AND_AUTHENTICATED =
  "{postgres=X/postgres,authenticated=X/postgres}";

const BASE_CATALOG = [
  {
    signature: "missionary_own_partners(uuid[],integer,integer)",
    digest: "ee159d8196b973ce1b1486e1180041ee",
    owner: "postgres",
    config: ['search_path=""'],
    acl: OWNER_AND_AUTHENTICATED,
    volatility: "s",
    parallel: "u",
    definer: true,
  },
  {
    signature: "missionary_posted_effective_lines(date)",
    digest: "75fa20d24ce19bcf0108deca4a148b27",
    owner: "postgres",
    config: ['search_path=""', "plan_cache_mode=force_custom_plan"],
    acl: OWNER_AND_AUTHENTICATED,
    volatility: "s",
    parallel: "u",
    definer: true,
  },
  {
    signature: "missionary_posted_lines_page(date,date,uuid,integer,integer)",
    digest: "f5dcc36a9ed4ecf44b8831986a51759d",
    owner: "postgres",
    config: ['search_path=""', "plan_cache_mode=force_custom_plan"],
    acl: OWNER_AND_AUTHENTICATED,
    volatility: "s",
    parallel: "u",
    definer: true,
  },
];

const migration = (file = MIGRATION) => readFileSync(file, "utf-8");

const upBody = (file = MIGRATION) => {
  const sql = migration(file);

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

const downBody = (file = MIGRATION) =>
  /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m
    .exec(migration(file))?.[1]
    ?.replaceAll(/^-- ?/gm, "");

const FIGURES = `id, total_given::text AS total_given, first_gift_date::text AS first_gift_date,
  pg_catalog.to_char(last_gift_date AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') AS last_gift_date,
  last_gift_amount::text AS last_gift_amount, gift_count, name, named_to_worker, donor_is_restricted_party`;

function partnerFigures(value: unknown) {
  const row = readRow(value);

  const nullableText = (field: unknown) =>
    field === null ? null : readText(field);

  const nullableBoolean = (field: unknown) =>
    field === null ? null : readBoolean(field);

  return {
    ...row,
    id: readText(row.id),
    total_given: nullableText(row.total_given),
    first_gift_date: nullableText(row.first_gift_date),
    last_gift_date: nullableText(row.last_gift_date),
    last_gift_amount: nullableText(row.last_gift_amount),
    gift_count: row.gift_count === null ? null : readInteger(row.gift_count),
    name: nullableText(row.name),
    named_to_worker: nullableBoolean(row.named_to_worker),
    donor_is_restricted_party: nullableBoolean(row.donor_is_restricted_party),
  };
}

type Figures = ReturnType<typeof partnerFigures>;

type Allocation = {
  fund?: string;
  worker?: string;
  fee?: boolean;
  amount: number;
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 worker partner figures and the shared worker view of a donor",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    let clock = 0;

    async function readAs(who: Staff, sql: string, params: unknown[] = []) {
      const res = await asCaller(db, who, sql, params);
      expect(res.ok, res.message).toBe(true);

      return res.rows;
    }

    async function member(side: Side, kind: "donor" | "missionary") {
      const actor = await person(db, side, {
        link: true,
        donor: kind === "donor",
        worker: kind === "missionary",
      });

      const { rows } = await db.query(
        "INSERT INTO authz.memberships(tenant_id,user_id,role) VALUES($1,$2,$3) RETURNING id",
        [side.tenant, actor.user, kind],
      );

      return {
        ...actor,
        tenant: side.tenant,
        assignment: readRowId(rows[0]),
      };
    }

    async function workerMember(side: Side) {
      const actor = await member(side, "missionary");

      return { ...actor, worker: readText(actor.worker) };
    }

    async function partner(
      side: Side,
      options: {
        worker?: string | null;
        named?: boolean;
        restricted?: boolean;
        name?: string;
      } = {},
    ) {
      const giver = await person(db, side, {
        donor: true,
        donorName: options.name ?? "Partner",
      });

      await role(db, null);
      await db.query(
        `UPDATE public.donors
            SET ministry_assignment_id = $2,
                giving_preferences = $3::jsonb
          WHERE id = $1`,
        [
          giver.donor,
          options.worker ?? null,
          JSON.stringify(
            options.named === false
              ? {}
              : { defaultAnonymousToRecipient: false },
          ),
        ],
      );

      if (options.restricted) {
        await db.query(
          `UPDATE public.parties
              SET security_level = 'restricted',
                  security_level_source = 'manual',
                  public_alias = 'Protected Supporter'
            WHERE id = $1`,
          [giver.party],
        );
      }

      return readText(giver.donor);
    }

    async function workerForUser(
      side: Side,
      userId: Staff["user"],
      label: string,
    ): Promise<Staff & { worker: string }> {
      await role(db, null);
      const partyId = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, $3)",
        [partyId, side.tenant, label],
      );
      await db.query(
        "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'invitation')",
        [side.tenant, userId, partyId],
      );

      const workerId = readRowId(
        (
          await db.query(
            `INSERT INTO public.missionaries (tenant_id, party_id, legal_entity_id, profile_id)
           VALUES ($1, $2, $3, NULL) RETURNING id`,
            [side.tenant, partyId, side.entity],
          )
        ).rows[0],
      );

      const assignmentId = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (tenant_id, user_id, role, is_active)
           VALUES ($1, $2, 'missionary', true) RETURNING id`,
            [side.tenant, userId],
          )
        ).rows[0],
      );

      return {
        user: userId,
        tenant: side.tenant,
        assignment: assignmentId,
        worker: workerId,
      };
    }

    async function createFund(side: Side, name: string, worker: string | null) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.funds(tenant_id, legal_entity_id, name, missionary_id, public_visibility)
           VALUES($1, $2, $3, $4, 'direct_link_only') RETURNING id`,
            [side.tenant, side.entity, name, worker],
          )
        ).rows[0],
      );
    }

    async function post(
      side: Side,
      donor: string,
      allocations: Allocation[],
      options: { day: number; anonymous?: boolean; id?: string },
    ) {
      const id = options.id ?? randomUUID();
      const amount = allocations.reduce((sum, a) => sum + a.amount, 0);

      const fee = allocations
        .filter((a) => a.fee)
        .reduce((sum, a) => sum + a.amount, 0);

      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
           amount,fee_cover_amount_cents,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,
           posted_by_mode,is_anonymous)
         VALUES($1,$2,$1::uuid::text,'manual',$3,$4,$5,$6,'usd',current_date-$7::int,
           'issuer_tax_id_missing','issuer_tax_id_missing','human',$8)`,
        [
          id,
          side.tenant,
          donor,
          side.entity,
          amount,
          fee,
          options.day,
          options.anonymous ?? false,
        ],
      );

      const { rows } = await db.query(
        `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,
           fund_id,missionary_id,amount,is_fee_cover)
         SELECT $1,$2,$3,'usd',a.n,a.fund,a.worker,a.amount,a.fee
           FROM jsonb_to_recordset($4::jsonb) AS a(n integer,fund uuid,worker uuid,amount bigint,fee boolean)
         RETURNING id,line_number`,
        [
          side.tenant,
          id,
          side.entity,
          JSON.stringify(
            allocations.map((a, i) => ({
              n: i + 1,
              fund: a.worker ? null : (a.fund ?? side.fund),
              worker: a.worker ?? null,
              amount: a.amount,
              fee: a.fee ?? false,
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
      gift: string,
      line: string,
      cents: number,
    ) {
      clock += 1;
      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
           currency,entry_kind,amount_delta_cents,source_key,created_at,effective_at)
         VALUES($1,$2,$3,$4,'usd',$5,$6,gen_random_uuid()::text,
           now()+make_interval(secs=>$7),now()+make_interval(secs=>$7))`,
        [
          side.tenant,
          gift,
          line,
          side.entity,
          cents < 0 ? "refund_reversal" : "refund_reinstatement",
          cents,
          clock,
        ],
      );
    }

    async function moveFund(
      side: Side,
      gift: string,
      line: string,
      actor: Staff,
      from: string,
      to: string,
    ) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gift_successors(tenant_id,posted_gift_id,revision,previous_id,command_id,
           command_digest,action,posted_gift_line_id,previous_fund_id,fund_id,reason,actor_user_id,actor_assignment_id)
         SELECT $1::uuid,$2::uuid,COALESCE(max(s.revision),0)+1,(array_agg(s.id ORDER BY s.revision DESC))[1],
           gen_random_uuid(),decode(repeat('03',32),'hex'),'fund_correction',$3::uuid,$4::uuid,$5::uuid,
           'Worker partner figures test fixture',$6::uuid,$7::uuid
           FROM public.posted_gift_successors AS s WHERE s.tenant_id=$1 AND s.posted_gift_id=$2`,
        [side.tenant, gift, line, from, to, actor.user, actor.assignment],
      );
    }

    async function day(n: number) {
      return readText(
        readRow(
          (await db.query("SELECT (current_date - $1::int)::text AS d", [n]))
            .rows[0],
        ).d,
      );
    }

    async function figures(who: Staff, donorIds: string[] | null = null) {
      const rows = await readAs(
        who,
        donorIds
          ? `SELECT ${FIGURES} FROM public.missionary_own_partners($1::uuid[])`
          : `SELECT ${FIGURES} FROM public.missionary_own_partners()`,
        donorIds ? [donorIds] : [],
      );

      return new Map(
        rows.map((value) => {
          const row = partnerFigures(value);

          return [row.id, row];
        }),
      );
    }

    async function support(who: Staff) {
      const rows = await readAs(
        who,
        "SELECT COALESCE(sum(effective_amount_cents),0)::text AS cents FROM public.missionary_posted_effective_lines()",
      );

      return readText(readRow(rows[0]).cents);
    }

    async function downToBase() {
      await role(db, null);

      const laterDown = downBody(LATER_MIGRATION);
      expect(laterDown).toBeTruthy();
      await db.query(readText(laterDown));
      await db.query(readText(downBody()));
    }

    async function upFromBase() {
      await role(db, null);
      await db.query(upBody());
      await db.query(upBody(LATER_MIGRATION));
    }

    async function whole(who: Staff, donorIds: string[] | null = null) {
      const rows = await readAs(
        who,
        donorIds
          ? "SELECT * FROM public.missionary_own_partners($1::uuid[])"
          : "SELECT * FROM public.missionary_own_partners()",
        donorIds ? [donorIds] : [],
      );

      return new Map(rows.map((row) => [readRowId(row), row]));
    }

    const withoutId = (row: ReturnType<typeof readRow> | undefined) =>
      Object.fromEntries(
        Object.entries(row ?? {}).filter(([key]) => key !== "id"),
      );

    it("registers the helper owner-only and keeps every replaced function's signature, shape, marks, settings and grants", () =>
      inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS signature,
                  pg_get_userbyid(p.proowner) AS owner,
                  l.lanname,
                  p.provolatile AS volatility,
                  p.proparallel AS parallel,
                  p.prosecdef AS definer,
                  p.proconfig AS config,
                  p.proacl::text AS acl,
                  pg_get_function_arguments(p.oid) AS args,
                  pg_get_function_result(p.oid) AS result
             FROM pg_proc AS p
             JOIN pg_language AS l ON l.oid = p.prolang
            WHERE p.oid = ANY(ARRAY[to_regprocedure($1), to_regprocedure($2), to_regprocedure($3), to_regprocedure($4)])
            ORDER BY 1`,
          [HELPER, PARTNERS, PAGE, READER],
        );

        expect(rows).toEqual([
          {
            signature: "missionary_own_partners(uuid[],integer,integer)",
            owner: "postgres",
            lanname: "plpgsql",
            volatility: "s",
            parallel: "u",
            definer: true,
            config: ['search_path=""'],
            acl: OWNER_AND_AUTHENTICATED,
            args: "p_donor_ids uuid[] DEFAULT NULL::uuid[], p_limit integer DEFAULT NULL::integer, p_offset integer DEFAULT 0",
            result: PARTNER_RESULT,
          },
          {
            signature: "missionary_posted_effective_lines(date)",
            owner: "postgres",
            lanname: "plpgsql",
            volatility: "s",
            parallel: "u",
            definer: true,
            config: ['search_path=""', "plan_cache_mode=force_custom_plan"],
            acl: OWNER_AND_AUTHENTICATED,
            args: "p_date_from date DEFAULT NULL::date",
            result: READER_RESULT,
          },
          {
            signature:
              "missionary_posted_lines_page(date,date,uuid,integer,integer)",
            owner: "postgres",
            lanname: "plpgsql",
            volatility: "s",
            parallel: "u",
            definer: true,
            config: ['search_path=""', "plan_cache_mode=force_custom_plan"],
            acl: OWNER_AND_AUTHENTICATED,
            args: "p_from date DEFAULT NULL::date, p_after_date date DEFAULT NULL::date, p_after_gift_id uuid DEFAULT NULL::uuid, p_after_line integer DEFAULT NULL::integer, p_take integer DEFAULT 100",
            result: PAGE_RESULT,
          },
          {
            signature: "private.worker_visible_donor_ids(uuid,uuid[])",
            owner: "postgres",
            lanname: "sql",
            volatility: "s",
            parallel: "u",
            definer: false,
            config: ['search_path=""'],
            acl: "{postgres=X/postgres}",
            args: "p_tenant_id uuid, p_donor_ids uuid[]",
            result: "TABLE(donor_id uuid)",
          },
        ]);

        const { A } = await seedTwoTenants(db);
        const field = await workerMember(A);

        for (const [sql, columns] of [
          ["SELECT * FROM public.missionary_own_partners()", PARTNER_RESULT],
          [
            "SELECT * FROM public.missionary_own_partners(p_donor_ids => NULL, p_limit => 10, p_offset => 0)",
            PARTNER_RESULT,
          ],
          [
            "SELECT * FROM public.missionary_posted_effective_lines(p_date_from => NULL)",
            READER_RESULT,
          ],
          [
            "SELECT * FROM public.missionary_posted_lines_page(p_take => 10)",
            PAGE_RESULT,
          ],
        ] as const) {
          const res = await asCaller(
            db,
            field,
            `SELECT t.* FROM (VALUES (1)) AS v(x) LEFT JOIN LATERAL (${sql} LIMIT 0) AS t ON TRUE`,
          );

          expect(res.ok, `${sql}: ${res.message}`).toBe(true);
          expect(Object.keys(res.rows[0] ?? {}), sql).toEqual(
            columns
              .slice("TABLE(".length, -1)
              .split(", ")
              .map((column) => column.split(" ")[0]),
          );
        }

        for (const name of [
          "worker_visible_donor_ids",
          "worker_visible_donor_figures",
        ]) {
          await role(db, null);

          const overloads = readInteger(
            readRow(
              (
                await db.query(
                  `SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'private'::regnamespace AND proname = $1`,
                  [name],
                )
              ).rows[0],
            ).n,
          );

          expect(overloads, `private.${name} has one overload`).toBe(1);
        }

        for (const [fn, result] of [
          ["missionary_own_partners", PARTNER_RESULT],
          ["missionary_posted_effective_lines", READER_RESULT],
          ["missionary_posted_lines_page", PAGE_RESULT],
        ] as const) {
          await role(db, null);

          const names = readInteger(
            readRow(
              (
                await db.query(
                  `SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = $1`,
                  [fn],
                )
              ).rows[0],
            ).n,
          );

          expect(names, `${fn} has one overload`).toBe(1);
          expect(result).toMatch(/^TABLE\(/);
        }
      }));

    it("refuses the helper to anon, authenticated, service_role and tenant_guard, and hides a missing donor row and a null restriction answer", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const shown = await partner(A, { name: "Shown" });
        const restricted = await partner(A, { restricted: true });
        const otherOrg = await partner(B, { name: "Other organization" });
        const missing = randomUUID();

        for (const dbRole of [
          "anon",
          "authenticated",
          "service_role",
          "tenant_guard",
        ]) {
          await role(db, dbRole);

          const refused = await attempt(
            db,
            "SELECT * FROM private.worker_visible_donor_ids($1::uuid, $2::uuid[])",
            [A.tenant, [shown]],
          );

          await role(db, null);
          expect(refused, dbRole).toMatchObject({ ok: false, code: "42501" });
        }

        await role(db, null);

        const visible = async () =>
          (
            await db.query(
              "SELECT donor_id FROM private.worker_visible_donor_ids($1::uuid, $2::uuid[]) ORDER BY 1",
              [A.tenant, [shown, restricted, otherOrg, missing, null, shown]],
            )
          ).rows.map((row) => readText(readRow(row).donor_id));

        await expect(visible()).resolves.toEqual([shown]);

        await db.query("SAVEPOINT null_restriction_answer");
        await db.query(
          `CREATE OR REPLACE FUNCTION private.donor_is_restricted_by_id(p_tenant_id uuid, p_donor_id uuid)
           RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$ SELECT NULL::boolean $$`,
        );
        await expect(visible()).resolves.toEqual([]);
        await db.query("ROLLBACK TO SAVEPOINT null_restriction_answer");
        await db.query("RELEASE SAVEPOINT null_restriction_answer");

        await expect(visible()).resolves.toEqual([shown]);
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM private.worker_visible_donor_ids(NULL::uuid, $1::uuid[])",
                  [[shown]],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);
      }));

    it("keeps the page and the reader rows and order equal to their bodies at the base, an anonymous gift and a restricted donor included", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const field = await workerMember(A);
        const fee = await feeFund(db, A);
        const workerFund = await createFund(A, "Worker fund", field.worker);
        const otherFund = await createFund(A, "Other fund", null);
        const named = await partner(A, { worker: field.worker });
        const unnamed = await partner(A, { named: false });
        const restricted = await partner(A, { restricted: true });

        const split = await post(
          A,
          named,
          [
            { worker: field.worker, amount: 4200 },
            { fund: workerFund, amount: 1300 },
            { fund: fee, fee: true, amount: 160 },
          ],
          { day: 1 },
        );

        await entry(A, split.id, readText(split.lines[0]), -700);
        await post(A, unnamed, [{ fund: workerFund, amount: 2500 }], {
          day: 2,
        });
        await post(A, named, [{ worker: field.worker, amount: 900 }], {
          day: 2,
          anonymous: true,
        });
        await post(A, restricted, [{ worker: field.worker, amount: 6500 }], {
          day: 3,
        });

        const moved = await post(
          A,
          restricted,
          [{ fund: otherFund, amount: 800 }],
          {
            day: 4,
          },
        );

        await moveFund(
          A,
          moved.id,
          readText(moved.lines[0]),
          finance,
          otherFund,
          workerFund,
        );

        const read = async () => {
          const reader = await readAs(
            field,
            "SELECT * FROM public.missionary_posted_effective_lines()",
          );

          const page = await readAs(
            field,
            "SELECT * FROM public.missionary_posted_lines_page(NULL,NULL,NULL,NULL,1000)",
          );

          return { reader, page };
        };

        const live = await read();
        expect(live.reader).toHaveLength(6);
        expect(live.page).toHaveLength(6);

        await role(db, null);
        await db.query("SAVEPOINT base_bodies");
        await downToBase();

        const base = await read();
        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT base_bodies");
        await db.query("RELEASE SAVEPOINT base_bodies");

        expect(live.reader).toEqual(base.reader);
        expect(live.page).toEqual(base.page);
        expect(
          live.reader.filter((row) => row.donor_id === restricted),
        ).toEqual([]);
        expect(live.page.filter((row) => row.donor_id === null)).toHaveLength(
          3,
        );
      }));

    it("shows the designated figure and never the donor-paid fee: 100.00 with a 3.00 fee shows 100.00, a zero-fee control, partial reversal of each part, full reversal and reinstatement", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const field = await workerMember(A);
        const fee = await feeFund(db, A);

        const withFee = await partner(A, {
          worker: field.worker,
          name: "Fee",
        });

        const zeroFee = await partner(A, {
          worker: field.worker,
          name: "Zero",
        });

        const feeGift = await post(
          A,
          withFee,
          [
            { worker: field.worker, amount: 10_000 },
            { fund: fee, fee: true, amount: 300 },
          ],
          { day: 1 },
        );

        const zeroGift = await post(
          A,
          zeroFee,
          [{ worker: field.worker, amount: 10_000 }],
          { day: 2 },
        );

        const one = await day(1);
        const two = await day(2);

        const pick = async () => {
          const f = await figures(field);

          return [withFee, zeroFee].map((id) => {
            const row = readRow(f.get(id));

            return [
              row.total_given,
              row.first_gift_date,
              row.last_gift_date,
              row.last_gift_amount,
            ];
          });
        };

        await expect(pick()).resolves.toEqual([
          ["10000", one, `${one} 00:00:00`, "10000"],
          ["10000", two, `${two} 00:00:00`, "10000"],
        ]);
        await expect(support(field)).resolves.toBe("20000");

        await entry(A, feeGift.id, readText(feeGift.lines[1]), -100);
        expect((await pick())[0]).toEqual([
          "10000",
          one,
          `${one} 00:00:00`,
          "10000",
        ]);

        await entry(A, feeGift.id, readText(feeGift.lines[0]), -2500);
        expect((await pick())[0]).toEqual([
          "7500",
          one,
          `${one} 00:00:00`,
          "7500",
        ]);

        await entry(A, feeGift.id, readText(feeGift.lines[0]), -7500);
        await entry(A, feeGift.id, readText(feeGift.lines[1]), -200);
        await entry(A, zeroGift.id, readText(zeroGift.lines[0]), -10_000);
        await expect(pick()).resolves.toEqual([
          ["0", null, null, null],
          ["0", null, null, null],
        ]);
        await expect(support(field)).resolves.toBe("0");

        await entry(A, feeGift.id, readText(feeGift.lines[0]), 10_000);
        await entry(A, feeGift.id, readText(feeGift.lines[1]), 300);
        expect((await pick())[0]).toEqual([
          "10000",
          one,
          `${one} 00:00:00`,
          "10000",
        ]);
      }));

    it("counts a line in the figures only while its current target is this worker: corrected out it leaves, corrected back it returns, corrected in it counts", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const field = await workerMember(A);
        const workerFund = await createFund(A, "Worker fund", field.worker);
        const otherFund = await createFund(A, "Other fund", null);
        const giver = await partner(A, { worker: field.worker });

        const stays = await post(
          A,
          giver,
          [{ fund: workerFund, amount: 1500 }],
          {
            day: 5,
          },
        );

        const moves = await post(
          A,
          giver,
          [{ fund: workerFund, amount: 2200 }],
          {
            day: 2,
          },
        );

        const comesIn = await post(
          A,
          giver,
          [{ fund: otherFund, amount: 700 }],
          {
            day: 1,
          },
        );

        const pick = async () => {
          const row = readRow((await figures(field)).get(giver));

          return [row.total_given, row.last_gift_date, row.last_gift_amount];
        };

        await expect(pick()).resolves.toEqual([
          "3700",
          `${await day(2)} 00:00:00`,
          "2200",
        ]);
        expect(stays.id).toBeTruthy();

        await moveFund(
          A,
          moves.id,
          readText(moves.lines[0]),
          finance,
          workerFund,
          otherFund,
        );
        await expect(pick()).resolves.toEqual([
          "1500",
          `${await day(5)} 00:00:00`,
          "1500",
        ]);

        await moveFund(
          A,
          moves.id,
          readText(moves.lines[0]),
          finance,
          otherFund,
          workerFund,
        );
        await expect(pick()).resolves.toEqual([
          "3700",
          `${await day(2)} 00:00:00`,
          "2200",
        ]);

        await moveFund(
          A,
          comesIn.id,
          readText(comesIn.lines[0]),
          finance,
          otherFund,
          workerFund,
        );
        await expect(pick()).resolves.toEqual([
          "4400",
          `${await day(1)} 00:00:00`,
          "700",
        ]);
      }));

    it("counts protected money in the worker's support but gives it no named figure, row or date: an anonymous gift and a restricted donor read like a partner with no gift", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const field = await workerMember(A);

        const named = await partner(A, {
          worker: field.worker,
          name: "Named",
        });

        const anonOnly = await partner(A, {
          worker: field.worker,
          name: "Anon",
        });

        const noGifts = await partner(A, {
          worker: field.worker,
          name: "None",
        });

        const restricted = await partner(A, {
          worker: field.worker,
          restricted: true,
        });

        const withheldOwn = await partner(A, {
          worker: field.worker,
          named: false,
        });

        const restrictedElsewhere = await partner(A, { restricted: true });
        const namedElsewhere = await partner(A, { name: "Elsewhere" });
        const anonElsewhere = await partner(A, { name: "Anon elsewhere" });

        await role(db, null);
        await db.query(
          "UPDATE public.donors SET created_at = '2026-01-01T00:00:00Z' WHERE id = ANY($1::uuid[])",
          [[restricted, withheldOwn]],
        );

        await post(A, named, [{ worker: field.worker, amount: 3000 }], {
          day: 3,
        });
        await post(A, named, [{ worker: field.worker, amount: 1100 }], {
          day: 1,
          anonymous: true,
        });
        await post(A, anonOnly, [{ worker: field.worker, amount: 4500 }], {
          day: 2,
          anonymous: true,
        });
        await post(A, restricted, [{ worker: field.worker, amount: 6500 }], {
          day: 4,
        });
        await post(
          A,
          restrictedElsewhere,
          [{ worker: field.worker, amount: 800 }],
          { day: 5 },
        );
        await post(A, namedElsewhere, [{ worker: field.worker, amount: 250 }], {
          day: 6,
        });

        await post(A, anonElsewhere, [{ worker: field.worker, amount: 350 }], {
          day: 7,
          anonymous: true,
        });

        await expect(support(field)).resolves.toBe("16500");

        const roster = await figures(field);
        expect([...roster.keys()].sort()).toEqual(
          [named, anonOnly, noGifts, restricted, withheldOwn].sort(),
        );

        const everything = await whole(field);
        expect(
          withoutId(everything.get(restricted)),
          "a restricted own partner with gifts reads in every column but the id like a withheld own partner with no gift",
        ).toEqual(withoutId(everything.get(withheldOwn)));
        expect(Object.keys(withoutId(everything.get(restricted)))).toHaveLength(
          34,
        );

        expect(roster.get(named)).toMatchObject({
          total_given: "3000",
          first_gift_date: await day(3),
          last_gift_date: `${await day(3)} 00:00:00`,
          last_gift_amount: "3000",
          name: "Named",
          named_to_worker: true,
        });

        const figureColumns = (figure: Figures | undefined) => {
          const row = readRow(figure);

          return [
            row.total_given,
            row.first_gift_date,
            row.last_gift_date,
            row.last_gift_amount,
          ];
        };

        expect(figureColumns(roster.get(anonOnly))).toEqual(
          figureColumns(roster.get(noGifts)),
        );
        expect(figureColumns(roster.get(noGifts))).toEqual([
          "0",
          null,
          null,
          null,
        ]);
        expect(figureColumns(roster.get(restricted))).toEqual(
          figureColumns(roster.get(noGifts)),
        );
        expect(roster.get(restricted)).toMatchObject({
          name: null,
          named_to_worker: false,
          donor_is_restricted_party: null,
        });

        const asked = await figures(field, [
          named,
          anonOnly,
          restricted,
          restrictedElsewhere,
          namedElsewhere,
          anonElsewhere,
        ]);

        expect([...asked.keys()].sort()).toEqual(
          [named, anonOnly, restricted, namedElsewhere].sort(),
        );
        expect(asked.has(restrictedElsewhere)).toBe(false);
        expect(
          asked.has(anonElsewhere),
          "a donor outside the ministry whose only gift to this worker is anonymous gets no row by id",
        ).toBe(false);
        expect(figureColumns(asked.get(namedElsewhere))).toEqual([
          null,
          null,
          null,
          null,
        ]);
        expect(asked.get(named)).toMatchObject({ total_given: "3000" });
      }));

    it("takes the last gift amount from the gift with the higher id on a same-day tie, and sums a gift split over two lines to one worker without its fee", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const field = await workerMember(A);
        const second = await workerMember(A);
        const fee = await feeFund(db, A);
        const workerFund = await createFund(A, "Worker fund", field.worker);

        const tied = await partner(A, {
          worker: field.worker,
          name: "Tied",
        });

        const split = await partner(A, {
          worker: field.worker,
          name: "Split",
        });

        const lower = "00000000-0000-4000-8000-000000000001";
        const higher = "ffffffff-ffff-4fff-bfff-fffffffffffe";

        await post(A, tied, [{ worker: field.worker, amount: 900 }], {
          day: 3,
          id: lower,
        });
        await post(A, tied, [{ worker: field.worker, amount: 400 }], {
          day: 3,
          id: higher,
        });
        await post(A, tied, [{ worker: field.worker, amount: 5000 }], {
          day: 9,
        });

        await post(
          A,
          split,
          [
            { worker: field.worker, amount: 3000 },
            { fund: workerFund, amount: 1200 },
            { fund: fee, fee: true, amount: 300 },
          ],
          { day: 2 },
        );

        const roster = await figures(field);
        const three = await day(3);
        const two = await day(2);

        expect(
          roster.get(tied),
          "two gifts on the same last day: the gift with the higher id gives the last amount",
        ).toMatchObject({
          total_given: "6300",
          first_gift_date: await day(9),
          last_gift_date: `${three} 00:00:00`,
          last_gift_amount: "400",
        });
        expect(roster.get(split)).toMatchObject({
          total_given: "4200",
          first_gift_date: two,
          last_gift_date: `${two} 00:00:00`,
          last_gift_amount: "4200",
        });
        await expect(support(field)).resolves.toBe("10500");
        expect((await figures(second)).size).toBe(0);
      }));

    it("scopes the partner figures to the caller's worker and organization and refuses anon, service_role, a donor, staff with no worker and a revoked worker with 42501", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const first = await workerMember(A);
        const second = await workerMember(A);

        const shared = await partner(A, {
          worker: first.worker,
          name: "Shared",
        });

        const secondOwn = await partner(A, {
          worker: second.worker,
          name: "Own",
        });

        await post(A, shared, [{ worker: first.worker, amount: 1200 }], {
          day: 1,
        });
        await post(A, shared, [{ worker: second.worker, amount: 3400 }], {
          day: 2,
        });
        await post(A, secondOwn, [{ worker: second.worker, amount: 500 }], {
          day: 3,
        });

        const firstRoster = await figures(first);
        expect([...firstRoster.keys()]).toEqual([shared]);
        expect(readRow(firstRoster.get(shared)).total_given).toBe("1200");

        const secondRoster = await figures(second);
        expect([...secondRoster.keys()]).toEqual([secondOwn]);
        expect(readRow(secondRoster.get(secondOwn)).total_given).toBe("500");
        expect(
          (await figures(second, [shared])).get(shared),
          "private.donor_named_to_worker names a donor only to the worker of their own ministry, so the first worker's partner is not named to the second",
        ).toMatchObject({
          total_given: null,
          named_to_worker: false,
        });

        const login = randomUUID();
        await role(db, null);
        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [login, uniqueEmail("two-org-worker")],
        );

        const inA = await workerForUser(A, login, "Worker in A");
        const inB = await workerForUser(B, login, "Worker in B");
        const partnerA = await partner(A, { worker: inA.worker });
        const partnerB = await partner(B, { worker: inB.worker });
        await post(A, partnerA, [{ worker: inA.worker, amount: 2100 }], {
          day: 1,
        });
        await post(B, partnerB, [{ worker: inB.worker, amount: 4300 }], {
          day: 1,
        });

        const rosterA = await figures(inA);
        const rosterB = await figures(inB);
        expect(
          [...rosterA.entries()].map(([id, r]) => [id, r.total_given]),
        ).toEqual([[partnerA, "2100"]]);
        expect(
          [...rosterB.entries()].map(([id, r]) => [id, r.total_given]),
        ).toEqual([[partnerB, "4300"]]);
        expect((await figures(inA, [partnerB])).size).toBe(0);

        const giver = await member(A, "donor");
        const finance = await staff(db, A, "finance");
        const revoked = await workerMember(A);
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET revoked_at = now() WHERE id = $1",
          [revoked.assignment],
        );

        for (const [label, who] of [
          ["donor", giver],
          ["staff with no worker", finance],
          ["revoked worker", revoked],
        ] as const) {
          const refused = await asCaller(
            db,
            who,
            "SELECT * FROM public.missionary_own_partners()",
          );

          expect(refused, label).toMatchObject({ ok: false, code: "42501" });
        }

        for (const dbRole of ["anon", "service_role"]) {
          await role(db, dbRole);

          const refused = await attempt(
            db,
            "SELECT * FROM public.missionary_own_partners()",
          );

          await role(db, null);
          expect(refused, dbRole).toMatchObject({ ok: false, code: "42501" });
        }
      }));

    it("Down restores the base replay's definitions, owners, settings and grants and drops the helper; Up applies again", () =>
      inTx(db, async () => {
        const state = async () => {
          const { rows } = await db.query(
            `SELECT p.oid::regprocedure::text AS signature,
                    md5(pg_get_functiondef(p.oid)) AS digest,
                    pg_get_userbyid(p.proowner) AS owner,
                    p.proconfig AS config,
                    p.proacl::text AS acl,
                    p.provolatile AS volatility,
                    p.proparallel AS parallel,
                    p.prosecdef AS definer
               FROM pg_proc AS p
              WHERE p.oid = ANY(ARRAY[to_regprocedure($1), to_regprocedure($2), to_regprocedure($3)])
              ORDER BY 1`,
            [PARTNERS, READER, PAGE],
          );

          const helper = readBoolean(
            readRow(
              (
                await db.query(
                  "SELECT to_regprocedure($1) IS NOT NULL AS present",
                  [HELPER],
                )
              ).rows[0],
            ).present,
          );

          return { functions: rows, helper };
        };

        await role(db, null);
        const live = await state();
        expect(live.helper).toBe(true);

        await downToBase();
        await expect(state()).resolves.toEqual({
          functions: BASE_CATALOG,
          helper: false,
        });

        await upFromBase();
        await expect(state()).resolves.toEqual(live);
      }));
  },
);
