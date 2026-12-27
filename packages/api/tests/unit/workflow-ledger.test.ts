import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  histories,
  request as requestCommand,
  scan,
} from "../oracles/workflow-ledger-histories";
import { LedgerQuery } from "../oracles/workflow-ledger-query";
import { WorkflowLedgerTable } from "../oracles/workflow-ledger-table";
import { runSchema } from "../oracles/workflow-ledger-trace";

import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../fixtures/fake-supabase-client";
import {
  createOrReuseDispatchRequest,
  dispatchLedgerRequest,
  mapWorkflowDispatchRequestRow,
  requestWorkflowDispatch,
} from "../../src/workflows/ledger";
import type {
  RequestWorkflowDispatchDeps,
  WorkflowDispatchRequest,
  WorkflowDispatchRequestRow,
} from "../../src/workflows/ledger";

import type { Json } from "@asym/database/types";

/**
 * Interface tests for the Workflow Dispatch Ledger. The ledger is driven
 * through hand-built chainable Supabase fakes injected via the deps seam —
 * no module mocking — so every assertion pins observable behavior of the
 * exported interface: idempotent upsert, and one outcome command per send
 * whose answer is checked before it is believed.
 */

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT_ID = "22222222-2222-4222-8222-222222222222";
const REQUEST_ID = "33333333-3333-4333-8333-333333333333";

function ledgerRow(
  overrides: Partial<WorkflowDispatchRequestRow> = {},
): WorkflowDispatchRequestRow {
  return {
    id: REQUEST_ID,
    tenant_id: TENANT_ID,
    product_area: "donations",
    workflow_name: "donations/saga.recovery.requested",
    subject_type: "donation_saga_outbox",
    subject_id: "outbox-1",
    idempotency_key: "donation-saga/outbox-1",
    schema_version: 1,
    status: "pending",
    dispatch_attempts: 0,
    next_attempt_at: "2026-06-11T00:00:00.000Z",
    last_error_code: null,
    last_error_message: null,
    event_ids: [],
    context: {},
    dispatched_at: null,
    dead_letter_at: null,
    created_at: "2026-06-11T00:00:00.000Z",
    updated_at: "2026-06-11T00:00:00.000Z",
    ...overrides,
  };
}

function ledgerRequest(
  overrides: Partial<WorkflowDispatchRequest> = {},
): WorkflowDispatchRequest {
  return {
    id: REQUEST_ID,
    tenantId: TENANT_ID,
    productArea: "donations",
    workflowName: "donations/saga.recovery.requested",
    subject: { type: "donation_saga_outbox", id: "outbox-1" },
    idempotencyKey: "donation-saga/outbox-1",
    schemaVersion: 1,
    status: "pending",
    dispatchAttempts: 0,
    nextAttemptAt: "2026-06-11T00:00:00.000Z",
    lastErrorCode: null,
    lastErrorMessage: null,
    eventIds: [],
    context: {},
    dispatchedAt: null,
    deadLetterAt: null,
    createdAt: "2026-06-11T00:00:00.000Z",
    updatedAt: "2026-06-11T00:00:00.000Z",
    ...overrides,
  };
}

interface QueryResult {
  data: WorkflowDispatchRequestRow | null;
  error: { message: string } | null;
}

function queryResult(
  data: WorkflowDispatchRequestRow | null = null,
  error: { message: string } | null = null,
): QueryResult {
  return { data, error };
}

interface OutcomeAnswer {
  data: unknown;
  error: { message: string } | null;
}

function answered(
  outcome: "recorded" | "unchanged",
  row: WorkflowDispatchRequestRow,
): OutcomeAnswer {
  return {
    data: { outcome, request: row, tenant_id: row.tenant_id },
    error: null,
  };
}

interface LedgerFakeOptions {
  upsertResult?: QueryResult;
  singleResults?: QueryResult[];
  outcomeAnswers?: OutcomeAnswer[];
}

