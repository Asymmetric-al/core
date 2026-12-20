import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { jsonObjectSchema } from "../../../../../packages/database/types/json";
import type { JsonObject } from "@asym/database/types";
import { isNumber, isString } from "../../../helpers/workflow-values";
import { readFileSync } from "node:fs";

import { z } from "zod";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import {
  EMAIL_INBOUND_PROCESS_EVENT,
  MEMBER_INVITATION_EVENT,
  workflowEventEnvelopeSchema,
} from "../../../../../packages/api/src/workflows/events";
import {
  HandoffAndReleaseError,
  createOrReuseDispatchRequest,
  dispatchLedgerRequest,
  dispatchWithWorkClaim,
  mapWorkflowDispatchRequestRow,
  workflowDispatchRequestRowSchema,
  requestWorkflowDispatch,
} from "../../../../../packages/api/src/workflows/ledger";
import type {
  WorkflowDispatchRequest,
  WorkflowDispatchRequestRow,
} from "../../../../../packages/api/src/workflows/ledger";
import { runDispatchRecoveryScan } from "../../../../../packages/api/src/workflows/recovery";
import { WorkflowLedgerTable } from "../../../../../packages/api/tests/oracles/workflow-ledger-table";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = "33333333-3333-4333-8333-333333333333";

function baseEnvelope() {
  return {
    tenantId: TENANT_ID,
    workflowName: "donations/saga.recovery.requested",
    schemaVersion: 1 as const,
    subject: { type: "donation_saga_outbox", id: "outbox-1" },
  };
}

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

function pendingRequest(): WorkflowDispatchRequest {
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
  };
}

const DISPATCH_INPUT = {
  tenantId: TENANT_ID,
  productArea: "donations",
  workflowName: "donations/saga.recovery.requested",
  subject: { type: "donation_saga_outbox", id: "outbox-1" },
  idempotencyKey: "donation-saga/outbox-1",
};

const ACCEPTED = { dispatched: true, eventIds: ["evt-late"], error: null };

const REFUSED = {
  dispatched: false,
  eventIds: [],
  error: "connect ECONNREFUSED",
};

const OUTCOME_COMMAND = "record_workflow_dispatch_outcome";
const LONG_AFTER = new Date("2070-01-01T00:00:00.000Z");
const SENT_AT = "2026-06-11T00:00:07.000Z";

async function atInstant<T>(instant: string, run: () => Promise<T>) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(instant));

  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
}

function ledgerTable() {
  const table = new WorkflowLedgerTable();
  table.now = "2026-06-11T00:00:00.000Z";

  return { table, client: table.client() };
}

function heldSend() {
  let entered!: () => void;
  let answer!: (result: typeof ACCEPTED | typeof REFUSED) => void;

  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });

  const result = new Promise<typeof ACCEPTED | typeof REFUSED>((resolve) => {
    answer = resolve;
  });

  const dispatcher = vi.fn(async () => {
    entered();

    return await result;
  });

  return { dispatcher, started, answer };
}

interface LedgerClientMockOptions {
  upsertData?: WorkflowDispatchRequestRow | null;
  existingData?: WorkflowDispatchRequestRow | null;
  outcome?: "recorded" | "unchanged";
  outcomeRow?: WorkflowDispatchRequestRow;
}

function createLedgerClientMock(options: LedgerClientMockOptions) {
  const upsert = vi.fn();
  const from = vi.fn();

  const rpc = vi.fn(async (_name: string, _args: JsonObject) => ({
    data: options.outcomeRow
      ? {
          outcome: options.outcome ?? "recorded",
          request: options.outcomeRow,
          tenant_id: options.outcomeRow.tenant_id,
        }
      : null,
    error: null,
  }));

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (pathname.startsWith("/rest/v1/rpc/")) {
      const body = await parsePostgrestJsonBody(init, jsonObjectSchema);
      const result = await rpc(pathname.slice(13), body);

      return Response.json(result.data);
    }

    from(pathname.slice(9));

    if (init?.method === "POST") {
      const body = await parsePostgrestJsonBody(init, jsonObjectSchema);
      upsert(body, {
        onConflict: searchParams.get("on_conflict"),
        ignoreDuplicates: new Headers(init.headers)
          .get("prefer")
          ?.includes("resolution=ignore-duplicates"),
      });

      return Response.json(options.upsertData ? [options.upsertData] : []);
    }

    return Response.json(options.existingData ?? null);
  });

  return { client, from, upsert, rpc };
}

describe("workflow event envelope context safety (#288)", () => {
  it("accepts bounded safe routing context", () => {
    const parsed = workflowEventEnvelopeSchema.safeParse({
      ...baseEnvelope(),
      dispatchRequestId: REQUEST_ID,
      context: { productArea: "donations", attempt: 2, replayed: false },
    });

    expect(parsed.success).toBe(true);
  });

  it("rejects context keys that look like sensitive content", () => {
    for (const key of [
      "emailBody",
      "renderedHtml",
      "stripeClientSecret",
      "bankAccountNumber",
      "rawPayload",
      "attachmentUrl",
    ]) {
      const parsed = workflowEventEnvelopeSchema.safeParse({
        ...baseEnvelope(),
        context: { [key]: "value" },
      });

      expect(parsed.success, `expected ${key} to be rejected`).toBe(false);
    }
  });

  it("rejects a context key that names a signed URL (#2998)", () => {
    for (const key of [
      "signedUrl",
      "signed_url",
      "signed-link",
      "SIGNEDURL",
      "receiptSignedURL",
      "receiptSignedUrls",
      "presignedLink",
      "pre_signed_download",
      "sasUrl",
      "signedDownloadUrl",
      "signedReceiptUrl",
      "signedS3Url",
      "signedGetUrl",
      "signedRequestUrl",
      "signed_download_url",
      "signed__url",
      "signedURLForReceipt",
      "signedURLValue",
      "signedURLs",
      "urlSigned",
      "presignUrl",
      "presign_url",
      "sasDownloadUrl",
      "SAS_URL",
      "signedUri",
      "signed_uri",
      "sasUri",
      "signedHref",
      "signedURLv2",
      "signedURLV2",
      "signedUrlv2",
      "signed_urlv2",
      "sasURIv3",
    ]) {
      const parsed = workflowEventEnvelopeSchema.safeParse({
        ...baseEnvelope(),
        context: {
          [key]: "https://files.example/receipt.pdf?X-Amz-Signature=abc",
        },
      });

      expect(parsed.success, `expected ${key} to be rejected`).toBe(false);
    }
  });

  it.each([
    "assignedTo",
    "designedFor",
    "urlKind",
    "designedUrl",
    "assignedUrlKind",
    "unsignedUrl",
    "preAssignedTeam",
    "kansasUrl",
    "signedLinkage",
    "signedAt",
    "signedByUserId",
    "signedAgreementId",
    "designedDownloadUrl",
    "assignedReviewerLink",
    "preSignalCheck",
    "assignedURLv2",
    "designedUrlv2",
    "sourceUrlId",
    "callbackLinkId",
    "env2RouteId",
    "apiV2RouteId",
  ])(
    "accepts %s, which resembles the signed-URL family and names no signed URL",
    (key) => {
      const parsed = workflowEventEnvelopeSchema.safeParse({
        ...baseEnvelope(),
        context: { [key]: "queue" },
      });

      expect(parsed.success).toBe(true);
    },
  );

  it.each([
    [
      "the staff retry of an inbound email",
      { retryKind: "route", requestedBy: REQUEST_ID },
    ],
    ["a resumed inbound route", { resumedByRouteId: REQUEST_ID }],
  ])("accepts the context of %s", (_producer, context) => {
    const parsed = workflowEventEnvelopeSchema.safeParse({
      ...baseEnvelope(),
      context,
    });

    expect(parsed.success).toBe(true);
  });

  it("rejects oversized context values that could smuggle record snapshots", () => {
    const parsed = workflowEventEnvelopeSchema.safeParse({
      ...baseEnvelope(),
      context: { note: "x".repeat(400) },
    });

    expect(parsed.success).toBe(false);
  });
});

