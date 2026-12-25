import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { postingKit } from "./donor-giving-posting-harness";
import { readQueryRows, readText } from "./postgres-result";
import { givingKit } from "./staff-report-kit";
import { replica } from "./wp8a-p2r1a-harness";
import {
  ADMIN_URL,
  asCaller,
  explainPlan,
  giftIntake,
  IN_MIGRATE_JOB,
  inTx,
  requiredFixture,
  role,
  staff,
} from "./wp8a-rest2a-harness";

type Plan = ReturnType<typeof explainPlan>;

const KEYS = {
  donations: ["id", "stripe_payment_intent_id"],
  donation_intake_lines: ["id", "donation_id"],
  staged_gifts: ["id", "donation_id"],
  staged_gift_allocations: ["id", "staged_gift_id"],
  posted_gifts: [
    "id",
    "donation_id",
    "staged_gift_id",
    "source_occurrence_key",
  ],
  posted_gift_lines: ["id", "posted_gift_id"],
  posted_gift_entries: ["id", "posted_gift_id", "posted_gift_line_id"],
};

const LEDGER = Object.keys(KEYS);

const STATISTICS = [
  {
    ledger: "gifts per organization as counted",
    distinct: "RESET (n_distinct)",
    listed: true,
  },
  {
    ledger: "a large organization among a thousand small ones",
    distinct: "SET (n_distinct = 1000)",
    listed: true,
  },
  {
    ledger:
      "a large organization outside the most common values, among a thousand small ones",
    distinct: "SET (n_distinct = 1000)",
    listed: false,
  },
];

const PAGES = [3, 50, 100];

const COPIES = 1000;

const ROWS_PER_GIFT = 10;

const BLOCKS_PER_GIFT = 16;

const nodes = (plan: Plan): Plan[] => [
  plan,
  ...(plan.Plans ?? []).flatMap(nodes),
];

const rowsRead = (plan: Plan) =>
  (plan["Actual Rows"] +
    (plan["Rows Removed by Filter"] ?? 0) +
    (plan["Rows Removed by Index Recheck"] ?? 0)) *
  plan["Actual Loops"];

const blocksRead = (plan: Plan) =>
  (plan["Shared Hit Blocks"] ?? 0) + (plan["Shared Read Blocks"] ?? 0);

const described = (plan: Plan) =>
  [
    `${plan["Node Type"]} on ${plan["Relation Name"]}`,
    `index ${plan["Index Name"] ?? "none"}`,
    `index cond ${plan["Index Cond"] ?? "none"}`,
    `recheck cond ${plan["Recheck Cond"] ?? "none"}`,
    `filter ${plan.Filter ?? "none"}`,
    `${plan["Actual Rows"]} rows in each of ${plan["Actual Loops"]} loops`,
    `${rowsRead(plan)} rows read`,
    `${blocksRead(plan)} shared blocks`,
  ].join(", ");

