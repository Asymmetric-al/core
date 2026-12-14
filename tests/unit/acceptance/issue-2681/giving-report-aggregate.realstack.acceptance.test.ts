import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fixtureSessionId } from "../shared/provider-session";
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
  worker,
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";

const MIGRATION =
  "supabase/migrations/20270189010000_al2681_giving_report_aggregate.sql";

const REPORT = "public.staff_giving_report(text,date,date,jsonb,text,integer)";
const POPULATION = "private.giving_report_population(uuid,date,date)";

const ROWS =
  "private.giving_report_rows(uuid,text,date,date,text,boolean,boolean,boolean)";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const INSPECTED = [
  "private.legacy_split_share(bigint,numeric[],boolean[])",
  "private.legacy_gift_worker_view(uuid,uuid,uuid)",
  "private.refund_fee_balance(uuid,uuid)",
  "public.posted_gift_effective_lines_for_staff(uuid,uuid,uuid,date,date)",
  "public.posted_gift_anonymity_for_staff(uuid[])",
  "public.crm_missionary_labels(uuid,uuid[])",
];

const MARCH = ["2026-03-01", "2026-04-01"] as const;

const downBody = () =>
  readFileSync(MIGRATION, "utf-8")
    .match(
      /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m,
    )?.[1]
    ?.replaceAll(/^-- ?/gm, "");

type Row = {
  group_id: string;
  currency: string | null;
  label: string;
  status: string | null;
  fund_kind: string | null;
  resolved: boolean;
  amount_cents: number;
  designated_cents: number;
  fee_cover_cents: number;
  given_cents: number;
  gift_count: number;
  donor_count: number;
  last_gift_at: string;
};

type SliceTotal = {
  currency: string | null;
  amount_cents: number;
  distinct_gift_count: number;
  distinct_donor_count: number;
};

type OrganizationTotal = {
  currency: string | null;
  designated_cents: number;
  fee_cover_cents: number;
  given_cents: number;
  gift_count: number;
};

type Envelope = {
  slice: string;
  rows: Row[];
  next_key: string | null;
  totals: { slice: SliceTotal[]; organization: OrganizationTotal[] };
  completeness: {
    complete: boolean;
    population_gift_count: number;
    unresolved_reference_count: number;
  };
};

type Line = { amount: number; fund?: string; fee?: boolean };

type Posted = { id: string; lines: string[] };

type Figure = [string, string | null, number, number, number, number, number];

const figures = (env: Envelope): Figure[] =>
  env.rows.map((r) => [
    r.group_id,
    r.currency,
    r.designated_cents,
    r.fee_cover_cents,
    r.given_cents,
    r.gift_count,
    r.donor_count,
  ]);

const amounts = (env: Envelope) =>
  Object.fromEntries(env.rows.map((r) => [r.group_id, r.amount_cents]));

