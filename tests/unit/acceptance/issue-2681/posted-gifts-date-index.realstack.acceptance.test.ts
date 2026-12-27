import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { fixtureSessionId } from "../shared/provider-session";
import {
  ADMIN_URL,
  compareText,
  explainPlan,
  IN_MIGRATE_JOB,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest1-harness";
import type { Side } from "./wp8a-rest1-harness";
import { findLockHazards } from "../../../../scripts/lib/migration-locks.mjs";
import { readText } from "./postgres-result";

const FORWARD =
  "supabase/migrations/20270207010000_al2681_posted_gifts_date_index.sql";

const ROLLBACK =
  "supabase/migrations/rollback_20270207010000_al2681_posted_gifts_date_index.sql";

const INDEX = "posted_gifts_tenant_gift_date_idx";

const COVERING_INDEX = "posted_gifts_report_idx";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const statements = (sql: string) =>
  sql
    .split(/\r?\n/)
    .filter((line) => !/^\s*--/.test(line))
    .join("\n")
    .split(";")
    .map((statement) => statement.replaceAll(/\s+/g, " ").trim())
    .filter(Boolean);

type Plan = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Index Cond"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Rows Removed by Index Recheck"?: number;
  Plans?: Plan[];
};

const nodes = (plan: Plan): Plan[] => [
  plan,
  ...(plan.Plans ?? []).flatMap(nodes),
];

const bitmapChild = (scan: Plan) =>
  scan.Plans?.find((child) => child["Node Type"] === "Bitmap Index Scan");

const indexName = (scan: Plan) =>
  scan["Index Name"] ?? bitmapChild(scan)?.["Index Name"];

const indexCond = (scan: Plan) =>
  scan["Index Cond"] ?? bitmapChild(scan)?.["Index Cond"] ?? "";

const examined = (scan: Plan) =>
  (scan["Actual Rows"] +
    (scan["Rows Removed by Filter"] ?? 0) +
    (scan["Rows Removed by Index Recheck"] ?? 0)) *
  scan["Actual Loops"];

