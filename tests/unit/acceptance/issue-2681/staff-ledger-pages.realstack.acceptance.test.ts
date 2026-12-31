import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { fixtureSessionId } from "../shared/provider-session";
import {
  ADMIN_URL,
  requiredFixture,
  explainPlan,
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
  worker,
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";
import {
  readInteger,
  readPostedLines,
  readRow,
  readRowId,
  readText,
} from "./postgres-result";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";

const MIGRATION =
  "supabase/migrations/20270182010000_al2681_staff_ledger_pages.sql";

const SUCCESSORS_MIGRATION =
  "supabase/migrations/20261231020000_wp8c2_financial_successors.sql";

const REFUNDS_MIGRATION =
  "supabase/migrations/20261231030000_wp8c2_refund_events.sql";

const STAFF_READER =
  "public.posted_gift_effective_lines_for_staff(uuid,uuid,uuid,date,date)";

const TENANT_READER =
  "public.posted_gift_effective_lines_for_tenant(uuid,uuid,uuid,uuid,date,date)";

const TENANT_REVERSALS =
  "public.posted_gift_effective_lines_for_tenant(uuid,uuid,boolean)";

const STAFF_PAGE =
  "public.staff_posted_lines_page(uuid,uuid,uuid,date,date,date,uuid,integer,integer)";

const TENANT_PAGE =
  "private.tenant_posted_lines_page(uuid,uuid,uuid,uuid,date,date,date,uuid,integer,integer)";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const STAFF_SHARED_COLUMNS =
  "tenant_id, posted_gift_id, fund_id, missionary_id, legal_entity_id, donor_id, gift_date, currency, effective_amount_cents, recorded_outside_asym";

const PAGE_RESULT_SIGNATURE =
  "TABLE(tenant_id uuid, posted_gift_id uuid, fund_id uuid, missionary_id uuid, legal_entity_id uuid, donor_id uuid, gift_date date, currency text, effective_amount_cents bigint, recorded_outside_asym boolean, posted_gift_line_id uuid, line_number integer, designation text, is_anonymous boolean, is_void boolean)";

const REPLAY = "private.historic_designated_balances(uuid,uuid)";

function between(sql: string, start: string, end: string) {
  const from = sql.indexOf(start);
  const to = sql.indexOf(end, from);

  if (from === -1 || to < from) {
    throw new Error(`Missing ${start}`);
  }

  return sql.slice(from, to + end.length);
}

const predecessorStaffSql = between(
  readFileSync(SUCCESSORS_MIGRATION, "utf-8"),
  "CREATE OR REPLACE FUNCTION public.posted_gift_effective_lines_for_staff(",
  "$fn$;",
);

const predecessorTenantSql = between(
  readFileSync(REFUNDS_MIGRATION, "utf-8"),
  "CREATE OR REPLACE FUNCTION public.posted_gift_effective_lines_for_tenant(",
  "$function$;",
);

const predecessorSql = `${predecessorStaffSql}\n${predecessorTenantSql}`;

const migration = () => readFileSync(MIGRATION, "utf-8");

const upBody = () => {
  const sql = migration();

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

const downBody = () =>
  /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m
    .exec(migration())?.[1]
    ?.replaceAll(/^-- ?/gm, "");

type Plan = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Rows Removed by Index Recheck"?: number;
  "Index Cond"?: string;
  "Recheck Cond"?: string;
  Filter?: string;
  Plans?: Plan[];
};

function nodes(plan: Plan): Plan[] {
  return [plan, ...(plan.Plans ?? []).flatMap(nodes)];
}

function indexName(scan: Plan) {
  const bitmapIndex = scan.Plans?.find(
    (child) => child["Node Type"] === "Bitmap Index Scan",
  );

  return scan["Index Name"] ?? bitmapIndex?.["Index Name"];
}

function keyedByGift(scan: Plan) {
  const keys =
    scan["Index Cond"] ??
    scan.Plans?.map((child) => child["Index Cond"]).find(Boolean) ??
    "";

  return /\btenant_id\b/.test(keys) && /\bposted_gift_id\b/.test(keys);
}

function keyedByDonor(scan: Plan) {
  const keys =
    scan["Index Cond"] ??
    scan.Plans?.map((child) => child["Index Cond"]).find(Boolean) ??
    "";

  return (
    indexName(scan) === "posted_gifts_tenant_donor_date_idx" &&
    /\btenant_id\b/.test(keys) &&
    /\bdonor_id\b/.test(keys)
  );
}

function keyedByWorkerOrFund(scan: Plan) {
  const keys =
    scan["Index Cond"] ??
    scan.Plans?.map((child) => child["Index Cond"]).find(Boolean) ??
    "";

  const name = indexName(scan);

  const usesMissionary =
    name === "posted_gift_lines_tenant_missionary_idx" &&
    /\btenant_id\b/.test(keys) &&
    /\bmissionary_id\b/.test(keys);

  const usesFund =
    name === "posted_gift_lines_tenant_fund_idx" &&
    /\btenant_id\b/.test(keys) &&
    /\bfund_id\b/.test(keys);

  return usesMissionary || usesFund;
}

type Caller =
  | { as: "owner" }
  | { as: "service" }
  | { as: "member"; who: Staff };

type Allocation = {
  fund?: string;
  worker?: string;
  fee?: boolean;
  amount: number;
};

type Posted = { id: string; donation: string | null; lines: string[] };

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
  line_number: z.number().int(),
  designation: z.string().nullable(),
  is_anonymous: z.boolean(),
  is_void: z.boolean(),
});

type PageRow = z.infer<typeof pageRow>;

type PageFilter = {
  donorId?: string | null;
  fundId?: string | null;
  workerId?: string | null;
  from?: string | null;
  to?: string | null;
};

