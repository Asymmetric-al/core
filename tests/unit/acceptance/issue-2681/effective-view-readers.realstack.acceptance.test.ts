import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  enterAs,
  feeFund,
  giftIntake,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";
import {
  readInteger,
  readPostedLines,
  readRow,
  readRowId,
} from "./postgres-result";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

const MIGRATION =
  "supabase/migrations/20270178010000_al2681_effective_view_and_fee_readers.sql";

const PREDECESSOR =
  "supabase/migrations/20270120010000_wp8c2_staff_actions.sql";

const REPLAY = "private.historic_designated_balances(uuid,uuid)";

const REPLAY_EXCLUDING =
  "private.historic_designated_balances(uuid,uuid,uuid[])";

const LINES = "public.line_based_gift_lines(uuid,uuid[])";
const REFUNDABLE = "private.posted_refundable_balances(uuid,uuid)";
const VIEW = "private.posted_gift_current_lines";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

function between(sql: string, start: string, end: string) {
  const from = sql.indexOf(start);
  const to = sql.indexOf(end, from);

  if (from === -1 || to < from) {
    throw new Error(`Missing ${start}`);
  }

  return sql.slice(from, to + end.length);
}

const predecessorSql = readFileSync(PREDECESSOR, "utf-8");

const predecessor = [
  between(
    predecessorSql,
    "CREATE OR REPLACE FUNCTION private.historic_designated_balances(",
    "END $$;",
  ),
  between(
    predecessorSql,
    "CREATE OR REPLACE VIEW private.posted_gift_current_lines AS",
    "r.line_id=l.id;",
  ),
  between(
    predecessorSql,
    "CREATE OR REPLACE FUNCTION public.line_based_gift_lines(",
    "$function$;",
  ),
  between(
    predecessorSql,
    "CREATE OR REPLACE FUNCTION private.posted_refundable_balances(",
    "\n$$;",
  ),
].join("\n");

const migration = () => readFileSync(MIGRATION, "utf-8");