const jsonValueSchema: z.ZodType<Json> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

/**
 * Chainable fake for the admin Supabase client, supporting the exact calls
 * the ledger makes:
 *   from().upsert().select().maybeSingle()
 *   from().select("*").eq()...eq().single()
 *   rpc("record_workflow_dispatch_outcome", args)
 */
function createLedgerClientFake(options: LedgerFakeOptions = {}) {
  const from = vi.fn<(table: string) => void>();

  const upsert =
    vi.fn<
      (
        payload: Json,
        opts: { onConflict: string | null; ignoreDuplicates: boolean },
      ) => void
    >();

  const select = vi.fn<(columns: string | null) => void>();
  const selectEq = vi.fn<(column: string, value: string) => void>();
  const singleQueue = [...(options.singleResults ?? [])];
  const outcomeQueue = [...(options.outcomeAnswers ?? [])];

  const rpc = vi.fn<(name: string, args: Json) => void>();

  const client = createFakeSupabaseClient(async (input, init) => {
    const url = postgrestRequestUrl(input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);

    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      const name = url.pathname.replace(/^\/rest\/v1\/rpc\//, "");
      const args = await parsePostgrestJsonBody(init, jsonValueSchema);
      rpc(name, args);
      const answer = outcomeQueue.shift() ?? { data: null, error: null };

      if (answer.error) {
        return Response.json(answer.error, { status: 500 });
      }

      return Response.json(answer.data ?? null);
    }

    const table = url.pathname.replace(/^\/rest\/v1\//, "");
    from(table);

    if (method === "POST") {
      const prefer = headers.get("prefer") ?? "";
      upsert(await parsePostgrestJsonBody(init, jsonValueSchema), {
        onConflict: url.searchParams.get("on_conflict"),
        ignoreDuplicates: prefer.includes("resolution=ignore-duplicates"),
      });
      const answer = options.upsertResult ?? queryResult();

      if (answer.error) {
        return Response.json(answer.error, { status: 500 });
      }

      return Response.json(answer.data === null ? [] : [answer.data]);
    }

    select(url.searchParams.get("select"));

    for (const [key, value] of url.searchParams.entries()) {
      if (key !== "select" && value.startsWith("eq.")) {
        selectEq(key, value.slice(3));
      }
    }

    const answer = singleQueue.shift() ?? queryResult();

    if (answer.error) {
      return Response.json(answer.error, { status: 500 });
    }

    return Response.json(answer.data);
  });

  return {
    client,
    from,
    upsert,
    select,
    selectEq,
    rpc,
  };
}

const OUTCOME_COMMAND = "record_workflow_dispatch_outcome";
const ACCEPTED = { dispatched: true, eventIds: ["evt-9"], error: null };

const REFUSED = {
  dispatched: false,
  eventIds: [],
  error: "connect ECONNREFUSED",
};

function createInput(overrides = {}) {
  return {
    tenantId: TENANT_ID,
    productArea: "donations",
    workflowName: "donations/saga.recovery.requested",
    subject: { type: "donation_saga_outbox", id: "outbox-1" },
    idempotencyKey: "donation-saga/outbox-1",
    ...overrides,
  };
}

describe("workflow ledger trace diagnostics", () => {
  const step = {
    at: 0,
    awaitedRetries: [],
    calls: [],
    failureOperation: null,
    movedBeforeWrites: [],
    movedElsewhere: false,
    readTenants: [],
    remainingClaims: [],
    reported: null,
    returnedContext: null,
    rivalDelivery: null,
    rows: [],
    scanAnswer: null,
    storageFailed: false,
    thrown: null,
    validationRejected: false,
    writes: [],
  };

  it.each([
    { outcome: "already_dispatched" },
    { outcome: "already_dispatched", error: null },
    { outcome: "failed", error: "executor refused" },
  ])("keeps a valid diagnostic observation %o", (answer) => {
    const run = { steps: [{ ...step, answer }] };

    expect(runSchema.parse(run)).toStrictEqual(run);
  });

  it.each([
    { outcome: "already_dispatched", error: false },
    { outcome: "failed", error: { message: "executor refused" } },
    { outcome: "dispatched", error: null, unexpected: "extra" },
  ])("rejects a malformed answer %o", (answer) => {
    expect(runSchema.safeParse({ steps: [{ ...step, answer }] }).success).toBe(
      false,
    );
  });
});

describe("ledger retry histories", () => {
  it("shrinks a concurrent delivery retry only when it repeats the same intent", () => {
    const first = {
      ...requestCommand(0, 1, "refuse", "routing"),
      rivalDelivers: true,
    };

    const retry = {
      ...requestCommand(0, 1, "accept", "empty"),
      rivalDelivers: true,
    };

    expect(histories.canShrinkWithoutContext([first, scan(1), retry])).toBe(
      true,
    );
    expect(
      histories.canShrinkWithoutContext([first, scan(1), { ...retry, key: 2 }]),
    ).toBe(false);
  });
});

describe("ledger query execution", () => {
  it("keeps an unawaited write outstanding and leaves the stored row unchanged", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-11T00:00:00.000Z";
    const row = table.seedStored({ ...createInput(), context: {} });

    const update = table
      .client()
      .from("workflow_dispatch_requests")
      .update({ status: "failed" })
      .eq("id", row.id);

    await Promise.resolve();
    expect(table.rows[0]?.status).toBe("pending");
    expect(() => table.assertComplete()).toThrow(
      "incomplete ledger query chain",
    );
    await update;
    expect(table.rows[0]?.status).toBe("failed");
    expect(() => table.assertComplete()).not.toThrow();
  });

  it("defers each execution until the caller awaits the query", async () => {
    const result = { data: null, error: null };
    const execute = vi.fn(() => result);
    const query = new LedgerQuery(execute);

    await Promise.resolve();
    expect(execute).not.toHaveBeenCalled();
    await expect(query).resolves.toEqual(result);
    await expect(query).resolves.toEqual(result);
    expect(execute).toHaveBeenCalledTimes(2);
  });
});

