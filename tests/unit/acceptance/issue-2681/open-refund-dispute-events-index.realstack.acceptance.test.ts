import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { findLockHazards } from "../../../../scripts/lib/migration-locks.mjs";
import { postingKit } from "./donor-giving-posting-harness";
import type { Stage } from "./donor-giving-posting-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  outcomeOf,
  replica,
  role,
  storeEvent,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";

const VERSION = "20270328010000";
const FILE = "al2671_stripe_connect_events_open_refund_dispute_index";
const INDEX = "stripe_connect_events_open_refund_dispute_idx";
const EVENTS = "stripe_connect_events";

const OPEN_REFUND_OR_DISPUTE = `(e.processing_status <> ALL (ARRAY['processed'::text, 'ignored'::text]))
   AND ((e.event_type ~~ 'charge.refund%'::text) OR (e.event_type ~~ 'refund.%'::text) OR (e.event_type ~~ 'charge.dispute.%'::text))`;

const OPEN_EVENTS_LIST = `
  SELECT e.tenant_id, e.provider_account_id, e.livemode,
         (((e.raw_payload -> 'data'::text) -> 'object'::text) ->> 'payment_intent'::text) AS payment_intent
    FROM public.stripe_connect_events e
   WHERE ${OPEN_REFUND_OR_DISPUTE}`;

const HANDLED_EVENTS_PER_ORGANIZATION = 14_000;
const OPEN_PAYMENT_EVENTS_PER_ORGANIZATION = 300;

const OPEN_STATUSES = [
  "received",
  "processing",
  "failed",
  "deferred",
  "dead_letter",
];

const OPEN_TYPES = [
  "charge.refunded",
  "charge.refund.updated",
  "refund.updated",
  "charge.dispute.created",
];

const statements = (sql: string) =>
  sql
    .split(/\r?\n/)
    .filter((line) => !/^\s*--/.test(line))
    .join("\n")
    .split(";")
    .map((statement) => statement.replaceAll(/\s+/g, " ").trim())
    .filter(Boolean);

