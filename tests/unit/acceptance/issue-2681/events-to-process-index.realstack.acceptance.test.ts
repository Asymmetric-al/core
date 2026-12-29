import { statements } from "../shared/migration-sql";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { findLockHazards } from "../../../../scripts/lib/migration-locks.mjs";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  replica,
  role,
  seedTwoTenants,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";

const VERSION = "20270332010000";
const FILE = "al2671_stripe_connect_events_to_process_index";
const INDEX = "stripe_connect_events_to_process_idx";
const UNFINISHED_ONLY = [INDEX, "stripe_connect_events_unfinished_idx"];
const EVENTS = "stripe_connect_events";

const HANDLED_EVENTS_PER_ORGANIZATION = 14_000;
const BACKLOG = 2000;
const BACKLOG_AT_ONE_TIME = 400;
const BATCH = 25;
const EVERY_EVENT = 1000;

const PAST = "2002-02-01T00:00:00Z";
const FUTURE = "2100-01-01T00:00:00Z";
const ACCOUNT_CHANGE = "v2.core.account[requirements].updated";

const planSchema = z.object({
  "Node Type": z.string(),
  "Relation Name": z.string().optional(),
  "Index Name": z.string().optional(),
  Filter: z.string().optional(),
  "Actual Rows": z.number(),
  "Actual Loops": z.number(),
  "Rows Removed by Filter": z.number().optional(),
  "Rows Removed by Index Recheck": z.number().optional(),
  "Shared Hit Blocks": z.number(),
  "Shared Read Blocks": z.number(),
  get Plans() {
    return z.array(planSchema).optional();
  },
});

type Plan = z.infer<typeof planSchema>;

const autoExplainSchema = z.object({
  "Query Text": z.string(),
  Plan: planSchema,
});

const nodes = (plan: Plan): Plan[] => [
  plan,
  ...(plan.Plans ?? []).flatMap(nodes),
];

const indexNames = (scan: Plan) =>
  nodes(scan).flatMap((node) => node["Index Name"] ?? []);

const examined = (scan: Plan) =>
  (scan["Actual Rows"] +
    (scan["Rows Removed by Filter"] ?? 0) +
    (scan["Rows Removed by Index Recheck"] ?? 0)) *
  scan["Actual Loops"];

const buffers = (scan: Plan) =>
  scan["Shared Hit Blocks"] + scan["Shared Read Blocks"];

const described = (scan: Plan) =>
  `${scan["Node Type"]} ${indexNames(scan).join("+") || "(no index)"}: ${examined(scan)} rows examined, ${buffers(scan)} buffers`;

const isSort = (node: Plan) => node["Node Type"].endsWith("Sort");

const readsEventsToProcess = (node: Plan) =>
  node["Relation Name"] === EVENTS &&
  node["Actual Loops"] > 0 &&
  (node.Filter ?? "").includes("'received'::text");

function eventsRead(plans: Plan[]) {
  const all = plans.flatMap(nodes);

  const [scan, ...others] = all.filter(readsEventsToProcess);

  if (!scan || others.length > 0) {
    throw new Error(
      `expected one read of the events to process, found ${others.length + (scan ? 1 : 0)}`,
    );
  }

  const sorted = all.some(
    (node) => isSort(node) && nodes(node).some(readsEventsToProcess),
  );

  return { scan, sorted };
}

type EventRow = {
  id: string;
  tenant: string;
  account: string;
  type: string;
  livemode: boolean;
  status: string;
  received: string;
  next: string;
  lease: string | null;
  dead: string | null;
};

const minutesIn2002 = (minute: number) =>
  new Date(Date.UTC(2002, 0, 1, 0, minute)).toISOString();