describe("Workflow Dispatch Ledger row mapping", () => {
  it("maps the persisted snake_case row to the camelCase dispatch request", () => {
    const request = mapWorkflowDispatchRequestRow(
      ledgerRow({
        status: "failed",
        dispatch_attempts: 3,
        last_error_code: "workflow_dispatch_failed",
        last_error_message: "connect ECONNREFUSED",
        event_ids: ["evt-1"],
        context: { productArea: "donations" },
        dispatched_at: "2026-06-11T00:01:00.000Z",
      }),
    );

    expect(request).toEqual(
      ledgerRequest({
        status: "failed",
        dispatchAttempts: 3,
        lastErrorCode: "workflow_dispatch_failed",
        lastErrorMessage: "connect ECONNREFUSED",
        eventIds: ["evt-1"],
        context: { productArea: "donations" },
        dispatchedAt: "2026-06-11T00:01:00.000Z",
      }),
    );
  });

  it("defaults missing event ids and context so consumers never see null", () => {
    const row = ledgerRow({
      // @ts-expect-error A missing event list in stored data must normalize to an empty list.
      event_ids: null,
      // @ts-expect-error A null context from storage must normalize to an empty record.
      context: null,
    });

    const request = mapWorkflowDispatchRequestRow(row);

    expect(request.eventIds).toEqual([]);
    expect(request.context).toEqual({});
  });
});

