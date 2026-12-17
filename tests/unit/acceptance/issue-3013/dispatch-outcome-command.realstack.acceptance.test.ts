import { createClient } from "@supabase/supabase-js";
import { rpcArgs } from "@asym/database/types";
import type { Database } from "@asym/database/types";
import {
  readBlockingPids,
  readColumn,
  readInteger,
  readRow,
  readRowId,
  readStrings,
} from "../../../fixtures/pg-results";
import { z } from "zod";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  test,
} from "vitest";

import {
  dispatchLedgerRequest,
  mapWorkflowDispatchRequestRow,
} from "../../../../packages/api/src/workflows/ledger";
import type { FixtureRow } from "../../../../packages/api/tests/oracles/workflow-ledger-table";
import { WorkflowLedgerTable } from "../../../../packages/api/tests/oracles/workflow-ledger-table";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  removeTwoTenants,
  seedTwoTenants,
} from "../issue-2681/wp8a-p2r1a-harness";
import type { Fixture } from "../issue-2681/wp8a-p2r1a-harness";

const COMMAND = "record_workflow_dispatch_outcome";
const TABLE = "public.workflow_dispatch_requests";
const WRAPPER = `public.${COMMAND}(uuid,boolean,text[],text,text,integer,boolean)`;
const GUARDED = `tenant_guard.${COMMAND}(uuid,uuid,boolean,text[],text,text,integer,boolean)`;

const CALL = `SELECT public.${COMMAND}(
  p_request_id => $1::uuid,
  p_dispatched => $2::boolean,
  p_event_ids => $3::text[],
  p_error_code => $4::text,
  p_error_message => $5::text,
  p_retry_backoff_seconds => $6::integer,
  p_attempt_already_counted => $7::boolean
) AS answer`;

const LEDGER_COLUMNS = [
  "dead_letter_at",
  "dispatch_attempts",
  "dispatched_at",
  "event_ids",
  "last_error_code",
  "last_error_message",
  "lease_expires_at",
  "next_attempt_at",
  "status",
  "updated_at",
];

const UNKNOWN_REQUEST = "99999999-9999-4999-8999-999999999999";

const NOT_FOUND = {
  code: "42501",
  message:
    "tenant_guard: workflow dispatch request not found in entered tenant",
};

const MIGRATIONS = path.join(process.cwd(), "supabase", "migrations");

type Status =
  | "pending"
  | "failed"
  | "dead_letter"
  | "dispatched"
  | "processing";

type Outcome = {
  dispatched: boolean | null;
  eventIds?: (string | null)[] | string[][] | null;
  code?: string | null;
  message?: string | null;
  backoff?: number | null;
  attemptAlreadyCounted?: boolean | null;
};

const requestSchema = z.looseObject({
  id: z.string(),
  tenant_id: z.string(),
  product_area: z.string(),
  workflow_name: z.string(),
  subject_type: z.string(),
  subject_id: z.string(),
  idempotency_key: z.string(),
  schema_version: z.int(),
  status: z.enum([
    "pending",
    "processing",
    "dispatched",
    "failed",
    "dead_letter",
  ]),
  dispatch_attempts: z.int(),
  next_attempt_at: z.string(),
  last_error_code: z.string().nullable(),
  last_error_message: z.string().nullable(),
  event_ids: z.array(z.string()),
  context: z.record(
    z.string(),
    z.union([z.string(), z.number(), z.boolean(), z.null()]),
  ),
  dispatched_at: z.string().nullable(),
  dead_letter_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  lease_expires_at: z.string().nullable(),
  max_attempts: z.int(),
});

type Stored = z.infer<typeof requestSchema>;

const answerSchema = z.looseObject({
  outcome: z.enum(["recorded", "unchanged", "unknown_anchor"]),
  request: requestSchema.optional(),
  tenant_id: z.string().optional(),
  request_id: z.string().nullable().optional(),
});

type Start = { status: Status; attempts: number; eventIds?: string[] };

type Failure = { code?: string; message?: string };

const accepted = (eventIds: string[] | null = ["evt-a", "evt-b"]): Outcome => ({
  dispatched: true,
  eventIds,
});

const refused = (
  message: string | null = "executor refused",
  backoff: number | null = 60,
): Outcome => ({
  dispatched: false,
  code: "workflow_dispatch_failed",
  message,
  backoff,
});

const argsOf = (id: string | null, outcome: Outcome) => [
  id,
  outcome.dispatched,
  outcome.eventIds ?? null,
  outcome.code ?? null,
  outcome.message ?? null,
  outcome.backoff ?? null,
  outcome.attemptAlreadyCounted === undefined
    ? false
    : outcome.attemptAlreadyCounted,
];

