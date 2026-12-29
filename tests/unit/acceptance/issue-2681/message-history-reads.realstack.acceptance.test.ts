import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { findLockHazards } from "../../../../scripts/lib/migration-locks.mjs";
import {
  answerOf,
  reference,
  settleKit,
} from "../issue-3702/settle-message-harness";
import { statements } from "../shared/migration-sql";
import { readInteger, readRow, readRowId, readRows } from "./postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  apply,
  asCaller,
  attempt,
  claim,
  claimEvent,
  enqueue,
  enterAs,
  explainPlan,
  giftIntake,
  paymentIntent,
  recordReference,
  replica,
  report,
  requiredFixture,
  role,
  storeEvent,
  work,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";

type Plan = ReturnType<typeof explainPlan>;

const FINISHED_MESSAGES = 28_000;
const OTHER_GIFTS = 3000;
const OTHER_OPEN_TASKS = 200;
const MOST_ROWS = OTHER_GIFTS / 2;
const MOST_INDEX_PAGES = 150;

const TABLES = [
  "stripe_connect_events",
  "donations",
  "staged_gifts",
  "recurring_cohorts",
  "mission_control_tasks",
  "mission_control_task_links",
];

const INDEXES = [
  {
    file: "20270357366587_al2671_unfinished_messages_index",
    name: "stripe_connect_events_unfinished_idx",
    on: "public.stripe_connect_events (tenant_id, provider_account_id, livemode, processing_status) WHERE processing_status NOT IN ('processed', 'ignored')",
  },
  {
    file: "20270357366588_al2671_not_recurring_invoice_index",
    name: "stripe_connect_events_not_recurring_invoice_idx",
    on: "public.stripe_connect_events USING hash ((processing_outcome ->> 'invoice_id')) WHERE event_type = 'invoice.paid' AND processing_status = 'processed' AND processing_outcome ->> 'outcome' = 'not_recurring'",
  },
  {
    file: "20270357366589_al2671_open_staged_gifts_index",
    name: "staged_gifts_open_idx",
    on: "public.staged_gifts (tenant_id, created_at, id) WHERE intake_format = 'line_based' AND status NOT IN ('posted', 'refunded', 'voided', 'failed')",
  },
  {
    file: "20270357366590_al2671_unpaid_intakes_index",
    name: "donations_unpaid_intake_idx",
    on: "public.donations (created_at, id) WHERE intake_format = 'line_based' AND status IN ('pending', 'failed')",
  },
];

const INDEXES_BY_CONTENT = [
  "parked_work_signed_object",
  "parked_work_signed_operation",
  "stripe_connect_events_reversal_messages_idx",
];

const LOOKUPS = [
  "private.invoice_was_not_recurring(uuid,text,boolean,text)",
  "private.payment_messages(uuid,text,boolean,text,uuid)",
  "private.task_messages(uuid,uuid)",
];

const migration = (file: string) =>
  readFileSync(`supabase/migrations/${file}.sql`, "utf-8");

