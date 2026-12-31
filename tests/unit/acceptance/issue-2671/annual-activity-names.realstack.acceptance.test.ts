import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { Client } from "pg";
import {
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";
import { z } from "zod";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  asCaller,
  attempt,
  existingDonor,
  feeFund,
  giftIntake,
  inTx,
  seedTwoTenants,
  staff,
  worker,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side } from "../issue-2681/wp8a-rest1-harness";
import { expectSecondDonorRefused } from "../shared/donor-party";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";

const MIGRATION =
  "supabase/migrations/20270150010000_al2671_annual_activity_names.sql";

const ADJUSTMENTS =
  "supabase/migrations/20270171010000_al2681_annual_activity_adjustments.sql";

const FUNCTION = "public.donor_annual_activity(integer)";

const sql =
  "SELECT * FROM public.donor_annual_activity($1::integer) ORDER BY page_number";

function block(name: "Check" | "Down", file = MIGRATION) {
  if (!existsSync(file)) {
    throw new Error(`${file} is missing: develop has no such migration`);
  }

  const lines = readFileSync(file, "utf-8").split(/\r?\n/);
  const start = lines.indexOf(`-- ${name} begins`);
  const end = lines.indexOf(`-- ${name} ends`);

  if (start === -1 || end < start) {
    throw new Error(`${file} has no ${name} block`);
  }

  return lines
    .slice(start + 1, end)
    .map((line) => line.replace(/^-- ?/, ""))
    .join("\n");
}

function transactionBody(source: string) {
  const text = source.replaceAll("\r\n", "\n");
  const start = text.search(/^BEGIN;$/m);
  const end = text.lastIndexOf("\nCOMMIT;");

  if (start < 0 || end < start) {
    throw new Error("the Down block has no BEGIN; ... COMMIT; transaction");
  }

  return text.slice(start + "BEGIN;".length, end);
}

const executionCount = z.number().nonnegative();

const PlanNode = z.object({
  "Actual Rows": executionCount,
  "Actual Loops": executionCount,
  "Rows Removed by Filter": executionCount.optional(),
  "Rows Removed by Join Filter": executionCount.optional(),
  get Plans() {
    return z.array(PlanNode).optional();
  },
});

type ExecutedPlanNode = z.infer<typeof PlanNode>;

const LoggedStatement = z.object({
  "Query Text": z.string(),
  Plan: z.unknown(),
});

function isPlanIndex(key: PropertyKey): key is number {
  return typeof key === "number";
}

function executedPlan(plan: unknown): ExecutedPlanNode {
  const parsed = PlanNode.safeParse(plan);

  if (parsed.success) {
    return parsed.data;
  }

  const [first, ...rest] = parsed.error.issues;
  assert.isDefined(first);

  const at = first.path
    .map((key) => (isPlanIndex(key) ? `[${key}]` : `["${String(key)}"]`))
    .join("");

  throw new Error(
    `auto_explain logged the statement's plan without its execution counts: Plan${at}: ${first.message}${
      rest.length > 0 ? ` (and ${rest.length} more)` : ""
    }. Every plan node must carry "Actual Rows" and "Actual Loops" (auto_explain.log_analyze on); a plan without them measures no work, and both scaling bounds would pass whatever the statement does.`,
  );
}

const visits = (node: ExecutedPlanNode): number =>
  node["Actual Loops"] *
    (node["Actual Rows"] +
      (node["Rows Removed by Filter"] ?? 0) +
      (node["Rows Removed by Join Filter"] ?? 0)) +
  (node.Plans ?? []).reduce((sum, child) => sum + visits(child), 0);

