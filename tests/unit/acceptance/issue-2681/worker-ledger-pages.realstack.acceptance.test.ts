import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { z } from "zod";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { fixtureSessionId } from "../shared/provider-session";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  feeFund,
  giftIntake,
  inTx,
  paymentIntent,
  person,
  recordReference,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  uniqueEmail,
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";
import {
  readInteger,
  readPostedLines,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";

const MIGRATION =
  "supabase/migrations/20270188010000_al2681_worker_ledger_pages.sql";

const LATER_MIGRATION =
  "supabase/migrations/20270194010000_al2681_worker_partner_figures.sql";

const NEWEST_MIGRATION =
  "supabase/migrations/20270200010000_al2681_worker_hidden_donor_rules.sql";

const PREDECESSOR_MIGRATION =
  "supabase/migrations/20270138010000_wp4b_wave2a_portals.sql";

const WORKER_PAGE =
  "public.missionary_posted_lines_page(date,date,uuid,integer,integer)";

const WORKER_READER = "public.missionary_posted_effective_lines(date)";

const REPLAY = "private.historic_designated_balances(uuid,uuid)";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const SHARED_COLUMNS =
  "tenant_id, posted_gift_id, fund_id, missionary_id, legal_entity_id, donor_id, is_anonymous, gift_date, currency, effective_amount_cents, recorded_outside_asym";

const PAGE_RESULT =
  "TABLE(tenant_id uuid, posted_gift_id uuid, fund_id uuid, missionary_id uuid, legal_entity_id uuid, donor_id uuid, gift_date date, currency text, effective_amount_cents bigint, recorded_outside_asym boolean, posted_gift_line_id uuid, line_number integer, designation text, is_anonymous boolean, is_void boolean)";

const READER_RESULT =
  "TABLE(tenant_id uuid, posted_gift_id uuid, donation_id uuid, fund_id uuid, missionary_id uuid, legal_entity_id uuid, donor_id uuid, is_anonymous boolean, gift_date date, currency text, effective_amount_cents bigint, fee_cover_amount_cents bigint, recorded_outside_asym boolean, posted_at timestamp with time zone)";

function between(sql: string, start: string, end: string) {
  const from = sql.indexOf(start);
  const to = sql.indexOf(end, from);

  if (from === -1 || to < from) {
    throw new Error(`Missing ${start}`);
  }

  return sql.slice(from, to + end.length);
}

const predecessorSql = between(
  readFileSync(PREDECESSOR_MIGRATION, "utf-8"),
  "CREATE OR REPLACE FUNCTION public.missionary_posted_effective_lines(",
  "$$;",
);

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

const planSchema = z.looseObject({
  "Node Type": z.string(),
  "Relation Name": z.string().optional(),
  "Index Name": z.string().optional(),
  "Actual Rows": z.number(),
  "Actual Loops": z.number(),
  "Rows Removed by Filter": z.number().optional(),
  "Rows Removed by Index Recheck": z.number().optional(),
  "Index Cond": z.string().optional(),
  "Recheck Cond": z.string().optional(),
  Filter: z.string().optional(),
  get Plans() {
    return z.array(planSchema).optional();
  },
});

type Plan = z.infer<typeof planSchema>;

function nodes(plan: Plan): Plan[] {
  return [plan, ...(plan.Plans ?? []).flatMap(nodes)];
}

function keyedByGift(scan: Plan) {
  const keys =
    scan["Index Cond"] ??
    scan.Plans?.map((child) => child["Index Cond"]).find(Boolean) ??
    "";

  return /\btenant_id\b/.test(keys) && /\bposted_gift_id\b/.test(keys);
}

function indexName(scan: Plan) {
  const bitmapIndex = scan.Plans?.find(
    (child) => child["Node Type"] === "Bitmap Index Scan",
  );

  return scan["Index Name"] ?? bitmapIndex?.["Index Name"];
}

function keyedByWorkerOrFund(scan: Plan) {
  const keys =
    scan["Index Cond"] ??
    scan.Plans?.map((child) => child["Index Cond"]).find(Boolean) ??
    "";

  const name = indexName(scan);

  const byMissionary =
    name === "posted_gift_lines_tenant_missionary_idx" &&
    /\btenant_id\b/.test(keys) &&
    /\bmissionary_id\b/.test(keys);

  const byFund =
    name === "posted_gift_lines_tenant_fund_idx" &&
    /\btenant_id\b/.test(keys) &&
    /\bfund_id\b/.test(keys);

  return byMissionary || byFund;
}

type Allocation = {
  fund?: string;
  worker?: string;
  fee?: boolean;
  amount: number;
};

const pageRow = z.looseObject({
  tenant_id: z.string(),
  posted_gift_id: z.string(),
  fund_id: z.string().nullable(),
  missionary_id: z.string().nullable(),
  legal_entity_id: z.string(),
  donor_id: z.string().nullable(),
  gift_date: z.string(),
  currency: z.string(),
  effective_amount_cents: z.string(),
  recorded_outside_asym: z.boolean(),
  posted_gift_line_id: z.string(),
  line_number: z.int(),
  designation: z.string().nullable(),
  is_anonymous: z.boolean(),
  is_void: z.boolean(),
});

type PageRow = z.infer<typeof pageRow>;

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 worker keyset posted-ledger line pages and custom plans",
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

    async function linkedWorkerForUser(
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

    async function createFund(
      side: Side,
      name: string,
      workerId: string | null = null,
    ) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.funds(tenant_id, legal_entity_id, name, missionary_id, public_visibility)
           VALUES($1, $2, $3, $4, 'direct_link_only') RETURNING id`,
            [side.tenant, side.entity, name, workerId],
          )
        ).rows[0],
      );
    }

    async function post(
      side: Side,
      donor: string,
      allocations: Allocation[],
      options: {
        kind: "linked" | "manual" | "imported";
        day: number;
        anonymous?: boolean;
      },
    ) {
      const imported = options.kind === "imported";
      const amount = allocations.reduce((sum, a) => sum + a.amount, 0);

      const feeCents = allocations
        .filter((a) => a.fee)
        .reduce((sum, a) => sum + a.amount, 0);

      const donation =
        options.kind === "linked"
          ? (
              await giftIntake(db, side, {
                contact: null,
                anonymous: options.anonymous ?? false,
                lines: allocations.map((a) => ({
                  fund: a.fund,
                  missionary: a.worker,
                  fee: a.fee,
                  amount: a.amount,
                })),
              })
            ).donationId
          : null;

      const id = randomUUID();
      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gifts(id,tenant_id,donation_id,source_occurrence_key,posting_kind,donor_id,
           legal_entity_id,amount,fee_cover_amount_cents,currency,gift_date,recorded_outside_asym,import_batch_id,
           receipt_eligibility,receipt_ineligibility_reason,posted_by_mode,is_anonymous)
         VALUES($1,$2,$3,$1::uuid::text,$4,$5,$6,$7,$8,'usd',current_date-$9::int,$10,$11,$12,$12,$13,$14)`,
        [
          id,
          side.tenant,
          donation,
          imported ? "import" : "manual",
          donor,
          side.entity,
          amount,
          feeCents,
          options.day,
          imported,
          imported ? randomUUID() : null,
          imported ? "recorded_outside_asym" : "issuer_tax_id_missing",
          imported ? "import" : "human",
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
        donation,
        lines: readPostedLines(rows)
          .sort((a, b) => a.line_number - b.line_number)
          .map((row) => row.id),
      };
    }

    async function entry(
      side: Side,
      gift: string,
      line: string | null,
      cents: number,
      kind = cents < 0 ? "refund_reversal" : "refund_reinstatement",
    ) {
      if (line === null) {
        await allowOlderEntriesWithoutLine(db);
      }

      clock += 1;

      await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
           currency,entry_kind,amount_delta_cents,source_key,created_at,effective_at)
         VALUES($1,$2,$3,$4,'usd',$5,$6,gen_random_uuid()::text,
           now()+make_interval(secs=>$7),now()+make_interval(secs=>$7))`,
        [side.tenant, gift, line, side.entity, kind, cents, clock],
      );
    }

    async function successor(
      side: Side,
      gift: string,
      actor: Staff,
      action: string,
      values: {
        line?: string;
        from?: string;
        fund?: string;
        designation?: string;
        anonymous?: boolean;
      } = {},
    ) {
      await db.query(
        `INSERT INTO public.posted_gift_successors(tenant_id,posted_gift_id,revision,previous_id,command_id,
           command_digest,action,posted_gift_line_id,previous_fund_id,fund_id,designation,is_anonymous,reason,
           actor_user_id,actor_assignment_id)
         SELECT $1::uuid,$2::uuid,COALESCE(max(s.revision),0)+1,(array_agg(s.id ORDER BY s.revision DESC))[1],
           gen_random_uuid(),decode(repeat('02',32),'hex'),$3::text,$4::uuid,$5::uuid,$6::uuid,$7::text,
           $8::boolean,'Worker ledger page test fixture',$9::uuid,$10::uuid
           FROM public.posted_gift_successors AS s WHERE s.tenant_id=$1 AND s.posted_gift_id=$2`,
        [
          side.tenant,
          gift,
          action,
          values.line ?? null,
          values.from ?? null,
          values.fund ?? null,
          values.designation ?? null,
          values.anonymous ?? null,
          actor.user,
          actor.assignment,
        ],
      );
    }

    async function walkWorkerPages(
      who: Staff,
      fromDate: string | null,
      take: number,
    ) {
      const collected: PageRow[] = [];
      const pageSizes: number[] = [];
      let afterDate: string | null = null;
      let afterGift: string | null = null;
      let afterLine: number | null = null;

      for (let guard = 0; guard < 200; guard += 1) {
        const rows = z.array(pageRow).parse(
          await readAs(
            who,
            `SELECT tenant_id, posted_gift_id, fund_id, missionary_id, legal_entity_id, donor_id,
                  gift_date::text AS gift_date, currency, effective_amount_cents::text AS effective_amount_cents,
                  recorded_outside_asym, posted_gift_line_id, line_number, designation, is_anonymous, is_void
             FROM public.missionary_posted_lines_page($1,$2,$3,$4,$5)`,
            [fromDate, afterDate, afterGift, afterLine, take],
          ),
        );

        pageSizes.push(rows.length);
        collected.push(...rows);

        if (rows.length < take) {
          return { rows: collected, pageSizes };
        }

        const last = rows.at(-1);

        if (!last) {
          throw new TypeError("Expected a cursor on a full page");
        }

        afterDate = last.gift_date;
        afterGift = last.posted_gift_id;
        afterLine = last.line_number;
      }

      throw new Error("Keyset walk exceeded safety guard");
    }

    function assertStrictlyDescending(rows: PageRow[]) {
      const seen = new Set<string>();

      let prev: PageRow | undefined;

      for (const [i, cur] of rows.entries()) {
        const key = `${cur.posted_gift_id}:${cur.line_number}`;
        expect(seen.has(key), `duplicate ${key}`).toBe(false);
        seen.add(key);

        if (!prev) {
          prev = cur;
          continue;
        }

        const ordered =
          prev.gift_date > cur.gift_date ||
          (prev.gift_date === cur.gift_date &&
            (prev.posted_gift_id > cur.posted_gift_id ||
              (prev.posted_gift_id === cur.posted_gift_id &&
                prev.line_number > cur.line_number)));

        expect(ordered, `order violation at ${i}`).toBe(true);

        prev = cur;
      }
    }

    function assertNoShortMiddlePage(pageSizes: number[], take: number) {
      for (let i = 0; i < pageSizes.length - 1; i += 1) {
        expect(pageSizes[i], `middle page ${i}`).toBe(take);
      }
    }

    async function replayCalls() {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT COALESCE(sum(calls),0)::int AS calls FROM pg_catalog.pg_stat_xact_user_functions
          WHERE funcid = pg_catalog.to_regprocedure($1)`,
        [REPLAY],
      );

      return readInteger(readRow(rows[0]).calls);
    }

    async function seedDecoyGifts(side: Side, donor: string, count: number) {
      await role(db, null);
      await db.query("SET LOCAL plan_cache_mode='force_custom_plan'");
      await db.query(
        `WITH gifts AS (
           INSERT INTO public.posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
             amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
           SELECT $1,gen_random_uuid()::text,'manual',$2,$3,1050,'usd',current_date-40-(n%30),
             'issuer_tax_id_missing','issuer_tax_id_missing','human'
             FROM generate_series(1,$5::int) AS n RETURNING id
         ), lines AS (
           INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
           SELECT $1,id,$3,'usd',1,$4,1050 FROM gifts RETURNING id,posted_gift_id
         )
         INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
           currency,entry_kind,amount_delta_cents,source_key)
         SELECT $1,posted_gift_id,id,$3,'usd','refund_reversal',-5,'decoy-entry' FROM lines`,
        [side.tenant, donor, side.entity, side.fund, count],
      );
      await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
      await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);
      await db.query("RESET plan_cache_mode");
      await db.query(
        "ANALYZE public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries, public.posted_gift_successors, public.funds",
      );
    }

    async function withPreparedSession<T>(
      who: Staff,
      fn: () => Promise<T>,
    ): Promise<T> {
      await role(db, null);

      const sessionId = await fixtureSessionId(
        db,
        "authenticated",
        who.user,
        who.tenant,
      );

      await db.query(
        `SELECT set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true),
                set_config('app.current_tenant_id', '', true)`,
        [
          JSON.stringify({
            session_id: sessionId,
            sub: who.user,
            role: "authenticated",
          }),
          JSON.stringify({
            "x-asym-tenant": who.tenant,
            "x-asym-assignment": who.assignment,
          }),
        ],
      );
      await role(db, "authenticated");
      await db.query("SAVEPOINT prep_worker_sp");

      try {
        const result = await fn();
        await role(db, null);
        await db.query("RELEASE SAVEPOINT prep_worker_sp");

        return result;
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT prep_worker_sp");
        await db.query("RELEASE SAVEPOINT prep_worker_sp");
        throw error;
      } finally {
        await role(db, null);
        await db.query("DEALLOCATE ALL");
        await db.query(
          "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true), set_config('app.current_tenant_id', '', true)",
        );
      }
    }

    it("registers missionary_posted_lines_page and missionary_posted_effective_lines with exact marks, owner, custom plan config and ACLs", () =>
      inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS signature,
                  pg_get_userbyid(p.proowner) AS owner,
                  l.lanname,
                  p.provolatile,
                  p.proparallel,
                  p.prosecdef,
                  p.proconfig,
                  p.proacl::text AS acl,
                  pg_get_function_arguments(p.oid) AS args,
                  pg_get_function_result(p.oid) AS result
             FROM pg_proc AS p
             JOIN pg_language AS l ON l.oid = p.prolang
            WHERE p.oid = ANY(ARRAY[to_regprocedure($1), to_regprocedure($2)])
            ORDER BY array_position(ARRAY[to_regprocedure($1), to_regprocedure($2)]::oid[], p.oid)`,
          [WORKER_PAGE, WORKER_READER],
        );

        const customConfig = [
          'search_path=""',
          "plan_cache_mode=force_custom_plan",
        ];

        expect(rows).toEqual([
          {
            signature:
              "missionary_posted_lines_page(date,date,uuid,integer,integer)",
            owner: "postgres",
            lanname: "plpgsql",
            provolatile: "s",
            proparallel: "u",
            prosecdef: true,
            proconfig: customConfig,
            acl: "{postgres=X/postgres,authenticated=X/postgres}",
            args: "p_from date DEFAULT NULL::date, p_after_date date DEFAULT NULL::date, p_after_gift_id uuid DEFAULT NULL::uuid, p_after_line integer DEFAULT NULL::integer, p_take integer DEFAULT 100",
            result: PAGE_RESULT,
          },
          {
            signature: "missionary_posted_effective_lines(date)",
            owner: "postgres",
            lanname: "plpgsql",
            provolatile: "s",
            proparallel: "u",
            prosecdef: true,
            proconfig: customConfig,
            acl: "{postgres=X/postgres,authenticated=X/postgres}",
            args: "p_date_from date DEFAULT NULL::date",
            result: READER_RESULT,
          },
        ]);
      }));

    it("proves parity with missionary_posted_effective_lines, corrected-out targets, ties at every take, and the designated-only support rule", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giverA = await member(A, "donor");
        const giverB = await member(A, "donor");
        const fieldA = await workerMember(A);
        const fieldB = await workerMember(A);
        const fee = await feeFund(db, A);
        const orgFund2 = await createFund(A, "Second Org Fund");

        const workerAFund1 = await createFund(
          A,
          "Worker A Support",
          fieldA.worker,
        );

        const workerAFund2 = await createFund(
          A,
          "Worker A Outreach",
          fieldA.worker,
        );

        const workerBFund = await createFund(
          A,
          "Worker B Support",
          fieldB.worker,
        );

        const donorA = readText(giverA.donor);
        const donorB = readText(giverB.donor);
        const workerA = fieldA.worker;

        const split = await post(
          A,
          donorA,
          [
            { fund: A.fund, amount: 6150 },
            { worker: workerA, amount: 4250 },
            { fund: fee, fee: true, amount: 315 },
          ],
          { kind: "linked", day: 1 },
        );

        await entry(A, split.id, readText(split.lines[1]), -250);
        await entry(A, split.id, readText(split.lines[2]), -105);

        const movedOutBetween1 = await post(
          A,
          donorA,
          [{ worker: workerA, amount: 2815 }],
          { kind: "linked", day: 2 },
        );

        await successor(A, movedOutBetween1.id, finance, "fund_correction", {
          line: movedOutBetween1.lines[0],
          fund: orgFund2,
        });

        const sameDayMultiLine = await post(
          A,
          donorA,
          [
            { worker: workerA, amount: 2100 },
            { fund: workerAFund1, amount: 1500 },
            { fund: workerAFund2, amount: 900 },
            { fund: fee, fee: true, amount: 150 },
          ],
          { kind: "manual", day: 3 },
        );

        await post(
          A,
          donorB,
          [
            { fund: workerAFund1, amount: 3415 },
            { fund: orgFund2, amount: 1895 },
          ],
          { kind: "manual", day: 3 },
        );

        const movedFundOutBetween2 = await post(
          A,
          donorB,
          [{ fund: workerAFund1, amount: 1925 }],
          { kind: "linked", day: 4 },
        );

        await successor(
          A,
          movedFundOutBetween2.id,
          finance,
          "fund_correction",
          {
            line: movedFundOutBetween2.lines[0],
            from: workerAFund1,
            fund: orgFund2,
          },
        );

        const disputed = await post(
          A,
          donorA,
          [{ worker: workerA, amount: 4125 }],
          { kind: "linked", day: 5 },
        );

        await entry(
          A,
          disputed.id,
          readText(disputed.lines[0]),
          -4125,
          "dispute_reversal",
        );
        const disputePi = paymentIntent();
        await recordReference(db, readText(disputed.donation), disputePi);

        const disputeEvent = await storeEvent(db, A, {
          pi: disputePi,
          amount: 4125,
          type: "charge.dispute.closed",
        });

        await role(db, null);
        await db.query(
          `INSERT INTO public.gift_disputes(tenant_id, donation_id, provider_account_ref, livemode,
             payment_intent_id, dispute_id, amount_cents, gift_cents, currency, status, loss_posted, last_event_id, observed_at)
           VALUES($1, $2, $3, false, $4, $5, 4125, 4125, 'usd', 'lost', true, $6, now())`,
          [
            A.tenant,
            disputed.donation,
            A.account,
            disputePi,
            `dp_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
            disputeEvent.id,
          ],
        );

        const movedIn = await post(
          A,
          donorB,
          [{ fund: A.fund, amount: 4435 }],
          {
            kind: "linked",
            day: 6,
          },
        );

        await successor(A, movedIn.id, finance, "fund_correction", {
          line: movedIn.lines[0],
          from: A.fund,
          fund: workerAFund1,
        });

        const movedOutAndBack = await post(
          A,
          donorA,
          [{ fund: workerAFund1, amount: 3655 }],
          { kind: "linked", day: 7 },
        );

        await successor(A, movedOutAndBack.id, finance, "fund_correction", {
          line: movedOutAndBack.lines[0],
          from: workerAFund1,
          fund: orgFund2,
        });
        await successor(A, movedOutAndBack.id, finance, "fund_correction", {
          line: movedOutAndBack.lines[0],
          from: orgFund2,
          fund: workerAFund1,
        });

        const movedToB = await post(
          A,
          donorB,
          [{ fund: workerAFund1, amount: 2295 }],
          { kind: "linked", day: 8 },
        );

        await successor(A, movedToB.id, finance, "fund_correction", {
          line: movedToB.lines[0],
          from: workerAFund1,
          fund: workerBFund,
        });

        const anonGift = await post(
          A,
          donorA,
          [{ fund: workerAFund1, amount: 1735 }],
          { kind: "linked", day: 9, anonymous: true },
        );

        const voided = await post(
          A,
          donorA,
          [
            { fund: workerAFund1, amount: 6120 },
            { fund: fee, fee: true, amount: 210 },
          ],
          { kind: "imported", day: 10 },
        );

        await successor(A, voided.id, finance, "imported_void");
        await entry(A, voided.id, null, -6330, "correction_delta");

        const fromDate = readText(
          readRow(
            (await db.query("SELECT (current_date - 7)::text AS d")).rows[0],
          ).d,
        );

        for (const dateFilter of [null, fromDate]) {
          const liveReader = await readAs(
            fieldA,
            `SELECT * FROM public.missionary_posted_effective_lines($1)`,
            [dateFilter],
          );

          await db.query("SAVEPOINT prior_worker_reader");
          await role(db, null);
          await db.query(predecessorSql);

          const priorReader = await readAs(
            fieldA,
            `SELECT * FROM public.missionary_posted_effective_lines($1)`,
            [dateFilter],
          );

          await role(db, null);
          await db.query("ROLLBACK TO SAVEPOINT prior_worker_reader");
          await db.query("RELEASE SAVEPOINT prior_worker_reader");
          expect(liveReader).toEqual(priorReader);

          const full = await walkWorkerPages(fieldA, dateFilter, 100);
          assertStrictlyDescending(full.rows);
          expect(full.rows).toHaveLength(liveReader.length);

          for (let take = 1; take <= full.rows.length; take += 1) {
            const paged = await walkWorkerPages(fieldA, dateFilter, take);
            assertStrictlyDescending(paged.rows);
            assertNoShortMiddlePage(paged.pageSizes, take);
            expect(paged.rows, `take=${take}`).toEqual(full.rows);
          }

          await readAs(
            fieldA,
            `CREATE TEMP TABLE worker_expected AS
             SELECT ${SHARED_COLUMNS}
               FROM public.missionary_posted_effective_lines($1)`,
            [dateFilter],
          );

          await role(db, null);

          const diff = (
            await db.query(
              `WITH paged AS (
                 SELECT tenant_id, posted_gift_id, fund_id, missionary_id, legal_entity_id, donor_id,
                        is_anonymous, gift_date::date AS gift_date, currency,
                        effective_amount_cents::bigint AS effective_amount_cents, recorded_outside_asym
                   FROM jsonb_to_recordset($1::jsonb) AS r(
                     tenant_id uuid, posted_gift_id uuid, fund_id uuid, missionary_id uuid,
                     legal_entity_id uuid, donor_id uuid, is_anonymous boolean, gift_date text,
                     currency text, effective_amount_cents text, recorded_outside_asym boolean
                   )
               )
               (TABLE paged EXCEPT ALL TABLE worker_expected)
               UNION ALL
               (TABLE worker_expected EXCEPT ALL TABLE paged)`,
              [JSON.stringify(full.rows)],
            )
          ).rows;

          await db.query("DROP TABLE worker_expected");
          expect(diff).toEqual([]);
        }

        const allWorkerA = (await walkWorkerPages(fieldA, null, 2)).rows;
        const giftIdsA = new Set(allWorkerA.map((r) => r.posted_gift_id));
        expect(giftIdsA.has(movedOutBetween1.id)).toBe(false);
        expect(giftIdsA.has(movedFundOutBetween2.id)).toBe(false);
        expect(giftIdsA.has(movedToB.id)).toBe(false);
        expect(giftIdsA.has(movedIn.id)).toBe(true);
        expect(giftIdsA.has(movedOutAndBack.id)).toBe(true);
        expect(giftIdsA.has(anonGift.id)).toBe(true);
        expect(
          allWorkerA
            .filter((r) => r.posted_gift_id === sameDayMultiLine.id)
            .map((r) => r.line_number),
        ).toEqual([3, 2, 1]);

        const movedOutThenBack = await post(
          A,
          donorA,
          [{ fund: workerAFund1, amount: 1200 }],
          { kind: "linked", day: 1 },
        );

        expect(
          (await walkWorkerPages(fieldA, null, 100)).rows.some(
            (r) => r.posted_gift_id === movedOutThenBack.id,
          ),
        ).toBe(true);

        await successor(A, movedOutThenBack.id, finance, "fund_correction", {
          line: movedOutThenBack.lines[0],
          from: workerAFund1,
          fund: orgFund2,
        });
        expect(
          (await walkWorkerPages(fieldA, null, 100)).rows.some(
            (r) => r.posted_gift_id === movedOutThenBack.id,
          ),
        ).toBe(false);

        await successor(A, movedOutThenBack.id, finance, "fund_correction", {
          line: movedOutThenBack.lines[0],
          from: orgFund2,
          fund: workerAFund1,
        });
        expect(
          (await walkWorkerPages(fieldA, null, 100)).rows.some(
            (r) => r.posted_gift_id === movedOutThenBack.id,
          ),
        ).toBe(true);

        const fieldRule = await workerMember(A);

        const withFee = await post(
          A,
          donorA,
          [
            { worker: fieldRule.worker, amount: 10_000 },
            { fund: fee, fee: true, amount: 300 },
          ],
          { kind: "linked", day: 1 },
        );

        const zeroFee = await post(
          A,
          donorB,
          [{ worker: fieldRule.worker, amount: 10_000 }],
          { kind: "linked", day: 2 },
        );

        const readSupport = async () => {
          const pageRows = (await walkWorkerPages(fieldRule, null, 10)).rows;

          const legacyRows = await readAs(
            fieldRule,
            "SELECT posted_gift_id, effective_amount_cents::int AS eff, fee_cover_amount_cents::int AS fee FROM public.missionary_posted_effective_lines()",
          );

          return {
            pageByGift: new Map(
              pageRows.map((r) => [
                r.posted_gift_id,
                Number(r.effective_amount_cents),
              ]),
            ),
            pageCount: pageRows.length,
            legacyByGift: new Map(
              legacyRows.map((r) => [
                readText(r.posted_gift_id),
                { eff: Number(r.eff), fee: Number(r.fee) },
              ]),
            ),
          };
        };

        let s = await readSupport();
        expect(s.pageCount).toBe(2);
        expect(s.pageByGift.get(withFee.id)).toBe(10_000);
        expect(s.pageByGift.get(zeroFee.id)).toBe(10_000);
        expect(s.legacyByGift.get(withFee.id)).toEqual({
          eff: 10_000,
          fee: 300,
        });
        expect(s.legacyByGift.get(zeroFee.id)).toEqual({
          eff: 10_000,
          fee: 0,
        });

        await entry(A, withFee.id, readText(withFee.lines[1]), -100);
        s = await readSupport();
        expect(s.pageByGift.get(withFee.id)).toBe(10_000);
        expect(s.legacyByGift.get(withFee.id)).toEqual({
          eff: 10_000,
          fee: 200,
        });

        await entry(A, withFee.id, readText(withFee.lines[0]), -2500);
        s = await readSupport();
        expect(s.pageByGift.get(withFee.id)).toBe(7500);
        expect(s.legacyByGift.get(withFee.id)).toEqual({
          eff: 7500,
          fee: 200,
        });

        await entry(A, withFee.id, readText(withFee.lines[0]), -7500);
        await entry(A, withFee.id, readText(withFee.lines[1]), -200);
        await entry(A, zeroFee.id, readText(zeroFee.lines[0]), -10_000);
        s = await readSupport();
        expect(s.pageByGift.get(withFee.id)).toBe(0);
        expect(s.pageByGift.get(zeroFee.id)).toBe(0);
        expect(s.legacyByGift.get(withFee.id)).toEqual({ eff: 0, fee: 0 });
        expect(s.legacyByGift.get(zeroFee.id)).toEqual({ eff: 0, fee: 0 });

        await entry(A, withFee.id, readText(withFee.lines[0]), 10_000);
        await entry(A, withFee.id, readText(withFee.lines[1]), 300);
        s = await readSupport();
        expect(s.pageByGift.get(withFee.id)).toBe(10_000);
        expect(s.legacyByGift.get(withFee.id)).toEqual({
          eff: 10_000,
          fee: 300,
        });
      }));

    it("hides donor identity for both anonymous gifts and restricted donors while counting their designated support", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const fieldA = await workerMember(A);
        const namedGiver = await member(A, "donor");
        const anonGiver = await member(A, "donor");
        const restrictedGiver = await member(A, "donor");

        await role(db, null);
        await db.query(
          `UPDATE public.parties
              SET security_level = 'restricted',
                  security_level_source = 'manual',
                  public_alias = 'Protected Supporter'
            WHERE id = $1`,
          [restrictedGiver.party],
        );

        const namedGift = await post(
          A,
          readText(namedGiver.donor),
          [{ worker: fieldA.worker, amount: 3000 }],
          { kind: "linked", day: 1, anonymous: false },
        );

        const anonGift = await post(
          A,
          readText(anonGiver.donor),
          [{ worker: fieldA.worker, amount: 4500 }],
          { kind: "linked", day: 2, anonymous: true },
        );

        const restrictedGift = await post(
          A,
          readText(restrictedGiver.donor),
          [{ worker: fieldA.worker, amount: 6500 }],
          { kind: "linked", day: 3, anonymous: false },
        );

        const pageRows = (await walkWorkerPages(fieldA, null, 10)).rows;
        const pageByGift = new Map(pageRows.map((r) => [r.posted_gift_id, r]));

        expect(pageByGift.get(namedGift.id)).toMatchObject({
          donor_id: namedGiver.donor,
          is_anonymous: false,
          effective_amount_cents: "3000",
        });
        expect(pageByGift.get(anonGift.id)).toMatchObject({
          donor_id: null,
          is_anonymous: true,
          effective_amount_cents: "4500",
        });
        expect(pageByGift.get(restrictedGift.id)).toMatchObject({
          donor_id: null,
          is_anonymous: true,
          effective_amount_cents: "6500",
        });
        expect(
          pageRows.reduce(
            (sum, r) => sum + Number(r.effective_amount_cents),
            0,
          ),
        ).toBe(14_000);

        const readerRows = await readAs(
          fieldA,
          "SELECT posted_gift_id, donor_id, is_anonymous, effective_amount_cents::text AS effective_amount_cents FROM public.missionary_posted_effective_lines()",
        );

        const readerByGift = new Map(
          readerRows.map((r) => [readText(r.posted_gift_id), r]),
        );

        expect(readerByGift.get(namedGift.id)).toMatchObject({
          donor_id: namedGiver.donor,
          is_anonymous: false,
          effective_amount_cents: "3000",
        });
        expect(readerByGift.get(anonGift.id)).toMatchObject({
          donor_id: null,
          is_anonymous: true,
          effective_amount_cents: "4500",
        });
        expect(readerByGift.get(restrictedGift.id)).toMatchObject({
          donor_id: null,
          is_anonymous: true,
          effective_amount_cents: "6500",
        });
      }));

    it("enforces worker and two-organization key scope, refuses unauthorized callers with 42501 and invalid cursors/take with 22023", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const donorA = readText((await member(A, "donor")).donor);
        const donorB = readText((await member(B, "donor")).donor);
        const workerA1 = await workerMember(A);
        const workerA2 = await workerMember(A);
        const financeA = await staff(db, A, "finance");
        const giverA = await member(A, "donor");

        const sharedUserId = randomUUID();
        await role(db, null);
        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [sharedUserId, uniqueEmail("two-org-worker")],
        );

        const sharedOrgA = await linkedWorkerForUser(
          A,
          sharedUserId,
          "Shared Worker Org A",
        );

        const sharedOrgB = await linkedWorkerForUser(
          B,
          sharedUserId,
          "Shared Worker Org B",
        );

        expect(sharedOrgA.worker).not.toBe(sharedUserId);
        expect(sharedOrgB.worker).not.toBe(sharedUserId);
        expect(sharedOrgA.worker).not.toBe(sharedOrgB.worker);

        const giftA1 = await post(
          A,
          donorA,
          [{ worker: workerA1.worker, amount: 1100 }],
          { kind: "manual", day: 1 },
        );

        const giftA2 = await post(
          A,
          donorA,
          [{ worker: workerA2.worker, amount: 2200 }],
          { kind: "manual", day: 2 },
        );

        const giftSharedA = await post(
          A,
          donorA,
          [{ worker: sharedOrgA.worker, amount: 3300 }],
          { kind: "manual", day: 3 },
        );

        const giftSharedB = await post(
          B,
          donorB,
          [{ worker: sharedOrgB.worker, amount: 4400 }],
          { kind: "manual", day: 4 },
        );

        expect(
          (await walkWorkerPages(workerA1, null, 20)).rows.map(
            (r) => r.posted_gift_id,
          ),
        ).toEqual([giftA1.id]);
        expect(
          (await walkWorkerPages(workerA2, null, 20)).rows.map(
            (r) => r.posted_gift_id,
          ),
        ).toEqual([giftA2.id]);
        expect(
          (await walkWorkerPages(sharedOrgA, null, 20)).rows.map((r) => [
            r.tenant_id,
            r.missionary_id,
            r.posted_gift_id,
          ]),
        ).toEqual([[A.tenant, sharedOrgA.worker, giftSharedA.id]]);
        expect(
          (await walkWorkerPages(sharedOrgB, null, 20)).rows.map((r) => [
            r.tenant_id,
            r.missionary_id,
            r.posted_gift_id,
          ]),
        ).toEqual([[B.tenant, sharedOrgB.worker, giftSharedB.id]]);

        const unlinkedUser = randomUUID();
        await role(db, null);
        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [unlinkedUser, uniqueEmail("no-worker")],
        );

        const unlinkedAssignment = readRowId(
          (
            await db.query(
              "INSERT INTO authz.memberships (tenant_id, user_id, role, is_active) VALUES ($1, $2, 'missionary', true) RETURNING id",
              [A.tenant, unlinkedUser],
            )
          ).rows[0],
        );

        const revokedWorker = await workerMember(A);
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [revokedWorker.assignment],
        );

        const revokedAtWorker = await workerMember(A);
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET revoked_at = now() WHERE id = $1",
          [revokedAtWorker.assignment],
        );

        const refusedCallers: [string, Staff, Record<string, string> | null][] =
          [
            [
              "donor role",
              giverA,
              {
                "x-asym-tenant": A.tenant,
                "x-asym-assignment": giverA.assignment,
              },
            ],
            [
              "staff with no worker",
              financeA,
              {
                "x-asym-tenant": A.tenant,
                "x-asym-assignment": financeA.assignment,
              },
            ],
            [
              "missionary without worker record",
              {
                user: unlinkedUser,
                tenant: A.tenant,
                assignment: unlinkedAssignment,
              },
              {
                "x-asym-tenant": A.tenant,
                "x-asym-assignment": unlinkedAssignment,
              },
            ],
            [
              "revoked missionary",
              revokedWorker,
              {
                "x-asym-tenant": A.tenant,
                "x-asym-assignment": revokedWorker.assignment,
              },
            ],
            [
              "missionary membership with revoked_at set",
              revokedAtWorker,
              {
                "x-asym-tenant": A.tenant,
                "x-asym-assignment": revokedAtWorker.assignment,
              },
            ],
            [
              "mismatched tenant header",
              sharedOrgA,
              {
                "x-asym-tenant": B.tenant,
                "x-asym-assignment": sharedOrgA.assignment,
              },
            ],
            ["missing headers", workerA1, null],
          ];

        for (const [label, who, headers] of refusedCallers) {
          const deniedPage = await asCaller(
            db,
            who,
            "SELECT * FROM public.missionary_posted_lines_page(NULL,NULL,NULL,NULL,0)",
            [],
            headers,
          );

          expect(deniedPage, `${label} page`).toMatchObject({
            ok: false,
            code: "42501",
          });

          const deniedLegacy = await asCaller(
            db,
            who,
            "SELECT * FROM public.missionary_posted_effective_lines()",
            [],
            headers,
          );

          expect(deniedLegacy, `${label} reader`).toMatchObject({
            ok: false,
            code: "42501",
          });
        }

        for (const dbRole of ["anon", "service_role"] as const) {
          await role(db, dbRole);

          const deniedPage = await attempt(
            db,
            "SELECT * FROM public.missionary_posted_lines_page()",
          );

          const deniedReader = await attempt(
            db,
            "SELECT * FROM public.missionary_posted_effective_lines()",
          );

          await role(db, null);
          expect(deniedPage, `${dbRole} page`).toMatchObject({
            ok: false,
            code: "42501",
          });
          expect(deniedReader, `${dbRole} reader`).toMatchObject({
            ok: false,
            code: "42501",
          });
        }

        const partialCursors: [
          string,
          string | null,
          string | null,
          number | null,
        ][] = [
          ["date only", "2026-12-01", null, null],
          ["gift only", null, giftA1.id, null],
          ["line only", null, null, 1],
          ["date + gift", "2026-12-01", giftA1.id, null],
          ["date + line", "2026-12-01", null, 1],
          ["gift + line", null, giftA1.id, 1],
        ];

        for (const [label, afterDate, afterGift, afterLine] of partialCursors) {
          const res = await asCaller(
            db,
            workerA1,
            "SELECT * FROM public.missionary_posted_lines_page(NULL,$1,$2,$3,10)",
            [afterDate, afterGift, afterLine],
          );

          expect(res, `partial cursor ${label}`).toMatchObject({
            ok: false,
            code: "22023",
          });
        }

        for (const badTake of [0, -1, 1001, null]) {
          const res = await asCaller(
            db,
            workerA1,
            "SELECT * FROM public.missionary_posted_lines_page(NULL,NULL,NULL,NULL,$1)",
            [badTake],
          );

          expect(res, `bad take=${String(badTake)}`).toMatchObject({
            ok: false,
            code: "22023",
          });
        }

        const maxOk = await readAs(
          workerA1,
          "SELECT count(*)::int AS c FROM public.missionary_posted_lines_page(NULL,NULL,NULL,NULL,1000)",
        );

        expect(Number(readRow(maxOk[0]).c)).toBe(1);
      }));

    it("keeps custom indexed plans past prepared call 8 as unrelated ledger rows scale", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const donor = readText((await member(A, "donor")).donor);
        const decoyDonor = readText((await member(A, "donor")).donor);
        const target = await workerMember(A);

        const workerFund = await createFund(
          A,
          "Target Worker Fund",
          target.worker,
        );

        const otherFund = await createFund(A, "Other General Fund");
        const fee = await feeFund(db, A);

        const g1 = await post(
          A,
          donor,
          [
            { worker: target.worker, amount: 1875 },
            { fund: fee, fee: true, amount: 150 },
          ],
          { kind: "manual", day: 1 },
        );

        await entry(A, g1.id, readText(g1.lines[0]), -125);
        await post(A, donor, [{ fund: workerFund, amount: 2450 }], {
          kind: "manual",
          day: 2,
        });

        const movedIn = await post(
          A,
          donor,
          [{ fund: otherFund, amount: 1920 }],
          { kind: "manual", day: 3 },
        );

        await successor(A, movedIn.id, finance, "fund_correction", {
          line: movedIn.lines[0],
          from: otherFund,
          fund: workerFund,
        });

        const decoyHistoric = await post(
          A,
          decoyDonor,
          [{ fund: A.fund, amount: 4000 }],
          { kind: "imported", day: 25 },
        );

        await entry(A, decoyHistoric.id, null, -500);
        await seedDecoyGifts(A, decoyDonor, 1024);

        async function runPrepared(
          stmtName: string,
          sql: string,
          argSets: unknown[][],
        ) {
          const calls: {
            call: number;
            rowCount: number;
            hasWorkerIndex: boolean;
            unkeyedEntries: string[];
            maxEntryExamined: number;
          }[] = [];

          let plans: Plan[][] = [];

          const collect = ({ message }: { message?: string }) => {
            if (message?.includes('"Query Text"')) {
              plans.push(
                nodes(
                  planSchema.parse(
                    readRow(JSON.parse(message.slice(message.indexOf("{"))))
                      .Plan,
                  ),
                ),
              );
            }
          };

          await role(db, null);
          await db.query("SET LOCAL track_functions='pl'");
          const beforeReplays = await replayCalls();

          await db.query(`LOAD 'auto_explain';
            SET LOCAL auto_explain.log_analyze=on; SET LOCAL auto_explain.log_timing=off;
            SET LOCAL auto_explain.log_buffers=on; SET LOCAL auto_explain.log_verbose=on;
            SET LOCAL auto_explain.log_nested_statements=on; SET LOCAL auto_explain.log_format='json';
            SET LOCAL client_min_messages='log'; SET LOCAL auto_explain.log_min_duration=0`);
          db.on("notice", collect);

          try {
            await withPreparedSession(target, async () => {
              for (const [idx, values] of argSets.entries()) {
                plans = [];

                const res = await db.query({
                  name: stmtName,
                  text: sql,
                  values,
                });

                const flat = plans.flat();

                const lineScans = flat.filter(
                  (n) => n["Relation Name"] === "posted_gift_lines",
                );

                const entryScans = flat.filter(
                  (n) => n["Relation Name"] === "posted_gift_entries",
                );

                const unkeyedEntries = entryScans
                  .filter((scan) => !keyedByGift(scan))
                  .map((scan) =>
                    [
                      scan["Node Type"],
                      scan["Index Cond"] ?? scan["Recheck Cond"],
                      scan.Filter,
                    ]
                      .filter(Boolean)
                      .join(" "),
                  );

                const maxEntryExamined = Math.max(
                  0,
                  ...entryScans.map(
                    (scan) =>
                      scan["Actual Rows"] +
                      (scan["Rows Removed by Filter"] ?? 0) +
                      (scan["Rows Removed by Index Recheck"] ?? 0),
                  ),
                );

                calls.push({
                  call: idx + 1,
                  rowCount: res.rows.length,
                  hasWorkerIndex: lineScans.some(keyedByWorkerOrFund),
                  unkeyedEntries,
                  maxEntryExamined,
                });
              }
            });
          } finally {
            db.off("notice", collect);
            await role(db, null);
            await db.query(
              "SET LOCAL auto_explain.log_min_duration=-1; SET LOCAL client_min_messages='notice'",
            );
          }

          return { calls, replays: (await replayCalls()) - beforeReplays };
        }

        const assertCustom = (
          label: string,
          result: Awaited<ReturnType<typeof runPrepared>>,
        ) => {
          expect(result.calls.length, label).toBeGreaterThanOrEqual(9);
          expect(result.replays, `${label} replays`).toBe(0);

          for (const c of result.calls) {
            expect(
              c.hasWorkerIndex,
              `${label} call ${c.call} reads through the keyed index, as an index scan or a bitmap scan on it`,
            ).toBe(true);
            expect(c.unkeyedEntries, `${label} call ${c.call} entries`).toEqual(
              [],
            );
            expect(
              c.maxEntryExamined,
              `${label} call ${c.call} examined`,
            ).toBeLessThanOrEqual(3);
          }
        };

        const cutoff = readText(
          readRow(
            (await db.query("SELECT (current_date - 2)::text AS d")).rows[0],
          ).d,
        );

        const pageArgs = Array.from({ length: 10 }, (_, i) => [
          i % 2 === 0 ? null : cutoff,
          10,
        ]);

        const page1 = await runPrepared(
          "prep_worker_page_1",
          "SELECT * FROM public.missionary_posted_lines_page($1, NULL, NULL, NULL, $2)",
          pageArgs,
        );

        assertCustom("missionary_posted_lines_page @1024", page1);
        expect(readRow(page1.calls[8]).rowCount).toBe(3);
        expect(readRow(page1.calls[9]).rowCount).toBe(2);

        const reader1 = await runPrepared(
          "prep_worker_reader_1",
          "SELECT * FROM public.missionary_posted_effective_lines($1)",
          pageArgs.map(([d]) => [d]),
        );

        assertCustom("missionary_posted_effective_lines @1024", reader1);
        expect(readRow(reader1.calls[8]).rowCount).toBe(3);

        await seedDecoyGifts(A, decoyDonor, 4096);

        const page2 = await runPrepared(
          "prep_worker_page_2",
          "SELECT * FROM public.missionary_posted_lines_page($1, NULL, NULL, NULL, $2)",
          pageArgs,
        );

        assertCustom("missionary_posted_lines_page @5120", page2);
        expect(readRow(page2.calls[8]).rowCount).toBe(3);
      }));

    it("walks the page in (date, gift, line) descending order and reads the reader in date descending, gift ascending, fund, worker and line order; put in the reader's order the page equals the reader row by row on the shared columns, restricted donor included", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const field = await workerMember(A);
        const named = readText((await member(A, "donor")).donor);
        const restrictedGiver = await member(A, "donor");
        const fee = await feeFund(db, A);

        const workerFund = await createFund(
          A,
          "Order Worker Fund",
          field.worker,
        );

        const otherFund = await createFund(A, "Order Other Fund");

        await role(db, null);
        await db.query(
          `UPDATE public.parties
              SET security_level = 'restricted',
                  security_level_source = 'manual',
                  public_alias = 'Protected Supporter'
            WHERE id = $1`,
          [restrictedGiver.party],
        );

        for (const [donor, dayOffset, anonymous] of [
          [named, 1, false],
          [readText(restrictedGiver.donor), 1, false],
          [named, 1, true],
          [readText(restrictedGiver.donor), 2, false],
          [named, 3, false],
        ] as const) {
          await post(
            A,
            donor,
            [
              { worker: field.worker, amount: 1000 + dayOffset * 10 },
              { fund: workerFund, amount: 500 + dayOffset },
              { fund: fee, fee: true, amount: 90 },
            ],
            { kind: "manual", day: dayOffset, anonymous },
          );
        }

        const moved = await post(
          A,
          readText(restrictedGiver.donor),
          [{ fund: otherFund, amount: 720 }],
          { kind: "manual", day: 2 },
        );

        await successor(A, moved.id, finance, "fund_correction", {
          line: moved.lines[0],
          from: otherFund,
          fund: workerFund,
        });

        const columns = `tenant_id, posted_gift_id, fund_id, missionary_id, legal_entity_id, donor_id, is_anonymous,
                         gift_date::text AS gift_date, currency, effective_amount_cents::text AS effective_amount_cents,
                         recorded_outside_asym`;

        const page = (await walkWorkerPages(field, null, 3)).rows;
        assertStrictlyDescending(page);

        const reader = await readAs(
          field,
          `SELECT ${columns} FROM public.missionary_posted_effective_lines()`,
        );

        const nullsLast = (a: string | null, b: string | null) => {
          if (a === b) {
            return 0;
          }

          if (a === null) {
            return 1;
          }

          if (b === null) {
            return -1;
          }

          return a < b ? -1 : 1;
        };

        const inReaderOrder = [...page].sort(
          (a, b) =>
            Number(a.gift_date < b.gift_date) -
              Number(a.gift_date > b.gift_date) ||
            nullsLast(a.posted_gift_id, b.posted_gift_id) ||
            nullsLast(a.fund_id, b.fund_id) ||
            nullsLast(a.missionary_id, b.missionary_id) ||
            a.line_number - b.line_number,
        );

        const shared = (row: ReturnType<typeof readRow>) => ({
          tenant_id: row.tenant_id,
          posted_gift_id: row.posted_gift_id,
          fund_id: row.fund_id,
          missionary_id: row.missionary_id,
          legal_entity_id: row.legal_entity_id,
          donor_id: row.donor_id,
          is_anonymous: row.is_anonymous,
          gift_date: row.gift_date,
          currency: row.currency,
          effective_amount_cents: row.effective_amount_cents,
          recorded_outside_asym: row.recorded_outside_asym,
        });

        expect(page).toHaveLength(11);
        expect(reader.map(shared)).toEqual(inReaderOrder.map(shared));
        expect(
          page.filter((row) => row.donor_id === restrictedGiver.donor),
        ).toEqual([]);
        expect(
          page.filter((row) => row.is_anonymous && row.donor_id === null),
        ).toHaveLength(7);
      }));

    it("answers the running release's range-paged call of missionary_posted_effective_lines with the same rows as a direct call", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const field = await workerMember(A);
        const giver = readText((await member(A, "donor")).donor);

        for (const dayOffset of [1, 1, 2, 3, 4]) {
          await post(
            A,
            giver,
            [
              { worker: field.worker, amount: 700 + dayOffset },
              { worker: field.worker, amount: 300 },
            ],
            { kind: "manual", day: dayOffset, anonymous: dayOffset === 2 },
          );
        }

        const releaseCall = (limit: number, offset: number) =>
          readAs(
            field,
            `WITH pgrst_source AS (
               SELECT pgrst_call.*
                 FROM public.missionary_posted_effective_lines() AS pgrst_call
             )
             SELECT pg_catalog.count(_postgrest_t) AS page_total,
                    COALESCE(pg_catalog.json_agg(_postgrest_t), '[]') AS body
               FROM (SELECT pgrst_source.* FROM pgrst_source LIMIT $1 OFFSET $2) AS _postgrest_t`,
            [limit, offset],
          );

        const direct = readRow(
          (
            await readAs(
              field,
              `SELECT COALESCE(pg_catalog.json_agg(t), '[]') AS body
               FROM (SELECT * FROM public.missionary_posted_effective_lines()) AS t`,
            )
          )[0],
        ).body;

        expect(direct).toHaveLength(10);

        const [first] = await releaseCall(1000, 0);
        expect(Number(readRow(first).page_total)).toBe(10);
        expect(readRow(first).body).toEqual(direct);

        const walked: unknown[] = [];

        for (let offset = 0; offset < 20; offset += 3) {
          const [paged] = await releaseCall(3, offset);
          const { body } = readRow(paged);

          if (!Array.isArray(body)) {
            throw new TypeError("Expected a JSON array of ledger lines");
          }

          walked.push(...readRows(body));
        }

        expect(walked).toEqual(direct);
      }));

    it("restores predecessor reader definition, owner and grants on Down, after the two later migrations' Downs in reverse order, and reapplies the three Ups in order", () =>
      inTx(db, async () => {
        const state = async () =>
          readRows(
            (
              await db.query(
                `SELECT pg_get_functiondef(p.oid)
                      || '|' || pg_get_userbyid(p.proowner)
                      || '|' || COALESCE(p.proconfig::text, '')
                      || '|' || COALESCE(p.proacl::text, '') AS reader,
                      to_regprocedure($2) IS NOT NULL AS page_exists
                 FROM pg_proc AS p
                WHERE p.oid = to_regprocedure($1)`,
                [WORKER_READER, WORKER_PAGE],
              )
            ).rows,
          )[0];

        await role(db, null);
        const live = await state();
        expect(readRow(live).page_exists).toBe(true);

        await db.query("SAVEPOINT predecessor_state");
        await db.query(predecessorSql);
        const prior = await state();
        await db.query("ROLLBACK TO SAVEPOINT predecessor_state");
        await db.query("RELEASE SAVEPOINT predecessor_state");
        expect(readRow(prior).reader).not.toEqual(readRow(live).reader);

        const newestDown = downBody(NEWEST_MIGRATION);
        expect(newestDown).toBeTruthy();
        await db.query(readText(newestDown));

        const laterDown = downBody(LATER_MIGRATION);
        expect(laterDown).toBeTruthy();
        await db.query(readText(laterDown));

        const down = downBody();
        expect(down).toBeTruthy();
        await db.query(readText(down));
        await expect(state()).resolves.toEqual({
          reader: readRow(prior).reader,
          page_exists: false,
        });

        await db.query(upBody());
        await db.query(upBody(LATER_MIGRATION));
        await db.query(upBody(NEWEST_MIGRATION));
        await expect(state()).resolves.toEqual(live);
      }));
  },
);