const upBody = () => {
  const sql = migration();

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

const migrationNamed = (pattern: RegExp) =>
  readFileSync(
    `supabase/migrations/${must(
      readdirSync("supabase/migrations").find((name) => pattern.test(name)),
    )}`,
    "utf-8",
  );

const laterChanges = () =>
  [
    between(
      migrationNamed(/^\d+_al2671_reads_and_scope\.sql$/),
      "ALTER FUNCTION public.line_based_gift_lines(",
      ";",
    ),
    between(
      migrationNamed(/^\d+_al2671_r66_imported_gift_corrections\.sql$/),
      "DO $patch$",
      "$patch$;",
    ),
    between(
      migrationNamed(/^\d+_al3450_gift_lines_by_key\.sql$/),
      "CREATE OR REPLACE FUNCTION public.line_based_gift_lines(",
      "$function$;",
    ),
  ].join("\n");

const downBody = () =>
  /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m
    .exec(migration())?.[1]
    ?.replaceAll(/^-- ?/gm, "");

type Plan = {
  "Node Type": string;
  "Relation Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Rows Removed by Index Recheck"?: number;
  "Index Cond"?: string;
  "Recheck Cond"?: string;
  Filter?: string;
  Plans?: Plan[];
};

const planNode: z.ZodType<Plan> = z.lazy(() =>
  z.looseObject({
    "Node Type": z.string(),
    "Relation Name": z.string().optional(),
    "Actual Rows": z.number(),
    "Actual Loops": z.number(),
    "Rows Removed by Filter": z.number().optional(),
    "Rows Removed by Index Recheck": z.number().optional(),
    "Index Cond": z.string().optional(),
    "Recheck Cond": z.string().optional(),
    Filter: z.string().optional(),
    Plans: z.array(planNode).optional(),
  }),
);

function loggedPlan(message: string) {
  const logged = readRow(JSON.parse(message.slice(message.indexOf("{"))));

  return planNode.parse(logged.Plan);
}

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

type Caller =
  | { as: "owner" }
  | { as: "service" }
  | { as: "guard"; tenant: string }
  | { as: "member"; who: Staff };

type Allocation = {
  fund?: string;
  worker?: string;
  fee?: boolean;
  amount: number;
};

type Posted = { id: string; donation: string | null; lines: string[] };

const owner: Caller = { as: "owner" };
const service: Caller = { as: "service" };
const guard = (side: Side): Caller => ({ as: "guard", tenant: side.tenant });
const as = (who: Staff): Caller => ({ as: "member", who });

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 effective posted-gift view, historical replay and fee readers",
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
        if (caller.as === "service") {
          await role(db, "service_role");
        } else if (caller.as === "guard") {
          await enterAs(db, "tenant_guard", caller.tenant);
        } else {
          await role(db, null);
        }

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
      await db.query(predecessor);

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

    async function nestedPlans(run: () => Promise<void>) {
      const logged: Plan[][] = [];

      const collect = ({ message }: { message?: string }) => {
        if (message?.includes('"Query Text"')) {
          logged.push(nodes(loggedPlan(message)));
        }
      };

      await db.query(`LOAD 'auto_explain';
      SET LOCAL auto_explain.log_analyze=on; SET LOCAL auto_explain.log_timing=off;
      SET LOCAL auto_explain.log_buffers=on; SET LOCAL auto_explain.log_verbose=on;
      SET LOCAL auto_explain.log_nested_statements=on; SET LOCAL auto_explain.log_format='json';
      SET LOCAL client_min_messages='log'; SET LOCAL auto_explain.log_min_duration=0`);
      db.on("notice", collect);

      try {
        await run();
      } finally {
        db.off("notice", collect);
        await db.query(
          "SET LOCAL auto_explain.log_min_duration=-1; SET LOCAL client_min_messages='notice'",
        );
      }

      return logged;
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

    async function measure(run: () => Promise<unknown[]>) {
      await db.query("SET LOCAL track_functions='pl'");
      const before = await replayCalls();
      let rows: unknown[] = [];

      await db.query("SET LOCAL statement_timeout='15s'");

      let plans: Plan[][];

      try {
        plans = await nestedPlans(async () => {
          rows = await run();
        });
      } finally {
        await db.query("RESET statement_timeout");
      }

      const scans = plans
        .flat()
        .filter((n) => n["Relation Name"] === "posted_gift_entries");

      return {
        rows,
        replays: (await replayCalls()) - before,
        scans: scans.length > 0,
        unkeyed: scans
          .filter((scan) => !keyedByGift(scan))
          .map((scan) =>
            [
              scan["Node Type"],
              scan["Index Cond"] ?? scan["Recheck Cond"],
              scan.Filter,
            ]
              .filter(Boolean)
              .join(" "),
          ),
        examined: Math.max(
          0,
          ...scans.map(
            (scan) =>
              scan["Actual Rows"] +
              (scan["Rows Removed by Filter"] ?? 0) +
              (scan["Rows Removed by Index Recheck"] ?? 0),
          ),
        ),
        loops: Math.max(0, ...scans.map((scan) => scan["Actual Loops"])),
      };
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

    async function post(
      side: Side,
      donor: string,
      allocations: Allocation[],
      kind: "linked" | "manual" | "imported",
      day: number,
    ): Promise<Posted> {
      const imported = kind === "imported";
      const amount = allocations.reduce((sum, a) => sum + a.amount, 0);

      const feeCents = allocations
        .filter((a) => a.fee)
        .reduce((sum, a) => sum + a.amount, 0);

      const donation =
        kind === "linked"
          ? (
              await giftIntake(db, side, {
                contact: null,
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
           receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
         VALUES($1,$2,$3,$1::uuid::text,$4,$5,$6,$7,$8,'usd',current_date-$9::int,$10,$11,$12,$12,$13)`,
        [
          id,
          side.tenant,
          donation,
          imported ? "import" : "manual",
          donor,
          side.entity,
          amount,
          feeCents,
          day,
          imported,
          imported ? randomUUID() : null,
          imported ? "recorded_outside_asym" : "issuer_tax_id_missing",
          imported ? "import" : "human",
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
      line: string | null | undefined,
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
           gen_random_uuid(),decode(repeat('01',32),'hex'),$3::text,$4::uuid,$5::uuid,$6::uuid,$7::text,
           $8::boolean,'Reviewed fixture',$9::uuid,$10::uuid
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

    async function ledger(side: Side) {
      const giver = await member(side, "donor");
      const field = await member(side, "missionary");
      const finance = await staff(db, side, "finance");
      const fee = await feeFund(db, side);

      const second = readRowId(
        (
          await db.query(
            `INSERT INTO public.funds(tenant_id,legal_entity_id,name,public_visibility)
           VALUES($1,$2,'Second fund','direct_link_only') RETURNING id`,
            [side.tenant, side.entity],
          )
        ).rows[0],
      );

      const donor = must(giver.donor);
      const worker = must(field.worker);
      const fund = side.fund;

      const ordinary = await post(
        side,
        donor,
        [{ fund, amount: 5000 }],
        "linked",
        1,
      );

      const split = await post(
        side,
        donor,
        [
          { fund, amount: 6000 },
          { worker, amount: 4000 },
          { fund: fee, fee: true, amount: 300 },
        ],
        "linked",
        2,
      );

      await entry(side, split.id, split.lines[0], -1000);
      await entry(side, split.id, split.lines[2], -100);

      const refunded = await post(
        side,
        donor,
        [
          { fund, amount: 3000 },
          { fund: fee, fee: true, amount: 200 },
        ],
        "linked",
        3,
      );

      await entry(side, refunded.id, refunded.lines[0], -3000);
      await entry(side, refunded.id, refunded.lines[1], -200);

      const reinstated = await post(
        side,
        donor,
        [{ fund, amount: 2500 }],
        "linked",
        4,
      );

      await entry(side, reinstated.id, reinstated.lines[0], -2500);
      await entry(side, reinstated.id, reinstated.lines[0], 2500);

      const disputed = await post(
        side,
        donor,
        [
          { fund, amount: 4000 },
          { worker, amount: 1000 },
        ],
        "linked",
        5,
      );

      await entry(
        side,
        disputed.id,
        disputed.lines[1],
        -1000,
        "dispute_reversal",
      );
      await entry(
        side,
        disputed.id,
        disputed.lines[1],
        1000,
        "dispute_reinstatement",
      );
      await entry(
        side,
        disputed.id,
        disputed.lines[0],
        -4000,
        "dispute_reversal",
      );

      const corrected = await post(
        side,
        donor,
        [
          { fund, amount: 7000 },
          { worker, amount: 3000 },
          { fund: fee, fee: true, amount: 100 },
        ],
        "manual",
        6,
      );

      await successor(side, corrected.id, finance, "amount_correction");
      await entry(
        side,
        corrected.id,
        corrected.lines[0],
        -700,
        "correction_delta",
      );
      await entry(
        side,
        corrected.id,
        corrected.lines[1],
        -300,
        "correction_delta",
      );

      const moved = await post(
        side,
        donor,
        [{ fund, amount: 5000 }],
        "linked",
        7,
      );

      await successor(side, moved.id, finance, "fund_correction", {
        line: moved.lines[0],
        from: fund,
        fund: second,
      });
      await entry(side, moved.id, moved.lines[0], -5000, "correction_delta");
      await entry(side, moved.id, moved.lines[0], 5000, "correction_delta");

      const relabeled = await post(
        side,
        donor,
        [{ worker, amount: 1500 }],
        "linked",
        8,
      );

      await successor(side, relabeled.id, finance, "designation_correction", {
        line: relabeled.lines[0],
        designation: "Field support",
      });

      const hidden = await post(
        side,
        donor,
        [{ fund, amount: 900 }],
        "imported",
        9,
      );

      await successor(side, hidden.id, finance, "anonymity_correction", {
        anonymous: true,
      });

      const voided = await post(
        side,
        donor,
        [
          { fund, amount: 6000 },
          { fund: fee, fee: true, amount: 200 },
        ],
        "imported",
        10,
      );

      await successor(side, voided.id, finance, "imported_void");
      await entry(side, voided.id, null, -6200, "correction_delta");

      const historic = await post(
        side,
        donor,
        [
          { fund, amount: 8000 },
          { worker, amount: 2000 },
          { fund: fee, fee: true, amount: 300 },
        ],
        "imported",
        11,
      );

      await entry(side, historic.id, null, -1500);
      await entry(side, historic.id, historic.lines[1], -500);
      await entry(side, historic.id, null, 200, "correction_delta");
      await entry(side, historic.id, historic.lines[2], -50);

      const gifts = {
        ordinary,
        split,
        refunded,
        reinstated,
        disputed,
        corrected,
        moved,
        relabeled,
        hidden,
        voided,
        historic,
      };

      return { giver, field, finance, fee, second, gifts };
    }

    async function history(side: Side, donor: string, finance: Staff) {
      const voided = await post(
        side,
        donor,
        [{ amount: 4000 }],
        "imported",
        20,
      );

      await successor(side, voided.id, finance, "imported_void");
      await entry(side, voided.id, null, -4000, "correction_delta");

      const historic = await post(
        side,
        donor,
        [{ amount: 3000 }, { amount: 1000 }],
        "imported",
        21,
      );

      await entry(side, historic.id, null, -700);
      await entry(side, historic.id, historic.lines[0], -100);

      return historic;
    }

    async function noise(side: Side, donor: string, count: number) {
      await role(db, null);
      await db.query("SET LOCAL plan_cache_mode='force_custom_plan'");
      await db.query(
        `WITH gifts AS (
           INSERT INTO public.posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
             amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
           SELECT $1,gen_random_uuid()::text,'manual',$2,$3,1000,'usd',current_date-30,
             'issuer_tax_id_missing','issuer_tax_id_missing','human'
             FROM generate_series(1,$5::int) RETURNING id
         ), lines AS (
           INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
           SELECT $1,id,$3,'usd',1,$4,1000 FROM gifts RETURNING id,posted_gift_id
         )
         INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
           currency,entry_kind,amount_delta_cents,source_key)
         SELECT $1,posted_gift_id,id,$3,'usd','refund_reversal',-1,'unrelated' FROM lines`,
        [side.tenant, donor, side.entity, side.fund, count],
      );
      await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
      await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);
      await db.query("RESET plan_cache_mode");
      await db.query(
        "ANALYZE public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries, public.posted_gift_successors",
      );
    }

    it("keeps the replay helpers, the view and both fee readers at their owners, marks and grants", () =>
      inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS signature, pg_get_userbyid(p.proowner) AS owner, l.lanname,
             p.provolatile, p.proparallel, p.prosecdef, p.proconfig, p.proacl::text AS acl,
             pg_get_function_result(p.oid) AS result
           FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
           WHERE p.oid = ANY(ARRAY[to_regprocedure($1),to_regprocedure($2),to_regprocedure($3),to_regprocedure($4)])
           ORDER BY array_position(ARRAY[to_regprocedure($1),to_regprocedure($2),to_regprocedure($3),to_regprocedure($4)]::oid[],p.oid)`,
          [REPLAY, REPLAY_EXCLUDING, REFUNDABLE, LINES],
        );

        const marks = {
          owner: "postgres",
          provolatile: "s",
          proparallel: "u",
          proconfig: ['search_path=""'],
        };

        const replay = {
          ...marks,
          lanname: "plpgsql",
          prosecdef: false,
          acl: "{postgres=X/postgres}",
          result: "TABLE(line_id uuid, cents bigint)",
        };

        expect(rows).toEqual([
          { ...replay, signature: REPLAY },
          { ...replay, signature: REPLAY_EXCLUDING },
          {
            ...marks,
            signature: REFUNDABLE,
            lanname: "sql",
            prosecdef: true,
            acl: "{postgres=X/postgres,tenant_guard=X/postgres}",
            result:
              "TABLE(tenant_id uuid, posted_gift_id uuid, posted_gift_line_id uuid, line_number integer, cents bigint)",
          },
          {
            ...marks,
            signature: "line_based_gift_lines(uuid,uuid[])",
            lanname: "sql",
            prosecdef: true,
            proconfig: ['search_path=""', "join_collapse_limit=12", "jit=off"],
            acl: "{postgres=X/postgres,service_role=X/postgres}",
            result:
              "TABLE(donation_id uuid, line_number integer, fund_id uuid, fund_name text, missionary_id uuid, worker_public_name text, is_fee_cover boolean, amount bigint)",
          },
        ]);

        const view = await db.query(
          `SELECT pg_get_userbyid(c.relowner) AS owner, c.relacl::text AS acl, c.reloptions,
             ARRAY(SELECT a.attname || ' ' || format_type(a.atttypid,a.atttypmod) FROM pg_attribute a
               WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum) AS columns
           FROM pg_class c WHERE c.oid=$1::regclass`,
          [VIEW],
        );

        expect(view.rows).toEqual([
          {
            owner: "postgres",
            acl: "{postgres=arwdDxtm/postgres}",
            reloptions: null,
            columns: [
              "tenant_id uuid",
              "posted_gift_id uuid",
              "fund_id uuid",
              "missionary_id uuid",
              "legal_entity_id uuid",
              "donor_id uuid",
              "gift_date date",
              "currency text",
              "effective_amount_cents bigint",
              "recorded_outside_asym boolean",
              "posted_gift_line_id uuid",
              "line_number integer",
              "designation text",
              "is_anonymous boolean",
              "is_void boolean",
              "successor_id uuid",
              "revision integer",
            ],
          },
        ]);
      }));

    it("returns the shipped rows for refunds, disputes, corrections, voids and history in each tenant", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const a = await ledger(A);
        const b = await ledger(B);
        const tenants = [A.tenant, B.tenant];
        const giftsA = Object.values(a.gifts);
        const giftsB = Object.values(b.gifts);

        const lines = await matchesPredecessor(
          owner,
          `SELECT * FROM private.posted_gift_current_lines WHERE tenant_id = ANY($1)`,
          [tenants],
        );

        const cents = (side: Side, gift: Posted) =>
          lines
            .filter(
              (l) =>
                l.tenant_id === side.tenant && l.posted_gift_id === gift.id,
            )
            .sort((x, y) => Number(x.line_number) - Number(y.line_number))
            .map((l) => Number(l.effective_amount_cents));

        for (const [side, fixture] of [
          [A, a],
          [B, b],
        ] as const) {
          const g = fixture.gifts;

          expect({
            ordinary: cents(side, g.ordinary),
            split: cents(side, g.split),
            refunded: cents(side, g.refunded),
            reinstated: cents(side, g.reinstated),
            disputed: cents(side, g.disputed),
            corrected: cents(side, g.corrected),
            moved: cents(side, g.moved),
            relabeled: cents(side, g.relabeled),
            hidden: cents(side, g.hidden),
            voided: cents(side, g.voided),
            historic: cents(side, g.historic),
          }).toEqual({
            ordinary: [5000],
            split: [5000, 4000],
            refunded: [0],
            reinstated: [2500],
            disputed: [0, 1000],
            corrected: [6300, 2700],
            moved: [5000],
            relabeled: [1500],
            hidden: [900],
            voided: [0],
            historic: [6970, 1230],
          });

          expect(
            lines.find((l) => l.posted_gift_id === g.moved.id)?.fund_id,
          ).toBe(fixture.second);
          expect(
            lines.find((l) => l.posted_gift_id === g.hidden.id)?.is_anonymous,
          ).toBe(true);
          expect(
            lines.find((l) => l.posted_gift_id === g.voided.id)?.is_void,
          ).toBe(true);
        }

        expect(lines).toHaveLength(2 * 15);

        await matchesPredecessor(
          owner,
          `SELECT * FROM public.posted_gift_effective_lines WHERE tenant_id = ANY($1)`,
          [tenants],
        );

        const refundable = await matchesPredecessor(
          guard(A),
          `SELECT b.* FROM unnest($2::uuid[]) AS g(id)
           CROSS JOIN LATERAL private.posted_refundable_balances($1,g.id) AS b`,
          [A.tenant, [...giftsA, ...giftsB].map((g) => g.id)],
        );

        expect(
          refundable
            .filter((r) => r.posted_gift_id === a.gifts.split.id)
            .map((r): [number, number] => [
              Number(r.line_number),
              Number(r.cents),
            ])
            .sort((x, y) => x[0] - y[0]),
        ).toEqual([
          [1, 5000],
          [2, 4000],
          [3, 200],
        ]);
        expect(refundable.every((r) => r.tenant_id === A.tenant)).toBe(true);
        expect(new Set(refundable.map((r) => r.posted_gift_id)).size).toBe(
          giftsA.length,
        );

        const donations = [...giftsA, ...giftsB].flatMap((g) =>
          g.donation ? [g.donation] : [],
        );

        const detail = await matchesPredecessor(
          service,
          `SELECT * FROM public.line_based_gift_lines($1,$2)`,
          [A.tenant, donations],
        );

        expect(
          detail
            .filter((r) => r.donation_id === a.gifts.split.donation)
            .map((r) => [r.line_number, r.is_fee_cover, Number(r.amount)]),
        ).toEqual([
          [1, false, 5000],
          [2, false, 4000],
          [3, true, 200],
        ]);
        expect(
          detail
            .filter((r) => r.donation_id === a.gifts.refunded.donation)
            .map((r) => Number(r.amount)),
        ).toEqual([0, 0]);
        expect(new Set(detail.map((r) => r.donation_id))).toEqual(
          new Set(giftsA.map((g) => g.donation).filter(Boolean)),
        );

        await matchesPredecessor(
          service,
          `SELECT * FROM public.posted_gift_effective_lines_for_tenant($1)`,
          [A.tenant],
        );
        await matchesPredecessor(
          as(a.finance),
          `SELECT * FROM public.posted_gift_effective_lines_for_staff()`,
        );
        await matchesPredecessor(
          as(b.finance),
          `SELECT * FROM public.posted_gift_effective_lines_for_staff()`,
        );

        for (const fixture of [a, b]) {
          await matchesPredecessor(
            as(fixture.giver),
            `SELECT * FROM public.donor_own_lifetime()`,
          );
          await matchesPredecessor(
            as(fixture.giver),
            `SELECT * FROM public.donor_own_gift_page('',100)`,
          );
          await matchesPredecessor(
            as(fixture.field),
            `SELECT * FROM public.missionary_posted_effective_lines()`,
          );
        }
      }));

    it("seeks each line's entries by gift, replays history only for marked live gifts, and keys both fee lookups by gift as unrelated facts grow tenfold", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const plain = await member(A, "donor");
        const others = await member(A, "donor");
        const field = await member(A, "missionary");
        const finance = await staff(db, A, "finance");
        const fee = await feeFund(db, A);

        const ordinary = await post(
          A,
          must(plain.donor),
          [{ amount: 5000 }],
          "linked",
          1,
        );

        const split = await post(
          A,
          must(plain.donor),
          [
            { amount: 6000 },
            { worker: must(field.worker), amount: 4000 },
            { fund: fee, fee: true, amount: 300 },
          ],
          "linked",
          2,
        );

        await entry(A, split.id, split.lines[0], -1000);
        await entry(A, split.id, split.lines[2], -100);
        const marked = await history(A, must(others.donor), finance);

        const readers = {
          lifetime: () =>
            read(as(plain), "SELECT * FROM public.donor_own_lifetime()"),
          refundable: () =>
            read(
              guard(A),
              "SELECT * FROM private.posted_refundable_balances($1,$2) ORDER BY line_number",
              [A.tenant, split.id],
            ),
          detail: () =>
            read(service, "SELECT * FROM public.line_based_gift_lines($1,$2)", [
              A.tenant,
              [ordinary.donation, split.donation],
            ]),
        };

        const checked = async (
          name: keyof typeof readers,
          run: () => Promise<unknown[]>,
          lines: number,
        ) => {
          const reader = await measure(run);
          expect.soft(reader.scans, name).toBe(true);
          expect.soft(reader.unkeyed, name).toEqual([]);
          expect.soft(reader.replays, name).toBe(0);
          expect.soft(reader.examined, name).toBeLessThanOrEqual(2);
          expect.soft(reader.loops, name).toBeLessThanOrEqual(lines);

          return reader.rows;
        };

        const stage = async () => ({
          lifetime: await checked("lifetime", readers.lifetime, 4),
          refundable: await checked("refundable", readers.refundable, 3),
          detail: await checked("detail", readers.detail, 4),
        });

        await noise(A, must(others.donor), 1024);
        const first = await stage();

        expect(first.lifetime).toEqual([
          { given_cents: "14200", gift_count: "2" },
        ]);
        expect(first.refundable.map((r) => Number(readRow(r).cents))).toEqual([
          5000, 4000, 200,
        ]);
        expect(first.detail).toHaveLength(4);

        await history(A, must(others.donor), finance);
        await noise(A, must(others.donor), 9216);
        await expect(stage()).resolves.toEqual(first);

        const balances =
          "SELECT * FROM private.posted_refundable_balances($1,$2) ORDER BY line_number";

        const control = await measure(() =>
          read(guard(A), balances, [A.tenant, marked.id]),
        );

        expect(control.rows).toEqual(
          await matchesPredecessor(guard(A), balances, [A.tenant, marked.id]),
        );
        expect(control.rows.map((r) => Number(readRow(r).cents))).toEqual([
          2375, 825,
        ]);
        expect(control.replays).toBeGreaterThan(0);
        expect(control.replays).toBeLessThanOrEqual(2);
        expect(control.unkeyed).toEqual([]);
        expect(control.examined).toBeLessThanOrEqual(2);
        expect(control.loops).toBeLessThanOrEqual(2);
      }));

    it("leaves only the named entries out of the replayed history and refuses a missing list", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const { gifts } = await ledger(A);
        const gift = gifts.historic;

        const replay = async (excluded?: string[]) =>
          (
            await db.query<{ line_id: string; cents: number }>(
              excluded
                ? "SELECT line_id, cents::int FROM private.historic_designated_balances($1,$2,$3) ORDER BY line_id"
                : "SELECT line_id, cents::int FROM private.historic_designated_balances($1,$2) ORDER BY line_id",
              excluded ? [A.tenant, gift.id, excluded] : [A.tenant, gift.id],
            )
          ).rows;

        const before = await replay();

        expect(new Map(before.map((r) => [r.line_id, r.cents]))).toEqual(
          new Map([
            [gift.lines[0], 6970],
            [gift.lines[1], 1230],
          ]),
        );
        await expect(replay([])).resolves.toEqual(before);
        await expect(replay([gifts.voided.id, randomUUID()])).resolves.toEqual(
          before,
        );

        const added = [
          await entry(A, gift.id, null, -1000, "correction_delta"),
          await entry(A, gift.id, gift.lines[0], -400),
        ];

        await expect(replay()).resolves.not.toEqual(before);
        await expect(replay(added)).resolves.toEqual(before);
        await expect(replay(added.slice(0, 1))).resolves.not.toEqual(before);

        const refused = await attempt(
          db,
          "SELECT * FROM private.historic_designated_balances($1,$2,NULL)",
          [A.tenant, gift.id],
        );

        expect(refused).toMatchObject({ ok: false, code: "22004" });

        const refusedNullElem = await attempt(
          db,
          "SELECT * FROM private.historic_designated_balances($1,$2,ARRAY[NULL::uuid])",
          [A.tenant, gift.id],
        );

        expect(refusedNullElem).toMatchObject({ ok: false, code: "22004" });
      }));

    it("restores the predecessor definitions, owners and grants on Down and reapplies Up", () =>
      inTx(db, async () => {
        const state = async () =>
          must(
            (
              await db.query<{
                view: string;
                excluding: boolean;
                view_acl: string | null;
                view_owner: string;
                functions: string[];
              }>(
                `SELECT pg_get_viewdef($1::regclass) AS view,
                 (SELECT relacl::text FROM pg_class WHERE oid=$1::regclass) AS view_acl,
                 (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid=$1::regclass) AS view_owner,
                 ARRAY(SELECT pg_get_functiondef(p.oid) || pg_get_userbyid(p.proowner) || COALESCE(p.proacl::text,'')
                   FROM pg_proc p WHERE p.oid = ANY(ARRAY[$2::regprocedure,$3::regprocedure,$4::regprocedure])
                   ORDER BY p.oid::regprocedure::text) AS functions,
                 to_regprocedure($5) IS NOT NULL AS excluding`,
                [VIEW, REPLAY, LINES, REFUNDABLE, REPLAY_EXCLUDING],
              )
            ).rows[0],
          );

        await role(db, null);
        const live = await state();
        expect(live.excluding).toBe(true);
        await db.query("SAVEPOINT predecessor_state");
        await db.query(predecessor);
        const prior = await state();
        await db.query("ROLLBACK TO SAVEPOINT predecessor_state");
        expect(prior.view).not.toBe(live.view);

        const down = downBody();
        expect(down).toBeTruthy();
        await db.query(must(down));
        await expect(state()).resolves.toEqual({ ...prior, excluding: false });

        await db.query(upBody());
        await db.query(laterChanges());
        await expect(state()).resolves.toEqual(live);
      }));
  },
);