describe("Workflow Dispatch Ledger idempotent upsert", () => {
  it("creates one pending dispatch request keyed by tenant and idempotency key", async () => {
    const fake = createLedgerClientFake({
      upsertResult: queryResult(ledgerRow()),
    });

    const result = await createOrReuseDispatchRequest(
      fake.client,
      createInput(),
    );

    expect(result.reused).toBe(false);
    expect(result.request.id).toBe(REQUEST_ID);
    expect(result.request.status).toBe("pending");
    expect(fake.from).toHaveBeenCalledWith("workflow_dispatch_requests");
    expect(fake.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant_id: TENANT_ID,
        idempotency_key: "donation-saga/outbox-1",
        schema_version: 1,
        status: "pending",
        context: {},
      }),
      { onConflict: "tenant_id,idempotency_key", ignoreDuplicates: true },
    );
  });

  it("reuses the existing dispatch request instead of duplicating it", async () => {
    const fake = createLedgerClientFake({
      upsertResult: queryResult(null),
      singleResults: [
        queryResult(ledgerRow({ status: "failed", dispatch_attempts: 2 })),
      ],
    });

    const result = await createOrReuseDispatchRequest(
      fake.client,
      createInput(),
    );

    expect(result.reused).toBe(true);
    expect(result.request.status).toBe("failed");
    expect(result.request.dispatchAttempts).toBe(2);
    expect(fake.upsert).toHaveBeenCalledOnce();
    expect(fake.selectEq).toHaveBeenCalledWith("tenant_id", TENANT_ID);
    expect(fake.selectEq).toHaveBeenCalledWith(
      "idempotency_key",
      "donation-saga/outbox-1",
    );
  });

  it("surfaces upsert failures as workflow_dispatch_request_create_failed", async () => {
    const fake = createLedgerClientFake({
      upsertResult: queryResult(null, { message: "permission denied" }),
    });

    await expect(
      createOrReuseDispatchRequest(fake.client, createInput()),
    ).rejects.toThrow(
      "workflow_dispatch_request_create_failed: permission denied",
    );
  });

  it("surfaces a missing reuse row as workflow_dispatch_request_lookup_failed", async () => {
    const fake = createLedgerClientFake({
      upsertResult: queryResult(null),
      singleResults: [queryResult(null)],
    });

    await expect(
      createOrReuseDispatchRequest(fake.client, createInput()),
    ).rejects.toThrow("workflow_dispatch_request_lookup_failed");
  });
});