const planSchema = z.object({
  "Node Type": z.string(),
  "Relation Name": z.string().optional(),
  "Index Name": z.string().optional(),
  "Index Cond": z.string().optional(),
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

const explainOutputSchema = z.tuple([z.object({ Plan: planSchema })]);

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

const eventScans = (plans: Plan[]) =>
  plans
    .flatMap(nodes)
    .filter(
      (node) => node["Relation Name"] === EVENTS && node["Actual Loops"] > 0,
    );

const examined = (scan: Plan) =>
  (scan["Actual Rows"] +
    (scan["Rows Removed by Filter"] ?? 0) +
    (scan["Rows Removed by Index Recheck"] ?? 0)) *
  scan["Actual Loops"];

const buffers = (scan: Plan) =>
  scan["Shared Hit Blocks"] + scan["Shared Read Blocks"];

const total = (scans: Plan[], measure: (scan: Plan) => number) =>
  scans.reduce((sum, scan) => sum + measure(scan), 0);

const described = (scans: Plan[]) =>
  scans
    .map(
      (scan) =>
        `${scan["Node Type"]} ${indexNames(scan).join("+") || "(no index)"}: ${examined(scan)} rows examined, ${buffers(scan)} buffers, ${scan["Actual Loops"]} loops`,
    )
    .join("\n");

const readsPolicies = (plan: Plan) =>
  nodes(plan).some(
    (node) => node["Relation Name"] === "contribution_approval_policies",
  );

const dueListPart = (plan: Plan) =>
  nodes(plan)
    .find((node) => node["Node Type"] === "Append")
    ?.Plans?.find(readsPolicies) ?? plan;

describe("FR-129 open refund and dispute index migration files", () => {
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
      `CREATE INDEX CONCURRENTLY ${INDEX} ON public.${EVENTS} (tenant_id, provider_account_id, livemode, (raw_payload -> 'data' -> 'object' ->> 'payment_intent')) WHERE processing_status NOT IN ('processed', 'ignored') AND (event_type LIKE 'charge.refund%' OR event_type LIKE 'refund.%' OR event_type LIKE 'charge.dispute.%')`,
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
  "FR-129 (AL-2671, plan 9.2): the due list and the posting commands find a payment's open refund and dispute events without reading the events already handled",
  { timeout: 240_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const kit = postingKit(db);
    const notices: string[] = [];

    const collect = ({ message }: { message?: string }) => {
      if (message?.includes('"Query Text"')) {
        notices.push(message);
      }
    };

    let gifts: Awaited<ReturnType<typeof seedOrganizations>>;
    let platformOpen = 0;
    let tablePages = 0;

    const organizationOpen = OPEN_STATUSES.length * OPEN_TYPES.length + 2;

    async function openEventOf(stage: Stage, type: string) {
      await storeEvent(db, stage.side, {
        type,
        payload: (base) => ({
          ...base,
          data: { object: { payment_intent: stage.pi } },
        }),
      });
    }

    async function seedEvents(side: Side) {
      await replica(
        db,
        `INSERT INTO public.stripe_connect_events
           (tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at,
            payload_sha256, raw_payload, processing_status, processed_at)
         SELECT $1::uuid, 'evt_' || md5($1::text || n), handled.type, false, $2::text, now() - make_interval(mins => n),
                repeat('a', 64),
                jsonb_build_object('data', jsonb_build_object('object', jsonb_build_object(
                  'payment_intent', 'pi_' || md5($1::text || n), 'description', repeat(md5(n::text), 16)))),
                CASE WHEN n > $3::int THEN 'received' WHEN n % 20 = 0 THEN 'ignored' ELSE 'processed' END,
                CASE WHEN n > $3::int THEN NULL ELSE now() END
           FROM generate_series(1, $3::int + $4::int) AS n
          CROSS JOIN LATERAL (
            SELECT CASE WHEN n > $3::int THEN 'payment_intent.succeeded'
                        WHEN n % 8 = 0 THEN 'charge.refunded'
                        WHEN n % 8 = 1 THEN 'refund.updated'
                        WHEN n % 8 = 2 THEN 'charge.dispute.closed'
                        ELSE 'payment_intent.succeeded' END AS type
          ) AS handled`,
        [
          side.tenant,
          side.account,
          HANDLED_EVENTS_PER_ORGANIZATION,
          OPEN_PAYMENT_EVENTS_PER_ORGANIZATION,
        ],
      );
      await replica(
        db,
        `INSERT INTO public.stripe_connect_events
           (tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at,
            payload_sha256, raw_payload, processing_status, lease_expires_at, dead_letter_at)
         SELECT $1::uuid, 'evt_' || md5($1::text || type || status), type, false, $2::text, now(), repeat('a', 64),
                jsonb_build_object('data', jsonb_build_object('object', jsonb_build_object(
                  'payment_intent', 'pi_open_' || type || '_' || status))),
                status,
                CASE WHEN status = 'processing' THEN now() + interval '5 minutes' END,
                CASE WHEN status = 'dead_letter' THEN now() END
           FROM unnest($3::text[]) AS type
          CROSS JOIN unnest($4::text[]) AS status`,
        [side.tenant, side.account, OPEN_TYPES, OPEN_STATUSES],
      );
    }

    async function seedOrganizations() {
      const { A, B, admin, adminB } = await kit.world();

      await replica(
        db,
        "UPDATE public.contribution_approval_policies SET auto_posting_enabled = false WHERE auto_posting_enabled",
      );

      const organization = async (side: Side, who: Stage["who"]) => {
        outcomeOf(
          await asCaller(
            db,
            who,
            "SELECT public.set_auto_posting_enabled($1, true, $2) AS r",
            [side.tenant, "Clean online gifts post themselves"],
          ),
        );

        const staged = {
          clean: await kit.stage(side, who),
          refunding: await kit.stage(side, who),
          disputed: await kit.stage(side, who),
        };

        await openEventOf(staged.refunding, "charge.refunded");
        await openEventOf(staged.disputed, "charge.dispute.created");
        await seedEvents(side);

        return staged;
      };

      return {
        A: await organization(A, admin),
        B: await organization(B, adminB),
      };
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");

      gifts = await seedOrganizations();

      await db.query(
        "ANALYZE public.stripe_connect_events, public.staged_gifts, public.donations, public.contribution_approval_policies",
      );

      const { rows } = await db.query<{ open: number; pages: number }>(
        `SELECT count(*) FILTER (WHERE ${OPEN_REFUND_OR_DISPUTE})::int AS open,
                (pg_catalog.pg_relation_size('public.stripe_connect_events') / 8192)::int AS pages
           FROM public.stripe_connect_events AS e`,
      );

      platformOpen = rows[0]?.open ?? 0;
      tablePages = rows[0]?.pages ?? 0;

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

    async function traced<T>(fn: () => Promise<T>, planCache = "auto") {
      await db.query("SAVEPOINT fr129");
      notices.length = 0;

      try {
        await db.query(`SET LOCAL plan_cache_mode = ${planCache};
          SET LOCAL auto_explain.log_analyze = on;
          SET LOCAL auto_explain.log_buffers = on;
          SET LOCAL auto_explain.log_timing = off;
          SET LOCAL auto_explain.log_nested_statements = on;
          SET LOCAL auto_explain.log_format = 'json';
          SET LOCAL client_min_messages = 'log';
          SET LOCAL auto_explain.log_min_duration = 0`);

        const answer = await fn();

        const statementsRun = notices.map((message) =>
          autoExplainSchema.parse(
            JSON.parse(message.slice(message.indexOf("{"))),
          ),
        );

        return { answer, statementsRun };
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT fr129");
      }
    }

    async function listOpenEvents() {
      await role(db, "service_role");

      const { rows } = await db.query<{
        tenant_id: string;
        payment_intent: string;
      }>(OPEN_EVENTS_LIST);

      const { rows: output } = await db.query<{ "QUERY PLAN": unknown }>(
        `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) ${OPEN_EVENTS_LIST}`,
      );

      await role(db, null);

      const [{ Plan: plan }] = explainOutputSchema.parse(
        output[0]?.["QUERY PLAN"],
      );

      return { rows, scans: eventScans([plan]) };
    }

    function expectOnlyOpenEventsRead(
      label: string,
      scans: Plan[],
      rowBound: number,
    ) {
      const plan = `${label}:\n${described(scans)}`;

      expect(scans.length, `${plan}\nreads ${EVENTS}`).toBeGreaterThan(0);

      for (const scan of scans) {
        expect(
          indexNames(scan),
          `${plan}\nreads ${EVENTS} only through ${INDEX}`,
        ).toEqual([INDEX]);
      }

      expect(
        total(scans, examined),
        `${plan}\nexamines at most the ${rowBound} open refund and dispute events it may need`,
      ).toBeLessThanOrEqual(rowBound);

      const bufferBound = 100 + 2 * rowBound;

      expect(
        tablePages,
        "the fixture is large enough for the buffer bound to tell an index read from a table read",
      ).toBeGreaterThan(10 * bufferBound);
      expect(
        total(scans, buffers),
        `${plan}\ntouches at most ${bufferBound} buffers of a table of ${tablePages} pages`,
      ).toBeLessThanOrEqual(bufferBound);
    }

    it("the index exists, valid and ready, with exactly the planned definition", async () => {
      const { rows } = await db.query(
        `SELECT pg_catalog.pg_get_indexdef(i.indexrelid) AS definition, i.indisvalid AS valid, i.indisready AS ready
           FROM pg_catalog.pg_index AS i
          WHERE i.indexrelid = pg_catalog.to_regclass($1)`,
        [`public.${INDEX}`],
      );

      expect(rows).toEqual([
        {
          definition: `CREATE INDEX ${INDEX} ON public.${EVENTS} USING btree (tenant_id, provider_account_id, livemode, ((((raw_payload -> 'data'::text) -> 'object'::text) ->> 'payment_intent'::text))) WHERE ((processing_status <> ALL (ARRAY['processed'::text, 'ignored'::text])) AND ((event_type ~~ 'charge.refund%'::text) OR (event_type ~~ 'refund.%'::text) OR (event_type ~~ 'charge.dispute.%'::text)))`,
          valid: true,
          ready: true,
        },
      ]);
    });

    it("the list of open refund and dispute events (public.auto_post_due_work) reads those events and no other", async () => {
      const { rows, scans } = await listOpenEvents();

      for (const { clean, refunding, disputed } of [gifts.A, gifts.B]) {
        const listed = rows
          .filter((row) => row.tenant_id === clean.side.tenant)
          .map((row) => row.payment_intent);

        expect(listed.sort()).toEqual(
          [
            refunding.pi,
            disputed.pi,
            ...OPEN_TYPES.flatMap((type) =>
              OPEN_STATUSES.map((status) => `pi_open_${type}_${status}`),
            ),
          ].sort(),
        );
      }

      expect(rows).toHaveLength(platformOpen);
      expectOnlyOpenEventsRead("open events list", scans, platformOpen);
    });

    it("the due list (public.money_due_work) lists the gifts with no open refund or dispute event, and reads only open events to decide", async () => {
      const { answer, statementsRun } = await traced(async () => {
        await role(db, "service_role");

        const { rows } = await db.query<{ id: string }>(
          "SELECT id FROM public.money_due_work(25) WHERE kind = 'auto_post'",
        );

        await role(db, null);

        return rows.map((row) => row.id);
      });

      expect(answer.sort()).toEqual(
        [gifts.A.clean.stageId, gifts.B.clean.stageId].sort(),
      );
      expectOnlyOpenEventsRead(
        "due list",
        eventScans(
          statementsRun
            .map(({ Plan: plan }) => plan)
            .filter(readsPolicies)
            .map(dueListPart),
        ),
        platformOpen,
      );
    });

    const guardScans = (
      statementsRun: z.infer<typeof autoExplainSchema>[],
    ): Plan[] =>
      eventScans(
        statementsRun.flatMap(({ "Query Text": query, Plan: plan }) =>
          ["'charge.refund%'", "'refund.%'", "'charge.dispute.%'"].every(
            (pattern) => query.includes(pattern),
          )
            ? [plan]
            : [],
        ),
      );

    describe.each(["force_custom_plan", "force_generic_plan"])(
      "one gift, %s",
      (planCache) => {
        it("automatic posting (public.auto_post_staged_gift) reads only the organization's open events", async () => {
          for (const { clean, refunding, disputed } of [gifts.A, gifts.B]) {
            for (const [stage, expected] of [
              [clean, { outcome: "posted" }],
              [refunding, { outcome: "waiting", waiting_on: "deferred_event" }],
              [disputed, { outcome: "waiting", waiting_on: "deferred_event" }],
            ] as const) {
              const { answer, statementsRun } = await traced(
                () =>
                  kit.machine("SELECT public.auto_post_staged_gift($1) AS r", [
                    stage.stageId,
                  ]),
                planCache,
              );

              expect(answer).toMatchObject(expected);

              for (const scan of guardScans(statementsRun)) {
                expectOnlyOpenEventsRead(
                  `automatic posting, ${expected.outcome}`,
                  [scan],
                  organizationOpen,
                );
              }

              expect(guardScans(statementsRun).length).toBeGreaterThan(0);
            }
          }
        });

        it("approval (public.approve_and_post_staged_gift) reads only the organization's open events", async () => {
          for (const { clean, refunding, disputed } of [gifts.A, gifts.B]) {
            for (const [stage, expected] of [
              [clean, { ok: true }],
              [refunding, { ok: false, message: "staged_gift_deferred_event" }],
              [disputed, { ok: false, message: "staged_gift_deferred_event" }],
            ] as const) {
              const revision = await kit.revisionOfStage(stage);

              const { answer, statementsRun } = await traced(
                () =>
                  asCaller(
                    db,
                    stage.who,
                    "SELECT public.approve_and_post_staged_gift($1, $2, $3, gen_random_uuid(), $4) AS r",
                    [
                      stage.side.tenant,
                      stage.stageId,
                      revision,
                      "Reviewed the open events",
                    ],
                  ),
                planCache,
              );

              expect(answer).toMatchObject(expected);

              for (const scan of guardScans(statementsRun)) {
                expectOnlyOpenEventsRead(
                  `approval, ${expected.ok ? "posted" : "refused"}`,
                  [scan],
                  organizationOpen,
                );
              }

              expect(guardScans(statementsRun).length).toBeGreaterThan(0);
            }
          }
        });
      },
    );
  },
);