describe("workflow dispatch ledger (#288)", () => {
  it("creates a new dispatch request when none exists for the idempotency key", async () => {
    const row = ledgerRow();
    const mock = createLedgerClientMock({ upsertData: row });

    const result = await createOrReuseDispatchRequest(mock.client, {
      tenantId: TENANT_ID,
      productArea: "donations",
      workflowName: "donations/saga.recovery.requested",
      subject: { type: "donation_saga_outbox", id: "outbox-1" },
      idempotencyKey: "donation-saga/outbox-1",
    });

    expect(result.reused).toBe(false);
    expect(result.request.id).toBe(REQUEST_ID);
    expect(result.request.status).toBe("pending");
    expect(mock.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant_id: TENANT_ID,
        product_area: "donations",
        idempotency_key: "donation-saga/outbox-1",
      }),
      expect.objectContaining({
        onConflict: "tenant_id,idempotency_key",
        ignoreDuplicates: true,
      }),
    );
  });

  it("reuses the existing dispatch request for a repeated idempotency key", async () => {
    const existing = ledgerRow({ status: "failed", dispatch_attempts: 2 });

    const mock = createLedgerClientMock({
      upsertData: null,
      existingData: existing,
    });

    const result = await createOrReuseDispatchRequest(mock.client, {
      tenantId: TENANT_ID,
      productArea: "donations",
      workflowName: "donations/saga.recovery.requested",
      subject: { type: "donation_saga_outbox", id: "outbox-1" },
      idempotencyKey: "donation-saga/outbox-1",
    });

    expect(result.reused).toBe(true);
    expect(result.request.status).toBe("failed");
    expect(result.request.dispatchAttempts).toBe(2);
  });

  it("records a successful immediate dispatch on the ledger row", async () => {
    const row = ledgerRow();

    const mock = createLedgerClientMock({
      upsertData: row,
      outcomeRow: ledgerRow({
        status: "dispatched",
        dispatch_attempts: 1,
        event_ids: ["evt-9"],
      }),
    });

    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: true,
      eventIds: ["evt-9"],
      error: null,
    });

    const result = await requestWorkflowDispatch(
      { client: mock.client, dispatcher },
      {
        tenantId: TENANT_ID,
        productArea: "donations",
        workflowName: "donations/saga.recovery.requested",
        subject: { type: "donation_saga_outbox", id: "outbox-1" },
        idempotencyKey: "donation-saga/outbox-1",
      },
    );

    expect(result.outcome).toBe("dispatched");

    const expectedEnvelope: unknown = expect.objectContaining({
      tenantId: TENANT_ID,
      dispatchRequestId: REQUEST_ID,
    });

    expect(dispatcher).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "donations/saga.recovery.requested",
        dedupeId: `donations/saga.recovery.requested:${REQUEST_ID}`,
        envelope: expectedEnvelope,
      }),
    );
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith(OUTCOME_COMMAND, {
      p_request_id: REQUEST_ID,
      p_dispatched: true,
      p_event_ids: ["evt-9"],
      p_error_code: null,
      p_error_message: null,
      p_retry_backoff_seconds: null,
      p_attempt_already_counted: false,
    });
  });

  it("does not downgrade a dispatched row when a concurrent handoff records failure", async () => {
    const mock = createLedgerClientMock({
      outcome: "unchanged",
      outcomeRow: ledgerRow({
        status: "dispatched",
        dispatch_attempts: 1,
        event_ids: ["evt-winner"],
      }),
    });

    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: false,
      eventIds: [],
      error: "connect ECONNREFUSED",
    });

    const result = await dispatchLedgerRequest(
      { client: mock.client, dispatcher },
      pendingRequest(),
    );

    expect(result.outcome).toBe("dispatched");
    expect(result.request.status).toBe("dispatched");
    expect(result.request.eventIds).toEqual(["evt-winner"]);
    expect(result.error).toBeNull();
    expect(mock.rpc).toHaveBeenCalledOnce();
    expect(mock.from).not.toHaveBeenCalled();
  });

  it("records a failed immediate dispatch so a later scan can recover it", async () => {
    const row = ledgerRow();

    const mock = createLedgerClientMock({
      upsertData: row,
      outcomeRow: ledgerRow({ status: "failed", dispatch_attempts: 1 }),
    });

    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: false,
      eventIds: [],
      error: "connect ECONNREFUSED",
    });

    const result = await requestWorkflowDispatch(
      { client: mock.client, dispatcher },
      {
        tenantId: TENANT_ID,
        productArea: "donations",
        workflowName: "donations/saga.recovery.requested",
        subject: { type: "donation_saga_outbox", id: "outbox-1" },
        idempotencyKey: "donation-saga/outbox-1",
      },
    );

    expect(result.outcome).toBe("failed");
    expect(mock.rpc).toHaveBeenCalledWith(OUTCOME_COMMAND, {
      p_request_id: REQUEST_ID,
      p_dispatched: false,
      p_event_ids: null,
      p_error_code: "workflow_dispatch_failed",
      p_error_message: "connect ECONNREFUSED",
      p_retry_backoff_seconds: 60,
      p_attempt_already_counted: false,
    });
  });

  it("does not re-send when the dispatch request was already dispatched", async () => {
    const dispatched = ledgerRow({ status: "dispatched" });

    const mock = createLedgerClientMock({
      upsertData: null,
      existingData: dispatched,
    });

    const dispatcher = vi.fn();

    const result = await requestWorkflowDispatch(
      { client: mock.client, dispatcher },
      {
        tenantId: TENANT_ID,
        productArea: "donations",
        workflowName: "donations/saga.recovery.requested",
        subject: { type: "donation_saga_outbox", id: "outbox-1" },
        idempotencyKey: "donation-saga/outbox-1",
      },
    );

    expect(result.outcome).toBe("already_dispatched");
    expect(dispatcher).not.toHaveBeenCalled();
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it("counts every attempt when a send in flight is accepted after the request was refused ten times and parked (#2979)", async () => {
    const { table, client } = ledgerTable();
    const inFlight = heldSend();

    const first = requestWorkflowDispatch(
      { client, dispatcher: inFlight.dispatcher },
      DISPATCH_INPUT,
    );

    await inFlight.started;

    for (let refusal = 0; refusal < 10; refusal += 1) {
      await requestWorkflowDispatch(
        { client, dispatcher: async () => REFUSED },
        DISPATCH_INPUT,
      );
    }

    const scanSender = vi.fn();
    await runDispatchRecoveryScan(
      { client, dispatcher: scanSender },
      { now: LONG_AFTER },
    );
    expect(scanSender).not.toHaveBeenCalled();
    expect(table.rows[0]).toMatchObject({
      status: "dead_letter",
      dispatch_attempts: 10,
    });

    inFlight.answer(ACCEPTED);
    const result = await first;

    expect(inFlight.dispatcher).toHaveBeenCalledOnce();
    expect(result.outcome).toBe("dispatched");
    expect(result.request.dispatchAttempts).toBe(11);
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0]).toMatchObject({
      status: "dispatched",
      dispatch_attempts: 11,
      event_ids: ["evt-late"],
    });
  });

  it("counts both attempts when a send in flight is refused after another refusal was recorded", async () => {
    const { table, client } = ledgerTable();
    const inFlight = heldSend();

    const first = requestWorkflowDispatch(
      { client, dispatcher: inFlight.dispatcher },
      DISPATCH_INPUT,
    );

    await inFlight.started;
    await requestWorkflowDispatch(
      { client, dispatcher: async () => REFUSED },
      DISPATCH_INPUT,
    );
    expect(table.rows[0]).toMatchObject({
      status: "failed",
      dispatch_attempts: 1,
    });

    inFlight.answer(REFUSED);
    const result = await first;

    expect(result.outcome).toBe("failed");
    expect(inFlight.dispatcher).toHaveBeenCalledOnce();
    expect(table.rows[0]).toMatchObject({
      status: "failed",
      dispatch_attempts: 2,
    });
  });

  it.each([
    ["accepted", ACCEPTED],
    ["refused", REFUSED],
  ])(
    "keeps another sender's delivery when its own send in flight is then %s",
    async (_own, answer) => {
      const { table, client } = ledgerTable();
      const inFlight = heldSend();

      const first = requestWorkflowDispatch(
        { client, dispatcher: inFlight.dispatcher },
        DISPATCH_INPUT,
      );

      await inFlight.started;

      const other = await requestWorkflowDispatch(
        {
          client,
          dispatcher: async () => ({
            dispatched: true,
            eventIds: ["evt-other"],
            error: null,
          }),
        },
        DISPATCH_INPUT,
      );

      expect(other.outcome).toBe("dispatched");

      inFlight.answer(answer);
      const result = await first;

      expect(result.outcome).toBe("dispatched");
      expect(result.error).toBeNull();
      expect(result.request.eventIds).toEqual(["evt-other"]);
      expect(table.rows).toHaveLength(1);
      expect(table.rows[0]).toMatchObject({
        status: "dispatched",
        dispatch_attempts: 1,
        event_ids: ["evt-other"],
      });
      const scanSender = vi.fn();
      await runDispatchRecoveryScan(
        { client, dispatcher: scanSender },
        { now: LONG_AFTER },
      );
      expect(scanSender).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["accepted", ACCEPTED, "dispatched"],
    ["refused", REFUSED, "failed"],
  ])(
    "counts a send that was %s exactly once on top of a refusal another sender records before every write that records it (#3013)",
    async (_own, answer, status) => {
      const { table, client } = ledgerTable();
      let landed = 0;
      table.beforeWrite = () => {
        if (landed < 6) {
          const first = table.rows[0];
          assert.isDefined(first);

          if (table.refusedElsewhere(first.id, 1, false)) {
            landed += 1;
          }
        }
      };

      const dispatcher = vi.fn(async () => answer);

      const result = await requestWorkflowDispatch(
        { client, dispatcher },
        DISPATCH_INPUT,
      );

      expect(dispatcher).toHaveBeenCalledOnce();
      expect(landed).toBeGreaterThan(0);
      expect(result.outcome).toBe(status);
      expect(result.request.dispatchAttempts).toBe(landed + 1);
      expect(table.rows[0]).toMatchObject({
        status,
        dispatch_attempts: landed + 1,
      });
    },
  );

  it("parks a request at its tenth refusal when five other senders refuse while a sixth records its own (#3013)", async () => {
    const { table, client } = ledgerTable();
    await createOrReuseDispatchRequest(client, DISPATCH_INPUT);
    const row1 = table.rows[0];
    assert.isDefined(row1);
    const id = row1.id;
    table.refusedElsewhere(id, 4, false);
    let others = 5;
    table.beforeWrite = () => {
      if (others > 0 && table.refusedElsewhere(id, 1, false)) {
        others -= 1;
      }
    };

    const result = await requestWorkflowDispatch(
      { client, dispatcher: async () => REFUSED },
      DISPATCH_INPUT,
    );

    table.beforeWrite = null;

    for (; others > 0; others -= 1) {
      table.refusedElsewhere(id, 1, false);
    }

    expect(result.outcome).toBe("failed");
    expect(result.error).toBe(REFUSED.error);
    expect(table.rows[0]).toMatchObject({
      status: "failed",
      dispatch_attempts: 10,
    });
    const eleventh = vi.fn(async () => ACCEPTED);

    const scan = await runDispatchRecoveryScan(
      { client, dispatcher: eleventh },
      { now: LONG_AFTER },
    );

    expect(eleventh).not.toHaveBeenCalled();
    expect(scan).toMatchObject({ dispatched: 0, deadLettered: 1 });
    expect(table.rows[0]).toMatchObject({
      status: "dead_letter",
      dispatch_attempts: 10,
    });
  });

  it.each([
    ["accepted", ACCEPTED, "dispatched", 4],
    ["refused", REFUSED, "failed", 4],
  ])(
    "counts a send that was %s on the stored count, not on the count the sender read",
    async (_own, answer, status, attempts) => {
      const { table, client } = ledgerTable();

      const { request } = await createOrReuseDispatchRequest(
        client,
        DISPATCH_INPUT,
      );

      const row2 = table.rows[0];
      assert.isDefined(row2);
      table.refusedElsewhere(row2.id, 3, false);
      expect(request.dispatchAttempts).toBe(0);

      const result = await dispatchLedgerRequest(
        { client, dispatcher: async () => answer },
        request,
      );

      expect(result.outcome).toBe(status);
      expect(result.request.dispatchAttempts).toBe(attempts);
      expect(table.rows[0]).toMatchObject({
        status,
        dispatch_attempts: attempts,
      });
    },
  );

  it.each([
    ["accepted", ACCEPTED],
    ["refused", REFUSED],
  ])(
    "records a send that was %s with one storage call and no read",
    async (_own, answer) => {
      const { client } = ledgerTable();
      const from = vi.spyOn(client, "from");
      const rpc = vi.spyOn(client, "rpc");

      const dispatcher = vi.fn(async () => {
        from.mockClear();
        rpc.mockClear();

        return answer;
      });

      await requestWorkflowDispatch({ client, dispatcher }, DISPATCH_INPUT);

      expect(dispatcher).toHaveBeenCalledOnce();
      expect(from).not.toHaveBeenCalled();
      expect(rpc).toHaveBeenCalledExactlyOnceWith(
        OUTCOME_COMMAND,
        expect.anything(),
      );
    },
  );

  it("stamps a delivery with the database's clock, not the sender's", async () => {
    const { table, client } = ledgerTable();

    const result = await atInstant(SENT_AT, () =>
      requestWorkflowDispatch(
        { client, dispatcher: async () => ACCEPTED },
        DISPATCH_INPUT,
      ),
    );

    expect(table.now).not.toBe(SENT_AT);
    expect(result.request.dispatchedAt).toBe(table.now);
    expect(table.rows[0]).toMatchObject({
      status: "dispatched",
      dispatched_at: table.now,
      last_error_code: null,
      last_error_message: null,
    });
  });

  it("backs a refusal off by one minute for each attempt the row has stored, from the database's clock", async () => {
    const { table, client } = ledgerTable();
    await createOrReuseDispatchRequest(client, DISPATCH_INPUT);
    const row3 = table.rows[0];
    assert.isDefined(row3);
    table.refusedElsewhere(row3.id, 2, false);

    const result = await atInstant(SENT_AT, () =>
      requestWorkflowDispatch(
        { client, dispatcher: async () => REFUSED },
        DISPATCH_INPUT,
      ),
    );

    expect(result.request.dispatchAttempts).toBe(3);
    expect(result.request.nextAttemptAt).toBe("2026-06-11T00:03:00.000Z");
    expect(table.rows[0]).toMatchObject({
      status: "failed",
      dispatch_attempts: 3,
      last_error_code: "workflow_dispatch_failed",
      last_error_message: REFUSED.error,
      next_attempt_at: "2026-06-11T00:03:00.000Z",
    });
  });

  it.each([
    ["an accepted", ACCEPTED],
    ["a refused", REFUSED],
  ])(
    "keeps a delivery another sender recorded just before %s send is recorded",
    async (_own, answer) => {
      const { table, client } = ledgerTable();
      table.beforeWrite = () => {
        const first = table.rows[0];
        assert.isDefined(first);
        Object.assign(first, {
          status: "dispatched",
          dispatch_attempts: 1,
          event_ids: ["evt-other"],
          dispatched_at: table.now,
        });
        table.beforeWrite = null;
      };

      const dispatcher = vi.fn(async () => answer);

      const result = await requestWorkflowDispatch(
        { client, dispatcher },
        DISPATCH_INPUT,
      );

      expect(dispatcher).toHaveBeenCalledOnce();
      expect(result.outcome).toBe("dispatched");
      expect(result.error).toBeNull();
      expect(result.request.eventIds).toEqual(["evt-other"]);
      expect(table.rows[0]).toMatchObject({
        status: "dispatched",
        dispatch_attempts: 1,
        event_ids: ["evt-other"],
      });
    },
  );

  it("leaves a request parked just before its refused send is recorded, with no thrown error and no count", async () => {
    const { table, client } = ledgerTable();
    table.beforeWrite = () => {
      const row4 = table.rows[0];
      assert.isDefined(row4);
      table.refusedElsewhere(row4.id, 1, true);
      table.beforeWrite = null;
    };

    const dispatcher = vi.fn(async () => REFUSED);

    const result = await requestWorkflowDispatch(
      { client, dispatcher },
      DISPATCH_INPUT,
    );

    expect(dispatcher).toHaveBeenCalledOnce();
    expect(result.outcome).toBe("failed");
    expect(result.error).toBe(REFUSED.error);
    expect(result.request.status).toBe("dead_letter");
    expect(table.rows[0]).toMatchObject({
      status: "dead_letter",
      dispatch_attempts: 1,
      last_error_message: "executor refused",
    });
  });

  it("records an accepted send on a request parked just before the record, and counts it", async () => {
    const { table, client } = ledgerTable();
    table.beforeWrite = () => {
      const row5 = table.rows[0];
      assert.isDefined(row5);
      table.refusedElsewhere(row5.id, 1, true);
      table.beforeWrite = null;
    };

    const dispatcher = vi.fn(async () => ACCEPTED);

    const result = await requestWorkflowDispatch(
      { client, dispatcher },
      DISPATCH_INPUT,
    );

    expect(dispatcher).toHaveBeenCalledOnce();
    expect(result.outcome).toBe("dispatched");
    expect(result.error).toBeNull();
    expect(result.request.eventIds).toEqual(["evt-late"]);
    expect(table.rows[0]).toMatchObject({
      status: "dispatched",
      dispatch_attempts: 2,
      event_ids: ["evt-late"],
      last_error_code: null,
      last_error_message: null,
    });
  });

  it.each([
    ["an accepted", ACCEPTED, null],
    ["a refused", REFUSED, REFUSED.error],
  ])(
    "writes nothing when a lease holds the request just before %s send is recorded (#2776)",
    async (_own, answer, error) => {
      const { table, client } = ledgerTable();
      table.beforeWrite = () => {
        const first = table.rows[0];
        assert.isDefined(first);
        Object.assign(first, {
          status: "processing",
          dispatch_attempts: 1,
        });
        table.beforeWrite = null;
      };

      const dispatcher = vi.fn(async () => answer);

      const result = await requestWorkflowDispatch(
        { client, dispatcher },
        DISPATCH_INPUT,
      );

      expect(dispatcher).toHaveBeenCalledOnce();
      expect(result.outcome).toBe("failed");
      expect(result.error).toBe(error);
      expect(result.request.status).toBe("processing");
      expect(table.rows[0]).toMatchObject({
        status: "processing",
        dispatch_attempts: 1,
        event_ids: [],
        dispatched_at: null,
      });
    },
  );

  it.each([
    ["an accepted", ACCEPTED],
    ["a refused", REFUSED],
  ])(
    "surfaces a failed outcome command after %s send and leaves the request for the scan",
    async (_send, sent) => {
      const { table, client } = ledgerTable();

      const dispatcher = vi.fn(async () => {
        table.fault = "update";

        return sent;
      });

      await expect(
        requestWorkflowDispatch({ client, dispatcher }, DISPATCH_INPUT),
      ).rejects.toThrow(
        new Error(
          "workflow_dispatch_request_update_failed: scripted storage failure",
        ),
      );

      table.fault = undefined;
      expect(table.rows[0]).toMatchObject({
        status: "pending",
        dispatch_attempts: 0,
      });
      const scanSender = vi.fn(async () => ACCEPTED);

      const scan = await runDispatchRecoveryScan(
        { client, dispatcher: scanSender },
        { now: LONG_AFTER },
      );

      expect(scan.dispatched).toBe(1);
      expect(table.rows[0]).toMatchObject({
        status: "dispatched",
        dispatch_attempts: 1,
      });
    },
  );

  it("a scan with room for one request sends the one that has been due longest", async () => {
    const { table, client } = ledgerTable();
    await createOrReuseDispatchRequest(client, DISPATCH_INPUT);
    await createOrReuseDispatchRequest(client, {
      ...DISPATCH_INPUT,
      subject: { type: "donation_saga_outbox", id: "outbox-2" },
      idempotencyKey: "donation-saga/outbox-2",
    });
    const [later, longest] = table.rows;
    assert.isDefined(later);
    assert.isDefined(longest);
    Object.assign(later, { next_attempt_at: "2026-06-11T00:10:00.000Z" });
    Object.assign(longest, { next_attempt_at: "2026-06-11T00:05:00.000Z" });
    const dispatcher = vi.fn(async () => ACCEPTED);

    const scan = await runDispatchRecoveryScan(
      { client, dispatcher },
      { now: LONG_AFTER, limit: 1 },
    );

    expect(scan).toMatchObject({ scanned: 1, dispatched: 1 });

    const longestEnvelope: unknown = expect.objectContaining({
      dispatchRequestId: longest.id,
    });

    expect(dispatcher).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        envelope: longestEnvelope,
      }),
    );
    expect(longest.status).toBe("dispatched");
    expect(later.status).toBe("pending");
  });

  it("refuses dispatch when the envelope would carry sensitive context", async () => {
    const row = ledgerRow();

    const mock = createLedgerClientMock({
      upsertData: row,
      outcomeRow: ledgerRow({ status: "failed", dispatch_attempts: 1 }),
    });

    const dispatcher = vi.fn();

    const result = await requestWorkflowDispatch(
      { client: mock.client, dispatcher },
      {
        tenantId: TENANT_ID,
        productArea: "donations",
        workflowName: "donations/saga.recovery.requested",
        subject: { type: "donation_saga_outbox", id: "outbox-1" },
        idempotencyKey: "donation-saga/outbox-1",
        context: { emailBody: "never put this in an event" },
      },
    );

    expect(result.outcome).toBe("failed");
    expect(dispatcher).not.toHaveBeenCalled();
    expect(result.error).toMatch(/workflow_envelope_invalid/);
    expect(JSON.stringify(mock.rpc.mock.calls)).not.toContain(
      "never put this in an event",
    );
  });
});

