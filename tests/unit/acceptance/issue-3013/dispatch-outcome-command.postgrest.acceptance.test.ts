import { readColumn, readRowId } from "../../../fixtures/pg-results";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  dispatchLedgerRequest,
  mapWorkflowDispatchRequestRow,
  requestWorkflowDispatch,
} from "../../../../packages/api/src/workflows/ledger";
import type { Database } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import { fixtureSetting } from "../issue-2678/harness";
import { WorkflowLedgerTable } from "../../../../packages/api/tests/oracles/workflow-ledger-table";
import {
  removeTwoTenants,
  seedTwoTenants,
} from "../issue-2681/wp8a-p2r1a-harness";
import type { Fixture } from "../issue-2681/wp8a-p2r1a-harness";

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
});

const url = process.env.WP8A_REST_IT_URL;
const database = process.env.WP8A_REST_IT_DATABASE_URL;
const service = process.env.WP8A_REST_IT_SERVICE_KEY;
const anon = process.env.WP8A_REST_IT_ANON_KEY;
const required = process.env.GITHUB_JOB === "local-supabase";
const ready = [url, database, service, anon].every(Boolean);

const TABLE = "workflow_dispatch_requests";
const COMMAND = "record_workflow_dispatch_outcome";

const accept = async () => ({
  dispatched: true,
  eventIds: ["evt-a", "evt-b"],
  error: null,
});

const refuse = async () => ({
  dispatched: false,
  eventIds: [],
  error: "connect ECONNREFUSED",
});

test.runIf(required && !ready)(
  "local-supabase supplies the stack's URL, database, service key and anon key (fails, never skips)",
  () => expect(ready).toBe(true),
);