describe("FR-222 index migration files", () => {
  it.each(INDEXES)(
    "$file builds its index concurrently, alone; its rollback only drops it",
    ({ file, name, on }) => {
      const drop = `DROP INDEX CONCURRENTLY IF EXISTS public.${name}`;
      const forward = migration(file);

      expect(statements(forward)).toEqual([
        drop,
        `CREATE INDEX CONCURRENTLY ${name} ON ${on}`,
      ]);
      expect(statements(migration(`rollback_${file}`))).toEqual([drop]);
      expect(forward).toContain(`-- Down: rollback_${file}.sql`);
      expect(findLockHazards(forward)).toEqual([]);
    },
  );
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const bitmapsOf = ({ "Node Type": type, Plans = [] }: Plan) =>
  type === "Bitmap Heap Scan"
    ? Plans.filter((child) => child["Node Type"] === "Bitmap Index Scan")
    : [];

const nodes = (plan: Plan): Plan[] => {
  const bitmaps = bitmapsOf(plan);

  return [
    plan,
    ...(plan.Plans ?? [])
      .filter((child) => !bitmaps.includes(child))
      .flatMap(nodes),
  ];
};

const rowsExamined = (scan: Plan): number =>
  Math.max(
    (scan["Actual Rows"] +
      (scan["Rows Removed by Filter"] ?? 0) +
      (scan["Rows Removed by Index Recheck"] ?? 0)) *
      scan["Actual Loops"],
    ...bitmapsOf(scan).map(rowsExamined),
  );

describe.skipIf(!ADMIN_URL)(
  "FR-222 (AL-2671, plan 9.2): payments, refunds, disputes and the staff page do not read the organization's finished messages",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = settleKit(db);
    const tableOfIndex = new Map<string, string>();
    let notices: string[] = [];
    let f: Awaited<ReturnType<typeof kit.gift>>;

    const collect = ({ message }: { message?: string }) => {
      if (message?.includes('"Query Text"')) {
        notices.push(message);
      }
    };

    async function copies(
      table: "donations" | "staged_gifts",
      column: "id" | "donation_id",
      changes: string,
    ) {
      await replica(
        db,
        `INSERT INTO public.${table}
         SELECT (jsonb_populate_record(NULL::public.${table}, to_jsonb(original) || ${changes})).*
           FROM public.${table} AS original
          CROSS JOIN generate_series(1, $2::int) AS n
          WHERE original.${column} = $1`,
        [f.id, OTHER_GIFTS],
      );
    }

    async function finishedMessages(side: Side) {
      await replica(
        db,
        `INSERT INTO public.stripe_connect_events
           (id, tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at,
            payload_sha256, raw_payload, processing_status, processed_at, processing_outcome)
         SELECT md5($1::text || n)::uuid, $1::uuid, 'evt_' || md5($1::text || n), of.type, false, $2::text,
                now() - make_interval(mins => n), repeat('a', 64),
                jsonb_build_object('data', jsonb_build_object('object', jsonb_build_object(
                  'id', 'pi_' || md5($1::text || n), 'payment_intent', 'pi_' || md5($1::text || n),
                  'metadata', jsonb_build_object('asym_operation', md5($1::text || 'operation' || n)::uuid)))),
                'processed', now(),
                CASE of.type WHEN 'invoice.paid'
                  THEN jsonb_build_object('outcome', 'not_recurring', 'invoice_id', 'in_' || md5($1::text || n))
                  ELSE jsonb_build_object('outcome', 'applied') END
           FROM generate_series(1, $3::int) AS n
          CROSS JOIN LATERAL (SELECT (ARRAY['payment_intent.succeeded', 'refund.updated',
            'charge.dispute.closed', 'invoice.paid', 'payment_intent.canceled'])[1 + n % 5] AS type) AS of`,
        [side.tenant, side.account, FINISHED_MESSAGES],
      );
    }

    async function otherGifts(side: Side) {
      await replica(
        db,
        `WITH task AS (
           INSERT INTO public.mission_control_tasks
             (tenant_id, title, source_module, issue_type, status, completed_at)
           SELECT $1::uuid, 'Gift ' || n, 'payments', 'payment_dispute',
                  CASE WHEN n > $3::int THEN 'completed' ELSE 'open' END, CASE WHEN n > $3::int THEN now() END
             FROM generate_series(1, $2::int) AS n
           RETURNING id, tenant_id, substr(title, 6) AS n)
         INSERT INTO public.mission_control_task_links (tenant_id, task_id, record_type, record_id)
         SELECT task.tenant_id, task.id, about.type, md5($1::text || about.prefix || task.n)::uuid::text
           FROM task CROSS JOIN (VALUES ('stripe_connect_event', ''), ('donation', 'gift')) AS about(type, prefix)`,
        [side.tenant, OTHER_GIFTS, OTHER_OPEN_TASKS],
      );
      await replica(
        db,
        `INSERT INTO public.recurring_cohorts
           (tenant_id, group_id, binding_id, provider_account_id, livemode, ctrl_state, cohort_rev, customer_id)
         SELECT $1::uuid, gen_random_uuid(), $2::uuid, $3::text, false, 'managed', 1, 'cus_' || md5($1::text || n)
           FROM generate_series(1, $4::int) AS n`,
        [side.tenant, side.binding, side.account, OTHER_GIFTS],
      );
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");
      f = await kit.gift({ post: true });
      await copies(
        "donations",
        "id",
        `jsonb_build_object('id', md5(original.id::text || n)::uuid,
           'stripe_payment_intent_id', 'pi_' || md5(original.id::text || n),
           'created_at', now() - make_interval(hours => n + 48))`,
      );
      await copies(
        "staged_gifts",
        "donation_id",
        `jsonb_build_object('id', md5(original.id::text || n)::uuid,
           'donation_id', md5(original.donation_id::text || n)::uuid,
           'stripe_payment_intent_id', 'pi_' || md5(original.donation_id::text || n),
           'created_at', now() - make_interval(hours => n + 48))`,
      );

      for (const side of [f.A, f.B]) {
        await finishedMessages(side);
        await otherGifts(side);
      }

      await db.query(
        `ANALYZE public.stripe_connect_events, public.donations, public.staged_gifts, public.mission_control_tasks,
           public.mission_control_task_links, public.recurring_cohorts`,
      );

      const { rows } = await db.query<{ index: string; table: string }>(
        `SELECT x.relname AS index, t.relname AS table
           FROM pg_catalog.pg_index i
           JOIN pg_catalog.pg_class x ON x.oid = i.indexrelid
           JOIN pg_catalog.pg_class t ON t.oid = i.indrelid`,
      );

      rows.forEach((row) => {
        tableOfIndex.set(row.index, row.table);
      });
      await db.query(`SET LOCAL random_page_cost = 1.1;
        SET LOCAL jit = off;
        SET LOCAL work_mem = '2184kB';
        SET LOCAL effective_cache_size = '384MB'`);
      await db.query("LOAD 'auto_explain'");
      db.on("notice", collect);
    }, 240_000);

    afterAll(async () => {
      db.off("notice", collect);
      await db.query("ROLLBACK");
      await db.end();
    });

    async function undone<T>(fn: () => Promise<T>) {
      await db.query("SAVEPOINT fr222");

      try {
        return await fn();
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT fr222");
      }
    }

    async function largeIndexes() {
      const { rows } = await db.query<{
        index: string;
        table: string;
        pages: number;
      }>(
        `SELECT x.relname AS index, t.relname AS table,
                pg_catalog.pg_stat_get_xact_blocks_fetched(x.oid)::int AS pages
           FROM pg_catalog.pg_index i
           JOIN pg_catalog.pg_class x ON x.oid = i.indexrelid
           JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
          WHERE t.oid = ANY ($1::regclass[])
            AND pg_catalog.pg_relation_size(x.oid) > $2::int * 8192`,
        [TABLES.map((table) => `public.${table}`), MOST_INDEX_PAGES],
      );

      return rows;
    }

    async function watched<T>(fn: () => Promise<T>, planCache = "auto") {
      const before = await largeIndexes();
      notices = [];
      await db.query(`SET LOCAL plan_cache_mode = ${planCache};
        SET LOCAL auto_explain.log_analyze = on;
        SET LOCAL auto_explain.log_timing = off;
        SET LOCAL auto_explain.log_nested_statements = on;
        SET LOCAL auto_explain.log_format = 'json';
        SET LOCAL client_min_messages = 'log';
        SET LOCAL auto_explain.log_min_duration = 0`);
      const answer = await fn();
      await db.query("SET LOCAL auto_explain.log_min_duration = -1");

      const after = new Map(
        (await largeIndexes()).map(({ index, pages }) => [index, pages]),
      );

      const indexes = before.map(({ index, table, pages }) => ({
        index,
        table,
        pages: requiredFixture(after.get(index)) - pages,
      }));

      const scans = notices
        .flatMap((notice) => nodes(explainPlan(notice)))
        .filter((node) => node["Actual Loops"] > 0)
        .flatMap((node) => {
          const table =
            node["Relation Name"] ?? tableOfIndex.get(node["Index Name"] ?? "");

          return table ? [{ table, node }] : [];
        });

      return { answer, scans, indexes };
    }

    const tooMuch = (
      {
        scans,
        indexes,
      }: Pick<Awaited<ReturnType<typeof watched>>, "scans" | "indexes">,
      tables: string[],
    ) => [
      ...tables.flatMap((table) => {
        const rows = scans
          .filter((scan) => scan.table === table)
          .reduce((sum, { node }) => sum + rowsExamined(node), 0);

        return rows > MOST_ROWS ? [`${table}: ${rows} rows examined`] : [];
      }),
      ...indexes
        .filter(
          ({ table, pages }) =>
            tables.includes(table) && pages > MOST_INDEX_PAGES,
        )
        .map(({ index, pages }) => `${index}: ${pages} pages requested`),
    ];

    it.each(INDEXES_BY_CONTENT)(
      "one organization's messages fill more pages of %s than an operation may request",
      async (index) => {
        const { rows } = await db.query<{ pages: number }>(
          "SELECT (pg_catalog.pg_relation_size($1::regclass) / 8192 / 2)::int AS pages",
          [`public.${index}`],
        );

        expect(rows[0]?.pages).toBeGreaterThan(MOST_INDEX_PAGES);
      },
    );

    it.each(INDEXES)("$name is there, valid and ready", async ({ name }) => {
      const { rows } = await db.query(
        "SELECT i.indisvalid AS valid, i.indisready AS ready FROM pg_catalog.pg_index i WHERE i.indexrelid = pg_catalog.to_regclass($1)",
        [`public.${name}`],
      );

      expect(rows).toEqual([{ valid: true, ready: true }]);
    });

    const now = Math.floor(Date.now() / 1000);

    const service = (sql: string, args: unknown[]) =>
      kit.service(db, sql, args);

    const accountId = async () =>
      readRowId(
        (
          await db.query(
            "SELECT id FROM public.payment_provider_accounts WHERE tenant_id = $1 AND provider_account_id = $2",
            [f.A.tenant, f.A.account],
          )
        ).rows[0],
      );

    const comparePayment = (account: string, more: JsonObject) =>
      service("SELECT public.compare_provider_payments($1, $2) AS r", [
        account,
        {
          payments: [
            {
              object: "payment_intent",
              id: paymentIntent(),
              amount: 10_000,
              amount_received: 10_000,
              status: "succeeded",
              currency: "usd",
              livemode: false,
              created: now - 7200,
              paid_at: now - 7150,
              ...more,
            },
          ],
          complete: true,
          next_cursor: null,
          listed_at: now,
        },
      ]);

    const compareRefund = (account: string) =>
      service("SELECT public.compare_provider_reversals($1, $2) AS r", [
        account,
        {
          kind: "refund",
          items: [
            {
              object: "refund",
              id: reference("re"),
              amount: 500,
              currency: "usd",
              payment_intent: f.pi,
              status: "succeeded",
              created: now - 7200,
              livemode: false,
            },
          ],
          complete: true,
          next_cursor: null,
          starting_after: null,
          created_gte: now - 86_400,
          listed_at: now,
        },
      ]);

    const payment = async (type?: string) => {
      const { donationId } = await giftIntake(db, f.A);
      const pi = paymentIntent();
      await recordReference(db, donationId, pi);
      const { id } = await storeEvent(db, f.A, { pi, type });
      const { attempt: turn } = await claimEvent(db, id);

      return () => apply(db, id, readInteger(turn));
    };

    const paymentWith = async (more: JsonObject) => {
      const { id } = await storeEvent(db, f.A, {
        payload: (base) => ({
          ...base,
          data: {
            object: { ...readRow(readRow(base.data).object), ...more },
          },
        }),
      });

      return () => work(db, id);
    };

    const nobodyExpected = async () => {
      const { id } = await storeEvent(db, f.A, {});

      expect((await kit.takePayment(id)).outcome).toBe("parked");

      return id;
    };

    const parkedRequest = async () => {
      const { donationId } = await giftIntake(db, f.A);
      const { rows } = await enqueue(db, f.A, donationId);
      const id = readRowId(rows[0]);
      await replica(
        db,
        "UPDATE public.donation_saga_outbox SET max_attempts = 1 WHERE id = $1",
        [id],
      );
      const sent = await claim(db, id, 900);
      await report(db, id, readInteger(sent.attempt), {
        result: "unknown",
        retry_delay_seconds: 30,
      });

      return id;
    };

    const refundObject = (status: string) => ({
      object: "refund",
      id: reference("re"),
      status,
      amount: 500,
    });

    const unknown = () => ({ A: f.A, pi: paymentIntent() });

    const paths: {
      label: string;
      prepare: () => Promise<() => Promise<object>>;
      answer: object;
      tables?: string[];
    }[] = [
      {
        label: "a payment for a gift",
        prepare: () => payment(),
        answer: { outcome: "applied", effect: "succeeded" },
      },
      {
        label: "a failed payment for a gift",
        prepare: () => payment("payment_intent.payment_failed"),
        answer: { outcome: "applied", effect: "payment_failed" },
      },
      {
        label: "a payment of a customer Core does not know",
        prepare: () => paymentWith({ customer: "cus_unknown" }),
        answer: { outcome: "unmatched" },
      },
      {
        label: "a refund",
        prepare: async () => () => kit.refund(f, { amount: 500 }),
        answer: { outcome: "applied" },
      },
      {
        label: "a refund of an unknown payment",
        prepare: async () => () => kit.refund(unknown()),
        answer: { outcome: "waiting_for_evidence" },
      },
      {
        label: "a new dispute",
        prepare: async () => () => kit.dispute(f, { amount: 500 }),
        answer: { outcome: "applied" },
      },
      {
        label: "a later message about an open dispute",
        prepare: async () => {
          const id = reference("dp");
          await kit.dispute(f, { id, amount: 500 });

          return () => kit.dispute(f, { id, amount: 500, status: "won" });
        },
        answer: { outcome: "applied" },
      },
      {
        label: "a first dispute of a gift with an open refund",
        prepare: async () => {
          await kit.send(f, "refund.updated", refundObject("pending"));

          return () => kit.dispute(f, { amount: 500 });
        },
        answer: { outcome: "applied" },
      },
      {
        label: "a dispute of an unknown payment",
        prepare: async () => () => kit.dispute(unknown()),
        answer: { outcome: "waiting_for_evidence" },
      },
      {
        label: "the comparison with an unknown payment",
        prepare: async () => {
          const account = await accountId();

          return () => comparePayment(account, { invoice_reference: null });
        },
        answer: { opened: [{ kind: "unmatched_payment" }] },
      },
      {
        label: "the comparison with the payment of an unknown invoice",
        prepare: async () => {
          const account = await accountId();

          return () =>
            comparePayment(account, { invoice_reference: "in_unknown" });
        },
        answer: { opened: [{ kind: "effect_missing_in_core" }] },
      },
      {
        label: "the comparison with a refund",
        prepare: async () => {
          const account = await accountId();

          return () => compareRefund(account);
        },
        answer: { opened: [{ kind: "refund_missing_in_core" }] },
      },
      {
        label: "the staff page with a payment nobody expected",
        prepare: async () => {
          await nobodyExpected();

          return () => kit.items(f.finance);
        },
        answer: [{ kind: "event_case", state: "unmatched_payment" }],
      },
      {
        label: "the staff page with a payment only the comparison found",
        prepare: async () => {
          await comparePayment(await accountId(), { invoice_reference: null });

          return () => kit.items(f.finance);
        },
        answer: [{ kind: "event_case", state: "unmatched_payment" }],
      },
      {
        label: "recording a payment nobody expected",
        prepare: async () => {
          const id = await nobodyExpected();

          return () => kit.adopt(f.finance, f.A, id, 10_300);
        },
        answer: { outcome: "adopted" },
      },
      {
        label: "settling a refund of an unknown payment",
        prepare: async () => {
          const id = await kit.unmatched(unknown());
          const seen = await kit.stopped(f.finance, id);

          return async () => answerOf(await kit.settle(f.finance, seen));
        },
        answer: { outcome: "abandoned", settledAs: "outside_core" },
        tables: ["stripe_connect_events"],
      },
      {
        label: "trying a stopped refund again",
        prepare: async () => {
          const id = await kit.send(
            f,
            "refund.updated",
            refundObject("failed"),
          );

          await kit.deadLetter(id);
          const seen = await kit.stopped(f.finance, id);

          return async () => answerOf(await kit.retry(f.finance, seen));
        },
        answer: { outcome: "retried" },
        tables: TABLES.filter((table) => table !== "donations"),
      },
      {
        label: "the staff page with a payment request without an answer",
        prepare: async () => {
          await parkedRequest();

          return () => kit.items(f.finance);
        },
        answer: [{ kind: "operation" }],
      },
      {
        label: "sending a payment request without an answer again",
        prepare: async () => {
          const id = await parkedRequest();

          return async () =>
            answerOf(
              await asCaller(
                db,
                f.finance,
                "SELECT public.resolve_parked_provider_work('operation', $1, 1, 'retry', 'Checked with the provider', true, NULL, NULL) AS r",
                [id],
              ),
            );
        },
        answer: { outcome: "retried" },
      },
      {
        label: "the list of due money work",
        prepare: async () => () =>
          service(
            "SELECT jsonb_build_object('listed', count(*) >= 0) AS r FROM public.money_due_work(25)",
            [],
          ),
        answer: { listed: true },
      },
    ];

    describe.each(["force_custom_plan", "force_generic_plan"])(
      "with %s",
      (planCache) => {
        it.each(paths)(
          "$label reads only what it is about",
          async ({ prepare, answer, tables }) => {
            await undone(async () => {
              const result = await watched(await prepare(), planCache);

              expect(result.answer).toMatchObject(answer);
              expect(result.scans.length).toBeGreaterThan(0);
              expect(tooMuch(result, tables ?? TABLES)).toEqual([]);
            });
          },
        );
      },
    );

    it("still store an id of any length", async () => {
      await undone(async () => {
        const long = Array.from({ length: 100 }, (_, n) =>
          createHash("md5").update(String(n)).digest("hex"),
        ).join("");

        const { id } = await storeEvent(db, f.A, {
          type: "invoice.paid",
          payload: (base) => ({
            ...base,
            data: {
              object: {
                object: "invoice",
                id: `in_${long}`,
                amount_due: 2500,
                amount_paid: 2500,
                currency: "usd",
                livemode: false,
              },
            },
          }),
        });

        const { attempt: turn } = await claimEvent(db, id);

        await expect(
          service("SELECT public.apply_invoice($1, $2, '[]') AS r", [
            id,
            readInteger(turn),
          ]),
        ).resolves.toMatchObject({
          outcome: "not_recurring",
          invoice_id: `in_${long}`,
        });

        for (const sql of [
          `UPDATE public.recurring_cohorts SET customer_id = 'cus_' || $2::text
            WHERE id = (SELECT id FROM public.recurring_cohorts WHERE tenant_id = $1 LIMIT 1) RETURNING id`,
          `INSERT INTO public.mission_control_task_links (tenant_id, task_id, record_type, record_id)
           VALUES ($1, gen_random_uuid(), 'stripe_connect_event', $2) RETURNING id`,
        ]) {
          await expect(
            replica(db, sql, [f.A.tenant, long]),
          ).resolves.toHaveLength(1);
        }
      });
    });

    describe("the lookups", () => {
      const messages = async (side: Side, pi: string, operation?: string) =>
        readRows(
          (
            await db.query(
              "SELECT id FROM private.payment_messages($1, $2, false, $3, $4)",
              [side.tenant, side.account, pi, operation ?? null],
            )
          ).rows,
        ).map(readRowId);

      it("name the messages about one payment by its id or its request, of the entered organization only", async () => {
        await undone(async () => {
          const pi = paymentIntent();
          const operation = randomUUID();
          const paid = await storeEvent(db, f.A, { pi });

          const canceled = await storeEvent(db, f.A, {
            type: "payment_intent.canceled",
            metadata: { asym_operation: operation },
          });

          await storeEvent(db, f.A, {
            pi,
            type: "payment_intent.payment_failed",
          });
          const live = await storeEvent(db, f.A, { pi });
          await replica(
            db,
            "UPDATE public.stripe_connect_events SET livemode = true WHERE id = $1",
            [live.id],
          );
          await storeEvent(db, f.B, {
            pi,
            metadata: { asym_operation: operation },
          });

          await enterAs(db, "tenant_guard", f.A.tenant);

          await expect(messages(f.A, pi)).resolves.toEqual([paid.id]);
          expect((await messages(f.A, pi, operation)).sort()).toEqual(
            [paid.id, canceled.id].sort(),
          );
          await expect(messages(f.A, paymentIntent())).resolves.toEqual([]);
        });
      });

      it("say whether an invoice was read as no monthly gift, of the entered organization only", async () => {
        const invoice = `in_${createHash("md5").update(`${f.B.tenant}3`).digest("hex")}`;

        const wasNotRecurring = async (side: Side) =>
          readRows(
            (
              await db.query(
                "SELECT private.invoice_was_not_recurring($1, $2, false, $3) AS r",
                [side.tenant, side.account, invoice],
              )
            ).rows,
          );

        await undone(async () => {
          await enterAs(db, "tenant_guard", f.B.tenant);

          await expect(wasNotRecurring(f.B)).resolves.toEqual([{ r: true }]);

          await enterAs(db, "tenant_guard", f.A.tenant);

          await expect(wasNotRecurring(f.A)).resolves.toEqual([{ r: false }]);
        });
      });

      it.each([
        "SELECT id FROM private.payment_messages($1, $2, false, 'pi_any', NULL)",
        "SELECT private.invoice_was_not_recurring($1, $2, false, 'in_any')",
      ])("refuse any other organization, and none: %s", async (sql) => {
        await undone(async () => {
          await enterAs(db, "tenant_guard", f.A.tenant);

          for (const tenant of [f.B.tenant, null]) {
            await expect(
              attempt(db, sql, [tenant, f.B.account]),
            ).resolves.toMatchObject({
              ok: false,
              code: "42501",
              message: "tenant_guard: tenant mismatch",
            });
          }

          await role(db, null);
          await db.query(
            "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
          );
          await role(db, "tenant_guard");

          await expect(
            attempt(db, sql, [f.A.tenant, f.A.account]),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        });
      });

      it("name the messages a task links to, and nothing for a link that is no message id", async () => {
        await undone(async () => {
          const { id } = await storeEvent(db, f.A, {});
          const task = randomUUID();

          await replica(
            db,
            `INSERT INTO public.mission_control_task_links (tenant_id, task_id, record_type, record_id)
             SELECT $1, $2, l.type, l.id
               FROM (VALUES ('stripe_connect_event', $3::text), ('stripe_connect_event', upper($3::text)),
                            ('stripe_connect_event', 'no id'), ('donation', gen_random_uuid()::text)) AS l(type, id)`,
            [f.A.tenant, task, id],
          );

          const linked = async (tenant: string) =>
            readRows(
              (
                await db.query("SELECT id FROM private.task_messages($1, $2)", [
                  tenant,
                  task,
                ])
              ).rows,
            ).map(readRowId);

          await enterAs(db, "tenant_guard", f.A.tenant);

          await expect(linked(f.A.tenant)).resolves.toEqual([id]);

          await enterAs(db, "tenant_guard", f.B.tenant);

          await expect(linked(f.A.tenant)).resolves.toEqual([]);
        });
      });

      it("are open to the payment functions alone", async () => {
        const { rows } = await db.query(
          `SELECT f.name, array_agg(r.role ORDER BY r.role) FILTER (WHERE pg_catalog.has_function_privilege(r.role, f.name, 'EXECUTE')) AS allowed
             FROM unnest($1::text[]) AS f(name)
            CROSS JOIN unnest(ARRAY['anon', 'authenticated', 'service_role', 'tenant_guard']) AS r(role)
            GROUP BY f.name ORDER BY f.name`,
          [LOOKUPS],
        );

        expect(rows).toEqual(
          LOOKUPS.map((name) => ({ name, allowed: ["tenant_guard"] })),
        );
      });
    });
  },
);