const transportFailures: unknown[] = [];

function checkedFetch(handler: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await handler(input, init);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };
}

afterEach(() => {
  const rejected = transportFailures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

describe("dispatchWithWorkClaim reread and inbound ownership guard", () => {
  const CLAIM_ID = "55555555-5555-4555-8555-555555555555";
  const INVITATION_ID = "66666666-6666-4666-8666-666666666666";
  const INBOUND_ID = "77777777-7777-4777-8777-777777777777";
  const OTHER_DISPATCH_ID = "88888888-8888-4888-8888-888888888888";

  function createClaimLedgerClient(options: {
    storedRow: WorkflowDispatchRequestRow;
    rereadAnswer?: { data: null; error: { message: string } | null };
    inboundMessages?: {
      id: string;
      tenant_id: string;
      initial_dispatch_request_id: string | null;
    }[];
  }) {
    let currentRow: WorkflowDispatchRequestRow = { ...options.storedRow };
    const inboundRows = [...(options.inboundMessages ?? [])];
    const queriedTables: string[] = [];

    const rpc = vi.fn(
      async (
        name: string,
        args: {
          p_attempt_already_counted?: boolean;
          p_dispatched?: boolean;
          p_error_code?: unknown;
          p_error_message?: unknown;
          p_event_ids?: string[];
          p_request_id?: string;
          p_retry_backoff_seconds?: unknown;
        } = {},
      ) => {
        if (name === "acquire_workflow_work_claim") {
          return {
            data: {
              acquired: true,
              claim_id: CLAIM_ID,
              tenant_id: currentRow.tenant_id,
              expires_at: "2026-06-11T00:05:00.000Z",
            },
            error: null,
          };
        }

        if (name === "release_workflow_work_claim") {
          return {
            data: { released: true, tenant_id: currentRow.tenant_id },
            error: null,
          };
        }

        if (name === OUTCOME_COMMAND) {
          if (args.p_request_id !== currentRow.id) {
            return {
              data: {
                outcome: "unknown_anchor",
                request_id: args.p_request_id,
              },
              error: null,
            };
          }

          const dispatched = Boolean(args.p_dispatched);

          const writable =
            currentRow.status === "pending" ||
            currentRow.status === "failed" ||
            (dispatched && currentRow.status === "dead_letter");

          if (!writable) {
            return {
              data: {
                outcome: "unchanged",
                request: { ...currentRow },
                tenant_id: currentRow.tenant_id,
              },
              error: null,
            };
          }

          const attemptAlreadyCounted = Boolean(args.p_attempt_already_counted);

          const attempts = attemptAlreadyCounted
            ? currentRow.dispatch_attempts
            : currentRow.dispatch_attempts + 1;

          const nowIso = new Date().toISOString();
          currentRow = dispatched
            ? {
                ...currentRow,
                status: "dispatched",
                dispatch_attempts: attempts,
                event_ids: Array.isArray(args.p_event_ids)
                  ? [...args.p_event_ids]
                  : [],
                dispatched_at: nowIso,
                last_error_code: null,
                last_error_message: null,
                updated_at: nowIso,
              }
            : {
                ...currentRow,
                status: "failed",
                dispatch_attempts: attempts,
                last_error_code: isString(args.p_error_code)
                  ? args.p_error_code
                  : null,
                last_error_message: isString(args.p_error_message)
                  ? args.p_error_message
                  : null,
                next_attempt_at: new Date(
                  Date.now() +
                    (isNumber(args.p_retry_backoff_seconds)
                      ? args.p_retry_backoff_seconds
                      : 0) *
                      1000 *
                      attempts,
                ).toISOString(),
                updated_at: nowIso,
              };

          return {
            data: {
              outcome: "recorded",
              request: { ...currentRow },
              tenant_id: currentRow.tenant_id,
            },
            error: null,
          };
        }

        throw new Error(`Unexpected claim RPC ${name}`);
      },
    );

    const client = createFakeSupabaseClient(
      checkedFetch(async (input, init) => {
        const { pathname, searchParams } = postgrestRequestUrl(input);

        if (pathname.startsWith("/rest/v1/rpc/") && init?.method === "POST") {
          const args = await parsePostgrestJsonBody(
            init,
            z.looseObject({
              p_request_id: z.string().optional(),
              p_attempt_already_counted: z.boolean().optional(),
              p_dispatched: z.boolean().optional(),
              p_event_ids: z.array(z.string()).optional(),
            }),
          );

          const result = await rpc(pathname.slice(13), args);

          return Response.json(result.data);
        }

        const table = pathname.slice(9);
        queriedTables.push(table);

        if (
          !pathname.startsWith("/rest/v1/") ||
          !searchParams.has("id") ||
          !searchParams.has("tenant_id")
        ) {
          throw new Error(`Unscoped claim query on ${table}`);
        }

        function matches(
          row: Pick<WorkflowDispatchRequestRow, "id" | "tenant_id"> &
            Partial<
              Pick<WorkflowDispatchRequestRow, "status" | "dispatch_attempts">
            >,
        ) {
          for (const [key, filter] of searchParams) {
            if (key === "select") {
              continue;
            }

            if (key === "status" && filter.startsWith("in.(") && row.status) {
              if (!filter.slice(4, -1).split(",").includes(row.status)) {
                return false;
              }
            } else if (
              (key === "tenant_id" ||
                key === "id" ||
                key === "status" ||
                key === "dispatch_attempts") &&
              filter.startsWith("eq.")
            ) {
              if (filter !== `eq.${row[key]}`) {
                return false;
              }
            } else {
              throw new Error(`Unexpected claim filter ${key}`);
            }
          }

          return true;
        }

        if (table === "email_inbound_messages" && init?.method === "GET") {
          return Response.json(inboundRows.filter(matches));
        }

        if (table !== "workflow_dispatch_requests") {
          throw new Error(`Unexpected claim table ${table}`);
        }

        if (init?.method === "GET") {
          if (options.rereadAnswer) {
            const { error } = options.rereadAnswer;

            return Response.json(error, { status: error ? 400 : 200 });
          }

          return matches(currentRow)
            ? Response.json(currentRow)
            : Response.json({ message: "missing row" }, { status: 406 });
        }

        if (init?.method !== "PATCH") {
          throw new Error("Unexpected claim operation");
        }

        if (!matches(currentRow)) {
          return Response.json([]);
        }

        const patch = await parsePostgrestJsonBody(init, jsonObjectSchema);
        currentRow = workflowDispatchRequestRowSchema.parse({
          ...currentRow,
          ...patch,
        });

        return Response.json([currentRow]);
      }),
    );

    return {
      client,
      queriedTables,
      getRow: () => currentRow,
      rpc,
    };
  }

  it("dispatches a pending member invitation request without running the inbound-email ownership check", async () => {
    const storedRow = ledgerRow({
      product_area: "identity",
      workflow_name: MEMBER_INVITATION_EVENT,
      subject_type: "membership_invitation",
      subject_id: INVITATION_ID,
      idempotency_key: `membership/invitation/${INVITATION_ID}`,
      status: "pending",
      dispatch_attempts: 0,
    });

    const fake = createClaimLedgerClient({ storedRow });

    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: true,
      eventIds: ["evt-invite-1"],
      error: null,
    });

    const result = await dispatchWithWorkClaim(
      { client: fake.client, dispatcher },
      mapWorkflowDispatchRequestRow(storedRow),
      "members",
    );

    expect(result.outcome).toBe("dispatched");
    expect(result.request.status).toBe("dispatched");
    expect(result.request.lastErrorCode).toBeNull();
    expect(result.request.dispatchAttempts).toBe(1);
    expect(result.request.eventIds).toEqual(["evt-invite-1"]);
    expect(fake.getRow().last_error_code).toBeNull();
    expect(fake.queriedTables).not.toContain("email_inbound_messages");

    const invitationEnvelope: unknown = expect.objectContaining({
      tenantId: TENANT_ID,
      workflowName: MEMBER_INVITATION_EVENT,
      dispatchRequestId: REQUEST_ID,
      subject: { type: "membership_invitation", id: INVITATION_ID },
    });

    expect(dispatcher).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: MEMBER_INVITATION_EVENT,
        dedupeId: `${MEMBER_INVITATION_EVENT}:${REQUEST_ID}`,
        envelope: invitationEnvelope,
      }),
    );
  });

  it("reports the stored failure when another attempt preceded the invitation reread", async () => {
    const stale = ledgerRow({
      product_area: "identity",
      workflow_name: MEMBER_INVITATION_EVENT,
      subject_type: "membership_invitation",
      subject_id: INVITATION_ID,
      idempotency_key: `membership/invitation/${INVITATION_ID}`,
    });

    const fake = createClaimLedgerClient({
      storedRow: {
        ...stale,
        status: "failed",
        dispatch_attempts: 1,
        last_error_message: "earlier dispatch refused",
      },
    });

    const dispatcher = vi.fn();

    const result = await dispatchWithWorkClaim(
      { client: fake.client, dispatcher },
      mapWorkflowDispatchRequestRow(stale),
      "members",
    );

    expect(result.outcome).toBe("failed");
    expect(result.error).toBe("earlier dispatch refused");
    expect(result.request.lastErrorMessage).toBe("earlier dispatch refused");
    expect(dispatcher).not.toHaveBeenCalled();
  });

  it.each([
    {
      kind: "member invitation",
      caller: "members",
      row: {
        product_area: "identity",
        workflow_name: MEMBER_INVITATION_EVENT,
        subject_type: "membership_invitation",
        subject_id: INVITATION_ID,
        idempotency_key: `membership/invitation/${INVITATION_ID}`,
      },
    },
    {
      kind: "inbound resume",
      caller: "inbound-email-resume",
      row: {
        product_area: "email",
        workflow_name: EMAIL_INBOUND_PROCESS_EVENT,
        subject_type: "email_inbound_message",
        subject_id: INBOUND_ID,
        idempotency_key: `inbound-email-resume/${INBOUND_ID}/1`,
      },
    },
  ] as const)(
    "skips resending the $kind request when reread sees it is already dispatched",
    async ({ row, caller }) => {
      const stalePending = ledgerRow({
        ...row,
        status: "pending",
        dispatch_attempts: 0,
      });

      const storedDispatched = ledgerRow({
        ...stalePending,
        status: "dispatched",
        dispatch_attempts: 1,
        event_ids: ["evt-earlier"],
      });

      const fake = createClaimLedgerClient({ storedRow: storedDispatched });

      const dispatcher = vi.fn(async () => ({
        dispatched: true,
        eventIds: ["evt-duplicate"],
        error: null,
      }));

      const result = await dispatchWithWorkClaim(
        { client: fake.client, dispatcher },
        mapWorkflowDispatchRequestRow(stalePending),
        caller,
      );

      expect(result.outcome).toBe("already_dispatched");
      expect(result.request.eventIds).toEqual(["evt-earlier"]);
      expect(dispatcher).not.toHaveBeenCalled();
      expect(fake.queriedTables).not.toContain("email_inbound_messages");
    },
  );

  it.each([
    {
      reread: "fails",
      answer: { data: null, error: { message: "permission denied" } },
      cause: "permission denied",
    },
    {
      reread: "finds no row",
      answer: { data: null, error: null },
      cause: "missing row",
    },
  ])(
    "does not send a member invitation whose reread $reread, names the cause and releases the claim",
    async ({ answer, cause }) => {
      const storedRow = ledgerRow({
        product_area: "identity",
        workflow_name: MEMBER_INVITATION_EVENT,
        subject_type: "membership_invitation",
        subject_id: INVITATION_ID,
        idempotency_key: `membership/invitation/${INVITATION_ID}`,
        status: "pending",
        dispatch_attempts: 0,
      });

      const fake = createClaimLedgerClient({ storedRow, rereadAnswer: answer });
      const dispatcher = vi.fn();

      await expect(
        dispatchWithWorkClaim(
          { client: fake.client, dispatcher },
          mapWorkflowDispatchRequestRow(storedRow),
          "members",
        ),
      ).rejects.toThrow(
        new Error(`workflow_dispatch_request_lookup_failed: ${cause}`),
      );
      expect(dispatcher).not.toHaveBeenCalled();
      expect(fake.rpc).toHaveBeenCalledWith(
        "release_workflow_work_claim",
        expect.objectContaining({ p_claim_id: CLAIM_ID }),
      );
      expect(fake.getRow()).toEqual(storedRow);
    },
  );

  it("still retires a superseded inbound-email dispatch request as inbound_dispatch_superseded", async () => {
    const storedRow = ledgerRow({
      product_area: "email",
      workflow_name: EMAIL_INBOUND_PROCESS_EVENT,
      subject_type: "email_inbound_message",
      subject_id: INBOUND_ID,
      idempotency_key: `inbound-email/${INBOUND_ID}`,
      status: "pending",
      dispatch_attempts: 0,
    });

    const fake = createClaimLedgerClient({
      storedRow,
      inboundMessages: [
        {
          id: INBOUND_ID,
          tenant_id: TENANT_ID,
          initial_dispatch_request_id: OTHER_DISPATCH_ID,
        },
      ],
    });

    const dispatcher = vi.fn();

    const result = await dispatchWithWorkClaim(
      { client: fake.client, dispatcher },
      mapWorkflowDispatchRequestRow(storedRow),
      "inbound-email-dispatch",
    );

    expect(result.outcome).toBe("already_dispatched");
    expect(result.error).toBeNull();
    expect(result.request.status).toBe("dispatched");
    expect(result.request.lastErrorCode).toBe("inbound_dispatch_superseded");
    expect(fake.getRow().last_error_code).toBe("inbound_dispatch_superseded");
    expect(fake.queriedTables).toContain("email_inbound_messages");
    expect(dispatcher).not.toHaveBeenCalled();
  });

  it("sends a claimed route-resume inbound-email request although the message names another first request", async () => {
    const storedRow = ledgerRow({
      product_area: "email",
      workflow_name: EMAIL_INBOUND_PROCESS_EVENT,
      subject_type: "email_inbound_message",
      subject_id: INBOUND_ID,
      idempotency_key: `inbound-email-route-resume/${INBOUND_ID}/route-99999999-9999-4999-8999-999999999999`,
      context: { resumedByRouteId: "99999999-9999-4999-8999-999999999999" },
      status: "failed",
      dispatch_attempts: 1,
    });

    const fake = createClaimLedgerClient({
      storedRow,
      inboundMessages: [
        {
          id: INBOUND_ID,
          tenant_id: TENANT_ID,
          initial_dispatch_request_id: OTHER_DISPATCH_ID,
        },
      ],
    });

    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: true,
      eventIds: ["evt-route-resume"],
      error: null,
    });

    const result = await dispatchWithWorkClaim(
      { client: fake.client, dispatcher },
      mapWorkflowDispatchRequestRow(storedRow),
      "dispatch-recovery-scan",
    );

    expect(result.outcome).toBe("dispatched");
    expect(result.request.lastErrorCode).toBeNull();
    expect(fake.getRow().status).toBe("dispatched");
    expect(fake.getRow().event_ids).toEqual(["evt-route-resume"]);
    expect(fake.queriedTables).not.toContain("email_inbound_messages");

    const inboundEnvelope: unknown = expect.objectContaining({
      dispatchRequestId: REQUEST_ID,
      subject: { type: "email_inbound_message", id: INBOUND_ID },
    });

    expect(dispatcher).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ envelope: inboundEnvelope }),
    );
  });

  it("counts each failing inbound-resume send once and dead-letters after ten attempts with 60s * n backoff", async () => {
    const { table, client } = ledgerTable();
    table.autoOwnInbound = true;
    const baseMs = Date.parse("2026-06-11T00:00:00.000Z");
    table.now = new Date(baseMs).toISOString();
    table.seedStored(
      {
        tenantId: TENANT_ID,
        productArea: "email",
        workflowName: EMAIL_INBOUND_PROCESS_EVENT,
        subject: { type: "email_inbound_message", id: INBOUND_ID },
        idempotencyKey: `inbound-email-resume/${INBOUND_ID}/1`,
        context: {},
      },
      table.now,
    );
    const dispatcher = vi.fn(async () => REFUSED);

    vi.useFakeTimers({ toFake: ["Date"] });

    try {
      let currentMs = baseMs;

      for (let attempt = 1; attempt <= 10; attempt += 1) {
        vi.setSystemTime(currentMs);
        table.now = new Date(currentMs).toISOString();

        const summary = await runDispatchRecoveryScan(
          { client, dispatcher },
          { now: new Date(currentMs) },
        );

        const expectedNextMs = currentMs + 60_000 * attempt;
        expect(summary).toMatchObject({
          dispatched: 0,
          failed: 1,
          deadLettered: 0,
        });
        expect(dispatcher).toHaveBeenCalledTimes(attempt);
        expect(table.rows[0]).toMatchObject({
          status: "failed",
          dispatch_attempts: attempt,
          next_attempt_at: new Date(expectedNextMs).toISOString(),
        });
        currentMs = expectedNextMs;
      }

      vi.setSystemTime(currentMs);
      table.now = new Date(currentMs).toISOString();

      const parked = await runDispatchRecoveryScan(
        { client, dispatcher },
        { now: new Date(currentMs) },
      );

      expect(parked).toMatchObject({
        dispatched: 0,
        failed: 0,
        deadLettered: 1,
      });
      expect(dispatcher).toHaveBeenCalledTimes(10);
      expect(table.rows[0]).toMatchObject({
        status: "dead_letter",
        dispatch_attempts: 10,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the inbound-resume start fence against concurrent dispatch and counts an accepted send once", async () => {
    const { table, client } = ledgerTable();
    table.autoOwnInbound = true;

    const seeded = table.seedStored({
      tenantId: TENANT_ID,
      productArea: "email",
      workflowName: EMAIL_INBOUND_PROCESS_EVENT,
      subject: { type: "email_inbound_message", id: INBOUND_ID },
      idempotencyKey: `inbound-email-resume/${INBOUND_ID}/2`,
      context: {},
    });

    const blockedDispatcher = vi.fn(async () => ACCEPTED);
    table.beforeWrite = () => {
      table.beforeWrite = null;
      const row6 = table.rows[0];
      assert.isDefined(row6);
      row6.dispatch_attempts = 1;
    };

    const fenced = await dispatchWithWorkClaim(
      { client, dispatcher: blockedDispatcher },
      mapWorkflowDispatchRequestRow(
        workflowDispatchRequestRowSchema.parse(seeded),
      ),
      "inbound-email-resume",
    );

    expect(fenced.outcome).toBe("pending");
    expect(blockedDispatcher).not.toHaveBeenCalled();

    const row7 = table.rows[0];
    assert.isDefined(row7);
    row7.dispatch_attempts = 0;
    const acceptedDispatcher = vi.fn(async () => ACCEPTED);

    const delivered = await dispatchWithWorkClaim(
      { client, dispatcher: acceptedDispatcher },
      mapWorkflowDispatchRequestRow(
        workflowDispatchRequestRowSchema.parse(seeded),
      ),
      "inbound-email-resume",
    );

    expect(delivered.outcome).toBe("dispatched");
    expect(delivered.request.dispatchAttempts).toBe(1);
    expect(table.rows[0]).toMatchObject({
      status: "dispatched",
      dispatch_attempts: 1,
      event_ids: ["evt-late"],
    });
    expect(acceptedDispatcher).toHaveBeenCalledOnce();
  });

  it.each([
    {
      step: "the prepared request's handoff",
      fault: "update",
      names: "prepared",
    },
    { step: "preparing the resume request", fault: "insert", names: "earlier" },
  ] as const)(
    "names the $names request when $step fails and the claim release fails too",
    async ({ fault, names }) => {
      const { table, client } = ledgerTable();

      const earlier = table.seedStored({
        tenantId: TENANT_ID,
        productArea: "donations",
        workflowName: "donations/saga.recovery.requested",
        subject: { type: "donation_saga_outbox", id: "outbox-1" },
        idempotencyKey: "donation-saga/outbox-1",
        context: {},
      });

      table.failedReleaseTenants.add(TENANT_ID);
      table.fault = fault;
      const dispatcher = vi.fn(async () => ACCEPTED);

      const handoff = dispatchWithWorkClaim(
        { client, dispatcher },
        mapWorkflowDispatchRequestRow(
          workflowDispatchRequestRowSchema.parse(earlier),
        ),
        "dispatch-recovery-scan",
        "donation-saga/outbox-1/resume",
      );

      await expect(handoff).rejects.toBeInstanceOf(HandoffAndReleaseError);

      const prepared = table.rows.find(
        (row) => row.idempotency_key === "donation-saga/outbox-1/resume",
      );

      expect(Boolean(prepared)).toBe(names === "prepared");
      await expect(handoff).rejects.toHaveProperty(
        "requestId",
        (names === "prepared" ? prepared : earlier)?.id,
      );
    },
  );
});

describe("workflow dispatch ledger migration", () => {
  const migration = readFileSync(
    new URL(
      "../../../../../supabase/migrations/20260611134500_workflow_dispatch_ledger.sql",
      import.meta.url,
    ),
    "utf-8",
  );

  it("scopes dispatch request idempotency by tenant", () => {
    expect(migration).toMatch(/UNIQUE \(tenant_id, idempotency_key\)/);
    expect(migration).toMatch(
      /tenant_id UUID NOT NULL REFERENCES public\.tenants/,
    );
  });

  it("tracks handoff status, attempts, and recovery eligibility", () => {
    expect(migration).toMatch(
      /status IN \('pending', 'dispatched', 'failed', 'dead_letter'\)/,
    );
    expect(migration).toMatch(/dispatch_attempts INTEGER NOT NULL DEFAULT 0/);
    expect(migration).toMatch(
      /idx_workflow_dispatch_requests_recovery[\s\S]*WHERE status IN \('pending', 'failed'\)/,
    );
  });

  it("locks the ledger down to the service role", () => {
    expect(migration).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(migration).toMatch(
      /REVOKE ALL ON TABLE public\.workflow_dispatch_requests FROM anon/,
    );
    expect(migration).toMatch(
      /REVOKE ALL ON TABLE public\.workflow_dispatch_requests FROM authenticated/,
    );
    expect(migration).toMatch(
      /GRANT ALL ON TABLE public\.workflow_dispatch_requests TO service_role/,
    );
  });
});