function numbersIn(value: unknown): number[] {
  if (typeof value === "number") {
    return [value];
  }

  if (value && typeof value === "object") {
    return Object.values(value).flatMap(numbersIn);
  }

  return [];
}

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 staff giving report aggregate over one filtered population",
  { timeout: 240_000 },
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    let clock = 0;

    async function call(
      who: Staff,
      slice: string,
      period: readonly [string | null, string | null],
      filters: Record<string, unknown> = {},
      after: string | null = null,
      take = 1000,
    ) {
      return await asCaller(
        db,
        who,
        "SELECT public.staff_giving_report($1, $2::date, $3::date, $4::jsonb, $5, $6) AS e",
        [slice, period[0], period[1], JSON.stringify(filters), after, take],
      );
    }

    async function report(
      who: Staff,
      slice: string,
      period: readonly [string | null, string | null] = MARCH,
      filters: Record<string, unknown> = {},
      after: string | null = null,
      take = 1000,
    ): Promise<Envelope> {
      const result = await call(who, slice, period, filters, after, take);
      expect(result.ok, result.message).toBe(true);

      return result.rows[0]!.e as Envelope;
    }

    async function donor(
      side: Side,
      name: string,
      preferences: Record<string, unknown> = {},
    ) {
      await role(db, null);
      const party = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, $3)",
        [party, side.tenant, name],
      );

      return (
        await db.query(
          `INSERT INTO public.donors (tenant_id, party_id, name, giving_preferences)
           VALUES ($1, $2, $3, $4::jsonb) RETURNING id`,
          [side.tenant, party, name, JSON.stringify(preferences)],
        )
      ).rows[0].id as string;
    }

    async function fund(
      side: Side,
      name: string,
      kind: "organization" | "project" = "project",
      workerId: string | null = null,
    ) {
      await role(db, null);

      return (
        await db.query(
          `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, missionary_id, public_visibility)
           VALUES ($1, $2, $3, $4, $5, 'direct_link_only') RETURNING id`,
          [
            side.tenant,
            side.entity,
            name,
            workerId ? "missionary" : kind,
            workerId,
          ],
        )
      ).rows[0].id as string;
    }

    async function post(
      side: Side,
      donorId: string,
      date: string,
      lines: Line[],
      options: { anonymous?: boolean; donation?: string } = {},
    ): Promise<Posted> {
      await role(db, null);
      const id = randomUUID();
      const fee = await feeFund(db, side);
      const amount = lines.reduce((sum, l) => sum + l.amount, 0);

      const feeCents = lines
        .filter((l) => l.fee)
        .reduce((sum, l) => sum + l.amount, 0);

      await db.query(
        `INSERT INTO public.posted_gifts(id,tenant_id,donation_id,source_occurrence_key,posting_kind,donor_id,
           legal_entity_id,amount,fee_cover_amount_cents,currency,gift_date,is_anonymous,recorded_outside_asym,
           receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
         VALUES($1,$2,$3,$1::uuid::text,'manual',$4,$5,$6,$7,'usd',$8::date,$9,false,
           'issuer_tax_id_missing','issuer_tax_id_missing','human')`,
        [
          id,
          side.tenant,
          options.donation ?? null,
          donorId,
          side.entity,
          amount,
          feeCents,
          date,
          options.anonymous ?? false,
        ],
      );

      const { rows } = await db.query(
        `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,
           fund_id,amount,is_fee_cover)
         SELECT $1,$2,$3,'usd',a.n,a.fund,a.amount,a.fee
           FROM jsonb_to_recordset($4::jsonb) AS a(n integer,fund uuid,amount bigint,fee boolean)
         RETURNING id,line_number`,
        [
          side.tenant,
          id,
          side.entity,
          JSON.stringify(
            lines.map((l, i) => ({
              n: i + 1,
              fund: l.fee ? fee : (l.fund ?? side.fund),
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
        lines: rows
          .sort((a, b) => a.line_number - b.line_number)
          .map((row) => row.id as string),
      };
    }

    async function entry(
      side: Side,
      gift: string,
      line: string | null,
      cents: number,
      kind = cents < 0 ? "refund_reversal" : "refund_reinstatement",
    ) {
      await role(db, null);
      clock += 1;
      await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
           currency,entry_kind,amount_delta_cents,source_key,created_at,effective_at)
         VALUES($1,$2,$3,$4,'usd',$5,$6,gen_random_uuid()::text,
           now()+make_interval(secs=>$7),now()+make_interval(secs=>$7))`,
        [side.tenant, gift, line, side.entity, kind, cents, clock],
      );
    }

    async function moveFund(
      side: Side,
      actor: Staff,
      gift: string,
      line: string,
      from: string,
      to: string,
    ) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gift_successors(tenant_id,posted_gift_id,revision,previous_id,command_id,
           command_digest,action,posted_gift_line_id,previous_fund_id,fund_id,reason,actor_user_id,actor_assignment_id)
         SELECT $1::uuid,$2::uuid,COALESCE(max(s.revision),0)+1,(array_agg(s.id ORDER BY s.revision DESC))[1],
           gen_random_uuid(),decode(repeat('03',32),'hex'),'fund_correction',$3::uuid,$4::uuid,$5::uuid,
           'Giving report fixture',$6::uuid,$7::uuid
           FROM public.posted_gift_successors AS s WHERE s.tenant_id=$1 AND s.posted_gift_id=$2`,
        [side.tenant, gift, line, from, to, actor.user, actor.assignment],
      );
    }

    async function legacy(
      side: Side,
      donorId: string | null,
      amount: number,
      options: {
        date?: string | null;
        createdAt?: string;
        status?: string;
        currency?: string;
        refund?: number;
        fund?: string | null;
        anonymous?: boolean;
      } = {},
    ) {
      await role(db, null);

      return (
        await db.query(
          `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status, gift_date, refund_amount,
             fund_id, intake_format, is_anonymous, created_at)
           VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, 'legacy_header', $9, COALESCE($10::timestamptz, now()))
           RETURNING id`,
          [
            side.tenant,
            donorId,
            amount,
            options.currency ?? "usd",
            options.status ?? "completed",
            options.date === undefined ? "2026-03-15" : options.date,
            options.refund ?? 0,
            options.fund === undefined ? side.fund : options.fund,
            options.anonymous ?? null,
            options.createdAt ?? null,
          ],
        )
      ).rows[0].id as string;
    }

    async function correct(
      side: Side,
      donation: string,
      values: Record<string, unknown>,
      status = "applied",
    ) {
      await role(db, null);
      clock += 1;
      await db.query(
        `INSERT INTO public.contribution_adjustments (tenant_id, donation_id, adjustment_type, status,
           effective_values, reason, source_surface, created_at)
         VALUES ($1, $2, 'correction', $3, $4::jsonb, 'Giving report fixture', 'api',
           now() + make_interval(secs => $5))`,
        [side.tenant, donation, status, JSON.stringify(values), clock],
      );
    }

    async function tenantAdmin(side: Side): Promise<Staff> {
      await role(db, null);
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, uniqueEmail("reportadmin")],
      );

      const assignment = (
        await db.query(
          `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
           VALUES ($1, $2, 'staff', 'development', true, true) RETURNING id`,
          [user, side.tenant],
        )
      ).rows[0].id as string;

      return { user, assignment, tenant: side.tenant };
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

      const caller: Staff = {
        user: actor.user as Staff["user"],
        tenant: side.tenant,
        assignment: rows[0].id as string,
      };

      return caller;
    }

    async function fnState(signature: string) {
      return (
        await db.query(
          `SELECT pg_catalog.pg_get_functiondef(p.oid) AS definition,
                  p.provolatile, p.proparallel, p.prosecdef, p.proconfig,
                  pg_catalog.pg_get_userbyid(p.proowner) AS owner, p.proacl::text AS acl
             FROM pg_catalog.pg_proc AS p
            WHERE p.oid = pg_catalog.to_regprocedure($1)`,
          [signature],
        )
      ).rows[0];
    }

    it("registers the population, the shared filter step and the report with exact marks, owners and grants", () =>
      inTx(db, async () => {
        const config = ['search_path=""', "plan_cache_mode=force_custom_plan"];

        for (const [signature, definer, acl] of [
          [POPULATION, false, "{postgres=X/postgres}"],
          [ROWS, false, "{postgres=X/postgres}"],
          [REPORT, true, "{postgres=X/postgres,authenticated=X/postgres}"],
        ] as const) {
          const state = await fnState(signature);
          expect(state, signature).toMatchObject({
            provolatile: "s",
            proparallel: "u",
            prosecdef: definer,
            proconfig: config,
            owner: "postgres",
            acl,
          });
        }

        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");

        for (const name of ["authenticated", "service_role", "tenant_guard"]) {
          for (const sql of [
            `SELECT * FROM ${POPULATION.replace("(uuid,date,date)", "")}($1, NULL, NULL)`,
            `SELECT * FROM ${ROWS.replace(/\(.*$/, "")}($1, 'funds', NULL, NULL, NULL, false, true, true)`,
          ]) {
            if (name === "authenticated") {
              const refused = await asCaller(db, finance, sql, [A.tenant]);
              expect(refused.code, `${name} ${sql}`).toBe("42501");
            } else {
              await role(db, name);
              const refused = await attempt(db, sql, [A.tenant]);
              await role(db, null);
              expect(refused.code, `${name} ${sql}`).toBe("42501");
            }
          }
        }
      }));

    it("counts a designation with its donor-paid fee as donor and organization giving, the designation alone for the fund and worker, through each reversal", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const workerId = await worker(db, A, "standard");
        const workerFund = await fund(A, "Worker fund", "project", workerId);
        const giver = await donor(A, "Fee Giver");
        const control = await donor(A, "Control Giver");

        const gift = await post(A, giver, "2026-03-10", [
          { amount: 10_000, fund: workerFund },
          { amount: 300, fee: true },
        ]);

        await post(A, control, "2026-03-11", [{ amount: 10_000 }]);

        const check = async (
          giverFigure: [number, number, number] | null,
          fundCents: number | null,
          organization: [number, number, number, number],
        ) => {
          const donors = await report(finance, "donors");

          const expected: Figure[] = [
            [control, "usd", 10_000, 0, 10_000, 1, 1],
          ];

          if (giverFigure) {
            expected.push([giver, "usd", ...giverFigure, 1, 1]);
          }

          expect(figures(donors)).toEqual(
            expected.sort((x, y) => y[4] - x[4] || (x[0] < y[0] ? -1 : 1)),
          );

          expect(donors.totals.organization).toEqual([
            {
              currency: "usd",
              designated_cents: organization[0],
              fee_cover_cents: organization[1],
              given_cents: organization[2],
              gift_count: organization[3],
            },
          ]);

          const funds = await report(finance, "funds");
          expect(amounts(funds)).toEqual({
            [A.fund]: 10_000,
            ...(fundCents === null ? {} : { [workerFund]: fundCents }),
          });
          expect(funds.rows.every((r) => r.fee_cover_cents === 0)).toBe(true);

          const workers = await report(finance, "missionaries");
          expect(amounts(workers)).toEqual({
            unassigned: 10_000,
            ...(fundCents === null ? {} : { [workerId]: fundCents }),
          });
        };

        await check([10_000, 300, 10_300], 10_000, [20_000, 300, 20_300, 2]);

        await entry(A, gift.id, gift.lines[0]!, -3000);
        await check([7000, 300, 7300], 7000, [17_000, 300, 17_300, 2]);

        await entry(A, gift.id, gift.lines[1]!, -100);
        await check([7000, 200, 7200], 7000, [17_000, 200, 17_200, 2]);

        await entry(A, gift.id, gift.lines[0]!, -7000);
        await check([0, 200, 200], null, [10_000, 200, 10_200, 2]);

        await entry(A, gift.id, gift.lines[1]!, -200);
        await check(null, null, [10_000, 0, 10_000, 1]);

        const disputed = await post(A, control, "2026-03-12", [
          { amount: 5000 },
        ]);

        await entry(
          A,
          disputed.id,
          disputed.lines[0]!,
          -5000,
          "dispute_reversal",
        );
        expect(amounts(await report(finance, "donors"))).toEqual({
          [control]: 10_000,
        });

        await entry(
          A,
          disputed.id,
          disputed.lines[0]!,
          5000,
          "dispute_reinstatement",
        );

        const restored = await report(finance, "donors");
        expect(figures(restored)).toEqual([
          [control, "usd", 15_000, 0, 15_000, 2, 1],
        ]);
      }));

    it("restates a gift's original period after corrections booked later, and shows nothing in the booking month", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Corrected Giver");
        const moved = await fund(A, "Moved to fund");

        const gift = await post(A, giver, "2026-03-05", [{ amount: 6000 }]);
        await entry(A, gift.id, gift.lines[0]!, -2000, "correction_delta");
        await moveFund(A, finance, gift.id, gift.lines[0]!, A.fund, moved);

        const old = await legacy(A, giver, 5000, { date: "2026-03-06" });
        await correct(A, old, { amountCents: 4500, fundId: moved });

        expect(amounts(await report(finance, "funds"))).toEqual({
          [moved]: 8500,
        });

        const booked = await report(finance, "funds", [
          "2026-12-01",
          "2027-01-01",
        ]);

        expect(booked.rows).toEqual([]);
        expect(booked.totals.organization).toEqual([]);
      }));

    it("reads a half-open period at both edges, dating a legacy gift without a gift date by the UTC date of its creation", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Edge Giver");

        for (const [date, cents] of [
          ["2026-02-28", 1],
          ["2026-03-01", 20],
          ["2026-03-30", 300],
          ["2026-03-31", 4000],
        ] as const) {
          await post(A, giver, date, [{ amount: cents }]);
        }

        await role(db, null);
        await db.query(
          "ALTER TABLE public.donations ALTER COLUMN gift_date DROP NOT NULL",
        );

        for (const [createdAt, cents] of [
          ["2026-02-28T23:59:59Z", 50_000],
          ["2026-03-30T23:59:00Z", 600_000],
          ["2026-03-31T00:00:00Z", 7_000_000],
        ] as const) {
          await legacy(A, giver, cents, { date: null, createdAt });
        }

        const env = await report(finance, "donors", [
          "2026-03-01",
          "2026-03-31",
        ]);

        expect(figures(env)).toEqual([
          [giver, "usd", 600_320, 0, 600_320, 3, 1],
        ]);
        expect(env.rows[0]!.last_gift_at).toBe("2026-03-30T23:59:00.000Z");
      }));

    it("keys every figure by currency and keeps an unsupported currency in its own bucket", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const traveller = await donor(A, "Two Currency Giver");
        const odd = await donor(A, "Odd Currency Giver");

        await legacy(A, traveller, 5000);
        await legacy(A, traveller, 4000, { currency: "eur" });
        const unknown = await legacy(A, odd, 3000);
        await correct(A, unknown, { currency: "zzz" });

        const env = await report(finance, "donors");

        expect(figures(env)).toEqual([
          [traveller, "eur", 4000, 0, 4000, 1, 1],
          [traveller, "usd", 5000, 0, 5000, 1, 1],
          [odd, null, 3000, 0, 3000, 1, 1],
        ]);

        expect(
          env.totals.slice.map((t) => [t.currency, t.amount_cents]),
        ).toEqual([
          ["eur", 4000],
          ["usd", 5000],
          [null, 3000],
        ]);

        const sums = [9000, 7000, 8000, 12_000];
        expect(numbersIn(env).filter((n) => sums.includes(n))).toEqual([]);
      }));

    it("counts a split gift once, its fee once on the donor, and splits a corrected legacy gift to the cent", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Split Giver");
        const second = await fund(A, "Second fund");

        await post(A, giver, "2026-03-03", [
          { amount: 6000 },
          { amount: 4000, fund: second },
          { amount: 300, fee: true },
        ]);

        const funds = await report(finance, "funds");
        expect(amounts(funds)).toEqual({ [A.fund]: 6000, [second]: 4000 });
        expect(funds.totals.slice).toEqual([
          {
            currency: "usd",
            amount_cents: 10_000,
            distinct_gift_count: 1,
            distinct_donor_count: 1,
          },
        ]);

        expect(figures(await report(finance, "donors"))).toEqual([
          [giver, "usd", 10_000, 300, 10_300, 1, 1],
        ]);

        const [x, y, z] = [
          await fund(A, "Share x"),
          await fund(A, "Share y"),
          await fund(A, "Share z"),
        ];

        const shared = await legacy(A, giver, 1000, { date: "2026-03-04" });
        await correct(A, shared, {
          designationLines: [
            { amountCents: 3, fundId: x },
            { amountCents: 3, fundId: y },
            { amountCents: 1, fundId: z },
          ],
        });

        expect(amounts(await report(finance, "funds"))).toEqual({
          [A.fund]: 6000,
          [second]: 4000,
          [x]: 429,
          [y]: 429,
          [z]: 142,
        });
      }));

    it("counts only settled legacy gifts with money left, applies the last correction, and counts a linked legacy gift once through its posting", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Legacy Giver");

        await legacy(A, giver, 1, { status: "pending" });
        await legacy(A, giver, 2, { status: "failed" });
        await legacy(A, giver, 4, { refund: 4 });
        await legacy(A, giver, 0);

        const settling = await legacy(A, giver, 30, { status: "pending" });
        await correct(A, settling, { paymentStatus: "completed" });

        const restated = await legacy(A, giver, 100);
        await correct(A, restated, { amountCents: 200 });
        await correct(A, restated, { amountCents: 500 });
        await correct(A, restated, { amountCents: 900_000 }, "reversed");

        await role(db, null);
        await db.query(
          "ALTER TABLE public.posted_gifts DROP CONSTRAINT posted_gifts_donation_fk",
        );

        const linked = await legacy(A, giver, 7000);
        await post(A, giver, "2026-03-20", [{ amount: 7000 }], {
          donation: linked,
        });

        await legacy(A, giver, 60_000);
        await post(A, giver, "2026-03-21", [{ amount: 60_000 }]);

        const env = await report(finance, "donors");
        expect(figures(env)).toEqual([
          [giver, "usd", 127_530, 0, 127_530, 5, 1],
        ]);
        expect(env.completeness).toEqual({
          complete: true,
          population_gift_count: 5,
          unresolved_reference_count: 0,
        });
      }));

    it("agrees with the donor giving summary for one donor over all time, across the fee, a partial and a full reversal", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Summary Giver");

        await post(A, giver, "2026-02-01", [
          { amount: 10_000 },
          { amount: 300, fee: true },
        ]);

        const partial = await post(A, giver, "2026-03-01", [{ amount: 5000 }]);
        await entry(A, partial.id, partial.lines[0]!, -2000);

        const full = await post(A, giver, "2026-04-01", [
          { amount: 4000 },
          { amount: 100, fee: true },
        ]);

        await entry(A, full.id, full.lines[0]!, -4000);
        await entry(A, full.id, full.lines[1]!, -100);

        await role(db, null);
        await db.query("SELECT private.rebuild_donor_giving($1, NULL, 1000)", [
          A.tenant,
        ]);

        const summary = (
          await db.query(
            `SELECT currency, designated_cents::int AS d, fee_cover_cents::int AS f, gift_count::int AS n
               FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = $2 AND gift_count > 0`,
            [A.tenant, giver],
          )
        ).rows;

        expect(summary).toEqual([{ currency: "usd", d: 13_000, f: 300, n: 2 }]);

        const env = await report(finance, "donors", [null, null]);
        expect(figures(env)).toEqual([
          [
            giver,
            summary[0].currency,
            summary[0].d,
            summary[0].f,
            summary[0].d + summary[0].f,
            summary[0].n,
            1,
          ],
        ]);
      }));

    it("withholds donors by each source's own rule for each staff audience, before grouping, search and counting", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const restricted = await staff(db, A, "development");
        const finance = await staff(db, A, "finance");
        const admin = await tenantAdmin(A);

        await role(db, null);
        await db.query(
          "ALTER TABLE public.donations DROP CONSTRAINT donations_identity_inputs_check",
        );

        const hiddenPosted = await donor(A, "Hidden Posted");
        const hiddenLegacy = await donor(A, "Hidden Legacy");

        const prefPublic = await donor(A, "Hidden Public Preference", {
          defaultAnonymousToPublic: true,
        });

        const prefRecipient = await donor(A, "Hidden Recipient Preference", {
          defaultAnonymousToRecipient: true,
        });

        const prefPosted = await donor(A, "Named Posted Preference", {
          defaultAnonymousToPublic: true,
        });

        const plain = await donor(A, "Named Legacy");

        await post(A, hiddenPosted, "2026-03-02", [{ amount: 1100 }], {
          anonymous: true,
        });
        await legacy(A, hiddenLegacy, 1200, { anonymous: true });
        await legacy(A, prefPublic, 1300);
        await legacy(A, prefRecipient, 1400);
        await post(A, prefPosted, "2026-03-03", [{ amount: 1500 }]);
        await legacy(A, plain, 1600);

        const hidden = [hiddenPosted, hiddenLegacy, prefPublic, prefRecipient];

        const shown = await report(restricted, "donors");
        expect(figures(shown)).toEqual([
          ["unassigned", "usd", 5000, 0, 5000, 4, 0],
          [plain, "usd", 1600, 0, 1600, 1, 1],
          [prefPosted, "usd", 1500, 0, 1500, 1, 1],
        ]);
        expect(shown.rows[0]!.label).toBe("Anonymous donor");
        expect(shown.totals.slice[0]!.distinct_donor_count).toBe(2);

        for (const id of hidden) {
          expect(JSON.stringify(shown)).not.toContain(id);
        }

        const searched = await report(restricted, "donors", MARCH, {
          search: "hidden",
        });

        expect(searched.rows).toEqual([]);
        expect(searched.totals.slice).toEqual([]);

        const anonymous = await report(restricted, "donors", MARCH, {
          search: "ANONYMOUS",
        });

        expect(figures(anonymous)).toEqual([
          ["unassigned", "usd", 5000, 0, 5000, 4, 0],
        ]);
        expect(anonymous.totals.slice[0]!.distinct_donor_count).toBe(0);

        const restrictedFund = await report(restricted, "funds");
        expect(restrictedFund.rows[0]!.donor_count).toBe(5);
        expect(JSON.stringify(restrictedFund)).not.toContain(hiddenPosted);

        for (const who of [finance, admin]) {
          const all = await report(who, "donors");
          expect(all.rows).toHaveLength(6);
          expect(all.totals.slice[0]!.distinct_donor_count).toBe(6);
          expect(
            (await report(who, "donors", MARCH, { search: "hidden" })).rows,
          ).toHaveLength(4);
          expect((await report(who, "funds")).rows[0]!.donor_count).toBe(6);
        }
      }));

    it("leaves one organization's envelope unchanged by another's writes and refuses its cursor", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const financeA = await staff(db, A, "finance");
        const financeB = await staff(db, B, "finance");
        const giverA = await donor(A, "Giver A");

        await post(A, giverA, "2026-03-02", [{ amount: 2000 }]);
        await post(A, await donor(A, "Giver A2"), "2026-03-02", [
          { amount: 1000 },
        ]);

        const before = await report(financeA, "donors");

        const giverB = await donor(B, "Giver B");
        await post(B, giverB, "2026-03-02", [{ amount: 9000 }]);
        await post(B, await donor(B, "Giver B2"), "2026-03-02", [
          { amount: 8000 },
        ]);
        await legacy(B, giverB, 7000);

        await expect(report(financeA, "donors")).resolves.toEqual(before);

        const pageB = await report(financeB, "donors", MARCH, {}, null, 1);
        expect(pageB.next_key).not.toBeNull();

        const foreign = await call(
          financeA,
          "donors",
          MARCH,
          {},
          pageB.next_key,
          1,
        );

        expect(foreign.code).toBe("22023");
      }));

    it("refuses callers outside staff report access and malformed input", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Refusal Giver");
        await post(A, giver, "2026-03-02", [{ amount: 2000 }]);
        await post(A, await donor(A, "Second"), "2026-03-02", [
          { amount: 1000 },
        ]);

        await role(db, "anon");

        const anon = await attempt(
          db,
          "SELECT public.staff_giving_report('funds', NULL, NULL)",
        );

        await role(db, null);
        expect(anon.code).toBe("42501");

        for (const who of [
          await member(A, "donor"),
          await member(A, "missionary"),
        ]) {
          expect((await call(who, "funds", MARCH)).code).toBe("42501");
        }

        const revoked = await staff(db, A, "development");
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [revoked.assignment],
        );
        expect((await call(revoked, "funds", MARCH)).code).toBe("42501");

        const holds = (
          await db.query(
            "SELECT prosrc FROM pg_proc WHERE oid = 'authz.assignment_holds(text)'::regprocedure",
          )
        ).rows[0].prosrc as string;

        for (const capability of ["admin.reports.view", "admin.crm.manage"]) {
          await db.query("SAVEPOINT capability_removed");
          await db.query(
            `CREATE OR REPLACE FUNCTION authz.assignment_holds(p_capability text) RETURNS boolean
               LANGUAGE sql STABLE PARALLEL SAFE SECURITY DEFINER SET search_path = ''
               AS $body$ SELECT p_capability <> '${capability}' AND (${holds.trim().replace(/;$/, "")}) $body$`,
          );
          expect((await call(finance, "funds", MARCH)).code, capability).toBe(
            "42501",
          );
          await db.query("ROLLBACK TO SAVEPOINT capability_removed");
        }

        await post(B, await donor(B, "Elsewhere One"), "2026-03-02", [
          { amount: 2000 },
        ]);
        await post(B, await donor(B, "Elsewhere Two"), "2026-03-02", [
          { amount: 1000 },
        ]);

        const pageB = await report(
          await staff(db, B, "finance"),
          "donors",
          MARCH,
          {},
          null,
          1,
        );

        const firstPage = await report(finance, "donors", MARCH, {}, null, 1);
        const key = JSON.parse(firstPage.next_key!) as Record<string, unknown>;
        const { group: _group, ...partial } = key;

        for (const [label, slice, period, filters, after, take] of [
          ["unknown slice", "people", MARCH, {}, null, 10],
          ["sync failures", "sync-failures", MARCH, {}, null, 10],
          [
            "unknown filter",
            "funds",
            MARCH,
            { dateFrom: "2026-03-01" },
            null,
            10,
          ],
          [
            "fund kind off funds",
            "donors",
            MARCH,
            { fundKind: "organization" },
            null,
            10,
          ],
          [
            "unknown fund kind",
            "funds",
            MARCH,
            { fundKind: "project" },
            null,
            10,
          ],
          ["unknown purpose", "funds", MARCH, { purpose: "print" }, null, 10],
          ["search not text", "funds", MARCH, { search: 7 }, null, 10],
          ["empty period", "funds", ["2026-03-01", "2026-03-01"], {}, null, 10],
          [
            "reversed period",
            "funds",
            ["2026-03-02", "2026-03-01"],
            {},
            null,
            10,
          ],
          ["partial cursor", "donors", MARCH, {}, JSON.stringify(partial), 10],
          [
            "cursor of another slice",
            "funds",
            MARCH,
            {},
            firstPage.next_key,
            10,
          ],
          [
            "cursor of another organization",
            "donors",
            MARCH,
            {},
            pageB.next_key,
            10,
          ],
          ["cursor not a key", "donors", MARCH, {}, "not json", 10],
          ["take 0", "funds", MARCH, {}, null, 0],
          ["take 1001", "funds", MARCH, {}, null, 1001],
        ] as const) {
          const refused = await call(
            finance,
            slice,
            period,
            filters as Record<string, unknown>,
            after,
            take,
          );

          expect(refused.code, label).toBe("22023");
        }

        const nonObject = await asCaller(
          db,
          finance,
          "SELECT public.staff_giving_report('funds', NULL, NULL, '[]'::jsonb)",
        );

        expect(nonObject.code).toBe("22023");
      }));

    it("marks a group whose fund no longer resolves and reports the period incomplete", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Unresolved Giver");
        const lost = randomUUID();
        const gift = await legacy(A, giver, 2500);
        await correct(A, gift, { fundId: lost });

        const env = await report(finance, "funds");
        expect(env.rows).toMatchObject([
          { group_id: lost, label: "Unnamed fund", resolved: false },
        ]);
        expect(env.completeness).toEqual({
          complete: false,
          population_gift_count: 1,
          unresolved_reference_count: 1,
        });
        expect(
          (await report(finance, "funds", MARCH, { fundKind: "organization" }))
            .completeness.complete,
        ).toBe(false);
      }));

    it("walks pages with tied amounts at every page size without losing or repeating a group", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Page Giver");

        for (const cents of [1000, 1000, 1000, 1000, 1000, 2000, 2000]) {
          await post(A, giver, "2026-03-09", [
            { amount: cents, fund: await fund(A, `Tie ${cents}`) },
          ]);
        }

        for (const cents of [500, 500]) {
          await legacy(A, giver, cents, {
            currency: "eur",
            fund: await fund(A, `Euro ${cents}`),
          });
        }

        await legacy(A, giver, 300, { fund: null });

        const whole = await report(finance, "funds");
        expect(whole.rows).toHaveLength(10);
        expect(whole.next_key).toBeNull();
        expect(whole.rows.map((r) => r.currency)).toEqual([
          "eur",
          "eur",
          ...Array(8).fill("usd"),
        ]);

        for (let take = 1; take <= whole.rows.length; take += 1) {
          const walked: Row[] = [];
          let after: string | null = null;

          do {
            const page: Envelope = await report(
              finance,
              "funds",
              MARCH,
              {},
              after,
              take,
            );

            expect(page.rows.length).toBeLessThanOrEqual(take);
            expect(page.totals).toEqual(whole.totals);
            expect(page.completeness).toEqual(whole.completeness);
            walked.push(...page.rows);
            after = page.next_key;
          } while (after);

          expect(walked, `take ${take}`).toEqual(whole.rows);
        }
      }));

    it("keeps custom plans keyed by organization and date through repeated prepared calls, as unrelated gifts grow", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Planned Giver");
        const other = await donor(A, "Busy Other Giver");
        const otherB = await donor(B, "Busy Giver Elsewhere");

        const gift = await post(A, giver, "2026-03-10", [
          { amount: 4000 },
          { amount: 120, fee: true },
        ]);

        await entry(A, gift.id, gift.lines[0]!, -500);
        await legacy(A, giver, 900, { date: "2026-03-10" });

        type Node = {
          "Node Type": string;
          "Relation Name"?: string;
          "Index Cond"?: string;
          "Actual Rows": number;
          "Actual Loops": number;
          "Rows Removed by Filter"?: number;
          Filter?: string;
          Plans?: Node[];
        };

        const flatten = (n: Node): Node[] => [
          n,
          ...(n.Plans ?? []).flatMap(flatten),
        ];

        async function seedOthers(count: number) {
          await role(db, null);

          for (const [side, donorId] of [
            [A, other],
            [B, otherB],
          ] as const) {
            await db.query(
              `WITH heads AS (
                 INSERT INTO public.posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
                   amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
                 SELECT $1,gen_random_uuid()::text,'manual',$2,$3,700,'usd',DATE '2026-01-01' + (n % 60),
                   'issuer_tax_id_missing','issuer_tax_id_missing','human'
                   FROM generate_series(1,$5::int) AS n RETURNING id
               ), lines AS (
                 INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
                 SELECT $1,id,$3,'usd',1,$4,700 FROM heads RETURNING id,posted_gift_id
               )
               INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
                 currency,entry_kind,amount_delta_cents,source_key)
               SELECT $1,posted_gift_id,id,$3,'usd','refund_reversal',-5,gen_random_uuid()::text FROM lines`,
              [side.tenant, donorId, side.entity, side.fund, count],
            );
            await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
            await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);
            await db.query(
              `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status, gift_date, intake_format)
               SELECT $1, $2, 700, 'usd', 'completed', DATE '2026-01-01' + (n % 60), 'legacy_header'
                 FROM generate_series(1, $3::int) AS n`,
              [side.tenant, donorId, count],
            );
          }

          await db.query(
            "ANALYZE public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries, public.donations, public.contribution_adjustments, public.posted_gift_successors, public.funds",
          );
        }

        async function preparedCalls(name: string) {
          const plans: Node[][][] = [];
          let current: Node[][] = [];

          const collect = ({ message }: { message?: string }) => {
            if (message?.includes('"Query Text"')) {
              current.push(
                flatten(JSON.parse(message.slice(message.indexOf("{"))).Plan),
              );
            }
          };

          await role(db, null);
          await db.query(`LOAD 'auto_explain';
            SET LOCAL auto_explain.log_analyze=on; SET LOCAL auto_explain.log_timing=off;
            SET LOCAL auto_explain.log_nested_statements=on; SET LOCAL auto_explain.log_format='json';
            SET LOCAL client_min_messages='log'; SET LOCAL auto_explain.log_min_duration=0`);

          const sessionId = await fixtureSessionId(
            db,
            "authenticated",
            finance.user,
            finance.tenant,
          );

          await db.query(
            `SELECT set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', $2, true)`,
            [
              JSON.stringify({
                session_id: sessionId,
                sub: finance.user,
                role: "authenticated",
              }),
              JSON.stringify({
                "x-asym-tenant": finance.tenant,
                "x-asym-assignment": finance.assignment,
              }),
            ],
          );

          db.on("notice", collect);

          try {
            for (let n = 0; n < 8; n += 1) {
              current = [];

              const period: (string | null)[] =
                n % 2 === 0 ? ["2026-03-10", "2026-03-11"] : [null, null];

              await role(db, null);
              await db.query(
                `SET LOCAL auto_explain.log_min_duration=${n % 2 === 0 ? 0 : -1}`,
              );
              await role(db, "authenticated");

              const { rows } = await db.query({
                name,
                text: "SELECT public.staff_giving_report('donors', $1::date, $2::date) AS e",
                values: period,
              });

              expect(rows[0].e.rows.length).toBeGreaterThan(0);
              plans.push(current);
            }
          } finally {
            db.off("notice", collect);
            await role(db, null);
            await db.query("DEALLOCATE ALL");
            await db.query("SET LOCAL auto_explain.log_min_duration=-1");
          }

          return plans;
        }

        const touched = (calls: Node[][][]) =>
          calls.map((statements) => {
            const scans = statements.flat();

            const count = (relation: string) =>
              scans
                .filter((s) => s["Relation Name"] === relation)
                .reduce(
                  (sum, s) =>
                    sum +
                    (s["Actual Rows"] + (s["Rows Removed by Filter"] ?? 0)) *
                      s["Actual Loops"],
                  0,
                );

            return {
              donations: count("donations"),
              lines: count("posted_gift_lines"),
              entries: count("posted_gift_entries"),
              adjustments: count("contribution_adjustments"),
              postedHeads: count("posted_gifts"),
            };
          });

        await seedOthers(400);
        const small = await preparedCalls("giving_report_small");

        for (const [index, statements] of small.entries()) {
          const scans = statements.flat();
          const oneDay = index % 2 === 0;

          const keyed = (relation: string) =>
            scans.filter(
              (s) =>
                s["Relation Name"] === relation &&
                /\btenant_id\b/.test(s["Index Cond"] ?? ""),
            );

          const dated = (s: Node) =>
            /gift_date >= '2026-03-10'::date/.test(
              `${s["Index Cond"] ?? ""} ${s.Filter ?? ""}`,
            ) &&
            /gift_date < '2026-03-11'::date/.test(
              `${s["Index Cond"] ?? ""} ${s.Filter ?? ""}`,
            );

          if (oneDay) {
            expect(
              keyed("donations").some(
                (s) => /gift_date/.test(s["Index Cond"]!) && dated(s),
              ),
              `call ${index + 1} donations by organization and date`,
            ).toBe(true);
            expect(
              scans.some(
                (s) => s["Relation Name"] === "posted_gifts" && dated(s),
              ),
              `call ${index + 1} posted gifts by date`,
            ).toBe(true);
          }

          for (const s of scans.filter((scan) =>
            /gift_date/.test(
              `${scan["Index Cond"] ?? ""} ${scan.Filter ?? ""}`,
            ),
          )) {
            expect(
              `${s["Index Cond"] ?? ""} ${s.Filter ?? ""}`,
              `call ${index + 1}`,
            ).not.toMatch(/\$\d/);
          }

          const lineScans = scans.filter(
            (s) => oneDay && s["Relation Name"] === "posted_gift_lines",
          );

          for (const s of lineScans) {
            expect(s["Node Type"]).not.toBe("Seq Scan");
            expect(s["Index Cond"] ?? "").toMatch(/posted_gift_id/);
          }

          const entryScans = scans.filter(
            (s) => oneDay && s["Relation Name"] === "posted_gift_entries",
          );

          for (const s of entryScans) {
            expect(s["Node Type"]).not.toBe("Seq Scan");
            expect(s["Index Cond"] ?? "").toMatch(/posted_gift_id/);
          }
        }

        await seedOthers(3600);
        const large = await preparedCalls("giving_report_large");
        const before = touched(small);
        const after = touched(large);

        for (const index of [0, 2, 4, 6]) {
          const { postedHeads: smallHeads, ...smallRest } = before[index]!;
          const { postedHeads: largeHeads, ...largeRest } = after[index]!;
          expect(largeRest, `one-day call ${index + 1}`).toEqual(smallRest);
          console.info(
            `one-day call ${index + 1}: posted gift headers examined ${smallHeads} -> ${largeHeads}`,
          );
        }
      }));

    it("leaves the readers it builds on unchanged, and its Down restores the catalog exactly", () =>
      inTx(db, async () => {
        await role(db, null);

        const catalog = async () =>
          (
            await db.query(
              `SELECT p.oid::regprocedure::text AS signature, pg_catalog.md5(pg_catalog.pg_get_functiondef(p.oid)) AS body,
                      p.provolatile, p.proparallel, p.prosecdef, p.proconfig::text AS config,
                      pg_catalog.pg_get_userbyid(p.proowner) AS owner, p.proacl::text AS acl
                 FROM pg_catalog.pg_proc AS p
                 JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
                WHERE n.nspname IN ('public', 'private', 'authz', 'tenant_guard')
                ORDER BY 1`,
            )
          ).rows as { signature: string }[];

        const inspected = await Promise.all(INSPECTED.map(fnState));
        expect(inspected.every(Boolean)).toBe(true);

        const live = await catalog();
        await db.query(downBody()!);
        const down = await catalog();

        await expect(Promise.all(INSPECTED.map(fnState))).resolves.toEqual(
          inspected,
        );
        expect(
          live
            .filter(
              (f) =>
                !/^((public\.)?staff_giving_report|private\.giving_report_(population|rows))\(/.test(
                  f.signature,
                ),
            )
            .map((f) => JSON.stringify(f)),
        ).toEqual(down.map((f) => JSON.stringify(f)));
        expect(live.length - down.length).toBe(3);
      }));
  },
);