const failureOf = (error: unknown): Failure => {
  const { code, message } = z
    .object({ code: z.string().optional(), message: z.string().optional() })
    .parse(error);

  return { code, message };
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "the dispatch outcome command counts every outcome once (real stack, #3013)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const opened: Client[] = [];
    let fx: Fixture;
    let key = 0;

    async function session() {
      const client = new Client({ connectionString: ADMIN_URL });
      await client.connect();
      opened.push(client);

      return client;
    }

    async function closeSessions() {
      await Promise.all(
        opened.splice(0).map((client) =>
          client
            .query("ROLLBACK")
            .catch(() => undefined)
            .then(() => client.end())
            .catch(() => undefined),
        ),
      );
    }

    async function asRole<T>(
      client: Client,
      name: string,
      run: () => Promise<T>,
      isolation = "READ COMMITTED",
    ) {
      await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);

      try {
        await client.query(`SET LOCAL ROLE ${name}`);
        const value = await run();
        await client.query("COMMIT");

        return value;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }

    const record = (id: string | null, outcome: Outcome, client = db) =>
      asRole(client, "service_role", async () =>
        answerSchema.parse(
          readColumn(
            (await client.query(CALL, argsOf(id, outcome))).rows[0],
            "answer",
          ),
        ),
      );

    const refusal = async <T>(run: () => Promise<T>) => {
      const pending = run();

      try {
        await pending;

        return { code: "none", message: "the call was accepted" };
      } catch (error) {
        return failureOf(error);
      }
    };

    async function stored(id: string) {
      return requestSchema.parse(
        readColumn(
          (
            await db.query(
              `SELECT to_jsonb(r) AS row FROM ${TABLE} AS r WHERE id = $1`,
              [id],
            )
          ).rows[0],
          "row",
        ),
      );
    }

    async function seedRequest(start: Start, tenant = fx.A.tenant) {
      key += 1;

      const id = readRowId(
        (
          await db.query(
            `INSERT INTO ${TABLE}
             (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key)
           VALUES ($1, 'giving', 'issue-3013/outcome', 'dispatch_outcome_fixture', $2, $3)
           RETURNING id`,
            [tenant, `subject-${key}`, `issue-3013-${process.pid}-${key}`],
          )
        ).rows[0],
      );

      await db.query(
        `UPDATE ${TABLE}
            SET status = $2,
                dispatch_attempts = $3,
                event_ids = $4::text[],
                dispatched_at = CASE WHEN $2 = 'dispatched' THEN now() END,
                dead_letter_at = CASE WHEN $2 = 'dead_letter' THEN now() END,
                lease_expires_at = CASE WHEN $2 = 'processing' THEN now() + interval '5 minutes' END,
                last_error_code = CASE WHEN $2 IN ('failed', 'dead_letter') THEN 'workflow_dispatch_failed' END,
                last_error_message = CASE WHEN $2 IN ('failed', 'dead_letter') THEN 'earlier refusal' END
          WHERE id = $1`,
        [id, start.status, start.attempts, start.eventIds ?? []],
      );

      return id;
    }

    const databaseClock = async () =>
      Date.parse(
        z
          .date()
          .parse(
            readColumn(
              (await db.query("SELECT clock_timestamp() AS at")).rows[0],
              "at",
            ),
          )
          .toISOString(),
      );

    const pidOf = async (client: Client) =>
      readInteger(
        readColumn(
          (await client.query("SELECT pg_backend_pid() AS pid")).rows[0],
          "pid",
        ),
      );

    async function waitsOnALock(client: Client) {
      const pid = await pidOf(client);

      return async () => {
        for (let tries = 0; tries < 200; tries += 1) {
          const blockers = readBlockingPids(
            readColumn(
              (await db.query("SELECT pg_blocking_pids($1) AS pids", [pid]))
                .rows[0],
              "pids",
            ),
          );

          if (blockers.length > 0) {
            return true;
          }

          await new Promise((resolve) => {
            setTimeout(resolve, 25);
          });
        }

        return false;
      };
    }

    async function behindAWriter(
      id: string,
      holderSql: string,
      outcome: Outcome,
      ending: "COMMIT" | "ROLLBACK" = "COMMIT",
    ) {
      const holder = await session();
      const caller = await session();
      const blocked = await waitsOnALock(caller);
      await holder.query("BEGIN");
      await holder.query(holderSql, [id]);
      const pending = record(id, outcome, caller);
      const waited = await blocked();
      const releasedAt = await databaseClock();
      await holder.query(ending);

      return { waited, releasedAt, answer: await pending };
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");

      try {
        fx = await seedTwoTenants(db);
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    });

    afterAll(async () => {
      try {
        await closeSessions();
        await db.query("ROLLBACK").catch(() => undefined);

        if (fx !== undefined) {
          await db.query(
            `DELETE FROM ${TABLE} WHERE tenant_id = ANY($1::uuid[])`,
            [[fx.A.tenant, fx.B.tenant]],
          );
          await removeTwoTenants(db, fx);
        }
      } finally {
        await db.end();
      }
    });

    describe("catalog", () => {
      it("is one guarded command owned by the guard and one invoker wrapper, each with an empty search path", async () => {
        const functions = (
          await db.query(
            `SELECT p.oid::regprocedure::text AS signature,
                    r.rolname AS owner,
                    p.prosecdef AS definer,
                    p.provolatile AS volatility,
                    p.prorettype::regtype::text AS returns,
                    p.proconfig AS config
               FROM pg_proc AS p
               JOIN pg_roles AS r ON r.oid = p.proowner
              WHERE p.proname = $1
              ORDER BY 1`,
            [COMMAND],
          )
        ).rows;

        expect(functions).toEqual([
          {
            signature: `${COMMAND}(uuid,boolean,text[],text,text,integer,boolean)`,
            owner: "postgres",
            definer: false,
            volatility: "v",
            returns: "jsonb",
            config: ['search_path=""'],
          },
          {
            signature: GUARDED,
            owner: "tenant_guard",
            definer: true,
            volatility: "v",
            returns: "jsonb",
            config: ['search_path=""'],
          },
        ]);
      });

      it("may be executed by service_role and by no other role", async () => {
        const grants = (
          await db.query(
            `SELECT f.signature,
                    has_function_privilege('anon', f.signature, 'EXECUTE') AS anon,
                    has_function_privilege('authenticated', f.signature, 'EXECUTE') AS authenticated,
                    has_function_privilege('service_role', f.signature, 'EXECUTE') AS service_role,
                    (SELECT array_agg(
                              COALESCE(g.rolname::text, 'PUBLIC')
                              ORDER BY COALESCE(g.rolname::text, 'PUBLIC'))
                       FROM pg_proc AS p
                       CROSS JOIN LATERAL aclexplode(p.proacl) AS a
                       LEFT JOIN pg_roles AS g ON g.oid = a.grantee
                      WHERE p.oid = f.signature::regprocedure
                        AND a.privilege_type = 'EXECUTE'
                        AND a.grantee <> p.proowner) AS grantees
               FROM unnest($1::text[]) AS f(signature)
              ORDER BY 1`,
            [[WRAPPER, GUARDED]],
          )
        ).rows;

        expect(grants).toEqual(
          [WRAPPER, GUARDED].sort().map((signature) => ({
            signature,
            anon: false,
            authenticated: false,
            service_role: true,
            grantees: ["service_role"],
          })),
        );
      });

      it.each(["anon", "authenticated"])(
        "refuses %s on the wrapper and on the guarded command",
        async (name) => {
          const id = await seedRequest({ status: "pending", attempts: 0 });

          const viaWrapper = await refusal(() =>
            asRole(db, name, () => db.query(CALL, argsOf(id, accepted()))),
          );

          const direct = await refusal(() =>
            asRole(db, name, () =>
              db.query(
                `SELECT tenant_guard.${COMMAND}($1::uuid, $2::uuid, true, NULL, NULL, NULL, NULL, false)`,
                [fx.A.tenant, id],
              ),
            ),
          );

          expect(viaWrapper.code).toBe("42501");
          expect(direct.code).toBe("42501");
          await expect(stored(id)).resolves.toMatchObject({
            status: "pending",
            dispatch_attempts: 0,
          });
        },
      );

      it("lets the guard update the ten columns a ledger command writes and no other", async () => {
        const privileges = readRow(
          (
            await db.query(
              `SELECT has_table_privilege('tenant_guard', $1, 'UPDATE') AS whole_table,
                    has_table_privilege('tenant_guard', $1, 'SELECT') AS reads,
                    has_table_privilege('tenant_guard', $1, 'INSERT') AS inserts,
                    has_table_privilege('tenant_guard', $1, 'DELETE') AS deletes,
                    (SELECT array_agg(a.attname::text ORDER BY a.attname::text COLLATE "C")
                       FROM pg_attribute AS a
                      WHERE a.attrelid = $1::regclass
                        AND a.attnum > 0
                        AND NOT a.attisdropped
                        AND has_column_privilege('tenant_guard', $1, a.attname, 'UPDATE')) AS columns`,
              [TABLE],
            )
          ).rows[0],
        );

        expect(privileges).toEqual({
          whole_table: false,
          reads: true,
          inserts: false,
          deletes: false,
          columns: [...LEDGER_COLUMNS].sort(),
        });
      });

      it.each([
        ["tenant_id", "$2::uuid"],
        ["idempotency_key", "$2::text"],
        ["subject_id", "$2::text"],
        ["workflow_name", "$2::text"],
        ["context", "jsonb_build_object('moved', $2::text)"],
        ["max_attempts", "length($2::text)"],
      ])(
        "refuses the guard a write to %s, the request's own organization included",
        async (column, value) => {
          const id = await seedRequest({ status: "pending", attempts: 0 });
          const before = await stored(id);

          const denied = await refusal(() =>
            asRole(db, "tenant_guard", () =>
              db.query(
                `UPDATE ${TABLE} SET ${column} = ${value} WHERE id = $1`,
                [id, fx.B.tenant],
              ),
            ),
          );

          expect(denied.code).toBe("42501");
          await expect(stored(id)).resolves.toEqual(before);
        },
      );
    });

    describe("what one outcome writes, against the oracle's in-memory table", () => {
      const starts: Start[] = [
        { status: "pending", attempts: 0 },
        { status: "failed", attempts: 3 },
        { status: "dead_letter", attempts: 10 },
        { status: "dispatched", attempts: 2, eventIds: ["evt-first"] },
        { status: "processing", attempts: 1 },
      ];

      const outcomes: [string, Outcome][] = [
        ["an acceptance with two event ids", accepted()],
        ["an acceptance with no event id", accepted([])],
        ["an acceptance whose event ids are null", accepted(null)],
        ["a refusal backed off sixty seconds", refused()],
        ["a refusal with no message and no backoff", refused(null, 0)],
        ["a refusal backed off a day", refused("executor refused", 86_400)],
        [
          "a refusal with an empty list of event ids",
          { ...refused(), eventIds: [] },
        ],
      ];

      const cases = starts.flatMap((start) =>
        outcomes.map(
          ([name, outcome]) =>
            [
              `${start.status} at ${start.attempts}`,
              name,
              start,
              outcome,
            ] as const,
        ),
      );

      async function modelled(start: Start, outcome: Outcome) {
        const table = new WorkflowLedgerTable();
        table.now = "2026-12-06T00:00:00.000Z";

        const seeded = table.seedStored({
          tenantId: fx.A.tenant,
          productArea: "giving",
          workflowName: "issue-3013/outcome",
          subject: { type: "dispatch_outcome_fixture", id: "subject" },
          idempotencyKey: "issue-3013-model",
          context: {},
        });

        const row = table.rows[0];

        if (row === undefined) {
          throw new TypeError("Missing row");
        }

        const earlier = "2026-12-05T00:00:00.000Z";

        const refusedBefore =
          start.status === "failed" || start.status === "dead_letter";

        Object.assign(row, {
          status: start.status,
          dispatch_attempts: start.attempts,
          event_ids: start.eventIds ?? [],
          dispatched_at: start.status === "dispatched" ? earlier : null,
          dead_letter_at: start.status === "dead_letter" ? earlier : null,
          last_error_code: refusedBefore ? "workflow_dispatch_failed" : null,
          last_error_message: refusedBefore ? "earlier refusal" : null,
          next_attempt_at: earlier,
          updated_at: earlier,
        });
        const before = structuredClone(row);

        const result = await table.client().rpc(COMMAND, {
          p_request_id: seeded.id,
          p_dispatched: outcome.dispatched,
          p_event_ids: outcome.eventIds ?? null,
          p_error_code: outcome.code ?? null,
          p_error_message: outcome.message ?? null,
          p_retry_backoff_seconds: outcome.backoff ?? null,
          p_attempt_already_counted:
            outcome.attemptAlreadyCounted === undefined
              ? false
              : outcome.attemptAlreadyCounted,
        });

        const answer = {
          error: result.error,
          data: answerSchema
            .pick({ outcome: true })
            .nullable()
            .parse(result.data),
        };

        return { answer, before, after: row, calledAt: Date.parse(table.now) };
      }

      function effect(
        before: {
          next_attempt_at: string;
          updated_at: string;
          dispatched_at: string | null;
          dead_letter_at: string | null;
        },
        after: Stored | FixtureRow,
      ) {
        return {
          status: after.status,
          dispatch_attempts: after.dispatch_attempts,
          event_ids: after.event_ids,
          last_error_code: after.last_error_code,
          last_error_message: after.last_error_message,
          delivery_stamped: after.dispatched_at !== before.dispatched_at,
          parking_kept: after.dead_letter_at === before.dead_letter_at,
          touched: after.updated_at !== before.updated_at,
          backoff_moved: after.next_attempt_at !== before.next_attempt_at,
        };
      }

      it.each(cases)(
        "a request %s takes %s exactly as the table models it",
        async (_from, _what, start, outcome) => {
          const id = await seedRequest(start);
          const before = await stored(id);
          const calledAt = await databaseClock();

          const answer = await record(id, outcome);
          const returnedAt = await databaseClock();
          const after = await stored(id);
          const model = await modelled(start, outcome);

          expect(model.answer.error).toBeNull();
          expect(answer.outcome).toBe(model.answer.data?.outcome);
          expect(answer.tenant_id).toBe(fx.A.tenant);
          expect(answer.request).toEqual(after);
          const expectedEffect = effect(model.before, model.after);
          expect(effect(before, after)).toEqual(expectedEffect);

          const dispatchTime = (value: string | null) =>
            value === null ? Number.NEGATIVE_INFINITY : Date.parse(value);

          const stamped = dispatchTime(after.dispatched_at);
          const previousStamp = dispatchTime(before.dispatched_at);

          expect(stamped).toBeGreaterThanOrEqual(
            expectedEffect.delivery_stamped ? calledAt : previousStamp,
          );
          expect(stamped).toBeLessThanOrEqual(
            expectedEffect.delivery_stamped ? returnedAt : previousStamp,
          );

          const expectedBackoffMs =
            Date.parse(model.after.next_attempt_at) - model.calledAt;

          const due = Date.parse(after.next_attempt_at);
          const previousDue = Date.parse(before.next_attempt_at);

          expect(due).toBeGreaterThanOrEqual(
            expectedEffect.backoff_moved
              ? calledAt + expectedBackoffMs
              : previousDue,
          );
          expect(due).toBeLessThanOrEqual(
            expectedEffect.backoff_moved
              ? returnedAt + expectedBackoffMs
              : previousDue,
          );

          const unchanged = {
            id: before.id,
            tenant_id: before.tenant_id,
            idempotency_key: before.idempotency_key,
            subject_id: before.subject_id,
            context: before.context,
            created_at: before.created_at,
            lease_expires_at: before.lease_expires_at,
            max_attempts: before.max_attempts,
          };

          expect(after).toMatchObject(unchanged);
          expect(after).toEqual(
            answer.outcome === "unchanged"
              ? before
              : {
                  ...answer.request,
                  ...unchanged,
                  status: model.after.status,
                  dispatch_attempts: model.after.dispatch_attempts,
                  event_ids: model.after.event_ids,
                  last_error_code: model.after.last_error_code,
                  last_error_message: model.after.last_error_message,
                },
          );
        },
      );

      const refusedArguments: [string, Outcome][] = [
        ["neither accepted nor refused", { dispatched: null }],
        [
          "accepted with an error code",
          {
            dispatched: true,
            eventIds: ["evt-a"],
            code: "workflow_dispatch_failed",
          },
        ],
        [
          "accepted with an error message",
          { dispatched: true, eventIds: ["evt-a"], message: "stray" },
        ],
        [
          "accepted with a retry backoff",
          { dispatched: true, eventIds: ["evt-a"], backoff: 60 },
        ],
        [
          "accepted with a null among its event ids",
          { dispatched: true, eventIds: ["evt-a", null] },
        ],
        [
          "accepted with event ids in nested lists",
          { dispatched: true, eventIds: [["evt-a"], ["evt-b"]] },
        ],
        ["refused with event ids", { ...refused(), eventIds: ["evt-a"] }],
        ["refused with a null event id", { ...refused(), eventIds: [null] }],
        ["refused without an error code", { ...refused(), code: null }],
        ["refused with a blank error code", { ...refused(), code: "   " }],
        [
          "refused with an error code of tabs and line breaks",
          { ...refused(), code: " \t\n\r\f\v" },
        ],
        ["refused without a backoff", refused("executor refused", null)],
        ["refused with a negative backoff", refused("executor refused", -1)],
        [
          "refused with a backoff over a day",
          refused("executor refused", 86_401),
        ],
        [
          "missing its attempt-counted flag",
          { ...refused(), attemptAlreadyCounted: null },
        ],
      ];

      it.each(refusedArguments)(
        "refuses an outcome that is %s with 22023, as the table does, and writes nothing",
        async (_what, outcome) => {
          const id = await seedRequest({ status: "failed", attempts: 3 });
          const before = await stored(id);

          const real = await refusal(() => record(id, outcome));

          const model = await modelled(
            { status: "failed", attempts: 3 },
            outcome,
          );

          expect(real.code).toBe("22023");
          expect(model.answer.error).toEqual({
            code: real.code,
            message: real.message,
          });
          expect(model.after).toEqual(model.before);
          await expect(stored(id)).resolves.toEqual(before);
        },
      );

      it("answers unknown_anchor for a request that does not exist, before it reads the outcome", async () => {
        const model = new WorkflowLedgerTable().client();

        await expect(record(UNKNOWN_REQUEST, accepted())).resolves.toEqual({
          outcome: "unknown_anchor",
          request_id: UNKNOWN_REQUEST,
        });
        await expect(
          record(UNKNOWN_REQUEST, { dispatched: null }),
        ).resolves.toEqual({
          outcome: "unknown_anchor",
          request_id: UNKNOWN_REQUEST,
        });
        await expect(record(null, refused())).resolves.toEqual({
          outcome: "unknown_anchor",
          request_id: null,
        });

        const answer = await model.rpc(
          COMMAND,
          rpcArgs(COMMAND, {
            p_request_id: UNKNOWN_REQUEST,
            p_dispatched: null,
            p_event_ids: null,
            p_error_code: null,
            p_error_message: null,
            p_retry_backoff_seconds: null,
          }),
        );

        expect(answer.data).toEqual({
          outcome: "unknown_anchor",
          request_id: UNKNOWN_REQUEST,
        });
      });

      it.each([
        [
          "an acceptance at the largest count an integer holds",
          2_147_483_647,
          accepted(),
          "22003",
        ],
        [
          "a refusal whose backoff no interval holds",
          200_000_000,
          refused("executor refused", 86_400),
          "22008",
        ],
      ] as const)(
        "refuses %s rather than wrap, and writes nothing",
        async (_what, attempts, outcome, code) => {
          const id = await seedRequest({ status: "failed", attempts });
          const before = await stored(id);

          const stopped = await refusal(() => record(id, outcome));

          expect(stopped.code).toBe(code);
          await expect(stored(id)).resolves.toEqual(before);
        },
      );

      it("refuses an already-counted outcome when the request has zero recorded attempts, as the table does", async () => {
        const id = await seedRequest({ status: "pending", attempts: 0 });
        const before = await stored(id);

        const outcome: Outcome = {
          ...refused(),
          attemptAlreadyCounted: true,
        };

        const real = await refusal(() => record(id, outcome));

        const model = await modelled(
          { status: "pending", attempts: 0 },
          outcome,
        );

        expect(real).toEqual({
          code: "22023",
          message: "An already-counted dispatch requires a recorded attempt",
        });
        expect(model.answer.error).toEqual(real);
        expect(model.after).toEqual(model.before);
        await expect(stored(id)).resolves.toEqual(before);
      });

      it("keeps dispatch_attempts exact across ten start-fenced inbound-resume refusals with 60s * n backoff and on acceptance", async () => {
        const refusedId = await seedRequest({ status: "pending", attempts: 0 });

        for (let attempt = 1; attempt <= 10; attempt += 1) {
          await db.query(
            `UPDATE ${TABLE}
                SET dispatch_attempts = dispatch_attempts + 1
              WHERE id = $1 AND dispatch_attempts = $2`,
            [refusedId, attempt - 1],
          );
          const calledAt = await databaseClock();

          const answer = await record(refusedId, {
            ...refused(),
            attemptAlreadyCounted: true,
          });

          const returnedAt = await databaseClock();
          const row = await stored(refusedId);

          expect(answer.outcome).toBe("recorded");
          expect(row).toMatchObject({
            status: "failed",
            dispatch_attempts: attempt,
            last_error_code: "workflow_dispatch_failed",
            last_error_message: "executor refused",
          });
          const due = Date.parse(row.next_attempt_at);
          expect(due).toBeGreaterThanOrEqual(calledAt + 60_000 * attempt);
          expect(due).toBeLessThanOrEqual(returnedAt + 60_000 * attempt);
        }

        const acceptedId = await seedRequest({
          status: "pending",
          attempts: 0,
        });

        await db.query(
          `UPDATE ${TABLE} SET dispatch_attempts = 1 WHERE id = $1`,
          [acceptedId],
        );

        const acceptedAnswer = await record(acceptedId, {
          ...accepted(["evt-resume-1"]),
          attemptAlreadyCounted: true,
        });

        expect(acceptedAnswer.outcome).toBe("recorded");
        await expect(stored(acceptedId)).resolves.toMatchObject({
          status: "dispatched",
          dispatch_attempts: 1,
          event_ids: ["evt-resume-1"],
        });

        const defaultId = await seedRequest({ status: "pending", attempts: 0 });

        const sixArgAnswer = await asRole(db, "service_role", async () =>
          answerSchema.parse(
            readColumn(
              (
                await db.query(
                  `SELECT public.${COMMAND}($1::uuid, true, ARRAY['evt-six'], NULL, NULL, NULL) AS answer`,
                  [defaultId],
                )
              ).rows[0],
              "answer",
            ),
          ),
        );

        expect(sixArgAnswer.outcome).toBe("recorded");
        await expect(stored(defaultId)).resolves.toMatchObject({
          status: "dispatched",
          dispatch_attempts: 1,
          event_ids: ["evt-six"],
        });
      });
    });

    describe("organization and transaction boundaries", () => {
      it("refuses the guarded command a request of another organization and leaves it untouched", async () => {
        const id = await seedRequest({ status: "pending", attempts: 0 });

        const crossed = await refusal(() =>
          asRole(db, "service_role", () =>
            db.query(
              `SELECT tenant_guard.${COMMAND}($1::uuid, $2::uuid, true, ARRAY['evt-a'], NULL, NULL, NULL, false)`,
              [fx.B.tenant, id],
            ),
          ),
        );

        expect(crossed).toEqual(NOT_FOUND);
        await expect(stored(id)).resolves.toMatchObject({
          status: "pending",
          dispatch_attempts: 0,
          event_ids: [],
        });
      });

      it("echoes the organization the request belongs to", async () => {
        const a = await seedRequest({ status: "pending", attempts: 0 });

        const b = await seedRequest(
          { status: "pending", attempts: 0 },
          fx.B.tenant,
        );

        expect((await record(a, accepted())).tenant_id).toBe(fx.A.tenant);
        expect((await record(b, refused())).tenant_id).toBe(fx.B.tenant);
        expect((await stored(a)).tenant_id).toBe(fx.A.tenant);
        expect((await stored(b)).tenant_id).toBe(fx.B.tenant);
      });

      it.each(["REPEATABLE READ", "SERIALIZABLE"])(
        "refuses to record inside a %s transaction and writes nothing",
        async (isolation) => {
          const id = await seedRequest({ status: "failed", attempts: 2 });
          const before = await stored(id);

          const stopped = await refusal(() =>
            asRole(
              db,
              "service_role",
              () => db.query(CALL, argsOf(id, refused())),
              isolation,
            ),
          );

          expect(stopped).toEqual({
            code: "25001",
            message: "read_committed_required",
          });
          await expect(stored(id)).resolves.toEqual(before);
        },
      );

      it("refuses non-READ-COMMITTED before argument checks and refuses bad arguments before reading the request row", async () => {
        const direct = (isolation: string) =>
          asRole(
            db,
            "service_role",
            () =>
              db.query(
                `SELECT tenant_guard.${COMMAND}($1::uuid, $2::uuid, NULL::boolean, NULL::text[], NULL::text, NULL::text, NULL::integer, false::boolean)`,
                [fx.A.tenant, UNKNOWN_REQUEST],
              ),
            isolation,
          );

        await expect(refusal(() => direct("REPEATABLE READ"))).resolves.toEqual(
          {
            code: "25001",
            message: "read_committed_required",
          },
        );
        await expect(refusal(() => direct("READ COMMITTED"))).resolves.toEqual({
          code: "22023",
          message: "A dispatch outcome is accepted or refused",
        });
      });
    });

    describe("other writers on the same request", () => {
      afterEach(closeSessions);

      it("waits for a writer that holds the request and counts on top of what that writer committed", async () => {
        const id = await seedRequest({ status: "pending", attempts: 0 });

        const { waited, answer } = await behindAWriter(
          id,
          `UPDATE ${TABLE} SET status = 'failed', dispatch_attempts = dispatch_attempts + 4 WHERE id = $1`,
          refused(),
        );

        expect(waited).toBe(true);
        expect(answer.outcome).toBe("recorded");
        expect(answer.request?.dispatch_attempts).toBe(5);
        await expect(stored(id)).resolves.toMatchObject({
          status: "failed",
          dispatch_attempts: 5,
        });
      });

      it.each([
        ["a delivery", accepted(), "dispatched_at", 0],
        ["a refusal's next attempt", refused(), "next_attempt_at", 60_000],
      ] as const)(
        "stamps %s with the clock read once the request is held, not when the call began",
        async (_what, outcome, column, backoff) => {
          const id = await seedRequest({ status: "pending", attempts: 0 });

          const { waited, releasedAt, answer } = await behindAWriter(
            id,
            `SELECT 1 FROM ${TABLE} WHERE id = $1 FOR UPDATE`,
            outcome,
          );

          expect(waited).toBe(true);
          expect(answer.outcome).toBe("recorded");
          expect(
            Date.parse((await stored(id))[column] ?? ""),
          ).toBeGreaterThanOrEqual(releasedAt + backoff);
        },
      );

      it("holds the request with a lock that keeps another writer out and lets a reference to it in", async () => {
        const id = await seedRequest({ status: "pending", attempts: 0 });
        const caller = await session();
        const other = await session();

        const lockAs = async (strength: string) =>
          (
            await refusal(() =>
              other.query(
                `SELECT 1 FROM ${TABLE} WHERE id = $1 FOR ${strength} NOWAIT`,
                [id],
              ),
            )
          ).code;

        await caller.query("BEGIN");
        await caller.query("SET LOCAL ROLE service_role");
        await caller.query(CALL, argsOf(id, refused()));

        await expect(lockAs("KEY SHARE")).resolves.toBe("none");
        await expect(lockAs("NO KEY UPDATE")).resolves.toBe("55P03");
      });

      it.each([
        [
          "a refusal",
          refused(),
          "delivered",
          "dispatched",
          "unchanged",
          1,
          ["evt-other"],
        ],
        [
          "an acceptance",
          accepted(),
          "delivered",
          "dispatched",
          "unchanged",
          1,
          ["evt-other"],
        ],
        ["a refusal", refused(), "parked", "dead_letter", "unchanged", 1, []],
        [
          "an acceptance",
          accepted(),
          "parked",
          "dispatched",
          "recorded",
          2,
          ["evt-a", "evt-b"],
        ],
        ["a refusal", refused(), "leased", "processing", "unchanged", 1, []],
        [
          "an acceptance",
          accepted(),
          "leased",
          "processing",
          "unchanged",
          1,
          [],
        ],
      ] as const)(
        "%s that waited behind a writer obeys the request it finds %s",
        async (_own, outcome, found, status, expected, attempts, eventIds) => {
          const id = await seedRequest({ status: "pending", attempts: 0 });

          const moves = {
            delivered: `UPDATE ${TABLE} SET status = 'dispatched', dispatch_attempts = 1, event_ids = ARRAY['evt-other'], dispatched_at = now() WHERE id = $1`,
            parked: `UPDATE ${TABLE} SET status = 'dead_letter', dispatch_attempts = 1, dead_letter_at = now() WHERE id = $1`,
            leased: `UPDATE ${TABLE} SET status = 'processing', dispatch_attempts = 1, lease_expires_at = now() + interval '5 minutes' WHERE id = $1`,
          };

          const { waited, answer } = await behindAWriter(
            id,
            moves[found],
            outcome,
          );

          expect(waited).toBe(true);
          expect(answer.outcome).toBe(expected);
          expect(answer.request).toEqual(await stored(id));
          await expect(stored(id)).resolves.toMatchObject({
            status,
            dispatch_attempts: attempts,
            event_ids: eventIds,
          });
        },
      );

      it("refuses a request that is deleted while the call waits, as the lane's other commands do", async () => {
        const id = await seedRequest({ status: "pending", attempts: 0 });
        const holder = await session();
        const caller = await session();
        const blocked = await waitsOnALock(caller);

        await holder.query("BEGIN");
        await holder.query(`DELETE FROM ${TABLE} WHERE id = $1`, [id]);
        const pending = refusal(() => record(id, accepted(), caller));
        const waited = await blocked();
        await holder.query("COMMIT");

        expect(waited).toBe(true);
        await expect(pending).resolves.toEqual(NOT_FOUND);
        expect(
          readInteger(
            readColumn(
              (
                await db.query(
                  `SELECT count(*)::int AS n FROM ${TABLE} WHERE id = $1`,
                  [id],
                )
              ).rows[0],
              "n",
            ),
          ),
        ).toBe(0);
      });

      it("records a request whose deletion is rolled back while the call waits", async () => {
        const id = await seedRequest({ status: "pending", attempts: 0 });

        const { waited, answer } = await behindAWriter(
          id,
          `DELETE FROM ${TABLE} WHERE id = $1`,
          accepted(["evt-kept"]),
          "ROLLBACK",
        );

        expect(waited).toBe(true);
        expect(answer.outcome).toBe("recorded");
        await expect(stored(id)).resolves.toMatchObject({
          status: "dispatched",
          dispatch_attempts: 1,
          event_ids: ["evt-kept"],
        });
      });

      it("counts twenty refusals sent at once as twenty, each on a different count and each due a backoff or more after the one before", async () => {
        const id = await seedRequest({ status: "pending", attempts: 0 });

        const senders = await Promise.all(
          Array.from({ length: 20 }, () => session()),
        );

        const answers = await Promise.all(
          senders.map((sender) => record(id, refused(), sender)),
        );

        const counts = answers
          .map((answer) => answer.request?.dispatch_attempts ?? 0)
          .sort((a, b) => a - b);

        const last = answers.find(
          (answer) => answer.request?.dispatch_attempts === 20,
        );

        const dues = [...answers]
          .sort(
            (a, b) =>
              (a.request?.dispatch_attempts ?? 0) -
              (b.request?.dispatch_attempts ?? 0),
          )
          .map((answer) => Date.parse(answer.request?.next_attempt_at ?? ""));

        const final = await stored(id);
        expect(answers.map((answer) => answer.outcome)).toEqual(
          Array.from({ length: 20 }, () => "recorded"),
        );
        expect(counts).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
        expect(
          Math.min(...dues.slice(1).map((due, i) => due - (dues[i] ?? 0))),
        ).toBeGreaterThanOrEqual(60_000);
        expect(final).toMatchObject({
          status: "failed",
          dispatch_attempts: 20,
        });
        expect(final).toEqual(last?.request);
      });

      it("records one delivery among twelve refusals sent at once and counts every outcome it recorded", async () => {
        const id = await seedRequest({ status: "failed", attempts: 2 });

        const senders = await Promise.all(
          Array.from({ length: 13 }, () => session()),
        );

        const answers = await Promise.all(
          senders.map((sender, index) =>
            record(id, index === 6 ? accepted(["evt-won"]) : refused(), sender),
          ),
        );

        const recorded = answers.filter(
          (answer) => answer.outcome === "recorded",
        );

        const final = await stored(id);
        expect(answers[6]?.outcome).toBe("recorded");
        expect(answers[6]?.request).toMatchObject({
          status: "dispatched",
          event_ids: ["evt-won"],
        });
        expect(final).toMatchObject({
          status: "dispatched",
          event_ids: ["evt-won"],
          dispatch_attempts: 2 + recorded.length,
          last_error_code: null,
          last_error_message: null,
        });
        expect(
          recorded
            .map((answer) => answer.request?.dispatch_attempts ?? 0)
            .sort((a, b) => a - b),
        ).toEqual(recorded.map((_, i) => 3 + i));

        for (const answer of answers.filter(
          (item) => item.outcome === "unchanged",
        )) {
          expect(answer.request).toMatchObject({
            status: "dispatched",
            event_ids: ["evt-won"],
          });
        }
      });

      it("keeps the first of two deliveries sent at once", async () => {
        const id = await seedRequest({ status: "pending", attempts: 0 });
        const [first, second] = [await session(), await session()];

        const answers = await Promise.all([
          record(id, accepted(["evt-one"]), first),
          record(id, accepted(["evt-two"]), second),
        ]);

        const winner = answers.find((answer) => answer.outcome === "recorded");
        const final = await stored(id);
        expect(answers.map((answer) => answer.outcome).sort()).toEqual([
          "recorded",
          "unchanged",
        ]);
        expect(final).toMatchObject({
          status: "dispatched",
          dispatch_attempts: 1,
        });
        expect(final.event_ids).toEqual(winner?.request?.event_ids);

        for (const answer of answers) {
          expect(answer.request).toEqual(final);
        }
      });

      it("meets the recovery scan's dead-letter write in either order without a deadlock", async () => {
        const first = await seedRequest({ status: "failed", attempts: 10 });
        const second = await seedRequest({ status: "failed", attempts: 10 });

        const scanWrite = `UPDATE ${TABLE} SET status = 'dead_letter', dead_letter_at = now()
                            WHERE id = ANY($1::uuid[]) AND status IN ('pending', 'failed')`;

        const scan = await session();
        const sender = await session();

        const senderWaits = await waitsOnALock(sender);
        await scan.query("BEGIN");
        await scan.query(scanWrite, [[first]]);
        const late = record(first, refused(), sender);
        const waited = await senderWaits();
        await scan.query("COMMIT");
        const lateAnswer = await late;

        const scanWaits = await waitsOnALock(scan);
        await sender.query("BEGIN");
        await sender.query("SET LOCAL ROLE service_role");

        const early = answerSchema.parse(
          readColumn(
            (await sender.query(CALL, argsOf(second, accepted(["evt-late"]))))
              .rows[0],
            "answer",
          ),
        );

        const third = await seedRequest({ status: "failed", attempts: 10 });
        const parking = scan.query(scanWrite, [[third, second]]);
        const scanWaited = await scanWaits();
        await sender.query("COMMIT");
        await parking;

        expect(waited).toBe(true);
        expect(lateAnswer.outcome).toBe("unchanged");
        await expect(stored(first)).resolves.toMatchObject({
          status: "dead_letter",
          dispatch_attempts: 10,
        });
        expect(scanWaited).toBe(true);
        expect(early.outcome).toBe("recorded");
        await expect(stored(second)).resolves.toMatchObject({
          status: "dispatched",
          dispatch_attempts: 11,
          event_ids: ["evt-late"],
        });
        await expect(stored(third)).resolves.toMatchObject({
          status: "dead_letter",
        });
      });
    });

    describe("the lease commands on the narrowed grant (#2776)", () => {
      const lease = async (sql: string, params: unknown[]) =>
        await asRole(db, "service_role", async () =>
          readRow(readColumn((await db.query(sql, params)).rows[0], "answer")),
        );

      it("still claims a request, completes it, and records a failure on another", async () => {
        const delivered = await seedRequest({ status: "pending", attempts: 0 });

        const refusedOne = await seedRequest({
          status: "pending",
          attempts: 0,
        });

        const claimed = await lease(
          "SELECT public.claim_workflow_dispatch_request($1::uuid, 300) AS answer",
          [delivered],
        );

        const completed = await lease(
          "SELECT public.complete_workflow_dispatch_request($1::uuid, $2::integer, ARRAY['evt-leased']) AS answer",
          [delivered, claimed.attempt],
        );

        const claimedToo = await lease(
          "SELECT public.claim_workflow_dispatch_request($1::uuid, 300) AS answer",
          [refusedOne],
        );

        const failed = await lease(
          "SELECT public.record_workflow_dispatch_failure($1::uuid, $2::integer, 'workflow_dispatch_failed', 'executor refused', true, 60) AS answer",
          [refusedOne, claimedToo.attempt],
        );

        expect(claimed).toMatchObject({ claimed: true, attempt: 1 });
        expect(completed.tenant_id).toBe(fx.A.tenant);
        await expect(stored(delivered)).resolves.toMatchObject({
          status: "dispatched",
          dispatch_attempts: 1,
          event_ids: ["evt-leased"],
          lease_expires_at: null,
        });
        expect(claimedToo).toMatchObject({ claimed: true, attempt: 1 });
        expect(failed.tenant_id).toBe(fx.A.tenant);
        await expect(stored(refusedOne)).resolves.toMatchObject({
          status: "failed",
          dispatch_attempts: 1,
          last_error_code: "workflow_dispatch_failed",
          lease_expires_at: null,
        });
      });

      it("leaves a request a lease holds to its holder, who then completes it", async () => {
        const id = await seedRequest({ status: "pending", attempts: 0 });

        const claimed = await lease(
          "SELECT public.claim_workflow_dispatch_request($1::uuid, 300) AS answer",
          [id],
        );

        const held = await stored(id);

        const acceptedAnswer = await record(id, accepted(["evt-unleased"]));
        const refusedAnswer = await record(id, refused());

        expect(held.status).toBe("processing");
        expect(acceptedAnswer.outcome).toBe("unchanged");
        expect(refusedAnswer.outcome).toBe("unchanged");
        await expect(stored(id)).resolves.toEqual(held);
        await lease(
          "SELECT public.complete_workflow_dispatch_request($1::uuid, $2::integer, ARRAY['evt-leased']) AS answer",
          [id, claimed.attempt],
        );
        await expect(stored(id)).resolves.toMatchObject({
          status: "dispatched",
          dispatch_attempts: 1,
          event_ids: ["evt-leased"],
        });
      });
    });

    describe("the migration's own header", () => {
      const header = () => {
        const name = readdirSync(MIGRATIONS).find((file) =>
          file.endsWith("_al2973_dispatch_outcome_command.sql"),
        );

        const text = readFileSync(path.join(MIGRATIONS, name ?? ""), "utf-8");
        const lines = text.split("\n");

        return { text, lines: lines.slice(0, lines.indexOf("BEGIN;")) };
      };

      const written = (lines: string[], after: RegExp) =>
        lines
          .slice(lines.findIndex((line) => after.test(line)) + 1)
          .flatMap((line) => (line.startsWith("--   ") ? [line.slice(5)] : []));

      const catalog = async () =>
        readRow(
          (
            await db.query(
              `SELECT to_regprocedure($1) IS NOT NULL AS wrapper,
                    to_regprocedure($2) IS NOT NULL AS guarded,
                    has_table_privilege('tenant_guard', $3, 'UPDATE') AS whole_table,
                    (SELECT count(*)::int
                       FROM pg_attribute AS a,
                            LATERAL aclexplode(a.attacl) AS x
                      WHERE a.attrelid = $3::regclass
                        AND a.attnum > 0
                        AND NOT a.attisdropped
                        AND x.grantee = 'tenant_guard'::regrole
                        AND x.privilege_type = 'UPDATE') AS column_grants`,
              [WRAPPER, GUARDED, TABLE],
            )
          ).rows[0],
        );

      const applied = {
        wrapper: true,
        guarded: true,
        whole_table: false,
        column_grants: 10,
      };

      const before = {
        wrapper: false,
        guarded: false,
        whole_table: true,
        column_grants: 0,
      };

      it("writes a Down that removes both functions and leaves the guard its table-wide UPDATE with no column grant", async () => {
        const down = written(header().lines, /^-- Down\b/).filter(
          (line) => !/^(BEGIN|COMMIT);$/.test(line),
        );

        const check = written(header().lines, /^-- it has\):$/)[0] ?? "";

        const committed = readRow((await db.query(check)).rows[0]);

        let after: Awaited<ReturnType<typeof catalog>>;
        let undone: typeof committed;
        await db.query("BEGIN");

        try {
          await db.query(down.join("\n"));
          after = await catalog();
          undone = readRow((await db.query(check)).rows[0]);
        } finally {
          await db.query("ROLLBACK").catch(() => undefined);
        }

        expect(down).toContain(
          `REVOKE UPDATE ON TABLE ${TABLE} FROM tenant_guard;`,
        );
        expect(check).toMatch(/^SELECT to_regprocedure\(/);
        expect(Object.values(committed)).toEqual([true]);
        expect(Object.values(undone)).toEqual([false]);
        expect(after).toEqual(before);
        await expect(catalog()).resolves.toEqual(applied);
      });

      it("stops a second run at the first function it creates and changes nothing", async () => {
        const second = await refusal(() => db.query(header().text));
        await db.query("ROLLBACK");

        expect(second).toEqual({
          code: "42723",
          message: `function "${COMMAND}" already exists with same argument types`,
        });
        await expect(catalog()).resolves.toEqual(applied);
      });
    });

    describe("the TypeScript handoff against the real command", () => {
      function commandClient(isolation = "READ COMMITTED") {
        const named: string[] = [];

        const origin = "https://commands.example.test";
        const unexpected: unknown[] = [];
        onTestFinished(() => {
          if (unexpected.length > 0) {
            throw new AggregateError(
              unexpected,
              "Unexpected dispatch command request",
            );
          }
        });

        const client = createClient<Database>(origin, "command-test-key", {
          auth: { persistSession: false, autoRefreshToken: false },
          global: {
            fetch: async (input, init) => {
              const request = new Request(input, init);
              const name = COMMAND;

              if (
                request.method !== "POST" ||
                request.url !== `${origin}/rest/v1/rpc/${name}`
              ) {
                const error = new Error(
                  `Unexpected command: ${request.method} ${request.url}`,
                );

                unexpected.push(error);

                throw error;
              }

              const args = readRow(await request.json());
              const names = Object.keys(args);
              named.push(...names);

              try {
                const data = await asRole(
                  db,
                  "service_role",
                  async () =>
                    readColumn(
                      (
                        await db.query(
                          `SELECT public.${name}(${names
                            .map(
                              (argument, index) =>
                                `${argument} => $${index + 1}`,
                            )
                            .join(", ")}) AS data`,
                          names.map((argument) => args[argument]),
                        )
                      ).rows[0],
                      "data",
                    ),
                  isolation,
                );

                return Response.json(data);
              } catch (error) {
                return Response.json(failureOf(error), { status: 400 });
              }
            },
          },
        });

        return { named, client };
      }

      const requestOf = async (id: string) =>
        mapWorkflowDispatchRequestRow(await stored(id));

      it("sends the command the argument names it declares", async () => {
        const declared = readStrings(
          readColumn(
            (
              await db.query(
                "SELECT proargnames AS names FROM pg_proc WHERE oid = $1::regprocedure",
                [WRAPPER],
              )
            ).rows[0],
            "names",
          ),
        );

        const id = await seedRequest({ status: "pending", attempts: 0 });
        const { client, named } = commandClient();

        await dispatchLedgerRequest(
          {
            client,
            dispatcher: async () => ({
              dispatched: true,
              eventIds: ["evt-a"],
              error: null,
            }),
          },
          await requestOf(id),
        );

        expect([...named].sort()).toEqual([...declared].sort());
      });

      it("records an accepted send and returns the stored request", async () => {
        const id = await seedRequest({ status: "failed", attempts: 2 });
        const { client } = commandClient();

        const result = await dispatchLedgerRequest(
          {
            client,
            dispatcher: async () => ({
              dispatched: true,
              eventIds: ["evt-a", "evt-b"],
              error: null,
            }),
          },
          await requestOf(id),
        );

        expect(result.outcome).toBe("dispatched");
        expect(result.error).toBeNull();
        expect(result.request).toEqual(await requestOf(id));
        expect(result.request).toMatchObject({
          status: "dispatched",
          dispatchAttempts: 3,
          eventIds: ["evt-a", "evt-b"],
          lastErrorCode: null,
          lastErrorMessage: null,
        });
        expect(
          Number.isFinite(Date.parse(result.request.dispatchedAt ?? "")),
        ).toBe(true);
      });

      it("records a refused send with its error and a minute of backoff for each stored attempt", async () => {
        const id = await seedRequest({ status: "failed", attempts: 2 });
        const { client } = commandClient();
        const calledAt = await databaseClock();

        const result = await dispatchLedgerRequest(
          {
            client,
            dispatcher: async () => ({
              dispatched: false,
              eventIds: [],
              error: "connect ECONNREFUSED",
            }),
          },
          await requestOf(id),
        );

        const returnedAt = await databaseClock();

        expect(result.outcome).toBe("failed");
        expect(result.error).toBe("connect ECONNREFUSED");
        expect(result.request).toEqual(await requestOf(id));
        expect(result.request).toMatchObject({
          status: "failed",
          dispatchAttempts: 3,
          lastErrorCode: "workflow_dispatch_failed",
          lastErrorMessage: "connect ECONNREFUSED",
        });
        const due = Date.parse(result.request.nextAttemptAt);
        expect(due).toBeGreaterThanOrEqual(calledAt + 180_000);
        expect(due).toBeLessThanOrEqual(returnedAt + 180_000);
      });

      it("throws for a request that is gone and for a command the database refuses", async () => {
        const id = await seedRequest({ status: "pending", attempts: 0 });
        const request = await requestOf(id);

        const dispatcher = async () => ({
          dispatched: true,
          eventIds: ["evt-a"],
          error: null,
        });

        await db.query(`DELETE FROM ${TABLE} WHERE id = $1`, [id]);
        const kept = await seedRequest({ status: "pending", attempts: 0 });

        await expect(
          dispatchLedgerRequest(
            { client: commandClient().client, dispatcher },
            request,
          ),
        ).rejects.toThrow(
          new Error("workflow_dispatch_request_update_failed: missing row"),
        );
        await expect(
          dispatchLedgerRequest(
            { client: commandClient("REPEATABLE READ").client, dispatcher },
            await requestOf(kept),
          ),
        ).rejects.toThrow(
          new Error(
            "workflow_dispatch_request_update_failed: read_committed_required",
          ),
        );
        await expect(stored(kept)).resolves.toMatchObject({
          status: "pending",
          dispatch_attempts: 0,
        });
      });
    });
  },
);