describe("FR-133 events to process index migration files", () => {
  it("builds the index concurrently, alone, after the drop that clears an interrupted build; its rollback only drops it", () => {
    const forward = readFileSync(
      `supabase/migrations/${VERSION}_${FILE}.sql`,
      "utf-8",
    );

    const rollback = readFileSync(
      `supabase/migrations/rollback_${VERSION}_${FILE}.sql`,
      "utf-8",
    );

    expect(statements(forward)).toEqual([
      `DROP INDEX CONCURRENTLY IF EXISTS public.${INDEX}`,
      `CREATE INDEX CONCURRENTLY ${INDEX} ON public.${EVENTS} (received_at, id) WHERE processing_status IN ('received', 'processing', 'failed')`,
    ]);
    expect(statements(forward).join(";")).not.toMatch(
      /\b(BEGIN|COMMIT|SET|NOT EXISTS)\b/i,
    );
    expect(forward).toContain(`-- Down: rollback_${VERSION}_${FILE}.sql`);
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
  "FR-133 (AL-2671, plan 9.2): the workers find the payment events they are due to process without reading the ones already handled",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const notices: string[] = [];

    const collect = ({ message }: { message?: string }) => {
      if (message?.includes('"Query Text"')) {
        notices.push(message);
      }
    };

    async function measure() {
      await db.query(`ANALYZE public.${EVENTS}`);

      const { rows } = await db.query<{
        unfinished: number;
        events: number;
        pages: number;
      }>(
        `SELECT count(*) FILTER (WHERE processing_status = ANY (ARRAY['received', 'processing', 'failed']))::int AS unfinished,
                count(*)::int AS events,
                (pg_catalog.pg_relation_size('public.stripe_connect_events') / 8192)::int AS pages
           FROM public.stripe_connect_events`,
      );

      return rows[0] ?? { unfinished: 0, events: 0, pages: 0 };
    }

    let sides: Side[] = [];
    let stored: Awaited<ReturnType<typeof measure>>;

    const listed: { kind: string; id: string; detail: string }[] = [];
    const monthly: { kind: string; id: string }[] = [];

    async function storeHandledEvents(side: Side) {
      await replica(
        db,
        `INSERT INTO public.stripe_connect_events
           (tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at,
            payload_sha256, raw_payload, processing_status, received_at, next_attempt_at, processed_at, dead_letter_at)
         SELECT $1::uuid, 'evt_' || md5($1::text || n), 'payment_intent.succeeded', false, $2::text, handled.at,
                repeat('a', 64),
                jsonb_build_object('data', jsonb_build_object('object', jsonb_build_object(
                  'payment_intent', 'pi_' || md5($1::text || n), 'description', repeat(md5(n::text), 16)))),
                handled.status, handled.at, handled.at,
                CASE WHEN handled.status = 'processed' THEN handled.at END,
                CASE WHEN handled.status = 'dead_letter' THEN handled.at END
           FROM generate_series(1, $3::int) AS n
          CROSS JOIN LATERAL (
            SELECT timestamptz '2001-01-01T00:00:00Z' + make_interval(hours => n) AS at,
                   CASE n % 40 WHEN 0 THEN 'deferred' WHEN 1 THEN 'dead_letter' WHEN 2 THEN 'ignored' ELSE 'processed' END AS status
          ) AS handled`,
        [side.tenant, side.account, HANDLED_EVENTS_PER_ORGANIZATION],
      );
    }

    const storeEvents = (events: EventRow[]) =>
      replica(
        db,
        `INSERT INTO public.stripe_connect_events
           (id, tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at,
            payload_sha256, raw_payload, processing_status, received_at, next_attempt_at, lease_expires_at, dead_letter_at)
         SELECT e.id, e.tenant, 'evt_' || e.id, e.type, e.livemode, e.account, e.received, repeat('a', 64),
                jsonb_build_object('data', jsonb_build_object('object', jsonb_build_object('id', 'in_' || e.id))),
                e.status, e.received, e.next, e.lease, e.dead
           FROM jsonb_to_recordset($1::jsonb) AS e
             (id uuid, tenant uuid, account text, type text, livemode boolean, status text,
              received timestamptz, next timestamptz, lease timestamptz, dead timestamptz)`,
        [JSON.stringify(events)],
      );

    function eventOf(side: Side, values: Partial<EventRow>): EventRow {
      return {
        id: randomUUID(),
        tenant: side.tenant,
        account: side.account,
        type: "payment_intent.succeeded",
        livemode: false,
        status: "received",
        received: PAST,
        next: PAST,
        lease: null,
        dead: null,
        ...values,
      };
    }

    async function storeOpenEvents(side: Side, offset: number) {
      const at = (minute: number) => minutesIn2002(minute * 2 + offset);

      const due = [
        eventOf(side, { received: at(1) }),
        eventOf(side, { received: at(2), status: "failed" }),
        eventOf(side, { received: at(3), status: "processing", lease: PAST }),
        eventOf(side, {
          received: at(4),
          type: "invoice.paid",
          livemode: true,
        }),
        eventOf(side, { received: at(5), type: ACCOUNT_CHANGE }),
        eventOf(side, { received: at(6), type: "charge.succeeded" }),
      ];

      const notDue = [
        eventOf(side, { received: at(1), status: "failed", next: FUTURE }),
        eventOf(side, { received: at(1), status: "processing", lease: FUTURE }),
        eventOf(side, { received: FUTURE }),
      ];

      const handled = [
        eventOf(side, { received: at(1), status: "deferred" }),
        eventOf(side, { received: at(1), status: "dead_letter", dead: PAST }),
        eventOf(side, { received: at(1), status: "ignored" }),
      ];

      const paid = eventOf(side, { received: at(1), type: "invoice.paid" });

      const failedPayment = eventOf(side, {
        received: at(7),
        type: "invoice.payment_failed",
        status: "failed",
      });

      const ended = eventOf(side, {
        received: at(2),
        type: "customer.subscription.deleted",
        status: "processing",
        lease: PAST,
      });

      const later = eventOf(side, {
        received: at(2),
        type: "invoice.paid",
        status: "failed",
        next: FUTURE,
      });

      await storeEvents([
        ...due,
        ...notDue,
        ...handled,
        paid,
        failedPayment,
        ended,
        later,
      ]);

      return { due, monthly: { failedPayment, paid, ended } };
    }

    beforeAll(async () => {
      await db.connect();
      await db.query(`VACUUM public.${EVENTS}`);
      await db.query("BEGIN");

      const { A, B } = await seedTwoTenants(db);
      sides = [A, B];

      await storeHandledEvents(A);
      await storeHandledEvents(B);

      const a = await storeOpenEvents(A, 0);
      const b = await storeOpenEvents(B, 1);

      for (const [index, event] of a.due.entries()) {
        for (const { id, type, account } of [event, b.due[index] ?? event]) {
          listed.push(
            type === ACCOUNT_CHANGE
              ? { kind: "account_event", id, detail: `${type}|${account}` }
              : { kind: "payment_event", id, detail: type },
          );
        }
      }

      monthly.push(
        ...[a, b].map((side) => ({
          kind: "invoice_event",
          id: side.monthly.failedPayment.id,
        })),
        ...[a, b].map((side) => ({
          kind: "invoice_event",
          id: side.monthly.paid.id,
        })),
        ...[a, b].map((side) => ({
          kind: "subscription_event",
          id: side.monthly.ended.id,
        })),
      );

      await db.query(`SET LOCAL random_page_cost = 1.1;
        SET LOCAL jit = off;
        SET LOCAL work_mem = '2184kB';
        SET LOCAL effective_cache_size = '384MB'`);
      stored = await measure();
      await db.query("LOAD 'auto_explain'");
      db.on("notice", collect);
    }, 240_000);

    afterAll(async () => {
      db.off("notice", collect);
      await db.query("ROLLBACK");
      await db.end();
    });

    async function dueWork(
      source: "money_due_work" | "recurring_due_work",
      limit: number,
      settings = "",
    ) {
      await db.query("SAVEPOINT fr133");
      notices.length = 0;

      try {
        await db.query(`${settings}
          SET LOCAL auto_explain.log_analyze = on;
          SET LOCAL auto_explain.log_buffers = on;
          SET LOCAL auto_explain.log_timing = off;
          SET LOCAL auto_explain.log_nested_statements = on;
          SET LOCAL auto_explain.log_format = 'json';
          SET LOCAL client_min_messages = 'log';
          SET LOCAL auto_explain.log_min_duration = 0`);
        await role(db, "service_role");

        const { rows } = await db.query<{
          kind: string;
          id: string;
          tenant_id: string | null;
          detail: unknown;
        }>(`SELECT kind, id, tenant_id, detail FROM public.${source}($1)`, [
          limit,
        ]);

        const plans = notices.map(
          (message) =>
            autoExplainSchema.parse(
              JSON.parse(message.slice(message.indexOf("{"))),
            ).Plan,
        );

        return { rows, ...eventsRead(plans) };
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT fr133");
      }
    }

    type DueWork = Awaited<ReturnType<typeof dueWork>>;

    const eventsOf = ({ rows }: DueWork, kinds: string[]) => {
      const tenants = new Set(sides.map((side) => side.tenant));

      return rows.filter(
        (row) =>
          kinds.includes(row.kind) &&
          row.tenant_id !== null &&
          tenants.has(row.tenant_id),
      );
    };

    const paymentEventsOf = (work: DueWork) =>
      eventsOf(work, ["payment_event", "account_event"]).map(
        ({ kind, id, detail }) => ({ kind, id, detail }),
      );

    const monthlyEventsOf = (work: DueWork) =>
      eventsOf(work, ["invoice_event", "subscription_event"]).map(
        ({ kind, id }) => ({ kind, id }),
      );

    function expectOnlyUnfinishedEventsRead({ scan }: DueWork, bound: number) {
      const plan = described(scan);
      const used = indexNames(scan);

      expect(
        used.length,
        `${plan}\nreads ${EVENTS} through an index`,
      ).toBeGreaterThan(0);
      expect(
        UNFINISHED_ONLY,
        `${plan}\nreads ${EVENTS} only through an index of unfinished events`,
      ).toEqual(expect.arrayContaining(used));
      expect(
        examined(scan),
        `${plan}\nexamines at most the ${bound} unfinished events it may need`,
      ).toBeLessThanOrEqual(bound);

      const bufferBound = 100 + 2 * bound;

      expect(
        stored.pages,
        "the fixture is large enough for the buffer bound to tell an index read from a table read",
      ).toBeGreaterThan(10 * bufferBound);
      expect(
        buffers(scan),
        `${plan}\ntouches at most ${bufferBound} buffers of a table of ${stored.pages} pages`,
      ).toBeLessThanOrEqual(bufferBound);
    }

    const WITHOUT_INDEXES = `SET LOCAL enable_indexscan = off;
      SET LOCAL enable_indexonlyscan = off;
      SET LOCAL enable_bitmapscan = off;
      SET LOCAL max_parallel_workers_per_gather = 0;`;

    it("the index exists, valid and ready, with exactly the planned definition", async () => {
      const { rows } = await db.query(
        `SELECT pg_catalog.pg_get_indexdef(i.indexrelid) AS definition, i.indisvalid AS valid, i.indisready AS ready
           FROM pg_catalog.pg_index AS i
          WHERE i.indexrelid = pg_catalog.to_regclass($1)`,
        [`public.${INDEX}`],
      );

      expect(rows).toEqual([
        {
          definition: `CREATE INDEX ${INDEX} ON public.${EVENTS} USING btree (received_at, id) WHERE (processing_status = ANY (ARRAY['received'::text, 'processing'::text, 'failed'::text]))`,
          valid: true,
          ready: true,
        },
      ]);
    });

    it("the money worker's list (public.money_due_work) holds every due payment event, oldest first, and reads only unfinished events", async () => {
      const work = await dueWork("money_due_work", EVERY_EVENT);

      expect(paymentEventsOf(work)).toEqual(listed);
      expectOnlyUnfinishedEventsRead(work, stored.unfinished);
    });

    it("the money worker's list is the same as the one read from the whole table", async () => {
      const work = await dueWork("money_due_work", EVERY_EVENT);

      const whole = await dueWork(
        "money_due_work",
        EVERY_EVENT,
        WITHOUT_INDEXES,
      );

      expect(indexNames(whole.scan)).toEqual([]);
      expect(examined(whole.scan)).toBe(stored.events);
      expect(buffers(whole.scan)).toBeGreaterThanOrEqual(stored.pages);
      expect(paymentEventsOf(work)).toEqual(paymentEventsOf(whole));
    });

    it.each(["force_custom_plan", "force_generic_plan"])(
      "the monthly gifts worker's list (public.recurring_due_work) holds every due event of its own and reads only unfinished events, %s",
      async (planCache) => {
        const work = await dueWork(
          "recurring_due_work",
          EVERY_EVENT,
          `SET LOCAL plan_cache_mode = ${planCache};`,
        );

        expect(monthlyEventsOf(work)).toEqual(monthly);
        expectOnlyUnfinishedEventsRead(work, stored.unfinished);
      },
    );

    it("with a long backlog, one batch reads only that batch, in order, without sorting the backlog", async () => {
      await db.query("SAVEPOINT backlog");

      try {
        const [side] = sides;

        if (!side) {
          throw new Error("the organizations are not seeded");
        }

        const backlog = Array.from({ length: BACKLOG }, (_, n) =>
          eventOf(side, {
            received: new Date(
              Date.UTC(2001, 11, 1, 0, Math.floor(n / BACKLOG_AT_ONE_TIME)),
            ).toISOString(),
          }),
        );

        await storeEvents(backlog);
        await db.query(`ANALYZE public.${EVENTS}`);

        const work = await dueWork("money_due_work", BATCH);

        expect(paymentEventsOf(work).map(({ id }) => id)).toEqual(
          backlog
            .slice(0, BACKLOG_AT_ONE_TIME)
            .map(({ id }) => id)
            .sort()
            .slice(0, BATCH),
        );
        expectOnlyUnfinishedEventsRead(work, BATCH);
        expect(work.sorted, `${described(work.scan)}\nneeds no sort`).toBe(
          false,
        );
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT backlog");
      }
    });
  },
);