describe("Workflow Dispatch Ledger dispatch outcome recording", () => {
  it("records an accepted send in one command that carries the event ids and no attempt count", async () => {
    const fake = createLedgerClientFake({
      outcomeAnswers: [
        answered(
          "recorded",
          ledgerRow({
            status: "dispatched",
            dispatch_attempts: 3,
            event_ids: ["evt-9"],
          }),
        ),
      ],
    });

    const dispatcher = vi
      .fn<NonNullable<RequestWorkflowDispatchDeps["dispatcher"]>>()
      .mockResolvedValue(ACCEPTED);

    const result = await dispatchLedgerRequest(
      { client: fake.client, dispatcher },
      ledgerRequest({ dispatchAttempts: 2, status: "failed" }),
    );

    expect(result.outcome).toBe("dispatched");
    expect(result.error).toBeNull();
    expect(result.request.dispatchAttempts).toBe(3);
    expect(result.request.eventIds).toEqual(["evt-9"]);
    expect(dispatcher).toHaveBeenCalledExactlyOnceWith({
      name: "donations/saga.recovery.requested",
      dedupeId: `donations/saga.recovery.requested:${REQUEST_ID}`,
      envelope: {
        tenantId: TENANT_ID,
        workflowName: "donations/saga.recovery.requested",
        schemaVersion: 1,
        dispatchRequestId: REQUEST_ID,
        subject: { type: "donation_saga_outbox", id: "outbox-1" },
      },
    });
    expect(fake.rpc).toHaveBeenCalledExactlyOnceWith(OUTCOME_COMMAND, {
      p_request_id: REQUEST_ID,
      p_dispatched: true,
      p_event_ids: ["evt-9"],
      p_error_code: null,
      p_error_message: null,
      p_retry_backoff_seconds: null,
      p_attempt_already_counted: false,
    });
    expect(fake.from).not.toHaveBeenCalled();
  });

  it("records a refused send in one command that carries the error and the backoff base", async () => {
    const fake = createLedgerClientFake({
      outcomeAnswers: [
        answered(
          "recorded",
          ledgerRow({
            status: "failed",
            dispatch_attempts: 3,
            last_error_code: "workflow_dispatch_failed",
            last_error_message: "connect ECONNREFUSED",
          }),
        ),
      ],
    });

    const dispatcher = vi.fn().mockResolvedValue(REFUSED);

    const result = await dispatchLedgerRequest(
      { client: fake.client, dispatcher },
      ledgerRequest({ dispatchAttempts: 2, status: "failed" }),
    );

    expect(result.outcome).toBe("failed");
    expect(result.error).toBe("connect ECONNREFUSED");
    expect(result.request.status).toBe("failed");
    expect(result.request.dispatchAttempts).toBe(3);
    expect(fake.rpc).toHaveBeenCalledExactlyOnceWith(OUTCOME_COMMAND, {
      p_request_id: REQUEST_ID,
      p_dispatched: false,
      p_event_ids: null,
      p_error_code: "workflow_dispatch_failed",
      p_error_message: "connect ECONNREFUSED",
      p_retry_backoff_seconds: 60,
      p_attempt_already_counted: false,
    });
    expect(fake.from).not.toHaveBeenCalled();
  });

  it.each([
    [
      "an error the executor attached to an accepted send",
      ACCEPTED,
      {
        p_event_ids: ["evt-stray"],
        p_error_code: null,
        p_error_message: null,
      },
    ],
    [
      "event ids the executor returned with a refused send",
      REFUSED,
      {
        p_event_ids: null,
        p_error_code: "workflow_dispatch_failed",
        p_error_message: "stray diagnostic",
      },
    ],
  ])("leaves out %s", async (_what, base, expectedFields) => {
    const fake = createLedgerClientFake({
      outcomeAnswers: [
        answered(
          "recorded",
          ledgerRow({ status: base.dispatched ? "dispatched" : "failed" }),
        ),
      ],
    });

    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: base.dispatched,
      eventIds: ["evt-stray"],
      error: "stray diagnostic",
    });

    await dispatchLedgerRequest(
      { client: fake.client, dispatcher },
      ledgerRequest(),
    );

    expect(fake.rpc).toHaveBeenCalledWith(
      OUTCOME_COMMAND,
      expect.objectContaining(expectedFields),
    );
  });

  it("never downgrades a dispatched request when a late refusal finds it delivered", async () => {
    const fake = createLedgerClientFake({
      outcomeAnswers: [
        answered(
          "unchanged",
          ledgerRow({
            status: "dispatched",
            dispatch_attempts: 1,
            event_ids: ["evt-winner"],
          }),
        ),
      ],
    });

    const dispatcher = vi.fn().mockResolvedValue(REFUSED);

    const result = await dispatchLedgerRequest(
      { client: fake.client, dispatcher },
      ledgerRequest(),
    );

    expect(result.outcome).toBe("dispatched");
    expect(result.error).toBeNull();
    expect(result.request.status).toBe("dispatched");
    expect(result.request.eventIds).toEqual(["evt-winner"]);
    expect(fake.rpc).toHaveBeenCalledOnce();
    expect(fake.from).not.toHaveBeenCalled();
  });

  it("reports a refusal the command left off a parked request as failed, without a thrown error", async () => {
    const fake = createLedgerClientFake({
      outcomeAnswers: [
        answered(
          "unchanged",
          ledgerRow({ status: "dead_letter", dispatch_attempts: 10 }),
        ),
      ],
    });

    const dispatcher = vi.fn().mockResolvedValue(REFUSED);

    const result = await dispatchLedgerRequest(
      { client: fake.client, dispatcher },
      ledgerRequest(),
    );

    expect(result.outcome).toBe("failed");
    expect(result.error).toBe("connect ECONNREFUSED");
    expect(result.request.status).toBe("dead_letter");
    expect(result.request.dispatchAttempts).toBe(10);
    expect(fake.rpc).toHaveBeenCalledOnce();
  });

  it("refuses the handoff when the persisted context fails envelope validation", async () => {
    const fake = createLedgerClientFake({
      outcomeAnswers: [answered("recorded", ledgerRow({ status: "failed" }))],
    });

    const dispatcher = vi.fn();

    const result = await dispatchLedgerRequest(
      { client: fake.client, dispatcher },
      ledgerRequest({ context: { rawPayload: "provider payload" } }),
    );

    expect(result.outcome).toBe("failed");
    expect(result.error).toMatch(/workflow_envelope_invalid/);
    expect(dispatcher).not.toHaveBeenCalled();
    expect(fake.rpc).toHaveBeenCalledExactlyOnceWith(OUTCOME_COMMAND, {
      p_request_id: REQUEST_ID,
      p_dispatched: false,
      p_event_ids: null,
      p_error_code: "workflow_dispatch_failed",
      p_error_message: result.error,
      p_retry_backoff_seconds: 60,
      p_attempt_already_counted: false,
    });
  });

  it.each([
    ["an accepted", ACCEPTED],
    ["a refused", REFUSED],
  ])(
    "surfaces a failed outcome command after %s send as workflow_dispatch_request_update_failed",
    async (_send, sent) => {
      const fake = createLedgerClientFake({
        outcomeAnswers: [
          { data: null, error: { message: "deadlock detected" } },
        ],
      });

      const dispatcher = vi.fn().mockResolvedValue(sent);

      await expect(
        dispatchLedgerRequest(
          { client: fake.client, dispatcher },
          ledgerRequest(),
        ),
      ).rejects.toThrow(
        new Error("workflow_dispatch_request_update_failed: deadlock detected"),
      );
      expect(fake.rpc).toHaveBeenCalledOnce();
    },
  );

  it("surfaces a vanished ledger row as workflow_dispatch_request_update_failed", async () => {
    const fake = createLedgerClientFake({
      outcomeAnswers: [
        {
          data: { outcome: "unknown_anchor", request_id: REQUEST_ID },
          error: null,
        },
      ],
    });

    const dispatcher = vi.fn().mockResolvedValue(ACCEPTED);

    await expect(
      dispatchLedgerRequest(
        { client: fake.client, dispatcher },
        ledgerRequest(),
      ),
    ).rejects.toThrow(
      new Error("workflow_dispatch_request_update_failed: missing row"),
    );
  });

  it.each([
    ["an organization other than the request's", OTHER_TENANT_ID, {}],
    [
      "a request row of another organization",
      TENANT_ID,
      { tenant_id: OTHER_TENANT_ID },
    ],
  ])("refuses an answer that names %s", async (_what, echoed, rowOverrides) => {
    const fake = createLedgerClientFake({
      outcomeAnswers: [
        {
          data: {
            outcome: "recorded",
            request: ledgerRow({ status: "dispatched", ...rowOverrides }),
            tenant_id: echoed,
          },
          error: null,
        },
      ],
    });

    const dispatcher = vi.fn().mockResolvedValue(ACCEPTED);

    await expect(
      dispatchLedgerRequest(
        { client: fake.client, dispatcher },
        ledgerRequest(),
      ),
    ).rejects.toThrow(
      new Error("workflow_dispatch_request_update_failed: tenant mismatch"),
    );
  });

  type RefusedOutcome = [string, OutcomeAnswer["data"]];

  it.each<RefusedOutcome>([
    ["no answer", null],
    ["an answer that is not an object", "recorded"],
    [
      "a recorded outcome without its request",
      { outcome: "recorded", tenant_id: TENANT_ID },
    ],
    [
      "a request that is not a row",
      { outcome: "recorded", request: [], tenant_id: TENANT_ID },
    ],
    [
      "another request's row",
      {
        outcome: "recorded",
        request: ledgerRow({ id: "44444444-4444-4444-8444-444444444444" }),
        tenant_id: TENANT_ID,
      },
    ],
    ...Object.entries({
      schema_version: "1",
      next_attempt_at: null,
      last_error_code: 42,
      last_error_message: 42,
      dispatched_at: 42,
      dead_letter_at: 42,
      created_at: null,
      updated_at: null,
    }).map<RefusedOutcome>(([column, value]) => [
      `a row with a malformed ${column}`,
      {
        outcome: "recorded",
        request: { ...ledgerRow(), [column]: value },
        tenant_id: TENANT_ID,
      },
    ]),
    [
      "its own row in a status the ledger does not have",
      {
        outcome: "recorded",
        request: { ...ledgerRow(), status: "parked" },
        tenant_id: TENANT_ID,
      },
    ],
  ])("refuses %s from the outcome command", async (_what, data) => {
    const fake = createLedgerClientFake({
      outcomeAnswers: [{ data, error: null }],
    });

    const dispatcher = vi.fn().mockResolvedValue(ACCEPTED);

    await expect(
      dispatchLedgerRequest(
        { client: fake.client, dispatcher },
        ledgerRequest(),
      ),
    ).rejects.toThrow(
      new Error("workflow_dispatch_request_update_failed: unexpected answer"),
    );
  });
});