const owner: Caller = { as: "owner" };
const service: Caller = { as: "service" };
const asMember = (who: Staff): Caller => ({ as: "member", who });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 staff and tenant keyset posted-ledger line pages and custom plans",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    let clock = 0;

    async function read(caller: Caller, sql: string, params: unknown[] = []) {
      let result;

      if (caller.as === "member") {
        result = await asCaller(db, caller.who, sql, params);
      } else {
        await role(db, caller.as === "service" ? "service_role" : null);
        result = await attempt(db, sql, params);
        await role(db, null);
      }

      expect(result.ok, result.message).toBe(true);

      return result.rows;
    }

    async function matchesPredecessor(
      caller: Caller,
      sql: string,
      params: unknown[] = [],
    ) {
      const live = await read(caller, sql, params);
      await read(caller, `CREATE TEMP TABLE live_rows AS ${sql}`, params);
      await db.query("SAVEPOINT predecessor_rows");
      await db.query(predecessorSql);

      const differences = await read(
        caller,
        `WITH prior_rows AS MATERIALIZED (${sql})
        (TABLE prior_rows EXCEPT ALL TABLE live_rows)
        UNION ALL (TABLE live_rows EXCEPT ALL TABLE prior_rows)`,
        params,
      );

      await db.query("ROLLBACK TO SAVEPOINT predecessor_rows");
      await db.query("RELEASE SAVEPOINT predecessor_rows");
      await db.query("DROP TABLE live_rows");
      expect(differences, sql).toEqual([]);

      return live;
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

    async function developmentAdmin(side: Side): Promise<Staff> {
      await role(db, null);
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, uniqueEmail("devadmin")],
      );

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
           VALUES ($1, $2, 'staff', 'development', true, true) RETURNING id`,
            [user, side.tenant],
          )
        ).rows[0],
      );

      return { user, assignment, tenant: side.tenant };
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
    ): Promise<Posted> {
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

      const { rows } = await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
           currency,entry_kind,amount_delta_cents,source_key,created_at,effective_at)
         VALUES($1,$2,$3,$4,'usd',$5,$6,gen_random_uuid()::text,
           now()+make_interval(secs=>$7),now()+make_interval(secs=>$7))
         RETURNING id`,
        [side.tenant, gift, line, side.entity, kind, cents, clock],
      );

      return readRowId(rows[0]);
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
           $8::boolean,'Ledger paging test fixture',$9::uuid,$10::uuid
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

    async function traverseStaffPages(
      who: Staff,
      filter: PageFilter,
      take: number,
    ) {
      const collected: PageRow[] = [];
      const pageSizes: number[] = [];
      let afterDate: string | null = null;
      let afterGift: string | null = null;
      let afterLine: number | null = null;

      for (let guard = 0; guard < 200; guard += 1) {
        const rows = z.array(pageRow).parse(
          await read(
            asMember(who),
            `SELECT tenant_id, posted_gift_id, fund_id, missionary_id, legal_entity_id, donor_id,
                  gift_date::text AS gift_date, currency, effective_amount_cents::text AS effective_amount_cents,
                  recorded_outside_asym, posted_gift_line_id, line_number, designation, is_anonymous, is_void
             FROM public.staff_posted_lines_page($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [
              filter.donorId ?? null,
              filter.fundId ?? null,
              filter.workerId ?? null,
              filter.from ?? null,
              filter.to ?? null,
              afterDate,
              afterGift,
              afterLine,
              take,
            ],
          ),
        );

        pageSizes.push(rows.length);
        collected.push(...rows);

        if (rows.length < take) {
          return { rows: collected, pageSizes };
        }

        const last = rows.at(-1);

        if (!last) {
          throw new TypeError("Expected a page cursor");
        }

        afterDate = last.gift_date;
        afterGift = last.posted_gift_id;
        afterLine = last.line_number;
      }

      throw new Error("Keyset traversal exceeded safety guard");
    }

    function assertStrictlyDescendingKeyset(rows: PageRow[]) {
      const seen = new Set<string>();

      for (let i = 0; i < rows.length; i += 1) {
        const cur = rows[i];

        if (!cur) {
          throw new TypeError("Expected a ledger row");
        }

        const key = `${cur.posted_gift_id}:${cur.line_number}`;
        expect(seen.has(key), `duplicate row ${key}`).toBe(false);
        seen.add(key);

        if (i === 0) {
          continue;
        }

        const prev = rows[i - 1];

        if (!prev) {
          throw new TypeError("Expected the previous ledger row");
        }

        const cmp =
          prev.gift_date > cur.gift_date ||
          (prev.gift_date === cur.gift_date &&
            (prev.posted_gift_id > cur.posted_gift_id ||
              (prev.posted_gift_id === cur.posted_gift_id &&
                prev.line_number > cur.line_number)));

        expect(
          cmp,
          `order violation at index ${i}: (${prev.gift_date}, ${prev.posted_gift_id}, ${prev.line_number}) before (${cur.gift_date}, ${cur.posted_gift_id}, ${cur.line_number})`,
        ).toBe(true);
      }
    }

    function assertNoShortMiddlePage(pageSizes: number[], take: number) {
      for (let i = 0; i < pageSizes.length - 1; i += 1) {
        expect(
          pageSizes[i],
          `middle page ${i} returned ${pageSizes[i]} instead of ${take}`,
        ).toBe(take);
      }
    }

    async function seedOrganizationLedger(side: Side) {
      const giverA = await member(side, "donor");
      const giverB = await member(side, "donor");
      const fieldA = await member(side, "missionary");
      const fieldB = await worker(db, side, "standard");
      const finance = await staff(db, side, "finance");
      const dev = await staff(db, side, "development");
      const admin = await developmentAdmin(side);
      const fee = await feeFund(db, side);

      const orgFund1 = side.fund;
      const orgFund2 = await createFund(side, "Second General Fund");

      const workerAFund = await createFund(
        side,
        "Worker A Support",
        readText(fieldA.worker),
      );

      const workerBFund = await createFund(side, "Worker B Support", fieldB);

      const donorA = readText(giverA.donor);
      const donorB = readText(giverB.donor);
      const workerA = readText(fieldA.worker);

      const ordinary = await post(
        side,
        donorA,
        [{ fund: orgFund1, amount: 5125 }],
        { kind: "linked", day: 1 },
      );

      const split = await post(
        side,
        donorA,
        [
          { fund: orgFund1, amount: 6150 },
          { worker: workerA, amount: 4250 },
          { fund: fee, fee: true, amount: 315 },
        ],
        { kind: "linked", day: 2 },
      );

      await entry(side, split.id, requiredFixture(split.lines[0]), -1150);
      await entry(side, split.id, requiredFixture(split.lines[2]), -105);

      const sameDayFirst = await post(
        side,
        donorA,
        [
          { fund: orgFund1, amount: 2310 },
          { fund: orgFund2, amount: 1470 },
        ],
        { kind: "manual", day: 3 },
      );

      await successor(side, sameDayFirst.id, finance, "fund_correction", {
        line: sameDayFirst.lines[1],
        from: orgFund2,
        fund: orgFund1,
      });

      const sameDaySecond = await post(
        side,
        donorB,
        [
          { fund: workerAFund, amount: 3415 },
          { fund: orgFund2, amount: 1895 },
        ],
        { kind: "manual", day: 3 },
      );

      const refunded = await post(
        side,
        donorA,
        [
          { fund: orgFund1, amount: 3320 },
          { fund: fee, fee: true, amount: 180 },
        ],
        { kind: "linked", day: 4 },
      );

      await entry(side, refunded.id, requiredFixture(refunded.lines[0]), -3320);
      await entry(side, refunded.id, requiredFixture(refunded.lines[1]), -180);

      const reinstated = await post(
        side,
        donorA,
        [{ fund: orgFund1, amount: 2640 }],
        { kind: "linked", day: 5 },
      );

      await entry(
        side,
        reinstated.id,
        requiredFixture(reinstated.lines[0]),
        -2640,
      );
      await entry(
        side,
        reinstated.id,
        requiredFixture(reinstated.lines[0]),
        2640,
      );

      const disputed = await post(
        side,
        donorA,
        [
          { fund: orgFund1, amount: 4125 },
          { worker: workerA, amount: 1175 },
        ],
        { kind: "linked", day: 6 },
      );

      await entry(
        side,
        disputed.id,
        requiredFixture(disputed.lines[1]),
        -1175,
        "dispute_reversal",
      );
      await entry(
        side,
        disputed.id,
        requiredFixture(disputed.lines[1]),
        1175,
        "dispute_reinstatement",
      );
      await entry(
        side,
        disputed.id,
        requiredFixture(disputed.lines[0]),
        -4125,
        "dispute_reversal",
      );
      const disputePi = paymentIntent();
      await recordReference(db, requiredFixture(disputed.donation), disputePi);

      const disputeEvent = await storeEvent(db, side, {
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
          side.tenant,
          disputed.donation,
          side.account,
          disputePi,
          `dp_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
          disputeEvent.id,
        ],
      );

      const corrected = await post(
        side,
        donorA,
        [
          { fund: orgFund1, amount: 7140 },
          { worker: workerA, amount: 3260 },
          { fund: fee, fee: true, amount: 125 },
        ],
        { kind: "manual", day: 7 },
      );

      await successor(side, corrected.id, finance, "amount_correction");
      await entry(
        side,
        corrected.id,
        requiredFixture(corrected.lines[0]),
        -740,
        "correction_delta",
      );
      await entry(
        side,
        corrected.id,
        requiredFixture(corrected.lines[1]),
        -360,
        "correction_delta",
      );

      const directMovedOut = await post(
        side,
        donorA,
        [{ worker: workerA, amount: 2815 }],
        { kind: "linked", day: 8 },
      );

      await successor(side, directMovedOut.id, finance, "fund_correction", {
        line: directMovedOut.lines[0],
        fund: orgFund2,
      });

      const workerFundMovedOut = await post(
        side,
        donorB,
        [{ fund: workerAFund, amount: 1925 }],
        { kind: "linked", day: 9 },
      );

      await successor(side, workerFundMovedOut.id, finance, "fund_correction", {
        line: workerFundMovedOut.lines[0],
        from: workerAFund,
        fund: orgFund2,
      });

      const movedIntoWorker = await post(
        side,
        donorB,
        [{ fund: orgFund1, amount: 4435 }],
        { kind: "linked", day: 10 },
      );

      await successor(side, movedIntoWorker.id, finance, "fund_correction", {
        line: movedIntoWorker.lines[0],
        from: orgFund1,
        fund: workerAFund,
      });

      const movedOutAndBack = await post(
        side,
        donorA,
        [{ fund: workerAFund, amount: 3655 }],
        { kind: "linked", day: 11 },
      );

      await successor(side, movedOutAndBack.id, finance, "fund_correction", {
        line: movedOutAndBack.lines[0],
        from: workerAFund,
        fund: orgFund2,
      });
      await successor(side, movedOutAndBack.id, finance, "fund_correction", {
        line: movedOutAndBack.lines[0],
        from: orgFund2,
        fund: workerAFund,
      });
      await successor(
        side,
        movedOutAndBack.id,
        finance,
        "designation_correction",
        {
          line: movedOutAndBack.lines[0],
          designation: "Restored Worker A Allocation",
        },
      );

      const movedInThenOutToOtherWorker = await post(
        side,
        donorB,
        [{ fund: orgFund1, amount: 2295 }],
        { kind: "linked", day: 12 },
      );

      await successor(
        side,
        movedInThenOutToOtherWorker.id,
        finance,
        "fund_correction",
        {
          line: movedInThenOutToOtherWorker.lines[0],
          from: orgFund1,
          fund: workerAFund,
        },
      );
      await successor(
        side,
        movedInThenOutToOtherWorker.id,
        finance,
        "fund_correction",
        {
          line: movedInThenOutToOtherWorker.lines[0],
          from: workerAFund,
          fund: workerBFund,
        },
      );

      const anonOriginalWorker = await post(
        side,
        donorA,
        [{ fund: workerAFund, amount: 1735 }],
        { kind: "linked", day: 13, anonymous: true },
      );

      const anonBySuccessor = await post(
        side,
        donorA,
        [{ fund: orgFund1, amount: 945 }],
        { kind: "imported", day: 14 },
      );

      await successor(
        side,
        anonBySuccessor.id,
        finance,
        "anonymity_correction",
        {
          anonymous: true,
        },
      );

      const unmaskedBySuccessor = await post(
        side,
        donorA,
        [{ fund: orgFund2, amount: 1685 }],
        { kind: "manual", day: 15, anonymous: true },
      );

      await successor(
        side,
        unmaskedBySuccessor.id,
        finance,
        "anonymity_correction",
        { anonymous: false },
      );

      const voided = await post(
        side,
        donorA,
        [
          { fund: orgFund1, amount: 6120 },
          { fund: fee, fee: true, amount: 210 },
        ],
        { kind: "imported", day: 16 },
      );

      await successor(side, voided.id, finance, "imported_void");
      await entry(side, voided.id, null, -6330, "correction_delta");

      const historic = await post(
        side,
        donorA,
        [
          { fund: orgFund1, amount: 8140 },
          { worker: workerA, amount: 2060 },
          { fund: fee, fee: true, amount: 305 },
        ],
        { kind: "imported", day: 17 },
      );

      await entry(side, historic.id, null, -1525);
      await entry(side, historic.id, requiredFixture(historic.lines[1]), -485);
      await entry(side, historic.id, null, 215, "correction_delta");
      await entry(side, historic.id, requiredFixture(historic.lines[2]), -55);

      return {
        giverA,
        giverB,
        fieldA,
        fieldB,
        finance,
        dev,
        admin,
        fee,
        orgFund1,
        orgFund2,
        workerAFund,
        workerBFund,
        donorA,
        donorB,
        workerA,
        gifts: {
          ordinary,
          split,
          sameDayFirst,
          sameDaySecond,
          refunded,
          reinstated,
          disputed,
          corrected,
          directMovedOut,
          workerFundMovedOut,
          movedIntoWorker,
          movedOutAndBack,
          movedInThenOutToOtherWorker,
          anonOriginalWorker,
          anonBySuccessor,
          unmaskedBySuccessor,
          voided,
          historic,
        },
      };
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
      caller: Caller,
      fn: () => Promise<T>,
    ): Promise<T> {
      await role(db, null);

      if (caller.as === "member") {
        const sessionId = await fixtureSessionId(
          db,
          "authenticated",
          caller.who.user,
          caller.who.tenant,
        );

        await db.query(
          `SELECT set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true),
                  set_config('app.current_tenant_id', '', true)`,
          [
            JSON.stringify({
              session_id: sessionId,
              sub: caller.who.user,
              role: "authenticated",
            }),
            JSON.stringify({
              "x-asym-tenant": caller.who.tenant,
              "x-asym-assignment": caller.who.assignment,
            }),
          ],
        );
        await role(db, "authenticated");
      } else if (caller.as === "service") {
        await role(db, "service_role");
      }

      await db.query("SAVEPOINT prep_session_sp");

      try {
        const result = await fn();
        await role(db, null);
        await db.query("RELEASE SAVEPOINT prep_session_sp");

        return result;
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT prep_session_sp");
        await db.query("RELEASE SAVEPOINT prep_session_sp");
        throw error;
      } finally {
        await role(db, null);
        await db.query("DEALLOCATE ALL");
        await db.query(
          "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true), set_config('app.current_tenant_id', '', true)",
        );
      }
    }

    it("registers the keyset page functions and upgraded readers with exact owners, marks, plan_cache_mode and ACLs", () =>
      inTx(db, async () => {
        const signatures = [
          TENANT_PAGE,
          STAFF_PAGE,
          STAFF_READER,
          TENANT_READER,
          TENANT_REVERSALS,
        ];

        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS signature,
                  pg_get_userbyid(p.proowner) AS owner,
                  l.lanname,
                  p.provolatile,
                  p.proparallel,
                  p.prosecdef,
                  p.proconfig,
                  p.proacl::text AS acl,
                  pg_get_function_result(p.oid) AS result
             FROM pg_proc AS p
             JOIN pg_language AS l ON l.oid = p.prolang
            WHERE p.oid = ANY(ARRAY[
              to_regprocedure($1),
              to_regprocedure($2),
              to_regprocedure($3),
              to_regprocedure($4),
              to_regprocedure($5)
            ])
            ORDER BY array_position(ARRAY[
              to_regprocedure($1),
              to_regprocedure($2),
              to_regprocedure($3),
              to_regprocedure($4),
              to_regprocedure($5)
            ]::oid[], p.oid)`,
          signatures,
        );

        const customConfig = [
          'search_path=""',
          "plan_cache_mode=force_custom_plan",
        ];

        expect(rows).toEqual([
          {
            signature: TENANT_PAGE,
            owner: "postgres",
            lanname: "plpgsql",
            provolatile: "s",
            proparallel: "u",
            prosecdef: false,
            proconfig: customConfig,
            acl: "{postgres=X/postgres}",
            result: PAGE_RESULT_SIGNATURE,
          },
          {
            signature:
              "staff_posted_lines_page(uuid,uuid,uuid,date,date,date,uuid,integer,integer)",
            owner: "postgres",
            lanname: "plpgsql",
            provolatile: "s",
            proparallel: "u",
            prosecdef: true,
            proconfig: customConfig,
            acl: "{postgres=X/postgres,authenticated=X/postgres}",
            result: PAGE_RESULT_SIGNATURE,
          },
          {
            signature:
              "posted_gift_effective_lines_for_staff(uuid,uuid,uuid,date,date)",
            owner: "postgres",
            lanname: "plpgsql",
            provolatile: "s",
            proparallel: "u",
            prosecdef: true,
            proconfig: customConfig,
            acl: "{postgres=X/postgres,authenticated=X/postgres}",
            result:
              "TABLE(tenant_id uuid, posted_gift_id uuid, fund_id uuid, missionary_id uuid, legal_entity_id uuid, donor_id uuid, gift_date date, currency text, effective_amount_cents bigint, recorded_outside_asym boolean)",
          },
          {
            signature:
              "posted_gift_effective_lines_for_tenant(uuid,uuid,uuid,uuid,date,date)",
            owner: "postgres",
            lanname: "plpgsql",
            provolatile: "s",
            proparallel: "u",
            prosecdef: true,
            proconfig: customConfig,
            acl: "{postgres=X/postgres,service_role=X/postgres}",
            result:
              "TABLE(tenant_id uuid, posted_gift_id uuid, donation_id uuid, fund_id uuid, missionary_id uuid, legal_entity_id uuid, donor_id uuid, is_anonymous boolean, gift_date date, currency text, effective_amount_cents bigint, fee_cover_amount_cents bigint, recorded_outside_asym boolean, posted_at timestamp with time zone)",
          },
          {
            signature:
              "posted_gift_effective_lines_for_tenant(uuid,uuid,boolean)",
            owner: "postgres",
            lanname: "sql",
            provolatile: "s",
            proparallel: "u",
            prosecdef: false,
            proconfig: ['search_path=""'],
            acl: "{postgres=X/postgres,service_role=X/postgres}",
            result:
              "TABLE(tenant_id uuid, posted_gift_id uuid, donation_id uuid, fund_id uuid, missionary_id uuid, legal_entity_id uuid, donor_id uuid, is_anonymous boolean, gift_date date, currency text, effective_amount_cents bigint, fee_cover_amount_cents bigint, recorded_outside_asym boolean, posted_at timestamp with time zone, reversed_amount_cents bigint)",
          },
        ]);
      }));

    it("preserves exact multiset parity, deterministic line_number tiebreakers, worker transfer accuracy and lossless keyset traversal across two organizations", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const a = await seedOrganizationLedger(A);
        const b = await seedOrganizationLedger(B);

        const dateBounds = readRow(
          (
            await db.query(
              `SELECT (current_date - 14)::text AS d_from, (current_date - 3)::text AS d_to`,
            )
          ).rows[0],
        );

        const staffChecks: {
          label: string;
          who: Staff;
          filter: PageFilter;
        }[] = [
          { label: "orgA finance unfiltered", who: a.finance, filter: {} },
          {
            label: "orgA finance donorA",
            who: a.finance,
            filter: { donorId: a.donorA },
          },
          {
            label: "orgA finance orgFund2",
            who: a.finance,
            filter: { fundId: a.orgFund2 },
          },
          {
            label: "orgA finance workerA",
            who: a.finance,
            filter: { workerId: a.workerA },
          },
          {
            label: "orgA finance workerB",
            who: a.finance,
            filter: { workerId: a.fieldB },
          },
          {
            label: "orgA finance date range",
            who: a.finance,
            filter: {
              from: readText(dateBounds.d_from),
              to: readText(dateBounds.d_to),
            },
          },
          {
            label: "orgA finance donorA + workerA",
            who: a.finance,
            filter: { donorId: a.donorA, workerId: a.workerA },
          },
          {
            label: "orgA development admin unfiltered",
            who: a.admin,
            filter: {},
          },
          {
            label: "orgA development admin donorA",
            who: a.admin,
            filter: { donorId: a.donorA },
          },
          { label: "orgA development unfiltered", who: a.dev, filter: {} },
          {
            label: "orgA development donorA",
            who: a.dev,
            filter: { donorId: a.donorA },
          },
          {
            label: "orgA development workerA",
            who: a.dev,
            filter: { workerId: a.workerA },
          },
          { label: "orgB finance unfiltered", who: b.finance, filter: {} },
        ];

        for (const check of staffChecks) {
          const readerRows = await matchesPredecessor(
            asMember(check.who),
            `SELECT * FROM public.posted_gift_effective_lines_for_staff($1,$2,$3,$4,$5)`,
            [
              check.filter.donorId ?? null,
              check.filter.fundId ?? null,
              check.filter.workerId ?? null,
              check.filter.from ?? null,
              check.filter.to ?? null,
            ],
          );

          const full = await traverseStaffPages(check.who, check.filter, 100);
          assertStrictlyDescendingKeyset(full.rows);
          expect(full.rows, check.label).toHaveLength(readerRows.length);

          for (const pageSize of [1, 2, 3]) {
            const paged = await traverseStaffPages(
              check.who,
              check.filter,
              pageSize,
            );

            assertStrictlyDescendingKeyset(paged.rows);
            assertNoShortMiddlePage(paged.pageSizes, pageSize);
            expect(paged.rows, `${check.label} take=${pageSize}`).toEqual(
              full.rows,
            );
          }

          await read(
            asMember(check.who),
            `CREATE TEMP TABLE staff_expected AS
             SELECT ${STAFF_SHARED_COLUMNS}
               FROM public.posted_gift_effective_lines_for_staff($1,$2,$3,$4,$5)`,
            [
              check.filter.donorId ?? null,
              check.filter.fundId ?? null,
              check.filter.workerId ?? null,
              check.filter.from ?? null,
              check.filter.to ?? null,
            ],
          );

          const pagePayload = JSON.stringify(full.rows);

          const multisetDiff = await read(
            owner,
            `WITH paged AS (
               SELECT tenant_id, posted_gift_id, fund_id, missionary_id, legal_entity_id, donor_id,
                      gift_date::date AS gift_date, currency, effective_amount_cents::bigint AS effective_amount_cents,
                      recorded_outside_asym
                 FROM jsonb_to_recordset($1::jsonb) AS r(
                   tenant_id uuid, posted_gift_id uuid, fund_id uuid, missionary_id uuid,
                   legal_entity_id uuid, donor_id uuid, gift_date text, currency text,
                   effective_amount_cents text, recorded_outside_asym boolean
                 )
             )
             (TABLE paged EXCEPT ALL TABLE staff_expected)
             UNION ALL
             (TABLE staff_expected EXCEPT ALL TABLE paged)`,
            [pagePayload],
          );

          await db.query("DROP TABLE staff_expected");
          expect(multisetDiff, `${check.label} multiset parity`).toEqual([]);
        }

        const workerAPage = await traverseStaffPages(
          a.finance,
          { workerId: a.workerA },
          2,
        );

        const workerAGiftIds = new Set(
          workerAPage.rows.map((r) => r.posted_gift_id),
        );

        expect(workerAGiftIds.has(a.gifts.directMovedOut.id)).toBe(false);
        expect(workerAGiftIds.has(a.gifts.workerFundMovedOut.id)).toBe(false);
        expect(workerAGiftIds.has(a.gifts.movedInThenOutToOtherWorker.id)).toBe(
          false,
        );
        expect(workerAGiftIds.has(a.gifts.movedIntoWorker.id)).toBe(true);
        expect(workerAGiftIds.has(a.gifts.movedOutAndBack.id)).toBe(true);
        expect(workerAGiftIds.has(a.gifts.anonOriginalWorker.id)).toBe(true);
        expect(
          workerAPage.rows.find(
            (r) => r.posted_gift_id === a.gifts.movedOutAndBack.id,
          )?.designation,
        ).toBe("Restored Worker A Allocation");

        const workerADevPage = await traverseStaffPages(
          a.dev,
          { workerId: a.workerA },
          2,
        );

        expect(
          workerADevPage.rows.find(
            (r) => r.posted_gift_id === a.gifts.anonOriginalWorker.id,
          ),
        ).toMatchObject({
          is_anonymous: true,
          donor_id: null,
          effective_amount_cents: "1735",
        });

        const devDonorAPage = await traverseStaffPages(
          a.dev,
          { donorId: a.donorA },
          2,
        );

        expect(devDonorAPage.rows.some((r) => r.is_anonymous)).toBe(false);
        expect(
          devDonorAPage.rows.some(
            (r) => r.posted_gift_id === a.gifts.unmaskedBySuccessor.id,
          ),
        ).toBe(true);

        const financeDonorAPage = await traverseStaffPages(
          a.finance,
          { donorId: a.donorA },
          2,
        );

        expect(
          financeDonorAPage.rows
            .filter((r) => r.is_anonymous)
            .map((r) => r.posted_gift_id)
            .sort(),
        ).toEqual(
          [a.gifts.anonBySuccessor.id, a.gifts.anonOriginalWorker.id].sort(),
        );
        expect(
          financeDonorAPage.rows
            .filter((r) => r.is_anonymous)
            .every((r) => r.donor_id === a.donorA),
        ).toBe(true);

        const sameGiftTieStaff = await read(
          asMember(a.finance),
          `SELECT effective_amount_cents::int AS cents
             FROM public.posted_gift_effective_lines_for_staff($1, $2, NULL, NULL, NULL)
            WHERE posted_gift_id = $3`,
          [a.donorA, a.orgFund1, a.gifts.sameDayFirst.id],
        );

        expect(sameGiftTieStaff).toEqual([{ cents: 2310 }, { cents: 1470 }]);

        const sameGiftTieTenant = await read(
          service,
          `SELECT effective_amount_cents::int AS cents
             FROM public.posted_gift_effective_lines_for_tenant($1, $2, $3, NULL, NULL, NULL)
            WHERE posted_gift_id = $4`,
          [A.tenant, a.donorA, a.orgFund1, a.gifts.sameDayFirst.id],
        );

        expect(sameGiftTieTenant).toEqual([{ cents: 2310 }, { cents: 1470 }]);

        const sameGiftTiePage = await read(
          asMember(a.finance),
          `SELECT line_number, effective_amount_cents::int AS cents
             FROM public.staff_posted_lines_page($1, $2, NULL, NULL, NULL, NULL, NULL, NULL, 10)
            WHERE posted_gift_id = $3`,
          [a.donorA, a.orgFund1, a.gifts.sameDayFirst.id],
        );

        expect(sameGiftTiePage).toEqual([
          { line_number: 2, cents: 1470 },
          { line_number: 1, cents: 2310 },
        ]);

        const tenantChecks: [string, unknown[]][] = [
          ["tenant unfiltered", [A.tenant, null, null, null, null, null]],
          ["tenant donorA", [A.tenant, a.donorA, null, null, null, null]],
          ["tenant orgFund2", [A.tenant, null, a.orgFund2, null, null, null]],
          ["tenant workerA", [A.tenant, null, null, a.workerA, null, null]],
          [
            "tenant donorA + workerA",
            [A.tenant, a.donorA, null, a.workerA, null, null],
          ],
          [
            "tenant date range",
            [A.tenant, null, null, null, dateBounds.d_from, dateBounds.d_to],
          ],
          ["orgB unfiltered", [B.tenant, null, null, null, null, null]],
        ];

        for (const [label, params] of tenantChecks) {
          const rows = await matchesPredecessor(
            service,
            `SELECT * FROM public.posted_gift_effective_lines_for_tenant($1,$2,$3,$4,$5,$6)`,
            params,
          );

          expect(rows.length, label).toBeGreaterThan(0);
        }

        const tenantWorkerAnon = await read(
          service,
          `SELECT donor_id, is_anonymous, effective_amount_cents::int AS cents
             FROM public.posted_gift_effective_lines_for_tenant($1, NULL, NULL, $2, NULL, NULL)
            WHERE posted_gift_id = $3`,
          [A.tenant, a.workerA, a.gifts.anonOriginalWorker.id],
        );

        expect(tenantWorkerAnon).toEqual([
          { donor_id: null, is_anonymous: true, cents: 1735 },
        ]);

        const reversalsRows = await matchesPredecessor(
          service,
          `SELECT * FROM public.posted_gift_effective_lines_for_tenant($1,$2,true)`,
          [A.tenant, a.donorA],
        );

        expect(
          reversalsRows.some(
            (r) =>
              r.posted_gift_id === a.gifts.disputed.id &&
              Number(r.reversed_amount_cents) === 4125,
          ),
        ).toBe(true);
        await expect(
          read(
            service,
            `SELECT * FROM public.posted_gift_effective_lines_for_tenant($1,$2,false)`,
            [A.tenant, a.donorA],
          ),
        ).resolves.toEqual([]);
      }));

    it("enforces two-organization isolation, refuses unauthorized roles with 42501 and rejects partial cursors or out-of-range take with 22023", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const a = await seedOrganizationLedger(A);
        const b = await seedOrganizationLedger(B);

        const revokedInactive = await staff(db, A, "finance");
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [revokedInactive.assignment],
        );

        const revokedAtStaff = await staff(db, A, "finance");
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET revoked_at = now() WHERE id = $1",
          [revokedAtStaff.assignment],
        );

        const crossTenantRows = await read(
          asMember(a.finance),
          `SELECT * FROM public.staff_posted_lines_page($1,$2,$3,NULL,NULL,NULL,NULL,NULL,50)`,
          [b.donorA, b.orgFund1, b.workerA],
        );

        expect(crossTenantRows).toEqual([]);

        const crossTenantAll = await read(
          asMember(a.finance),
          `SELECT tenant_id FROM public.staff_posted_lines_page(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,100)`,
        );

        expect(crossTenantAll.length).toBeGreaterThan(0);
        expect(crossTenantAll.every((r) => r.tenant_id === A.tenant)).toBe(
          true,
        );

        const refusedCallers: [string, Staff, Record<string, string> | null][] =
          [
            [
              "donor role",
              a.giverA,
              {
                "x-asym-tenant": A.tenant,
                "x-asym-assignment": a.giverA.assignment,
              },
            ],
            [
              "missionary role",
              a.fieldA,
              {
                "x-asym-tenant": A.tenant,
                "x-asym-assignment": a.fieldA.assignment,
              },
            ],
            [
              "revoked inactive staff",
              revokedInactive,
              {
                "x-asym-tenant": A.tenant,
                "x-asym-assignment": revokedInactive.assignment,
              },
            ],
            [
              "revoked_at staff",
              revokedAtStaff,
              {
                "x-asym-tenant": A.tenant,
                "x-asym-assignment": revokedAtStaff.assignment,
              },
            ],
            [
              "mismatched tenant header",
              a.finance,
              {
                "x-asym-tenant": B.tenant,
                "x-asym-assignment": a.finance.assignment,
              },
            ],
            ["missing headers", a.finance, null],
          ];

        for (const [label, who, headers] of refusedCallers) {
          const denied = await asCaller(
            db,
            who,
            "SELECT * FROM public.staff_posted_lines_page(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,0)",
            [],
            headers,
          );

          expect(
            denied,
            `${label} must fail with 42501 before param checks`,
          ).toMatchObject({
            ok: false,
            code: "42501",
          });
        }

        for (const dbRole of ["anon", "service_role"] as const) {
          await role(db, dbRole);

          const denied = await attempt(
            db,
            "SELECT * FROM public.staff_posted_lines_page()",
          );

          await role(db, null);
          expect(
            denied,
            `${dbRole} denied public.staff_posted_lines_page`,
          ).toMatchObject({
            ok: false,
            code: "42501",
          });
        }

        for (const dbRole of [
          "anon",
          "authenticated",
          "service_role",
        ] as const) {
          await role(db, dbRole);

          const denied = await attempt(
            db,
            "SELECT * FROM private.tenant_posted_lines_page($1)",
            [A.tenant],
          );

          await role(db, null);
          expect(
            denied,
            `${dbRole} denied private.tenant_posted_lines_page`,
          ).toMatchObject({
            ok: false,
            code: "42501",
          });
        }

        const sampleGiftId = a.gifts.ordinary.id;

        const partialCursors: [
          string,
          string | null,
          string | null,
          number | null,
        ][] = [
          ["date only", "2026-12-01", null, null],
          ["gift only", null, sampleGiftId, null],
          ["line only", null, null, 1],
          ["date + gift", "2026-12-01", sampleGiftId, null],
          ["date + line", "2026-12-01", null, 1],
          ["gift + line", null, sampleGiftId, 1],
        ];

        for (const [label, afterDate, afterGift, afterLine] of partialCursors) {
          const staffRes = await asCaller(
            db,
            a.finance,
            "SELECT * FROM public.staff_posted_lines_page(NULL,NULL,NULL,NULL,NULL,$1,$2,$3,10)",
            [afterDate, afterGift, afterLine],
          );

          expect(staffRes, `staff partial cursor: ${label}`).toMatchObject({
            ok: false,
            code: "22023",
          });

          await role(db, null);

          const privRes = await attempt(
            db,
            "SELECT * FROM private.tenant_posted_lines_page($1,NULL,NULL,NULL,NULL,NULL,$2,$3,$4,10)",
            [A.tenant, afterDate, afterGift, afterLine],
          );

          expect(privRes, `private partial cursor: ${label}`).toMatchObject({
            ok: false,
            code: "22023",
          });
        }

        for (const badTake of [0, -5, 1001, null]) {
          const staffRes = await asCaller(
            db,
            a.finance,
            "SELECT * FROM public.staff_posted_lines_page(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,$1)",
            [badTake],
          );

          expect(staffRes, `staff bad take=${String(badTake)}`).toMatchObject({
            ok: false,
            code: "22023",
          });

          await role(db, null);

          const privRes = await attempt(
            db,
            "SELECT * FROM private.tenant_posted_lines_page($1,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,$2)",
            [A.tenant, badTake],
          );

          expect(privRes, `private bad take=${String(badTake)}`).toMatchObject({
            ok: false,
            code: "22023",
          });
        }

        await role(db, null);

        await expect(
          attempt(db, "SELECT * FROM private.tenant_posted_lines_page(NULL)"),
        ).resolves.toMatchObject({ ok: false, code: "22023" });

        const maxBound = await read(
          asMember(a.finance),
          "SELECT count(*)::int AS c FROM public.staff_posted_lines_page(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,1000)",
        );

        expect(Number(readRow(maxBound[0]).c)).toBeGreaterThan(0);

        const invertedRange = await read(
          asMember(a.finance),
          "SELECT * FROM public.staff_posted_lines_page(NULL,NULL,NULL,'2027-01-10','2027-01-01',NULL,NULL,NULL,10)",
        );

        expect(invertedRange).toEqual([]);
      }));

    it("keeps custom indexed plans past prepared call 8 without generic-plan collapse as unrelated ledger rows grow", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const tinyDonor = readText((await member(A, "donor")).donor);
        const heavyDonor = readText((await member(A, "donor")).donor);
        const decoyDonor = readText((await member(A, "donor")).donor);
        const targetWorker = readText((await member(A, "missionary")).worker);

        const workerFund = await createFund(
          A,
          "Target Worker Fund",
          targetWorker,
        );

        const otherFund = await createFund(A, "Other General Fund");
        const fee = await feeFund(db, A);

        const tiny1 = await post(
          A,
          tinyDonor,
          [
            { fund: A.fund, amount: 3125 },
            { worker: targetWorker, amount: 1875 },
            { fund: fee, fee: true, amount: 150 },
          ],
          { kind: "manual", day: 1 },
        );

        await entry(A, tiny1.id, requiredFixture(tiny1.lines[0]), -125);

        const tiny2 = await post(
          A,
          tinyDonor,
          [{ fund: workerFund, amount: 2450 }],
          { kind: "manual", day: 2 },
        );

        const movedIn = await post(
          A,
          heavyDonor,
          [{ fund: otherFund, amount: 1920 }],
          { kind: "manual", day: 3 },
        );

        await successor(A, movedIn.id, finance, "fund_correction", {
          line: movedIn.lines[0],
          from: otherFund,
          fund: workerFund,
        });

        const movedOut = await post(
          A,
          heavyDonor,
          [{ fund: workerFund, amount: 1410 }],
          { kind: "manual", day: 4 },
        );

        await successor(A, movedOut.id, finance, "fund_correction", {
          line: movedOut.lines[0],
          from: workerFund,
          fund: otherFund,
        });

        for (let i = 0; i < 18; i += 1) {
          const g = await post(
            A,
            heavyDonor,
            [
              { fund: A.fund, amount: 1500 + i },
              { fund: otherFund, amount: 700 + i },
            ],
            { kind: "manual", day: 5 + i },
          );

          await entry(A, g.id, requiredFixture(g.lines[0]), -50);
        }

        const decoyHistoric = await post(
          A,
          decoyDonor,
          [{ fund: A.fund, amount: 4000 }],
          { kind: "imported", day: 25 },
        );

        await entry(A, decoyHistoric.id, null, -500);
        await seedDecoyGifts(A, decoyDonor, 1024);

        async function runPreparedCalls(
          caller: Caller,
          stmtName: string,
          sql: string,
          argSets: unknown[][],
          kind: "donor" | "worker",
        ) {
          const summaries: {
            call: number;
            rowCount: number;
            hasExpectedIndex: boolean;
            unkeyedEntries: string[];
            maxEntryExamined: number;
          }[] = [];

          let currentPlans: Plan[][] = [];

          const collect = ({ message }: { message?: string }) => {
            if (message?.includes('"Query Text"')) {
              currentPlans.push(nodes(explainPlan(message)));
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
            await withPreparedSession(caller, async () => {
              for (const [idx, values] of argSets.entries()) {
                const callNo = idx + 1;
                currentPlans = [];

                const res = await db.query({
                  name: stmtName,
                  text: sql,
                  values,
                });

                const flat = currentPlans.flat();

                const giftScans = flat.filter(
                  (n) => n["Relation Name"] === "posted_gifts",
                );

                const lineScans = flat.filter(
                  (n) => n["Relation Name"] === "posted_gift_lines",
                );

                const entryScans = flat.filter(
                  (n) => n["Relation Name"] === "posted_gift_entries",
                );

                const hasExpectedIndex =
                  kind === "donor"
                    ? giftScans.some(keyedByDonor)
                    : lineScans.some(keyedByWorkerOrFund);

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

                summaries.push({
                  call: callNo,
                  rowCount: res.rows.length,
                  hasExpectedIndex,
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

          const replays = (await replayCalls()) - beforeReplays;

          return { summaries, replays };
        }

        const donorSequence = [
          [tinyDonor, 10],
          [heavyDonor, 10],
          [tinyDonor, 10],
          [heavyDonor, 10],
          [tinyDonor, 10],
          [heavyDonor, 10],
          [tinyDonor, 10],
          [heavyDonor, 10],
          [tinyDonor, 10],
          [heavyDonor, 10],
        ];

        const assertCustomCalls = (
          label: string,
          result: Awaited<ReturnType<typeof runPreparedCalls>>,
        ) => {
          expect(result.summaries.length, label).toBeGreaterThanOrEqual(8);
          expect(result.replays, `${label} replays`).toBe(0);

          for (const c of result.summaries) {
            expect(
              c.hasExpectedIndex,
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

        const staffPageDonor1 = await runPreparedCalls(
          asMember(finance),
          "prep_staff_page_donor_1",
          "SELECT * FROM public.staff_posted_lines_page($1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, $2)",
          donorSequence,
          "donor",
        );

        assertCustomCalls(
          "staff_posted_lines_page donor @1024",
          staffPageDonor1,
        );
        expect(readRow(staffPageDonor1.summaries[8]).rowCount).toBe(3);
        expect(readRow(staffPageDonor1.summaries[9]).rowCount).toBe(10);

        const staffPageWorker1 = await runPreparedCalls(
          asMember(finance),
          "prep_staff_page_worker_1",
          "SELECT * FROM public.staff_posted_lines_page(NULL, NULL, $1, NULL, NULL, NULL, NULL, NULL, $2)",
          Array.from({ length: 9 }, () => [targetWorker, 10]),
          "worker",
        );

        assertCustomCalls(
          "staff_posted_lines_page worker @1024",
          staffPageWorker1,
        );
        expect(readRow(staffPageWorker1.summaries[8]).rowCount).toBe(3);

        const staffReaderDonor1 = await runPreparedCalls(
          asMember(finance),
          "prep_staff_reader_donor_1",
          "SELECT * FROM public.posted_gift_effective_lines_for_staff($1, NULL, NULL, NULL, NULL)",
          donorSequence.map(([d]) => [d]),
          "donor",
        );

        assertCustomCalls(
          "posted_gift_effective_lines_for_staff donor @1024",
          staffReaderDonor1,
        );
        expect(readRow(staffReaderDonor1.summaries[8]).rowCount).toBe(3);

        const tenantReaderDonor1 = await runPreparedCalls(
          service,
          "prep_tenant_reader_donor_1",
          "SELECT * FROM public.posted_gift_effective_lines_for_tenant($1, $2, NULL, NULL, NULL, NULL)",
          donorSequence.map(([d]) => [A.tenant, d]),
          "donor",
        );

        assertCustomCalls(
          "posted_gift_effective_lines_for_tenant donor @1024",
          tenantReaderDonor1,
        );
        expect(readRow(tenantReaderDonor1.summaries[8]).rowCount).toBe(3);

        const tenantReaderWorker1 = await runPreparedCalls(
          service,
          "prep_tenant_reader_worker_1",
          "SELECT * FROM public.posted_gift_effective_lines_for_tenant($1, NULL, NULL, $2, NULL, NULL)",
          Array.from({ length: 9 }, () => [A.tenant, targetWorker]),
          "worker",
        );

        assertCustomCalls(
          "posted_gift_effective_lines_for_tenant worker @1024",
          tenantReaderWorker1,
        );
        expect(readRow(tenantReaderWorker1.summaries[8]).rowCount).toBe(3);

        await seedDecoyGifts(A, decoyDonor, 4096);

        const staffPageDonor2 = await runPreparedCalls(
          asMember(finance),
          "prep_staff_page_donor_2",
          "SELECT * FROM public.staff_posted_lines_page($1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, $2)",
          donorSequence,
          "donor",
        );

        assertCustomCalls(
          "staff_posted_lines_page donor @5120",
          staffPageDonor2,
        );
        expect(readRow(staffPageDonor2.summaries[8]).rowCount).toBe(3);

        const staffPageWorker2 = await runPreparedCalls(
          asMember(finance),
          "prep_staff_page_worker_2",
          "SELECT * FROM public.staff_posted_lines_page(NULL, NULL, $1, NULL, NULL, NULL, NULL, NULL, $2)",
          Array.from({ length: 9 }, () => [targetWorker, 10]),
          "worker",
        );

        assertCustomCalls(
          "staff_posted_lines_page worker @5120",
          staffPageWorker2,
        );
        expect(readRow(staffPageWorker2.summaries[8]).rowCount).toBe(3);

        const tinyCheck = await read(
          asMember(finance),
          "SELECT posted_gift_id, line_number FROM public.staff_posted_lines_page($1, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 10)",
          [tinyDonor],
        );

        expect(tinyCheck).toEqual([
          { posted_gift_id: tiny1.id, line_number: 2 },
          { posted_gift_id: tiny1.id, line_number: 1 },
          { posted_gift_id: tiny2.id, line_number: 1 },
        ]);
      }));

    it("restores predecessor reader definitions, owners and grants on Down and reapplies Up cleanly", () =>
      inTx(db, async () => {
        const state = async () =>
          readRow(
            (
              await db.query(
                `SELECT ARRAY(
                        SELECT pg_get_functiondef(p.oid)
                               || '|' || pg_get_userbyid(p.proowner)
                               || '|' || COALESCE(p.proacl::text, '')
                          FROM pg_proc AS p
                         WHERE p.oid = ANY(ARRAY[$1::regprocedure, $2::regprocedure])
                         ORDER BY p.oid::regprocedure::text
                      ) AS readers,
                      to_regprocedure($3) IS NOT NULL AS staff_page,
                      to_regprocedure($4) IS NOT NULL AS tenant_page,
                      (
                        SELECT count(*)::int
                          FROM pg_proc AS hp
                         WHERE hp.pronamespace = 'private'::regnamespace
                           AND hp.proname LIKE 'tenant_posted_lines_page%'
                      ) AS private_page_count`,
                [STAFF_READER, TENANT_READER, STAFF_PAGE, TENANT_PAGE],
              )
            ).rows[0],
          );

        await role(db, null);
        const live = await state();
        expect(live.staff_page).toBe(true);
        expect(live.tenant_page).toBe(true);
        expect(live.private_page_count).toBeGreaterThanOrEqual(1);

        await db.query("SAVEPOINT predecessor_state");
        await db.query(predecessorSql);
        const prior = await state();
        await db.query("ROLLBACK TO SAVEPOINT predecessor_state");
        await db.query("RELEASE SAVEPOINT predecessor_state");
        expect(prior.readers).not.toEqual(live.readers);

        const down = downBody();
        expect(down).toBeTruthy();
        await db.query(readText(down));
        await expect(state()).resolves.toEqual({
          readers: prior.readers,
          staff_page: false,
          tenant_page: false,
          private_page_count: 0,
        });

        await db.query(upBody());
        await expect(state()).resolves.toEqual(live);
      }));
  },
);