function giftRows(value: unknown) {
  if (!Array.isArray(value)) {
    throw new TypeError("Expected an annual activity gift list");
  }

  return readRows(value);
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the annual statement database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 T-B10: a donor's annual giving statement does the work of that donor's own gifts, not of every worker and fund in the database",
  { timeout: 300_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function viewer(side: Side, party?: string) {
      const user = randomUUID();
      await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [
        user,
        `${user}@example.test`,
      ]);
      await db.query(
        "INSERT INTO public.profiles(id,email) VALUES($1,$2) ON CONFLICT(id) DO NOTHING",
        [user, `${user}@example.test`],
      );

      const assignment = readRowId(
        (
          await db.query(
            "INSERT INTO authz.memberships(user_id,tenant_id,role) VALUES($1,$2,'donor') RETURNING id",
            [user, side.tenant],
          )
        ).rows[0],
      );

      const donor = party
        ? readRowId(
            (
              await db.query(
                "SELECT id FROM public.donors WHERE tenant_id=$1 AND party_id=$2 ORDER BY id LIMIT 1",
                [side.tenant, party],
              )
            ).rows[0],
          )
        : await existingDonor(db, side, {
            name: "Annual donor",
            email: `${user}@example.test`,
          });

      await db.query(
        "INSERT INTO public.account_links(tenant_id,user_id,party_id,linked_via) SELECT tenant_id,$1,party_id,'account_claim' FROM public.donors WHERE id=$2",
        [user, donor],
      );

      return { user, tenant: side.tenant, assignment, donor };
    }

    async function workerFund(side: Side, workerId: string, name: string) {
      return readRowId(
        (
          await db.query(
            "INSERT INTO public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility) VALUES($1,$2,$3,$4,'direct_link_only') RETURNING id",
            [side.tenant, side.entity, name, workerId],
          )
        ).rows[0],
      );
    }

    async function otherWorkers(side: Side, count: number) {
      await db.query(
        `WITH party AS (
           INSERT INTO public.parties(tenant_id,display_name,public_alias,security_level,security_level_source)
           SELECT $1,'Unrelated worker '||n,'Unrelated alias '||n,'standard','manual' FROM generate_series(1,$3::integer) n
           RETURNING id)
         INSERT INTO public.missionaries(tenant_id,legal_entity_id,party_id) SELECT $1,$2,id FROM party`,
        [side.tenant, side.entity, count],
      );
    }

    async function legacyGift(
      side: Side,
      donor: string,
      date: string,
      target: { fund?: string; worker?: string } = {},
      values: { amount?: number; currency?: string; status?: string } = {},
    ) {
      return readRowId(
        (
          await db.query(
            "INSERT INTO public.donations(tenant_id,donor_id,amount,currency,status,gift_date,fund_id,missionary_id) VALUES($1,$2,$3,$4,$5,$6::date,$7,$8) RETURNING id",
            [
              side.tenant,
              donor,
              values.amount ?? 1000,
              values.currency ?? "usd",
              values.status ?? "completed",
              date,
              target.fund ?? null,
              target.worker ?? null,
            ],
          )
        ).rows[0],
      );
    }

    const range = (count: number) => Array.from({ length: count }, (_, i) => i);

    async function fundHeavy(
      side: Side,
      donor: string,
      label: string,
      count: number,
    ) {
      const workers = readRows(
        (
          await db.query(
            `WITH party AS (
             INSERT INTO public.parties(tenant_id,display_name,public_alias,security_level,security_level_source,do_not_publish)
             SELECT $1,$3||' worker '||n,$3||' alias '||n,'standard','manual',n%10=0 FROM generate_series(1,$4::integer) n
             RETURNING id)
           INSERT INTO public.missionaries(tenant_id,legal_entity_id,party_id) SELECT $1,$2,id FROM party RETURNING id`,
            [side.tenant, side.entity, label, count],
          )
        ).rows,
      ).map((r) => readText(r.id));

      const funds = async (names: string[], owners: (string | null)[]) =>
        readRows(
          (
            await db.query(
              "INSERT INTO public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility) SELECT $1,$2,t.name,t.worker,'direct_link_only' FROM unnest($3::text[],$4::uuid[]) AS t(name,worker) RETURNING id",
              [side.tenant, side.entity, names, owners],
            )
          ).rows,
        ).map((r) => readText(r.id));

      const ordinary = await funds(
        range(count).map((i) => `${label} fund ${i}`),
        range(count).map(() => null),
      );

      const backed = await funds(
        workers.map((_, i) => `${label} worker fund ${i}`),
        workers,
      );

      const none = range(count).map(() => null);
      await db.query(
        `INSERT INTO public.donations(tenant_id,donor_id,amount,currency,status,gift_date,fund_id,missionary_id)
         SELECT $1,$2,1000,'usd','completed','2024-06-01'::date+(t.n%28)::integer,t.fund,t.worker
           FROM unnest($3::uuid[],$4::uuid[]) WITH ORDINALITY AS t(fund,worker,n)`,
        [
          side.tenant,
          donor,
          [...ordinary, ...backed, ...none],
          [...none, ...none, ...workers],
        ],
      );
      const gifts = range(count).map(() => randomUUID());
      await db.query("SET CONSTRAINTS ALL DEFERRED");
      await db.query(
        `INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,fee_cover_amount_cents,currency,gift_date,recorded_outside_asym,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
         SELECT t.id,$1,t.id::text,'manual',$2,$3,2000,0,'usd','2024-07-01'::date+(t.n%28)::integer,false,'issuer_tax_id_missing','issuer_tax_id_missing','human'
           FROM unnest($4::uuid[]) WITH ORDINALITY AS t(id,n)`,
        [side.tenant, donor, side.entity, gifts],
      );
      await db.query(
        `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount,is_fee_cover)
         SELECT $1,t.gift,$2,'usd',t.line,t.fund,1000,false FROM unnest($3::uuid[],$4::integer[],$5::uuid[]) AS t(gift,line,fund)`,
        [
          side.tenant,
          side.entity,
          [...gifts, ...gifts],
          [...gifts.map(() => 1), ...gifts.map(() => 2)],
          [...ordinary, ...backed],
        ],
      );
      await allowOlderEntriesWithoutLine(db);
      await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
         SELECT $1,t.id,$2,'usd','refund_reversal',-100,'refund' FROM unnest($3::uuid[]) AS t(id)`,
        [side.tenant, side.entity, gifts],
      );
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");

      return {
        gifts: 4 * count,
        inputs: 4 * count + 2 * count + count + 2 * count + count,
        published: count - Math.floor(count / 10),
      };
    }

    async function nameCalls() {
      return Number(
        readRow(
          (
            await db.query(
              "SELECT pg_catalog.pg_stat_get_xact_function_calls('public.worker_public_name(public.missionaries)'::regprocedure) AS n",
            )
          ).rows[0],
        ).n ?? 0,
      );
    }

    it("names each worker the statement shows at most once, under the planner's default plan and under the sequential-scan plan it picks while the worker table is small (red on develop: that plan names every worker in the database again for every gift, so a seed-size database with 1,001 gifts made 18,018 name lookups and the read was cancelled at the authenticated role's 8 s statement timeout)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const owner = await viewer(A);
        const named = await worker(db, A, "standard");
        const fund = await workerFund(A, named, "Worker fund");
        const direct = await worker(db, A, "standard");
        await otherWorkers(B, 20);

        const targets = [{ fund }, { worker: direct }, {}];

        for (let n = 0; n < 60; n++) {
          await legacyGift(A, owner.donor, "2024-03-01", targets[n % 3]);
        }

        await db.query("SET LOCAL track_functions = 'all'");

        const budget = async (plan: string) => {
          const before = await nameCalls();
          const annual = await asCaller(db, owner, sql, [2024]);
          const calls = (await nameCalls()) - before;
          expect(annual.ok, `${plan}: ${annual.message}`).toBe(true);
          expect(annual.rows.map((r) => Number(r.gift_count))).toEqual([60]);
          expect(
            new Set(
              giftRows(readRow(annual.rows[0]).gifts).map((g) => g.designation),
            ),
          ).toEqual(new Set(["Field partner", "No fund"]));
          expect(
            calls,
            `${plan}: public.worker_public_name ran ${calls} times for 60 gifts naming 2 workers; it must run at most once per worker the statement names`,
          ).toBeLessThanOrEqual(2);
        };

        await budget("default plan");
        await db.query(
          "SET LOCAL enable_indexscan = off; SET LOCAL enable_indexonlyscan = off; SET LOCAL enable_bitmapscan = off",
        );
        await budget("sequential-scan plan");
      }));

    it("skips 100 legacy worker names hidden by a fund but still names the worker on a direct gift", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await viewer(A);
        await otherWorkers(A, 100);
        await db.query(
          `INSERT INTO public.donations(tenant_id,donor_id,amount,currency,status,gift_date,fund_id,missionary_id)
           SELECT m.tenant_id,$2,1000,'usd','completed','2024-03-01',$3,m.id
             FROM public.missionaries m WHERE m.tenant_id=$1`,
          [A.tenant, owner.donor, A.fund],
        );
        await legacyGift(A, owner.donor, "2024-03-02", {
          worker: await worker(db, A, "standard"),
        });

        await db.query("SET LOCAL track_functions = 'all'");
        const before = await nameCalls();
        const annual = await asCaller(db, owner, sql, [2024]);
        const calls = (await nameCalls()) - before;
        expect(annual.ok, annual.message).toBe(true);
        expect(annual.rows.map((r) => Number(r.gift_count))).toEqual([101]);
        expect(
          giftRows(readRow(annual.rows[0]).gifts).map((g) => g.designation),
        ).toEqual([...range(100).map(() => "R1a fund"), "Field partner"]);
        expect(calls, "only the direct gift needs worker_public_name").toBe(1);
      }));

    it("FR-140: says No fund for a gift without a fund or a worker, as the rest of the product does, and keeps the name of a real fund called General fund on an earlier and on a posted gift (red on develop: all three read General fund)", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await viewer(A);

        const general = readRowId(
          (
            await db.query(
              "INSERT INTO public.funds(tenant_id,legal_entity_id,name,public_visibility) VALUES($1,$2,'General fund','direct_link_only') RETURNING id",
              [A.tenant, A.entity],
            )
          ).rows[0],
        );

        await legacyGift(A, owner.donor, "2024-03-01");
        await legacyGift(A, owner.donor, "2024-03-02", { fund: general });

        const posted = randomUUID();
        await db.query("SET CONSTRAINTS ALL DEFERRED");
        await db.query(
          `INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,recorded_outside_asym,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
           VALUES($1,$2,$1::uuid::text,'manual',$3,$4,1000,'usd','2024-04-01',false,'issuer_tax_id_missing','issuer_tax_id_missing','human')`,
          [posted, A.tenant, owner.donor, A.entity],
        );
        await db.query(
          "INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount) VALUES($1,$2,$3,'usd',1,$4,1000)",
          [A.tenant, posted, A.entity, general],
        );
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");

        const annual = await asCaller(db, owner, sql, [2024]);
        expect(annual.ok, annual.message).toBe(true);
        expect(
          giftRows(readRow(annual.rows[0]).gifts).map((g) => [
            g.date,
            g.designation,
          ]),
        ).toEqual([
          ["2024-03-01", "No fund"],
          ["2024-03-02", "General fund"],
          ["2024-04-01", "General fund"],
        ]);
      }));

    it("does work that grows with the donor's own gifts, lines, refunds, funds and workers, never with gifts times names: doubling all of them at most multiplies the rows the executed plan visits by 2.5, and they stay at or below 40 per input, and each publishable worker is named once (red before this fix: every legacy gift and posted line rescanned the whole materialized set of fund and worker names, so doubling made about four times the work)", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await viewer(A);
        await db.query("LOAD 'auto_explain'");
        await db.query("SET LOCAL track_functions = 'all'");

        const measure = async (expected: {
          gifts: number;
          inputs: number;
          published: number;
        }) => {
          const notices: string[] = [];

          const collect = (notice: { message?: string }) => {
            notices.push(notice.message ?? "");
          };

          db.on("notice", collect);
          let annual: Awaited<ReturnType<typeof asCaller>>;
          let calls: number;

          try {
            await db.query(
              `SET LOCAL auto_explain.log_min_duration = 0; SET LOCAL auto_explain.log_analyze = on;
               SET LOCAL auto_explain.log_timing = off; SET LOCAL auto_explain.log_nested_statements = on;
               SET LOCAL auto_explain.log_format = 'json'; SET LOCAL client_min_messages = 'log'`,
            );
            const before = await nameCalls();
            annual = await asCaller(db, owner, sql, [2024]);
            calls = (await nameCalls()) - before;
            await db.query(
              "SET LOCAL auto_explain.log_min_duration = -1; SET LOCAL client_min_messages = 'notice'",
            );
          } finally {
            db.off("notice", collect);
          }

          expect(annual.ok, annual.message).toBe(true);
          expect(Number(readRow(annual.rows[0]).gift_count)).toBe(
            expected.gifts,
          );

          const plans: z.infer<typeof LoggedStatement>[] = [];

          for (const notice of notices) {
            if (!notice.includes('"Query Text"')) {
              continue;
            }

            const statement = LoggedStatement.parse(
              JSON.parse(notice.slice(notice.indexOf("{"))),
            );

            if (statement["Query Text"].includes("WITH ws(chars)")) {
              plans.push(statement);
            }
          }

          expect(
            plans,
            "auto_explain logged the statement's plan",
          ).toHaveLength(1);
          assert.isDefined(plans[0]);
          const work = visits(executedPlan(plans[0].Plan));
          expect(
            calls,
            `public.worker_public_name ran ${calls} times for ${expected.published} publishable workers`,
          ).toBeLessThanOrEqual(expected.published);

          return { work, inputs: expected.inputs, annual };
        };

        const first = await fundHeavy(A, owner.donor, "First", 100);
        const small = await measure(first);
        const second = await fundHeavy(A, owner.donor, "Second", 100);

        const large = await measure({
          gifts: first.gifts + second.gifts,
          inputs: first.inputs + second.inputs,
          published: first.published + second.published,
        });

        const designations = new Set(
          large.annual.rows.flatMap((page) =>
            giftRows(page.gifts).map((g) => readText(g.designation)),
          ),
        );

        for (const name of [
          "First fund 0",
          "Second fund 99",
          "First alias 1",
          "Second alias 99",
          "Project",
        ]) {
          expect(designations, name).toContain(name);
        }

        for (const pattern of [
          /^First fund \d+, First alias \d+$/,
          /^Second fund \d+, Second alias \d+$/,
          /^Second fund \d+, Project$/,
        ]) {
          expect(
            [...designations].some((d) => pattern.test(d)),
            String(pattern),
          ).toBe(true);
        }

        expect(
          large.work,
          `the plan visited ${small.work} rows for ${small.inputs} gifts, lines, refunds, funds and workers and ${large.work} rows for ${large.inputs}`,
        ).toBeLessThanOrEqual(2.5 * small.work);
        expect(
          large.work,
          `the plan visited ${large.work} rows for ${large.inputs} gifts, lines, refunds, funds and workers`,
        ).toBeLessThanOrEqual(40 * large.inputs);
      }));

    it("the combined fund-first and ledger-adjustments migration identifies its own changes, restores the 20270150010000 definition exactly on Down, and reapplies cleanly (AL-695: a later definition also counts voids and write-offs, so this one is applied first)", () =>
      inTx(db, async () => {
        const definition = async () =>
          readRow(
            (
              await db.query(
                "SELECT pg_catalog.pg_get_functiondef($1::regprocedure) AS body, p.proowner, p.proacl::text FROM pg_catalog.pg_proc p WHERE p.oid = $1::regprocedure",
                [FUNCTION],
              )
            ).rows[0],
          );

        const check = async () =>
          readRow((await db.query(block("Check", ADJUSTMENTS))).rows[0]);

        await db.query(transactionBody(readFileSync(ADJUSTMENTS, "utf-8")));

        const deployed = await definition();
        await expect(check()).resolves.toEqual({
          skips_legacy_fund_workers: true,
          applies_ledger_adjustments: true,
        });
        await db.query(transactionBody(block("Down", ADJUSTMENTS)));
        await expect(check()).resolves.toEqual({
          skips_legacy_fund_workers: false,
          applies_ledger_adjustments: false,
        });
        const restored = await definition();
        await db.query(transactionBody(readFileSync(MIGRATION, "utf-8")));
        expect(restored).toEqual(await definition());
        await db.query(transactionBody(readFileSync(ADJUSTMENTS, "utf-8")));
        await expect(check()).resolves.toEqual({
          skips_legacy_fund_workers: true,
          applies_ledger_adjustments: true,
        });
        await expect(definition()).resolves.toEqual(deployed);
      }));

    it("keeps develop's signature, result columns, owner, grants and marks, and its Check block is false on develop's definition and true on the new one, whatever white space separates worker_names, AS and MATERIALIZED", () =>
      inTx(db, async () => {
        const catalog = async () =>
          readRow(
            (
              await db.query(
                `SELECT p.proargtypes::text, p.proallargtypes::text, p.proargmodes::text, p.proargnames::text,
                      p.prorettype::regtype::text, p.proretset, p.provolatile::text, p.proparallel::text,
                      p.prosecdef, p.proleakproof, p.proconfig, pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                      p.proacl::text, p.prolang::text
                 FROM pg_catalog.pg_proc p WHERE p.oid = $1::regprocedure`,
                [FUNCTION],
              )
            ).rows[0],
          );

        const check = async () =>
          readRow((await db.query(block("Check"))).rows[0]);

        const current = await catalog();
        await expect(check()).resolves.toEqual({ names_once: true });

        const definition = z
          .string()
          .parse(
            readRow(
              (
                await db.query(
                  "SELECT pg_catalog.pg_get_functiondef($1::regprocedure) AS body",
                  [FUNCTION],
                )
              ).rows[0],
            ).body,
          );

        const written = "worker_names AS MATERIALIZED";
        expect(
          definition.split(written),
          `the new definition writes "${written}" once`,
        ).toHaveLength(2);
        await db.query(
          definition.replace(written, "worker_names\n    AS\tMATERIALIZED"),
        );
        await expect(
          check(),
          "the Check block reads the new definition the same with a line break and a tab between worker_names, AS and MATERIALIZED",
        ).resolves.toEqual({ names_once: true });
        await db.query(transactionBody(block("Down")));
        await expect(check()).resolves.toEqual({ names_once: false });
        await expect(catalog()).resolves.toEqual(current);
      }));

    it("never shows a gift twice when a posted gift records it: the database refuses a posted gift that records a legacy gift (a legacy gift has no legal entity, and the posted gift's foreign key to its donation names one), a line-based gift of the year shows once, as the posted gift that records it, with that posted gift's date, refund, designation and source, and a line-based gift no posted gift records does not show (the download refuses a repeated id)", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const owner = await viewer(A);

        const legacy = await legacyGift(
          A,
          owner.donor,
          "2024-03-01",
          {},
          { amount: 1999 },
        );

        const lineBased = async (amount: number, date: string) => {
          const { donationId } = await giftIntake(db, A, {
            lines: [{ amount }],
            status: "completed",
          });

          expect(
            (
              await db.query(
                "UPDATE public.donations SET donor_id=$3, gift_date=$4::date WHERE tenant_id=$1 AND id=$2",
                [A.tenant, donationId, owner.donor, date],
              )
            ).rowCount,
          ).toBe(1);

          return donationId;
        };

        const recorded = await lineBased(1250, "2024-06-01");
        await lineBased(875, "2024-07-01");

        const post = (id: string, donation: string, amount: number) =>
          attempt(
            db,
            `INSERT INTO public.posted_gifts(id,tenant_id,donation_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,fee_cover_amount_cents,currency,gift_date,recorded_outside_asym,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
             VALUES($1,$2,$3,$1::uuid::text,'manual',$4,$5,$6,0,'usd','2024-09-15',false,'issuer_tax_id_missing','issuer_tax_id_missing','human')`,
            [id, A.tenant, donation, owner.donor, A.entity, amount],
          );

        const refused = await post(randomUUID(), legacy, 1999);
        expect(
          {
            ok: refused.ok,
            code: refused.code,
            constraint: refused.constraint,
          },
          "no posted gift can record a legacy gift, so the statement's lookup of the posted gifts that record a legacy gift removes no row; a change that lets one record it gives that lookup a case of its own",
        ).toEqual({
          ok: false,
          code: "23503",
          constraint: "posted_gifts_donation_fk",
        });
        const posted = randomUUID();
        await db.query("SET CONSTRAINTS ALL DEFERRED");
        const accepted = await post(posted, recorded, 1250);
        expect(accepted.ok, accepted.message).toBe(true);
        await db.query(
          "INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount,is_fee_cover) VALUES($1,$2,$3,'usd',1,$4,1250,false)",
          [A.tenant, posted, A.entity, A.fund],
        );
        await allowOlderEntriesWithoutLine(db);
        await db.query(
          "INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key) VALUES($1,$2,$3,'usd','refund_reversal',-300,'partial-refund')",
          [A.tenant, posted, A.entity],
        );
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");

        const annual = await asCaller(db, owner, sql, [2024]);
        expect(annual.ok, annual.message).toBe(true);
        expect(annual.rows).toHaveLength(1);
        expect(
          Number(readRow(annual.rows[0]).gift_count),
          "the legacy gift and the posted gift count; the line-based gifts do not count again",
        ).toBe(2);
        expect(
          readRow(annual.rows[0]).gifts,
          "the recorded line-based gift's id appears once, as the posted gift (2024-09-15, 300 refunded, its line's fund, source posted), never as its intake dated 2024-06-01; the unposted line-based gift does not appear",
        ).toEqual([
          {
            id: legacy,
            date: "2024-03-01",
            currency: "USD",
            gross: 1999,
            refunded: 0,
            designation: "No fund",
            source: "legacy",
          },
          {
            id: recorded,
            date: "2024-09-15",
            currency: "USD",
            gross: 1250,
            refunded: 300,
            designation: "R1a fund",
            source: "posted",
          },
        ]);
      }));

    it("returns the same pages as develop's definition for a donor with no gift, legacy gifts only, posted gifts with refunds, successors and fee cover, gifts to a fund and to a worker, posted lines that name a worker directly or move to a fund, a donor with 80 gifts to 40 distinct funds and 20 workers, two accounts for one donor, a refused second donor and each year bound", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const nextYear = new Date().getUTCFullYear() + 1;
        const standard = await worker(db, A, "standard");
        const hidden = await worker(db, A, "standard");
        await db.query(
          "UPDATE public.parties p SET do_not_publish=true FROM public.missionaries m WHERE (p.tenant_id,p.id)=(m.tenant_id,m.party_id) AND m.id=$1",
          [hidden],
        );
        const restricted = await worker(db, A, "restricted");
        const standardFund = await workerFund(A, standard, "Standard fund");
        const hiddenFund = await workerFund(A, hidden, "Hidden fund");

        const restrictedFund = await workerFund(
          A,
          restricted,
          "Restricted fund",
        );

        const relief = readRowId(
          (
            await db.query(
              "INSERT INTO public.funds(tenant_id,legal_entity_id,name,public_visibility) VALUES($1,$2,'Relief fund','direct_link_only') RETURNING id",
              [A.tenant, A.entity],
            )
          ).rows[0],
        );

        const blank = readRowId(
          (
            await db.query(
              "INSERT INTO public.funds(tenant_id,legal_entity_id,name,public_visibility) VALUES($1,$2,'','direct_link_only') RETURNING id",
              [A.tenant, A.entity],
            )
          ).rows[0],
        );

        await otherWorkers(B, 3);

        const none = await viewer(A);

        const legacy = await viewer(A);
        await legacyGift(A, legacy.donor, "2024-01-01");
        await legacyGift(A, legacy.donor, "2024-12-31", { fund: A.fund });
        await legacyGift(A, legacy.donor, "2024-02-01", { fund: blank });
        await legacyGift(A, legacy.donor, "2024-02-02", {
          fund: standardFund,
        });
        await legacyGift(A, legacy.donor, "2024-02-03", { fund: hiddenFund });
        await legacyGift(A, legacy.donor, "2024-02-04", { worker: standard });
        await legacyGift(A, legacy.donor, "2024-02-05", { worker: hidden });
        await legacyGift(A, legacy.donor, "2024-02-06", {
          worker: restricted,
        });
        await legacyGift(A, legacy.donor, "2024-02-07", {
          fund: blank,
          worker: standard,
        });
        await legacyGift(A, legacy.donor, "2024-02-08", {
          fund: standardFund,
          worker: hidden,
        });
        await legacyGift(A, legacy.donor, "2024-02-09", {
          fund: hiddenFund,
          worker: standard,
        });
        await legacyGift(
          A,
          legacy.donor,
          "2024-03-01",
          {},
          { status: "refunded" },
        );
        await legacyGift(
          A,
          legacy.donor,
          "2024-03-02",
          {},
          { status: "succeeded" },
        );
        await legacyGift(
          A,
          legacy.donor,
          "2024-03-03",
          {},
          { status: "processing" },
        );
        await legacyGift(
          A,
          legacy.donor,
          "2024-03-04",
          {},
          {
            currency: "jpy",
            amount: 125,
          },
        );
        const partly = await legacyGift(A, legacy.donor, "2024-03-05");
        await db.query(
          "UPDATE public.donations SET refund_amount=400 WHERE id=$1",
          [partly],
        );
        await legacyGift(A, legacy.donor, "2023-12-31");
        await legacyGift(A, legacy.donor, "2025-01-01");
        await legacyGift(A, legacy.donor, "2000-01-01");
        await legacyGift(A, legacy.donor, "1999-12-31");
        await legacyGift(A, legacy.donor, `${nextYear}-12-31`);

        const posted = await viewer(A);
        await db.query("SET CONSTRAINTS ALL DEFERRED");

        const gift = async (
          values: {
            date: string;
            amount: number;
            kind?: "manual" | "import";
            outside?: boolean;
            fee?: number;
          },
          lines: (
            | { fund: string; amount: number; fee?: boolean }
            | { worker: string; amount: number; fee?: undefined }
          )[],
        ) => {
          const id = randomUUID();
          const outside = values.outside ?? false;
          await db.query(
            `INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,fee_cover_amount_cents,currency,gift_date,recorded_outside_asym,import_batch_id,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
             VALUES($1,$2,$1::uuid::text,$3,$4,$5,$6,$7,'usd',$8::date,$9,$10,$11,$12,$13)`,
            [
              id,
              A.tenant,
              values.kind ?? "manual",
              posted.donor,
              A.entity,
              values.amount,
              values.fee ?? 0,
              values.date,
              outside,
              outside ? randomUUID() : null,
              outside ? "recorded_outside_asym" : "issuer_tax_id_missing",
              outside ? "recorded_outside_asym" : "issuer_tax_id_missing",
              outside ? "import" : "human",
            ],
          );
          const ids: string[] = [];

          for (const [n, line] of lines.entries()) {
            ids.push(
              readRowId(
                (
                  await db.query(
                    "INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,missionary_id,amount,is_fee_cover) VALUES($1,$2,$3,'usd',$4,$5,$6,$7,$8) RETURNING id",
                    [
                      A.tenant,
                      id,
                      A.entity,
                      n + 1,
                      "fund" in line ? line.fund : null,
                      "worker" in line ? line.worker : null,
                      line.amount,
                      line.fee ?? false,
                    ],
                  )
                ).rows[0],
              ),
            );
          }

          return { id, lines: ids };
        };

        const plain = await gift({ date: "2024-04-01", amount: 1000 }, [
          { fund: A.fund, amount: 1000 },
        ]);

        const feeCovered = await gift(
          { date: "2024-04-02", amount: 1050, fee: 50 },
          [
            { fund: relief, amount: 1000 },
            { fund: await feeFund(db, A), amount: 50, fee: true },
          ],
        );

        const imported = await gift(
          {
            date: "2024-04-03",
            amount: 12_000,
            kind: "import",
            outside: true,
          },
          [
            { fund: standardFund, amount: 8000 },
            { fund: hiddenFund, amount: 4000 },
          ],
        );

        await allowOlderEntriesWithoutLine(db);

        for (const [kind, delta] of [
          ["refund_reversal", -2000],
          ["refund_reinstatement", 500],
          ["dispute_reversal", -400],
        ] as const) {
          await db.query(
            "INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key) VALUES($1,$2,$3,'usd',$4,$5,$4::text)",
            [A.tenant, imported.id, A.entity, kind, delta],
          );
        }

        const voided = await gift(
          { date: "2024-04-04", amount: 3000, kind: "import", outside: true },
          [{ fund: A.fund, amount: 3000 }],
        );

        const moved = await gift({ date: "2024-04-05", amount: 2500 }, [
          { fund: A.fund, amount: 2500 },
        ]);

        const labelled = await gift({ date: "2024-04-06", amount: 700 }, [
          { fund: standardFund, amount: 700 },
        ]);

        const guarded = await gift({ date: "2024-04-07", amount: 600 }, [
          { fund: restrictedFund, amount: 600 },
        ]);

        const corrected = await gift({ date: "2024-04-08", amount: 900 }, [
          { fund: blank, amount: 900 },
        ]);

        await gift({ date: "2024-04-09", amount: 1000 }, [
          { fund: relief, amount: 1000 },
        ]);

        const direct = await gift({ date: "2024-04-11", amount: 500 }, [
          { worker: standard, amount: 100 },
          { worker: hidden, amount: 100 },
          { worker: restricted, amount: 100 },
          { worker: standard, amount: 100 },
          { worker: hidden, amount: 100 },
        ]);

        await legacyGift(A, posted.donor, "2024-04-10", { fund: relief });
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await db.query(`CREATE FUNCTION pg_temp.apply_successor(uuid,integer,uuid,text,jsonb,text,boolean)
          RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
            SELECT private.append_posted_gift_successor($1,$2,$3,$4,$5,$6,$7) $$;
        GRANT EXECUTE ON FUNCTION pg_temp.apply_successor(uuid,integer,uuid,text,jsonb,text,boolean) TO authenticated`);

        const apply = async (
          giftId: string,
          revision: number,
          action: string,
          proposal: {
            lineId?: string;
            fundId?: string;
            designation?: string;
            amountCents?: number;
          },
        ) => {
          const result = await asCaller(
            db,
            finance,
            "SELECT pg_temp.apply_successor($1,$2,$3,$4,$5,'Reviewed adjustment',true)",
            [giftId, revision, randomUUID(), action, proposal],
          );

          expect(result.ok, result.message).toBe(true);
        };

        await apply(voided.id, 0, "imported_void", {});
        await apply(moved.id, 0, "fund_correction", {
          lineId: moved.lines[0],
          fundId: hiddenFund,
        });
        await apply(moved.id, 1, "designation_correction", {
          lineId: moved.lines[0],
          designation: "Moved label",
        });
        await apply(labelled.id, 0, "designation_correction", {
          lineId: labelled.lines[0],
          designation: "Field team placement",
        });
        await apply(guarded.id, 0, "designation_correction", {
          lineId: guarded.lines[0],
          designation: "Guarded label",
        });
        await apply(corrected.id, 0, "amount_correction", {
          amountCents: 800,
        });
        await apply(plain.id, 0, "designation_correction", {
          lineId: plain.lines[0],
          designation: "Emergency relief",
        });
        await apply(direct.id, 0, "designation_correction", {
          lineId: direct.lines[3],
          designation: "Direct label",
        });
        await apply(direct.id, 1, "fund_correction", {
          lineId: direct.lines[4],
          fundId: relief,
        });
        expect(feeCovered.lines).toHaveLength(2);

        const shared = await viewer(A);
        await legacyGift(A, shared.donor, "2024-05-01", { fund: relief });

        const sharedParty = readText(
          readRow(
            (
              await db.query("SELECT party_id FROM public.donors WHERE id=$1", [
                shared.donor,
              ])
            ).rows[0],
          ).party_id,
        );

        const second = await viewer(A, sharedParty);

        const twin = await viewer(A);

        const twinParty = readText(
          readRow(
            (
              await db.query("SELECT party_id FROM public.donors WHERE id=$1", [
                twin.donor,
              ])
            ).rows[0],
          ).party_id,
        );

        await expectSecondDonorRefused(db, A.tenant, twinParty);
        const twinDonor = await existingDonor(db, A, { name: "Annual donor" });
        const ownGift = await legacyGift(A, twin.donor, "2024-05-02");
        await legacyGift(A, twinDonor, "2024-05-03");

        const outsider = await viewer(B);
        await legacyGift(B, outsider.donor, "2024-05-04");

        const heavy = await viewer(A);
        await fundHeavy(A, heavy.donor, "Heavy", 20);

        const viewers = {
          none,
          legacy,
          posted,
          shared,
          second,
          twin,
          outsider,
          heavy,
        };

        const years = [1999, 2000, 2023, 2024, 2025, nextYear, nextYear + 1];

        const read = async () => {
          const pages: Partial<Record<string, ReturnType<typeof readRows>>> =
            {};

          for (const [label, who] of Object.entries(viewers)) {
            for (const year of years) {
              const result = await asCaller(db, who, sql, [year]);
              expect(result.ok, `${label} ${year}: ${result.message}`).toBe(
                true,
              );
              pages[`${label} ${year}`] = readRows(result.rows);
            }
          }

          return pages;
        };

        const current = await read();
        expect(
          Object.entries(current)
            .filter(([, rows]) => rows !== undefined && rows.length > 0)
            .map(([key]) => key)
            .sort(),
          "each account reads a page for each year from 2000 to next year",
        ).toEqual(
          [
            "none",
            "legacy",
            "posted",
            "shared",
            "second",
            "twin",
            "outsider",
            "heavy",
          ]
            .flatMap((label) =>
              years.flatMap((year) =>
                year >= 2000 && year <= nextYear ? [`${label} ${year}`] : [],
              ),
            )
            .sort(),
        );
        expect(current["twin 2024"]).toMatchObject([
          { gifts: [{ id: ownGift }] },
        ]);

        const legacyPages = current["legacy 2024"];
        assert.isDefined(legacyPages);

        const mixed = legacyPages.flatMap((page) =>
          giftRows(page.gifts)
            .filter(
              (g) =>
                readText(g.date) >= "2024-02-07" &&
                readText(g.date) <= "2024-02-09",
            )
            .map((g) => g.designation),
        );

        expect(
          mixed,
          "a blank, publishable-worker or withheld-worker fund always takes precedence over the legacy worker",
        ).toEqual(["Designated fund", "Field partner", "Project"]);

        const postedPages = current["posted 2024"];
        assert.isDefined(postedPages);

        const postedGifts = postedPages.flatMap((page) =>
          giftRows(page.gifts).map((g) => g.designation),
        );

        expect(postedGifts).toEqual(
          expect.arrayContaining([
            "Emergency relief",
            "Relief fund",
            "Field partner, Project",
            "Field team placement",
            "Designated fund",
            "Field partner, Project, Field partner, Direct label, Relief fund",
          ]),
        );
        await db.query(transactionBody(block("Down", ADJUSTMENTS)));
        const previous = await read();
        await db.query(transactionBody(block("Down")));
        await db.query("SET LOCAL statement_timeout = 0");
        await expect(
          read(),
          "20270150010000 still matches the 20270131010000 baseline on every viewer and year",
        ).resolves.toEqual(previous);

        const expectedCurrent = structuredClone(previous);

        for (const page of expectedCurrent["posted 2024"] ?? []) {
          for (const item of giftRows(page.gifts)) {
            if (item.id === imported.id) {
              item.refunded = 1900;
            }

            if (item.id === corrected.id) {
              item.gross = 800;
            }

            if (item.id === feeCovered.id) {
              item.purposes = [{ name: "Relief fund", gross: 1000 }];
              item.fee_cover = 50;
            }

            if (item.id === imported.id) {
              item.purposes = [
                { name: "Field partner", gross: 8000 },
                { name: "Project", gross: 4000 },
              ];
              item.fee_cover = 0;
            }

            if (item.id === direct.id) {
              item.purposes = [
                { name: "Field partner", gross: 100 },
                { name: "Project", gross: 100 },
                { name: "Field partner", gross: 100 },
                { name: "Direct label", gross: 100 },
                { name: "Relief fund", gross: 100 },
              ];
              item.fee_cover = 0;
            }
          }
        }

        for (const page of Object.values(expectedCurrent).flat()) {
          for (const item of giftRows(page?.gifts)) {
            if (item.designation === "General fund") {
              item.designation = "No fund";
            }
          }
        }

        const heavySplit = (expectedCurrent["heavy 2024"] ?? [])
          .flatMap((page) => giftRows(page.gifts))
          .filter((item) => item.source === "posted");

        expect(heavySplit).toHaveLength(20);

        for (const item of heavySplit) {
          item.purposes = readText(item.designation)
            .split(", ")
            .map((name) => ({ name, gross: 1000 }));
          item.fee_cover = 0;
        }

        expect(
          current,
          "D-18, AL-2681, FR-139, FR-140: today's definition matches 20270150010000 on every viewer, year, and gift except applying dispute_reversal (-400) on imported and amount_correction (900 -> 800) on corrected, naming each purpose of a split gift with its amount, separating the processing fee, and saying No fund for a gift without one",
        ).toEqual(expectedCurrent);
      }));
  },
);