describe("AL-2681 posted gifts date index migration files", () => {
  it("builds the index alone with the drop that clears an interrupted build, and the rollback only drops it", () => {
    const forward = readFileSync(FORWARD, "utf-8");
    const rollback = readFileSync(ROLLBACK, "utf-8");

    expect(statements(forward)).toEqual([
      `DROP INDEX CONCURRENTLY IF EXISTS public.${INDEX}`,
      `CREATE INDEX CONCURRENTLY ${INDEX} ON public.posted_gifts (tenant_id, gift_date DESC, id DESC)`,
    ]);
    expect(statements(forward).join(";")).not.toMatch(
      /\b(BEGIN|COMMIT|SET|NOT EXISTS)\b/i,
    );
    expect(forward).toContain(
      "-- Down: rollback_20270207010000_al2681_posted_gifts_date_index.sql",
    );
    expect(statements(rollback)).toEqual([
      `DROP INDEX CONCURRENTLY IF EXISTS public.${INDEX}`,
    ]);
    expect(findLockHazards(forward)).toEqual([]);
  });
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 posted gifts index on organization and gift date",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("exists on public.posted_gifts as a valid, ready, plain btree on (tenant_id, gift_date DESC, id DESC)", () =>
      inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT i.indrelid::regclass::text AS table_name,
                  i.indisvalid, i.indisready, i.indisunique,
                  i.indpred IS NULL AS no_predicate,
                  i.indexprs IS NULL AS no_expressions,
                  i.indnatts, am.amname,
                  (SELECT array_agg(a.attname::text ORDER BY k.n)
                     FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, n)
                     JOIN pg_catalog.pg_attribute AS a
                       ON a.attrelid = i.indrelid AND a.attnum = k.attnum) AS columns,
                  (SELECT array_agg(o.opt & 1 ORDER BY o.n)
                     FROM unnest(i.indoption::int2[]) WITH ORDINALITY AS o(opt, n)) AS descending,
                  pg_catalog.pg_get_indexdef(i.indexrelid) AS definition
             FROM pg_catalog.pg_index AS i
             JOIN pg_catalog.pg_class AS c ON c.oid = i.indexrelid
             JOIN pg_catalog.pg_am AS am ON am.oid = c.relam
            WHERE i.indexrelid = pg_catalog.to_regclass($1)`,
          [`public.${INDEX}`],
        );

        expect(rows).toEqual([
          {
            table_name: "posted_gifts",
            indisvalid: true,
            indisready: true,
            indisunique: false,
            no_predicate: true,
            no_expressions: true,
            indnatts: 3,
            amname: "btree",
            columns: ["tenant_id", "gift_date", "id"],
            descending: [0, 1, 1],
            definition: `CREATE INDEX ${INDEX} ON public.posted_gifts USING btree (tenant_id, gift_date DESC, id DESC)`,
          },
        ]);
      }));

    it("serves an unscoped staff keyset page from the index by organization and date, and examines no more gift rows than the window holds as other organizations and gifts outside the window grow", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const donorA = readText((await person(db, A, { donor: true })).donor);
        const donorB = readText((await person(db, B, { donor: true })).donor);

        async function seedGifts(
          side: Side,
          donor: string,
          count: number,
          dateSql: string,
        ) {
          await role(db, null);

          const { rows } = await db.query<{ id: string; gift_date: string }>(
            `WITH gifts AS (
               INSERT INTO public.posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
                 amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
               SELECT $1,gen_random_uuid()::text,'manual',$2,$3,1050,'usd',${dateSql},
                 'issuer_tax_id_missing','issuer_tax_id_missing','human'
                 FROM generate_series(1,$5::int) AS n RETURNING id,gift_date
             ), lines AS (
               INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
               SELECT $1,id,$3,'usd',1,$4,1050 FROM gifts RETURNING posted_gift_id
             )
             SELECT g.id, g.gift_date::text AS gift_date FROM gifts AS g JOIN lines AS l ON l.posted_gift_id = g.id`,
            [side.tenant, donor, side.entity, side.fund, count],
          );

          await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
          await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

          return rows;
        }

        const outsideWindow =
          "CASE WHEN n % 2 = 0 THEN DATE '2025-01-01' + (n % 300) ELSE DATE '2026-07-01' + (n % 150) END";

        const acrossWindow = "DATE '2025-12-01' + (n % 300)";

        async function seedDecoys(count: number) {
          await seedGifts(A, donorA, count, outsideWindow);
          await seedGifts(B, donorB, count, acrossWindow);
          await db.query(
            "ANALYZE public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries",
          );
        }

        const descending = (a: string, b: string) => compareText(b, a);

        const inWindow = (
          await seedGifts(A, donorA, 24, "DATE '2026-05-01' + (n % 12)")
        ).sort(
          (a, b) =>
            descending(a.gift_date, b.gift_date) || descending(a.id, b.id),
        );

        await seedDecoys(1024);

        const cursor = inWindow[7];

        if (!cursor) {
          throw new TypeError("Expected an in-window gift");
        }

        const argSets = [
          ["2026-05-01", "2026-05-31", null, null, null],
          ["2026-05-01", "2026-05-31", cursor.gift_date, cursor.id, 1],
        ] as const;

        const expected = [
          inWindow.slice(0, 10).map((g) => g.id),
          inWindow.slice(8, 18).map((g) => g.id),
        ];

        async function preparedCalls(name: string) {
          const calls: { ids: string[]; tenants: string[]; plans: Plan[] }[] =
            [];

          let current: Plan[] = [];

          const collect = ({ message }: { message?: string }) => {
            if (message?.includes('"Query Text"')) {
              current.push(...nodes(explainPlan(message)));
            }
          };

          await role(db, null);
          await db.query(`LOAD 'auto_explain';
            SET LOCAL auto_explain.log_analyze=on; SET LOCAL auto_explain.log_timing=off;
            SET LOCAL auto_explain.log_buffers=on; SET LOCAL auto_explain.log_verbose=on;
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
              await role(db, "authenticated");

              const { rows } = await db.query<{
                posted_gift_id: string;
                tenant_id: string;
              }>({
                name,
                text: "SELECT tenant_id, posted_gift_id FROM public.staff_posted_lines_page(NULL, NULL, NULL, $1::date, $2::date, $3::date, $4::uuid, $5::int, 10)",
                values: [...argSets[n % 2 === 0 ? 0 : 1]],
              });

              calls.push({
                ids: rows.map((row) => row.posted_gift_id),
                tenants: rows.map((row) => row.tenant_id),
                plans: current,
              });
            }
          } finally {
            db.off("notice", collect);
            await role(db, null);
            await db.query("DEALLOCATE ALL");
            await db.query(
              "SET LOCAL auto_explain.log_min_duration=-1; SET LOCAL client_min_messages='notice'",
            );
            await db.query(
              "SELECT set_config('request.jwt.claims', '', true), set_config('request.headers', '', true)",
            );
          }

          return calls;
        }

        const inWindowAtOrBelow = [
          inWindow.length,
          inWindow.length - 7,
        ] as const;

        function expectKeyedCalls(
          calls: Awaited<ReturnType<typeof preparedCalls>>,
          size: string,
        ) {
          for (const [index, call] of calls.entries()) {
            const label = `${size} call ${index + 1}`;

            const giftScans = call.plans.filter(
              (scan) => scan["Relation Name"] === "posted_gifts",
            );

            const dated = giftScans.filter((scan) =>
              [INDEX, COVERING_INDEX].includes(indexName(scan) ?? ""),
            );

            const described = giftScans
              .map(
                (scan) =>
                  `${scan["Node Type"]} ${indexName(scan) ?? ""} examined ${examined(scan)}`,
              )
              .join("; ");

            expect(
              dated.length,
              `${label} reads posted_gifts by organization and gift date: ${described}`,
            ).toBeGreaterThan(0);
            expect(
              giftScans.every((scan) => indexName(scan) !== undefined),
              `${label} reads posted_gifts only through an index, so other organizations' gifts are never read: ${described}`,
            ).toBe(true);

            for (const scan of dated) {
              expect(indexCond(scan), `${label} index condition`).toMatch(
                /\btenant_id\b[\s\S]*\bgift_date\b/,
              );
            }

            expect(
              dated.reduce((sum, scan) => sum + examined(scan), 0),
              `${label} examines at most the organization's gifts inside the window at or below the cursor, however many gifts lie elsewhere: ${described}`,
            ).toBeLessThanOrEqual(inWindowAtOrBelow[index % 2 === 0 ? 0 : 1]);
            expect(call.ids, `${label} rows`).toEqual(expected[index % 2]);
            expect(new Set(call.tenants), `${label} organization`).toEqual(
              new Set([A.tenant]),
            );
          }
        }

        expectKeyedCalls(await preparedCalls("date_index_page_small"), "small");
        await seedDecoys(4096);
        expectKeyedCalls(await preparedCalls("date_index_page_large"), "large");
      }));
  },
);
