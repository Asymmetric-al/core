import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { postingKit } from "./donor-giving-posting-harness";
import { readQueryRows, readRow, readText } from "./postgres-result";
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
  worker,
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

const READERS = [
  "public.line_based_gift_lines(uuid,uuid[])",
  "public.staff_posted_contribution_rows(uuid,uuid[])",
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

const rollbackBody = () => {
  const file = readdirSync("supabase/migrations").find((name) =>
    /^rollback_\d+_al3450_gift_lines_by_key\.sql$/.test(name),
  );

  const sql = readFileSync(
    `supabase/migrations/${requiredFixture(file)}`,
    "utf-8",
  );

  return requiredFixture(/\nBEGIN;\n([\s\S]+)\nCOMMIT;/.exec(sql)?.[1]);
};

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
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const posting = postingKit(db);
    const kit = givingKit(db);

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function plansOf(read: () => Promise<void>) {
      const roots: ReturnType<typeof readRow>[] = [];
      const plans: Plan[] = [];

      const collect = ({ message }: { message?: string }) => {
        if (message?.includes('"Query Text"')) {
          roots.push(readRow(JSON.parse(message.slice(message.indexOf("{")))));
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

      for (const root of roots) {
        expect(root.JIT, String(root["Query Text"])).toBeUndefined();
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

    async function bodiesOf() {
      await role(db, null);

      return readQueryRows(
        await db.query(
          `SELECT p.oid::regprocedure::text AS reader, pg_catalog.md5(p.prosrc) AS body, p.proconfig AS settings
             FROM pg_catalog.pg_proc AS p
            WHERE p.oid = ANY($1::regprocedure[])
            ORDER BY 1`,
          [READERS],
        ),
      );
    }

    it("runs both readers without JIT compilation (AL-3450)", async () => {
      const readers = await bodiesOf();

      expect(readers).toHaveLength(READERS.length);

      for (const { reader, settings } of readers) {
        expect(settings, String(reader)).toContain("jit=off");
      }
    });

    it("answers the same full rows as the bodies before it for posted, corrected, voided, refunded, imported, waiting and unpaid gifts, other organizations and odd lists of IDs (AL-3450)", () =>
      inTx(db, async () => {
        const { A, B, admin, adminB } = await posting.world();
        const finance = await staff(db, A, "finance");
        const giver = await posting.giver(A);
        const roof = await kit.fund(A, "Roof");
        const partner = await worker(db, A, "standard", "Ada Field");

        const split = [
          ...(await posting.split(A)),
          { amount: 2000, missionary: partner },
        ];

        const post = async () => {
          const stage = await posting.stage(A, admin, { giver, lines: split });
          const posted = await posting.approve(stage);

          return { stage, asked: stage.donation, gift: posted.posted_gift_id };
        };

        const bring = async () => {
          const gift = await kit.gift(
            A,
            giver.id,
            "2026-02-15",
            [
              { cents: 6000 },
              { cents: 3900, missionary: partner },
              { cents: 100, fee: true },
            ],
            { imported: true },
          );

          return { asked: gift, gift };
        };

        const posted = {
          plain: await post(),
          amount: await post(),
          fund: await post(),
          partlyRefunded: await post(),
          refunded: await post(),
          pending: await post(),
        };

        const imported = {
          plain: await bring(),
          amount: await bring(),
          fund: await bring(),
          refunded: await bring(),
          voided: await bring(),
          pending: await bring(),
        };

        const gifts = [...Object.values(posted), ...Object.values(imported)];

        await posting.event(
          posted.partlyRefunded.stage,
          "refund",
          "succeeded",
          1234,
        );
        await posting.event(
          posted.refunded.stage,
          "refund",
          "succeeded",
          12_000,
        );
        await kit.refund(imported.refunded.gift, 700);
        await posting.directCorrections(admin);

        for (const { gift } of [posted.amount, imported.amount]) {
          await posting.correct(admin, gift, "amount_correction", {
            amountCents: 8000,
          });
        }

        for (const { gift } of [posted.fund, imported.fund]) {
          await role(db, null);

          const line = await db.query(
            "SELECT id::text AS id FROM public.posted_gift_lines WHERE posted_gift_id = $1 AND line_number = 1",
            [gift],
          );

          await posting.correct(admin, gift, "fund_correction", {
            fundId: roof,
            lineId: readText(readRow(line.rows[0]).id),
          });
        }

        await posting.correct(admin, imported.voided.gift, "imported_void", {});

        for (const { gift } of [posted.pending, imported.pending]) {
          await replica(
            db,
            `INSERT INTO public.contribution_correction_requests(tenant_id, posted_gift_id, action_type, payload,
               reason, source_surface, status, requested_by_profile_id, requester_assignment_id, request_command_id)
             VALUES ($1, $2, 'amount_correction', '{}', 'Waits for a decision', 'contribution_hub',
               'decision_pending', $3, $4, gen_random_uuid())`,
            [A.tenant, gift, finance.user, finance.assignment],
          );
        }

        const waiting = await posting.stage(A, admin, { giver, lines: split });
        const unpaid = await giftIntake(db, A, { lines: split });
        const foreignStage = await posting.stage(B, adminB);
        await posting.approve(foreignStage);
        const foreignGiver = await posting.giver(B);

        const foreignImport = await kit.gift(
          B,
          foreignGiver.id,
          "2026-02-15",
          [{ cents: 900 }],
          { imported: true },
        );

        const foreign = [foreignStage.donation, foreignImport];

        const all = [
          ...gifts.map(({ asked }) => asked),
          waiting.donation,
          unpaid.donationId,
          ...foreign,
          randomUUID(),
        ];

        const asked = {
          all,
          "another organization's": foreign,
          duplicates: [...all, ...all],
          "NULL elements": [
            null,
            posted.plain.asked,
            null,
            imported.plain.asked,
          ],
          "no ID": [],
          "101 IDs": Array.from(
            { length: 101 },
            (_, n) => all[n] ?? randomUUID(),
          ),
        };

        const answers = async () => {
          const found: Record<string, unknown[]> = {};

          for (const [list, ids] of Object.entries(asked)) {
            for (const [side, tenant] of [
              ["own", A.tenant],
              ["other", B.tenant],
            ] as const) {
              await role(db, "service_role");

              const lines = await db.query(
                "SELECT * FROM public.line_based_gift_lines($1, $2)",
                [tenant, ids],
              );

              found[`lines, ${side}, ${list}`] = readQueryRows(lines);

              const rows = await asCaller(
                db,
                finance,
                "SELECT * FROM public.staff_posted_contribution_rows($1, $2)",
                [tenant, ids],
              );

              expect(rows.ok, rows.message).toBe(true);
              found[`staff, ${side}, ${list}`] = rows.rows;
            }
          }

          return found;
        };

        const bodies = await bodiesOf();
        const live = await answers();
        await role(db, null);
        await db.query(rollbackBody());
        const earlier = await bodiesOf();

        for (const [n, { body }] of bodies.entries()) {
          expect(earlier[n]?.body).not.toBe(body);
        }

        expect(live).toEqual(await answers());

        const states = Object.fromEntries(
          (live["staff, own, all"] ?? []).map((answer) => {
            const row = readRow(answer);

            return [readText(row.donation_id), row.correction_state];
          }),
        );

        const applied = new Set(
          [
            posted.amount,
            posted.fund,
            imported.amount,
            imported.fund,
            imported.voided,
          ].map((gift) => gift.asked),
        );

        const pending = new Set([posted.pending.asked, imported.pending.asked]);

        const stateOf = (id: string) => {
          if (pending.has(id)) {
            return "pending";
          }

          return applied.has(id) ? "applied" : "none";
        };

        expect(states).toEqual(
          Object.fromEntries(
            gifts.map((gift) => [gift.asked, stateOf(gift.asked)]),
          ),
        );

        const lines = (live["lines, own, all"] ?? []).map((line) =>
          readRow(line),
        );

        const amountsOf = (id: string) =>
          lines
            .filter((line) => line.donation_id === id)
            .map((line) => Number(line.amount));

        expect(new Set(lines.map((line) => line.donation_id))).toEqual(
          new Set([
            ...gifts.map((gift) => gift.asked),
            waiting.donation,
            unpaid.donationId,
          ]),
        );
        expect(amountsOf(posted.plain.asked)).toEqual([6000, 3900, 100, 2000]);
        expect(amountsOf(posted.refunded.asked)).toEqual([0, 0, 0, 0]);
        expect(amountsOf(imported.voided.asked)).toEqual([0, 0, 0]);
        expect(lines.map((line) => line.fund_name)).toContain("Roof");
        expect(lines.map((line) => line.worker_public_name)).toContain(
          "Ada Field",
        );
        expect(live["lines, other, all"]).toHaveLength(4);
        expect(live["staff, other, all"]).toEqual([]);
        expect(live["staff, own, another organization's"]).toEqual([]);
        expect(live["staff, own, 101 IDs"]).toEqual([]);
        expect(live["staff, own, duplicates"]).toEqual(live["staff, own, all"]);
        expect(live["staff, own, NULL elements"]).toHaveLength(2);
        expect(live["lines, own, no ID"]).toEqual([]);
      }));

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
