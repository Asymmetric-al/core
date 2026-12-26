import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  compareText,
  explainPlan,
  IN_MIGRATE_JOB,
  asCaller,
  existingDonor,
  feeFund,
  inTx,
  person,
  seedTwoTenants,
  staff,
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";

const fee = "private.refund_fee_balance(uuid,uuid)";
const search = "public.search_crm_donors(uuid,text)";
const lookup = "SELECT * FROM public.search_crm_donors($1,$2)";

function previousDefinition(file: string, name: string, delimiter: string) {
  const sql = readFileSync(`supabase/migrations/${file}`, "utf-8");
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`);
  const end = sql.indexOf(`${delimiter};`, start);

  if (start === -1 || end < start) {
    throw new Error(`Missing prior definition of ${name}`);
  }

  return sql.slice(start, end + delimiter.length + 1);
}

const priorFee = previousDefinition(
  "20261231030000_wp8c2_refund_events.sql",
  "private.refund_fee_balance",
  "$$",
);

const priorSearch = previousDefinition(
  "20270143010000_wp5_expand_repoint_legacy_columns.sql",
  "public.search_crm_donors",
  "$function$",
);

type Plan = {
  "Relation Name"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Index Cond"?: string;
  "Function Call"?: string;
  Filter?: string;
  "Join Filter"?: string;
  Output?: string[];
  Plans?: Plan[];
};

function nodes(plan: Plan): Plan[] {
  return [plan, ...(plan.Plans ?? []).flatMap(nodes)];
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 G1 giving and CRM read costs",
  { timeout: 60_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function read(who: Staff, sql: string, params: unknown[] = []) {
      const result = await asCaller(db, who, sql, params);
      expect(result.ok, result.message).toBe(true);

      return result.rows;
    }

    async function expectReaderParity(
      who: Staff,
      sql: string,
      params: unknown[] = [],
      previousParams: unknown[] = params,
    ) {
      const isSearch = sql === lookup;

      const { rows } = await db.query(
        "SELECT pg_get_functiondef($1::regprocedure) AS live",
        [isSearch ? search : fee],
      );

      await db.query("SAVEPOINT compare_reads");
      await db.query(isSearch ? priorSearch : priorFee);
      await read(
        who,
        `CREATE TEMP TABLE prior_rows ON COMMIT DROP AS ${sql}`,
        previousParams,
      );
      await db.query(readText(readRow(rows[0]).live));

      const differences = await read(
        who,
        `WITH current_rows AS MATERIALIZED (${sql})
        (TABLE current_rows EXCEPT ALL TABLE prior_rows)
        UNION ALL (TABLE prior_rows EXCEPT ALL TABLE current_rows)`,
        params,
      );

      expect(differences).toEqual([]);
      await db.query("ROLLBACK TO compare_reads; RELEASE compare_reads");

      return await read(who, sql, params);
    }

    function expectSearchParity(
      who: Staff,
      tenant: string,
      term: string | null,
    ) {
      const previousPattern = term?.replaceAll(/[\\%_]/g, "\\$&") ?? null;

      return expectReaderParity(
        who,
        lookup,
        [tenant, term],
        [tenant, previousPattern],
      );
    }

    async function nestedPlans(run: () => Promise<void>) {
      const logged: Plan[][] = [];

      const collect = ({ message }: { message?: string }) => {
        if (message?.includes('"Query Text"')) {
          logged.push(nodes(explainPlan(message)));
        }
      };

      await db.query(`LOAD 'auto_explain';
      SET LOCAL auto_explain.log_analyze=on; SET LOCAL auto_explain.log_timing=off;
      SET LOCAL auto_explain.log_verbose=on; SET LOCAL auto_explain.log_nested_statements=on;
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

      return logged;
    }

    async function member(side: Side, role: "donor" | "missionary") {
      const actor = await person(db, side, {
        link: true,
        donor: role === "donor",
        worker: role === "missionary",
        donorName: "Giver 100%_Test\\A",
      });

      const { rows } = await db.query(
        "INSERT INTO authz.memberships(tenant_id,user_id,role) VALUES($1,$2,$3) RETURNING id",
        [side.tenant, actor.user, role],
      );

      return { ...actor, tenant: side.tenant, assignment: readRowId(rows[0]) };
    }

    async function gift(
      side: Side,
      donor: string,
      worker: string,
      cents = 300,
      anonymous = false,
    ) {
      const id = randomUUID();

      const fund = readRowId(
        (
          await db.query(
            `INSERT INTO public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility)
      VALUES($1,$2,'Worker fund',$3,'direct_link_only') RETURNING id`,
            [side.tenant, side.entity, worker],
          )
        ).rows[0],
      );

      await db.query("SET CONSTRAINTS ALL DEFERRED");
      await db.query(
        `INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,
       legal_entity_id,amount,fee_cover_amount_cents,currency,gift_date,recorded_outside_asym,import_batch_id,
       receipt_eligibility,receipt_ineligibility_reason,posted_by_mode,is_anonymous)
       VALUES($1,$2,$1::uuid::text,'import',$3,$4,10000+$5::bigint,$5,'usd',current_date,true,gen_random_uuid(),
         'recorded_outside_asym','recorded_outside_asym','import',$6)`,
        [id, side.tenant, donor, side.entity, cents, anonymous],
      );
      await db.query(
        `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,missionary_id,amount,is_fee_cover)
       SELECT $1,$2,$3,'usd',n,f,w,a,n=3 FROM (VALUES
         (1,$4::uuid,NULL::uuid,6000),(2,NULL,$5::uuid,4000),(3,$6::uuid,NULL,$7::bigint)) l(n,f,w,a) WHERE a>0`,
        [
          side.tenant,
          id,
          side.entity,
          fund,
          worker,
          await feeFund(db, side),
          cents,
        ],
      );
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");

      return id;
    }

    async function entry(id: string, line: number, delta: number) {
      const result = await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,
        legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
      SELECT tenant_id,posted_gift_id,id,legal_entity_id,currency,
        CASE WHEN $3::bigint<0 THEN 'refund_reversal' ELSE 'refund_reinstatement' END,$3,gen_random_uuid()::text
      FROM public.posted_gift_lines WHERE posted_gift_id=$1 AND line_number=$2`,
        [id, line, delta],
      );

      expect(result.rowCount).toBe(1);
    }

    it("keeps both invokers' owner, execution grants and planner settings", () =>
      inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT proname, pg_get_userbyid(proowner) AS owner, lanname,
            provolatile, proparallel, prosecdef, proconfig, proacl::text AS acl
          FROM pg_proc JOIN pg_language ON pg_language.oid=prolang
          WHERE pg_proc.oid IN ($1::regprocedure,$2::regprocedure) ORDER BY proname`,
          [fee, search],
        );

        const marks = {
          owner: "postgres",
          lanname: "sql",
          provolatile: "s",
          proparallel: "u",
          prosecdef: false,
          proconfig: ['search_path=""'],
        };

        expect(rows).toEqual([
          {
            ...marks,
            proname: "refund_fee_balance",
            acl: "{postgres=X/postgres}",
          },
          {
            ...marks,
            proname: "search_crm_donors",
            acl: "{postgres=X/postgres,authenticated=X/postgres}",
          },
        ]);
      }));

    it("can seek by tenant and gift on a tiny ledger and does so by default with 2,048 unrelated gifts", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const giver = await member(A, "donor");
        const worker = await member(A, "missionary");

        const id = await gift(
          A,
          readText(giver.donor),
          readText(worker.worker),
        );

        await entry(id, 3, -50);
        await entry(id, 1, -100);
        await allowOlderEntriesWithoutLine(db);
        await db.query(
          `INSERT INTO public.posted_gift_entries
          (tenant_id,posted_gift_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
          VALUES ($1,$2,$3,'usd','correction_delta',-10,'no-line')`,
          [A.tenant, id, A.entity],
        );

        const measure = async () => {
          const logged = await nestedPlans(async () => {
            const result = await db.query(
              "SELECT private.refund_fee_balance($1,$2) AS cents",
              [A.tenant, id],
            );

            expect(result.rows).toEqual([{ cents: "250" }]);
          });

          const scans = logged
            .flat()
            .filter((n) => n["Relation Name"] === "posted_gift_entries");

          expect(scans).toHaveLength(1);
          const scan = scans[0];

          if (!scan) {
            throw new TypeError("Expected an entry scan");
          }

          const keys = scan["Index Cond"] ?? scan.Plans?.[0]?.["Index Cond"];
          expect.soft(keys ?? "").toMatch(/\btenant_id\b/);
          expect.soft(keys ?? "").toMatch(/\bposted_gift_id\b/);
          expect(scan["Actual Loops"]).toBe(1);
          expect(scan["Actual Rows"]).toBe(1);
          expect
            .soft(scan["Rows Removed by Filter"] ?? 0)
            .toBeLessThanOrEqual(2);
        };

        await db.query("SET LOCAL enable_seqscan=off");
        await measure();
        await db.query(
          "SET LOCAL enable_seqscan=on; SET CONSTRAINTS ALL DEFERRED",
        );
        await db.query(
          `WITH gifts AS (
       INSERT INTO public.posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
         amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
       SELECT $1,gen_random_uuid()::text,'manual',$2,$3,1000,'usd',current_date,'issuer_tax_id_missing','issuer_tax_id_missing','human'
       FROM generate_series(1,2048) RETURNING id
     ), lines AS (
       INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
       SELECT $1,id,$3,'usd',1,$4,1000 FROM gifts RETURNING id,posted_gift_id
     ) INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
       SELECT $1,posted_gift_id,id,$3,'usd','refund_reversal',-1,'noise' FROM lines`,
          [A.tenant, giver.donor, A.entity, A.fund],
        );
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await measure();
      }));

    it("builds the bound pattern once for all four search fields", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        await db.query(
          `WITH parties AS (
      INSERT INTO public.parties(tenant_id,display_name) SELECT $1,'Giver '||n FROM generate_series(1,512) n RETURNING id,display_name)
      INSERT INTO public.donors(tenant_id,party_id,name,email,phone,organization)
      SELECT $1,id,display_name,id||'@example.test','5550100','Mission' FROM parties`,
          [A.tenant],
        );

        const logged = await nestedPlans(async () => {
          await expect(
            read(finance, lookup, [A.tenant, "GiVeR 501"]),
          ).resolves.toHaveLength(1);
        });

        const matches = logged.filter((plan) =>
          plan.some((n) => n["Relation Name"] === "donors"),
        );

        expect(matches).toHaveLength(1);
        const boundTerm = /search_term\(/;

        const donorPlan = matches[0];

        if (!donorPlan) {
          throw new TypeError("Expected a donor plan");
        }

        const filters = donorPlan
          .flatMap((n) => [n.Filter, n["Join Filter"]])
          .join(" ");

        expect.soft(filters).not.toMatch(boundTerm);

        const producers = donorPlan.filter((n) =>
          n["Function Call"]?.includes("search_term($2)"),
        );

        expect(producers).toHaveLength(1);
        expect(producers[0]).toMatchObject({
          "Actual Loops": 1,
          "Actual Rows": 1,
        });
      }));

    it("preserves lifetime, gift JSON and worker rows through reversals and reinstatement, with callers zeroing a void", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const giver = await member(A, "donor");
        const worker = await member(A, "missionary");
        const finance = await staff(db, A, "finance");

        const id = await gift(
          A,
          readText(giver.donor),
          readText(worker.worker),
        );

        const neighbor = await gift(
          A,
          readText((await member(A, "donor")).donor),
          readText((await member(A, "missionary")).worker),
        );

        await entry(neighbor, 3, -150);

        const other = await gift(
          B,
          readText((await member(B, "donor")).donor),
          readText((await member(B, "missionary")).worker),
        );

        await entry(other, 3, -200);
        expect(
          (
            await db.query(
              "SELECT private.refund_fee_balance($1,$2) AS cents",
              [A.tenant, other],
            )
          ).rows,
        ).toEqual([{ cents: "0" }]);

        async function check(designated: number, feeCents: number) {
          await expect(
            expectReaderParity(
              giver,
              "SELECT * FROM public.donor_own_lifetime()",
            ),
          ).resolves.toEqual([
            {
              given_cents: String(designated + feeCents),
              gift_count: designated + feeCents > 0 ? "1" : "0",
            },
          ]);

          const page = await expectReaderParity(
            giver,
            "SELECT * FROM public.donor_own_gift_page('',100)",
          );

          expect(page).toHaveLength(1);

          const postedLines = readRow(page[0]).posted_lines;

          if (!Array.isArray(postedLines)) {
            throw new TypeError("Expected posted lines");
          }

          const lines = readRows(postedLines);

          expect(lines.map((l) => l.fee_cover_amount_cents)).toEqual([
            feeCents,
            feeCents,
          ]);
          expect(
            lines.reduce(
              (sum, l) => sum + readInteger(l.effective_amount_cents),
              0,
            ),
          ).toBe(designated);

          const received = await expectReaderParity(
            worker,
            "SELECT * FROM public.missionary_posted_effective_lines()",
          );

          expect(received).toHaveLength(2);
          expect(
            received.reduce(
              (sum, l) => sum + Number(l.effective_amount_cents),
              0,
            ),
          ).toBe(designated);
        }

        await check(10_000, 300);
        await entry(id, 1, -3000);
        await check(7000, 300);
        await entry(id, 3, -100);
        await check(7000, 200);
        await entry(id, 1, -3000);
        await entry(id, 2, -4000);
        await entry(id, 3, -200);
        await check(0, 0);
        await entry(id, 1, 6000);
        await entry(id, 2, 4000);
        await entry(id, 3, 300);
        await check(10_000, 300);
        await db.query(
          `INSERT INTO public.posted_gift_successors(tenant_id,posted_gift_id,revision,command_id,
        command_digest,action,reason,actor_user_id,actor_assignment_id)
      VALUES($1,$2,1,gen_random_uuid(),decode(repeat('01',32),'hex'),'imported_void','Void fixture',$3,$4)`,
          [A.tenant, id, finance.user, finance.assignment],
        );
        await check(0, 0);
        expect(
          (
            await db.query(
              "SELECT private.refund_fee_balance($1,$2) AS cents",
              [A.tenant, id],
            )
          ).rows,
        ).toEqual([{ cents: "300" }]);

        const zero = await gift(
          A,
          readText(giver.donor),
          readText(worker.worker),
          0,
          true,
        );

        await expect(
          expectReaderParity(
            giver,
            "SELECT * FROM public.donor_own_lifetime()",
          ),
        ).resolves.toEqual([{ given_cents: "10000", gift_count: "1" }]);
        await db.query(
          `INSERT INTO public.donations(tenant_id,donor_id,amount,refund_amount,currency,status,gift_date)
           VALUES ($1,$2,500,200,'usd','completed',current_date)`,
          [A.tenant, giver.donor],
        );
        await expect(
          expectReaderParity(
            giver,
            "SELECT * FROM public.donor_own_lifetime()",
          ),
        ).resolves.toEqual([{ given_cents: "10300", gift_count: "2" }]);

        const donation: unknown = expect.objectContaining({
          amount: 500,
          refund_amount: 200,
        });

        await expect(
          expectReaderParity(
            giver,
            "SELECT * FROM public.donor_own_gift_page('',100)",
          ),
        ).resolves.toContainEqual(
          expect.objectContaining({
            donation,
            posted_lines: [],
          }),
        );
        await expect(
          expectReaderParity(
            worker,
            "SELECT * FROM public.missionary_posted_effective_lines() WHERE posted_gift_id=$1",
            [zero],
          ),
        ).resolves.toEqual([
          expect.objectContaining({
            donor_id: null,
            fee_cover_amount_cents: "0",
          }),
          expect.objectContaining({
            donor_id: null,
            fee_cover_amount_cents: "0",
          }),
        ]);
      }));

    it("escapes LIKE metacharacters in SQL while preserving mixed-case matches, staff visibility, anonymous totals, link cardinality and tenant isolation (D-18: search_crm_donors now escapes \\, % and _ in SQL instead of treating them as LIKE wildcards)", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const development = await staff(db, A, "development");
        const giver = await member(A, "donor");
        const worker = await member(A, "missionary");
        await gift(
          A,
          readText(giver.donor),
          readText(worker.worker),
          300,
          true,
        );
        await existingDonor(db, B, { name: "Giver 100%_Test\\A" });
        const twin = await existingDonor(db, A, { name: "Giver 100%_Test\\A" });

        const unrelated = await existingDonor(db, A, {
          name: "Giver 100xxTestA",
          email: "MIXED@example.test",
        });

        await db.query(
          "UPDATE public.donors SET organization='West Campus',phone='5551024' WHERE id=$1",
          [unrelated],
        );
        const twins = [readText(giver.donor), twin].sort();

        for (const [term, expected] of [
          ["gIVer 100", [...twins, unrelated].sort()],
          ["100%", twins],
          ["_Test", twins],
          ["\\a", twins],
          ["100\\%", []],
          ["mixed@", [unrelated]],
          ["cAMPus", [unrelated]],
          ["5102", [unrelated]],
          ["missing", []],
          [null, []],
        ] as const) {
          const rows = await expectSearchParity(finance, A.tenant, term);

          expect(
            rows.map((r) => readText(r.id)).sort(compareText),
            term ?? "null",
          ).toEqual(expected);
        }

        const visible = await expectSearchParity(finance, A.tenant, "100%");

        expect(visible).toContainEqual(
          expect.objectContaining({ id: twin, profile_id: null }),
        );
        expect(visible).toContainEqual(
          expect.objectContaining({
            id: giver.donor,
            profile_id: giver.user,
            total_given: "10000",
          }),
        );
        await expect(
          expectSearchParity(development, A.tenant, "100%"),
        ).resolves.toContainEqual(
          expect.objectContaining({
            id: giver.donor,
            total_given: "0",
            last_gift_date: null,
          }),
        );
        await expect(
          expectSearchParity(giver, A.tenant, "giver"),
        ).resolves.toEqual([]);
        await expect(
          expectSearchParity(finance, B.tenant, "giver"),
        ).resolves.toEqual([]);
        await expect(
          expectSearchParity(finance, A.tenant, "%"),
        ).resolves.toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: twin, tenant_id: A.tenant }),
          ]),
        );
        const second = await person(db, A);
        await db.query(
          "INSERT INTO public.account_links(tenant_id,user_id,party_id,linked_via) VALUES($1,$2,$3,'account_claim')",
          [A.tenant, second.user, giver.party],
        );
        await expect(
          expectSearchParity(finance, A.tenant, "100%"),
        ).resolves.toContainEqual(
          expect.objectContaining({ id: giver.donor, profile_id: null }),
        );
      }));
  },
);