describe.skipIf(!ready)(
  "the dispatch ledger records an outcome through the Data API (PostgREST, #3013; the fixture commits and is removed in afterAll)",
  () => {
    const db = new Client({ connectionString: database });

    const clientFor = (key: string) =>
      createClient<Database>(fixtureSetting(url), key, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

    const worker = () =>
      createClient<Database>(fixtureSetting(url), fixtureSetting(service), {
        auth: { persistSession: false, autoRefreshToken: false },
      });

    let fx: Fixture | undefined;
    let key = 0;

    const fixture = () => {
      if (!fx) {
        throw new Error("Missing dispatch fixture");
      }

      return fx;
    };

    const input = () => {
      key += 1;

      return {
        tenantId: fixture().A.tenant,
        productArea: "giving",
        workflowName: "issue-3013/outcome.requested",
        subject: { type: "dispatch_outcome_fixture", id: `subject-${key}` },
        idempotencyKey: `issue-3013-rest-${process.pid}-${key}`,
      };
    };

    async function stored(id: string) {
      return requestSchema.parse(
        readColumn(
          (
            await db.query(
              `SELECT to_jsonb(r) AS row FROM public.${TABLE} AS r WHERE id = $1`,
              [id],
            )
          ).rows[0],
          "row",
        ),
      );
    }

    async function seedRequest(status = "pending", attempts = 0) {
      const { tenantId, productArea, workflowName, subject, idempotencyKey } =
        input();

      const id = readRowId(
        (
          await db.query(
            `INSERT INTO public.${TABLE}
             (tenant_id, product_area, workflow_name, subject_type, subject_id,
              idempotency_key, status, dispatch_attempts)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING id`,
            [
              tenantId,
              productArea,
              workflowName,
              subject.type,
              subject.id,
              idempotencyKey,
              status,
              attempts,
            ],
          )
        ).rows[0],
      );

      return mapWorkflowDispatchRequestRow(await stored(id));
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
        if (fx) {
          await db.query(
            `DELETE FROM public.${TABLE} WHERE tenant_id = ANY($1::uuid[])`,
            [[fx.A.tenant, fx.B.tenant]],
          );
          await removeTwoTenants(db, fx);
        }
      } finally {
        await db.end();
      }
    });

    it("stores a request, sends it, and records the acceptance in one call each", async () => {
      const result = await requestWorkflowDispatch(
        { client: worker(), dispatcher: accept },
        input(),
      );

      expect(result).toMatchObject({
        outcome: "dispatched",
        reused: false,
        error: null,
      });
      expect(result.request).toMatchObject({
        tenantId: fixture().A.tenant,
        status: "dispatched",
        dispatchAttempts: 1,
        eventIds: ["evt-a", "evt-b"],
        lastErrorCode: null,
        lastErrorMessage: null,
      });
      expect(result.request).toEqual(
        mapWorkflowDispatchRequestRow(await stored(result.request.id)),
      );
    });

    it("records a refused send with its error and a minute of backoff for each stored attempt", async () => {
      const request = await seedRequest("failed", 2);
      const calledAt = await databaseClock();

      const result = await dispatchLedgerRequest(
        { client: worker(), dispatcher: refuse },
        request,
      );

      const returnedAt = await databaseClock();

      const next = Date.parse(result.request.nextAttemptAt);
      expect(result.outcome).toBe("failed");
      expect(result.error).toBe("connect ECONNREFUSED");
      expect(result.request).toMatchObject({
        status: "failed",
        dispatchAttempts: 3,
        lastErrorCode: "workflow_dispatch_failed",
        lastErrorMessage: "connect ECONNREFUSED",
      });
      expect(next).toBeGreaterThanOrEqual(calledAt + 180_000);
      expect(next).toBeLessThanOrEqual(returnedAt + 180_000);
      expect(result.request).toEqual(
        mapWorkflowDispatchRequestRow(await stored(request.id)),
      );
    });

    it("counts twelve refusals sent at once to one request as twelve", async () => {
      const request = await seedRequest();

      const results = await Promise.all(
        Array.from({ length: 12 }, () =>
          dispatchLedgerRequest(
            { client: worker(), dispatcher: refuse },
            request,
          ),
        ),
      );

      const counts = results
        .map((result) => result.request.dispatchAttempts)
        .sort((a, b) => a - b);

      expect(counts).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
      await expect(stored(request.id)).resolves.toMatchObject({
        status: "failed",
        dispatch_attempts: 12,
      });
    });

    it("keeps one delivery among eight refusals sent at once and counts each outcome it recorded once", async () => {
      const request = await seedRequest("failed", 2);

      const results = await Promise.all(
        Array.from({ length: 9 }, (_, index) =>
          dispatchLedgerRequest(
            { client: worker(), dispatcher: index === 4 ? accept : refuse },
            request,
          ),
        ),
      );

      const final = await stored(request.id);

      const counts = [
        ...new Set(results.map((result) => result.request.dispatchAttempts)),
      ].sort((a, b) => a - b);

      expect(final).toMatchObject({
        status: "dispatched",
        event_ids: ["evt-a", "evt-b"],
        last_error_code: null,
        last_error_message: null,
      });
      expect(results[4]?.request).toMatchObject({
        status: "dispatched",
        eventIds: ["evt-a", "evt-b"],
      });
      expect(counts).toEqual(
        Array.from({ length: final.dispatch_attempts - 2 }, (_, i) => i + 3),
      );
    });

    it("refuses the anonymous key and leaves the request as it was", async () => {
      const request = await seedRequest();

      const result = await clientFor(fixtureSetting(anon)).rpc(
        COMMAND,
        rpcArgs(COMMAND, {
          p_request_id: request.id,
          p_dispatched: true,
          p_event_ids: ["evt-a"],
          p_error_code: null,
          p_error_message: null,
          p_retry_backoff_seconds: null,
        }),
      );

      expect(result.data).toBeNull();
      expect(result.error?.code).toBe("42501");
      await expect(stored(request.id)).resolves.toMatchObject({
        status: "pending",
        dispatch_attempts: 0,
        event_ids: [],
      });
    });

    it("answers 22023 for a null among the event ids, and finds no command for a call that leaves an argument out, as the oracle's table does", async () => {
      const request = await seedRequest();

      const short = {
        p_request_id: request.id,
        p_dispatched: true,
        p_event_ids: ["evt-a"],
      } satisfies Omit<
        Database["public"]["Functions"][typeof COMMAND]["Args"],
        "p_error_code" | "p_error_message" | "p_retry_backoff_seconds"
      >;

      const model = new WorkflowLedgerTable().client();

      const withNull = await clientFor(fixtureSetting(service)).rpc(
        COMMAND,
        rpcArgs(COMMAND, {
          p_request_id: request.id,
          p_dispatched: true,
          // @ts-expect-error AL-2728: The command must reject a null element in the string array with 22023.
          p_event_ids: ["evt-a", null],
          p_error_code: null,
          p_error_message: null,
          p_retry_backoff_seconds: null,
        }),
      );

      const shortCall = await clientFor(fixtureSetting(service)).rpc(
        COMMAND,
        // @ts-expect-error AL-2728: The call leaves p_error_code, p_error_message and p_retry_backoff_seconds out on purpose: PostgREST must find no command for it (PGRST202).
        short,
      );

      expect(withNull.error).toMatchObject({
        code: "22023",
        message: "Event ids are one flat list without a null",
      });
      expect(shortCall.error?.code).toBe("PGRST202");
      expect((await model.rpc(COMMAND, short)).error?.code).toBe("PGRST202");
      await expect(stored(request.id)).resolves.toMatchObject({
        status: "pending",
        dispatch_attempts: 0,
        event_ids: [],
      });
    });

    it("throws for a request that is gone, after the send", async () => {
      const request = await seedRequest();
      await db.query(`DELETE FROM public.${TABLE} WHERE id = $1`, [request.id]);
      let sends = 0;

      await expect(
        dispatchLedgerRequest(
          {
            client: worker(),
            dispatcher: async () => {
              sends += 1;

              return await accept();
            },
          },
          request,
        ),
      ).rejects.toThrow(
        new Error("workflow_dispatch_request_update_failed: missing row"),
      );
      expect(sends).toBe(1);
    });
  },
);