const widest = (plans: Plan[], cost: (plan: Plan) => number) =>
  requiredFixture(
    plans.toSorted((one, other) => cost(other) - cost(one)).at(0),
  );

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: the gift lines of one page cost that page, not the organization's whole ledger (real stack)",
  { timeout: 60_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const posting = postingKit(db);
    const kit = givingKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function plansOf(read: () => Promise<void>) {
      const plans: Plan[] = [];

      const collect = ({ message }: { message?: string }) => {
        if (message?.includes('"Query Text"')) {
          plans.push(...nodes(explainPlan(message)));
        }
      };

      await db.query(`LOAD 'auto_explain';
        SET LOCAL auto_explain.log_analyze = on; SET LOCAL auto_explain.log_timing = off;
        SET LOCAL auto_explain.log_buffers = on;
        SET LOCAL auto_explain.log_nested_statements = on; SET LOCAL auto_explain.log_format = 'json';
        SET LOCAL client_min_messages = 'log'; SET LOCAL auto_explain.log_min_duration = 0`);
      db.on("notice", collect);

      try {
        await read();
      } finally {
        db.off("notice", collect);
        await role(db, null);
        await db.query(
          "SET LOCAL auto_explain.log_min_duration = -1; SET LOCAL client_min_messages = 'notice'",
        );
      }

      return plans.filter((plan) =>
        LEDGER.includes(plan["Relation Name"] ?? ""),
      );
    }

    async function repeatLedger(tenant: string, times: number) {
      for (const [table, keys] of Object.entries(KEYS)) {
        await replica(
          db,
          `INSERT INTO public.${table}
           SELECT copy.*
             FROM public.${table} AS r
            CROSS JOIN generate_series(1, $2::integer) AS n
            CROSS JOIN LATERAL jsonb_populate_record(r, (
                   SELECT jsonb_object_agg(f.key, CASE f.key WHEN 'stripe_payment_intent_id' THEN 'pi_' ELSE '' END
                                                    || md5(f.value || ':' || n))
                     FROM jsonb_each_text(to_jsonb(r)) AS f
                    WHERE f.key = ANY($3::text[]) AND f.value IS NOT NULL)) AS copy
            WHERE r.tenant_id = $1`,
          [tenant, times, keys],
        );
      }
    }

    async function planWith({ distinct, listed }: (typeof STATISTICS)[number]) {
      await role(db, null);

      for (const table of LEDGER) {
        await db.query(
          `ALTER TABLE public.${table} ALTER COLUMN tenant_id ${distinct}`,
        );
        await db.query(`ANALYZE public.${table}`);
        await db.query(
          "UPDATE pg_catalog.pg_class SET relallvisible = relpages WHERE oid = $1::regclass",
          [`public.${table}`],
        );
      }

      const tables = LEDGER.map((table) => `public.${table}`);

      if (!listed) {
        await db.query(
          `UPDATE pg_catalog.pg_statistic AS s
              SET stakind1 = 0, stanumbers1 = NULL, stavalues1 = NULL
             FROM pg_catalog.pg_attribute AS a
            WHERE a.attrelid = ANY($1::regclass[]) AND a.attname = 'tenant_id'
              AND s.starelid = a.attrelid AND s.staattnum = a.attnum AND s.stakind1 = 1`,
          [tables],
        );
      }

      const common = await db.query(
        `SELECT 1 FROM pg_catalog.pg_stats
          WHERE format('%I.%I', schemaname, tablename)::regclass = ANY($1::regclass[])
            AND attname = 'tenant_id' AND most_common_vals IS NOT NULL`,
        [tables],
      );

      expect(common.rows).toHaveLength(listed ? LEDGER.length : 0);
    }

    async function giftsOf(tenant: string, source: string) {
      const found = readQueryRows(
        await db.query(
          `SELECT gift.id::text AS id FROM (${source}) AS gift(id) ORDER BY gift.id LIMIT $2`,
          [tenant, Math.max(...PAGES)],
        ),
      );

      expect(found).toHaveLength(Math.max(...PAGES));

      return found.map((row) => readText(row.id));
    }

    it("reads the asked gifts by key for a page of 3, 50 or 100 posted, imported, waiting or unpaid gifts, also when a vacuumed ledger and a low average of gifts per organization make reading the whole organization look cheap (AL-3450)", () =>
      inTx(db, async () => {
        const { A, admin } = await posting.world();
        const finance = await staff(db, A, "finance");
        const giver = await posting.giver(A);

        for (let n = 0; n < 3; n += 1) {
          const stage = await posting.stage(A, admin, { giver });
          const posted = await posting.approve(stage);
          await kit.refund(posted.posted_gift_id, 1);
        }

        for (let n = 0; n < 2; n += 1) {
          const imported = await kit.gift(
            A,
            giver.id,
            "2026-02-15",
            [{ cents: 6000 }, { cents: 3900 }],
            { imported: true },
          );

          await kit.refund(imported, 1);
        }

        await posting.stage(A, admin, { giver });
        await giftIntake(db, A);
        await repeatLedger(A.tenant, COPIES);
        await role(db, null);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");

        const gifts = {
          posted: await giftsOf(
            A.tenant,
            "SELECT donation_id FROM public.posted_gifts WHERE tenant_id = $1 AND donation_id IS NOT NULL",
          ),
          imported: await giftsOf(
            A.tenant,
            "SELECT id FROM public.posted_gifts WHERE tenant_id = $1 AND donation_id IS NULL",
          ),
          waiting: await giftsOf(
            A.tenant,
            `SELECT donation_id FROM public.staged_gifts WHERE tenant_id = $1
             EXCEPT SELECT donation_id FROM public.posted_gifts WHERE tenant_id = $1`,
          ),
          unpaid: await giftsOf(
            A.tenant,
            `SELECT donation_id FROM public.donation_intake_lines WHERE tenant_id = $1
             EXCEPT SELECT donation_id FROM public.staged_gifts WHERE tenant_id = $1`,
          ),
        };

        const staffRows = async (page: string[], lines: number) => {
          const list = await asCaller(
            db,
            finance,
            "SELECT donation_id, line_count, jsonb_array_length(lines) AS named FROM public.staff_posted_contribution_rows($1, $2)",
            [A.tenant, page],
          );

          expect(list.ok, list.message).toBe(true);
          expect(list.rows).toEqual(
            page.map((id) => ({
              donation_id: id,
              line_count: lines,
              named: lines,
            })),
          );
        };

        const giftLines = async (page: string[], lines: number) => {
          await role(db, "service_role");

          const { rows } = await db.query(
            "SELECT donation_id, count(*)::integer AS lines FROM public.line_based_gift_lines($1, $2) GROUP BY donation_id ORDER BY donation_id",
            [A.tenant, page],
          );

          expect(rows).toEqual(page.map((id) => ({ donation_id: id, lines })));
        };

        const reads = [
          {
            name: "staff rows of posted gifts",
            read: staffRows,
            ids: gifts.posted,
            lines: 3,
          },
          {
            name: "staff rows of imported gifts",
            read: staffRows,
            ids: gifts.imported,
            lines: 2,
          },
          {
            name: "lines of posted gifts",
            read: giftLines,
            ids: gifts.posted,
            lines: 3,
          },
          {
            name: "lines of imported gifts",
            read: giftLines,
            ids: gifts.imported,
            lines: 2,
          },
          {
            name: "lines of gifts waiting for review",
            read: giftLines,
            ids: gifts.waiting,
            lines: 3,
          },
          {
            name: "lines of unpaid gifts",
            read: giftLines,
            ids: gifts.unpaid,
            lines: 1,
          },
        ];

        for (const statistics of STATISTICS) {
          await planWith(statistics);

          for (const { name, read, ids, lines } of reads) {
            for (const size of PAGES) {
              const plans = await plansOf(() =>
                read(ids.slice(0, size), lines),
              );

              const what = `${name}, page of ${size}, ${statistics.ledger}`;
              expect(plans.length, what).toBeGreaterThan(3);

              for (const [cost, limit] of [
                [rowsRead, ROWS_PER_GIFT],
                [blocksRead, BLOCKS_PER_GIFT],
              ] as const) {
                const most = widest(plans, cost);
                const node = `${what}: ${described(most)}`;
                expect(cost(most), node).toBeGreaterThan(0);
                expect(cost(most), node).toBeLessThanOrEqual(limit * size);
              }
            }
          }
        }
      }));
  },
);