describe("Workflow Dispatch Ledger full handoff", () => {
  it("never re-sends a request that was already dispatched", async () => {
    const fake = createLedgerClientFake({
      upsertResult: queryResult(null),
      singleResults: [queryResult(ledgerRow({ status: "dispatched" }))],
    });

    const dispatcher = vi.fn();

    const result = await requestWorkflowDispatch(
      { client: fake.client, dispatcher },
      createInput(),
    );

    expect(result.outcome).toBe("already_dispatched");
    expect(result.reused).toBe(true);
    expect(result.error).toBeNull();
    expect(dispatcher).not.toHaveBeenCalled();
    expect(fake.rpc).not.toHaveBeenCalled();
  });

  it("records the failed handoff durably without persisting rejected sensitive context", async () => {
    const fake = createLedgerClientFake({
      upsertResult: queryResult(ledgerRow()),
      outcomeAnswers: [answered("recorded", ledgerRow({ status: "failed" }))],
    });

    const dispatcher = vi.fn();

    const result = await requestWorkflowDispatch(
      { client: fake.client, dispatcher },
      createInput({ context: { cardNumber: "4242424242424242" } }),
    );

    expect(result.outcome).toBe("failed");
    expect(result.error).toMatch(/workflow_envelope_invalid/);
    expect(dispatcher).not.toHaveBeenCalled();
    expect(fake.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ context: {} }),
      expect.anything(),
    );
    expect(fake.rpc).toHaveBeenCalledWith(
      OUTCOME_COMMAND,
      expect.objectContaining({
        p_request_id: REQUEST_ID,
        p_dispatched: false,
        p_error_code: "workflow_dispatch_failed",
      }),
    );
    expect(JSON.stringify(fake.rpc.mock.calls)).not.toContain(
      "4242424242424242",
    );
  });

  it("reports already_dispatched for rejected context when the reused request already dispatched", async () => {
    const fake = createLedgerClientFake({
      upsertResult: queryResult(null),
      singleResults: [queryResult(ledgerRow({ status: "dispatched" }))],
    });

    const dispatcher = vi.fn();

    const result = await requestWorkflowDispatch(
      { client: fake.client, dispatcher },
      createInput({ context: { emailBody: "full body" } }),
    );

    expect(result.outcome).toBe("already_dispatched");
    expect(result.error).toBeNull();
    expect(dispatcher).not.toHaveBeenCalled();
    expect(fake.rpc).not.toHaveBeenCalled();
  });
});
