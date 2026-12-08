import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import {
  EMAIL_INBOUND_PROCESS_EVENT,
  MEMBER_INVITATION_EVENT,
  workflowEventEnvelopeSchema,
} from "../../../../../packages/api/src/workflows/events";
import {
  createOrReuseDispatchRequest,
  dispatchLedgerRequest,
  dispatchWithWorkClaim,
  mapWorkflowDispatchRequestRow,
  requestWorkflowDispatch,
  type WorkflowDispatchRequest,
  type WorkflowDispatchRequestRow,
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
    return result;
  });
  return { dispatcher, started, answer };
}

function refusingUnder(
  table: WorkflowLedgerTable,
  writes: number[],
  underLastWrite?: () => void,
) {
  const inner = table.client() as unknown as {
    from(name: string): { update(patch: unknown): unknown };
  };
  let write = 0;
  const from = (name: string) => {
    const queries = inner.from(name);
    return new Proxy(queries, {
      get(target, property, receiver) {
        if (property !== "update")
          return Reflect.get(target, property, receiver);
        return (patch: unknown) => {
          write += 1;
          if (writes.includes(write))
            table.refusedElsewhere(table.rows[0]!.id, 1, false);
          if (write === Math.max(...writes) + 1) underLastWrite?.();
          return target.update(patch);
        };
      },
    });
  };
  return { from } as never;
}

function steppingUnder(
  table: WorkflowLedgerTable,
  operations: Record<number, () => void>,
) {
  const inner = table.client() as unknown as {
    from(name: string): unknown;
  };
  let operation = 0;
  const from = (name: string) => {
    operation += 1;
    operations[operation]?.();
    return inner.from(name);
  };
  return { from } as never;
}

interface LedgerClientMockOptions {
  upsertData?: WorkflowDispatchRequestRow | null;
  existingData?: WorkflowDispatchRequestRow | null;
  updateData?: WorkflowDispatchRequestRow | null;
}

function createLedgerClientMock(options: LedgerClientMockOptions) {
  const upsert = vi.fn().mockReturnValue({
    select: vi.fn().mockReturnValue({
      maybeSingle: vi
        .fn()
        .mockResolvedValue({ data: options.upsertData ?? null, error: null }),
    }),
  });

  const existingSingle = vi
    .fn()
    .mockResolvedValue({ data: options.existingData ?? null, error: null });
  const select = vi.fn().mockReturnValue({
    eq: vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue({ single: existingSingle }),
    }),
  });

  const updateMaybeSingle = vi
    .fn()
    .mockResolvedValue({ data: options.updateData ?? null, error: null });
  const updateIn = vi.fn().mockReturnValue({
    select: vi.fn().mockReturnValue({ maybeSingle: updateMaybeSingle }),
  });
  const updateEq: Record<string, unknown> = {
    in: updateIn,
    select: vi.fn().mockReturnValue({ maybeSingle: updateMaybeSingle }),
  };
  updateEq.eq = vi.fn().mockReturnValue(updateEq);
  const update = vi.fn().mockReturnValue({
    eq: vi.fn().mockReturnValue(updateEq),
  });

  const from = vi.fn().mockReturnValue({ upsert, select, update });

  return { client: { from } as never, from, upsert, select, update, updateIn };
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
      updateData: ledgerRow({ status: "dispatched" }),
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
    expect(dispatcher).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "donations/saga.recovery.requested",
        dedupeId: `donations/saga.recovery.requested:${REQUEST_ID}`,
        envelope: expect.objectContaining({
          tenantId: TENANT_ID,
          dispatchRequestId: REQUEST_ID,
        }),
      }),
    );
    expect(mock.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "dispatched",
        event_ids: ["evt-9"],
        dispatch_attempts: 1,
      }),
    );
    expect(mock.update().eq).toHaveBeenCalledWith("id", REQUEST_ID);
  });

  it("does not downgrade a dispatched row when a concurrent handoff records failure", async () => {
    const request = pendingRequest();

    const dispatchedRow = ledgerRow({
      status: "dispatched",
      dispatch_attempts: 1,
      event_ids: ["evt-winner"],
    });

    const updateMaybeSingle = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: dispatchedRow, error: null });
    const updateIn = vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({ maybeSingle: updateMaybeSingle }),
    });
    const updateEq: Record<string, unknown> = { in: updateIn };
    updateEq.eq = vi.fn().mockReturnValue(updateEq);
    const update = vi.fn().mockReturnValue({
      eq: vi.fn().mockReturnValue(updateEq),
    });

    const existingSingle = vi
      .fn()
      .mockResolvedValue({ data: dispatchedRow, error: null });
    const from = vi.fn().mockReturnValue({
      update,
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({ single: existingSingle }),
      }),
    });

    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: false,
      eventIds: [],
      error: "connect ECONNREFUSED",
    });

    const result = await dispatchLedgerRequest(
      { client: { from } as never, dispatcher },
      request,
    );

    expect(result.outcome).toBe("dispatched");
    expect(result.request.status).toBe("dispatched");
    expect(result.error).toBeNull();
    expect(updateIn).toHaveBeenCalledWith("status", ["pending", "failed"]);
  });

  it("records a failed immediate dispatch so a later scan can recover it", async () => {
    const row = ledgerRow();
    const mock = createLedgerClientMock({
      upsertData: row,
      updateData: ledgerRow({ status: "failed" }),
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
    expect(mock.update).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "failed",
        dispatch_attempts: 1,
        last_error_message: "connect ECONNREFUSED",
      }),
    );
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
    expect(mock.update).not.toHaveBeenCalled();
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

    expect(inFlight.dispatcher).toHaveBeenCalledTimes(1);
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
    expect(inFlight.dispatcher).toHaveBeenCalledTimes(1);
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
    "counts every refusal when the row moves again under the second and the third write of a send that was %s",
    async (_own, answer, status) => {
      const { table } = ledgerTable();
      const client = refusingUnder(table, [2, 3]);
      const dispatcher = vi.fn(async () => {
        table.refusedElsewhere(table.rows[0]!.id, 1, false);
        return answer;
      });

      const result = await requestWorkflowDispatch(
        { client, dispatcher },
        DISPATCH_INPUT,
      );

      expect(dispatcher).toHaveBeenCalledTimes(1);
      expect(result.outcome).toBe(status);
      expect(result.request.dispatchAttempts).toBe(4);
      expect(table.rows[0]).toMatchObject({
        status,
        dispatch_attempts: 4,
      });
    },
  );

  it("records an accepted send without the count guard after the attempt count moved under five writes", async () => {
    const { table } = ledgerTable();
    const client = refusingUnder(table, [2, 3, 4, 5]);
    const dispatcher = vi.fn(async () => {
      table.refusedElsewhere(table.rows[0]!.id, 1, false);
      return ACCEPTED;
    });

    const result = await atInstant(SENT_AT, () =>
      requestWorkflowDispatch({ client, dispatcher }, DISPATCH_INPUT),
    );

    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe("dispatched");
    expect(table.rows[0]).toMatchObject({
      status: "dispatched",
      dispatch_attempts: 5,
      event_ids: ["evt-late"],
      last_error_code: null,
      last_error_message: null,
    });
    expect(result.request.dispatchedAt).toBe(SENT_AT);
    expect(table.rows[0]?.dispatched_at).toBe(SENT_AT);
    const scanSender = vi.fn();
    await runDispatchRecoveryScan(
      { client: table.client(), dispatcher: scanSender },
      { now: LONG_AFTER },
    );
    expect(scanSender).not.toHaveBeenCalled();
  });

  it.each([
    ["refused three more times", false, 8],
    ["parked", true, 6],
  ])(
    "records an accepted send, and never lowers the attempt count, when the row is %s under its last write",
    async (_what, parks, attempts) => {
      const { table } = ledgerTable();
      const client = refusingUnder(table, [2, 3, 4, 5], () => {
        table.refusedElsewhere(table.rows[0]!.id, parks ? 1 : 3, parks);
      });
      const dispatcher = vi.fn(async () => {
        table.refusedElsewhere(table.rows[0]!.id, 1, false);
        return ACCEPTED;
      });

      const result = await atInstant(SENT_AT, () =>
        requestWorkflowDispatch({ client, dispatcher }, DISPATCH_INPUT),
      );

      expect(dispatcher).toHaveBeenCalledTimes(1);
      expect(result.outcome).toBe("dispatched");
      expect(result.request.eventIds).toEqual(["evt-late"]);
      expect(table.rows[0]).toMatchObject({
        status: "dispatched",
        dispatch_attempts: attempts,
        event_ids: ["evt-late"],
        last_error_code: null,
        last_error_message: null,
      });
      expect(result.request.dispatchedAt).toBe(SENT_AT);
      expect(table.rows[0]?.dispatched_at).toBe(SENT_AT);
    },
  );

  it("returns the failed row, with no thrown error, and leaves it for the scan when the attempt count moved under five writes of a refused send", async () => {
    const { table } = ledgerTable();
    const client = refusingUnder(table, [2, 3, 4, 5]);
    const dispatcher = vi.fn(async () => {
      table.refusedElsewhere(table.rows[0]!.id, 1, false);
      return REFUSED;
    });

    const result = await requestWorkflowDispatch(
      { client, dispatcher },
      DISPATCH_INPUT,
    );

    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe("failed");
    expect(result.error).toBe(REFUSED.error);
    expect(result.request.status).toBe("failed");
    expect(result.request.dispatchAttempts).toBe(5);
    expect(result.request.lastErrorMessage).toBe("executor refused");
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0]).toMatchObject({
      status: "failed",
      dispatch_attempts: 5,
      last_error_message: "executor refused",
    });
    const scanSender = vi.fn(async () => ACCEPTED);
    const scan = await runDispatchRecoveryScan(
      { client: table.client(), dispatcher: scanSender },
      { now: LONG_AFTER },
    );
    expect(scanSender).toHaveBeenCalledTimes(1);
    expect(scan.dispatched).toBe(1);
    expect(table.rows[0]).toMatchObject({
      status: "dispatched",
      dispatch_attempts: 6,
      event_ids: ["evt-late"],
    });
  });

  it("returns the failed row, with no thrown error, when another sender delivers after the last reread of a refused send", async () => {
    const { table } = ledgerTable();
    const client = refusingUnder(table, [2, 3, 4, 5]);
    const dispatcher = vi.fn(async () => {
      table.refusedElsewhere(table.rows[0]!.id, 1, false);
      return REFUSED;
    });

    const result = await requestWorkflowDispatch(
      { client, dispatcher },
      DISPATCH_INPUT,
    );
    Object.assign(table.rows[0]!, {
      status: "dispatched",
      dispatch_attempts: 6,
      event_ids: ["evt-other"],
      dispatched_at: table.now,
    });

    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe("failed");
    expect(result.error).toBe(REFUSED.error);
    expect(table.rows[0]).toMatchObject({
      status: "dispatched",
      dispatch_attempts: 6,
      event_ids: ["evt-other"],
    });
  });

  it("records an accepted send when a claim took the row before its reread and released it before its next write", async () => {
    const { table, client } = ledgerTable();
    const { request } = await createOrReuseDispatchRequest(
      client,
      DISPATCH_INPUT,
    );
    const stepped = steppingUnder(table, {
      2: () => {
        const row = table.rows[0]!;
        Object.assign(row, {
          status: "processing",
          dispatch_attempts: row.dispatch_attempts + 1,
        });
      },
      3: () => {
        Object.assign(table.rows[0]!, { status: "failed" });
      },
    });
    const dispatcher = vi.fn(async () => {
      table.refusedElsewhere(table.rows[0]!.id, 1, false);
      return ACCEPTED;
    });

    const result = await dispatchLedgerRequest(
      { client: stepped, dispatcher },
      request,
    );

    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe("dispatched");
    expect(result.error).toBeNull();
    expect(table.rows[0]).toMatchObject({
      status: "dispatched",
      dispatch_attempts: 3,
      event_ids: ["evt-late"],
    });
  });

  it("records a refused send when a claim took the row before its reread and released it before its next write", async () => {
    const { table, client } = ledgerTable();
    const { request } = await createOrReuseDispatchRequest(
      client,
      DISPATCH_INPUT,
    );
    const stepped = steppingUnder(table, {
      2: () => {
        const row = table.rows[0]!;
        Object.assign(row, {
          status: "processing",
          dispatch_attempts: row.dispatch_attempts + 1,
        });
      },
      3: () => {
        Object.assign(table.rows[0]!, { status: "failed" });
      },
    });
    const dispatcher = vi.fn(async () => {
      table.refusedElsewhere(table.rows[0]!.id, 1, false);
      return REFUSED;
    });

    const result = await dispatchLedgerRequest(
      { client: stepped, dispatcher },
      request,
    );

    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe("failed");
    expect(result.error).toBe(REFUSED.error);
    expect(table.rows[0]).toMatchObject({
      status: "failed",
      dispatch_attempts: 3,
      last_error_message: REFUSED.error,
    });
  });

  it("records an accepted send when a claim that held the row parks it before the reread, at the count the send already read", async () => {
    const { table, client } = ledgerTable();
    const { request } = await createOrReuseDispatchRequest(
      client,
      DISPATCH_INPUT,
    );
    const stepped = steppingUnder(table, {
      2: () => {
        const row = table.rows[0]!;
        Object.assign(row, {
          status: "processing",
          dispatch_attempts: row.dispatch_attempts + 1,
        });
      },
      4: () => {
        Object.assign(table.rows[0]!, {
          status: "dead_letter",
          dead_letter_at: table.now,
        });
      },
    });
    const dispatcher = vi.fn(async () => {
      table.refusedElsewhere(table.rows[0]!.id, 1, false);
      return ACCEPTED;
    });

    const result = await dispatchLedgerRequest(
      { client: stepped, dispatcher },
      request,
    );

    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe("dispatched");
    expect(result.error).toBeNull();
    expect(result.request.eventIds).toEqual(["evt-late"]);
    expect(table.rows[0]).toMatchObject({
      status: "dispatched",
      dispatch_attempts: 3,
      event_ids: ["evt-late"],
    });
  });

  it.each([
    ["accepted", "the count", 1, ACCEPTED, "dispatched", null, ["evt-late"]],
    ["refused", "the count", 1, REFUSED, "failed", REFUSED.error, []],
    [
      "accepted",
      "a count below the one",
      2,
      ACCEPTED,
      "dispatched",
      null,
      ["evt-late"],
    ],
    [
      "refused",
      "a count below the one",
      2,
      REFUSED,
      "failed",
      REFUSED.error,
      [],
    ],
  ])(
    "records a send that was %s when an older writer puts back %s the send first read",
    async (_own, _where, firstRead, answer, status, error, eventIds) => {
      const { table, client } = ledgerTable();
      await createOrReuseDispatchRequest(client, DISPATCH_INPUT);
      table.refusedElsewhere(table.rows[0]!.id, firstRead, false);
      const { request } = await createOrReuseDispatchRequest(
        client,
        DISPATCH_INPUT,
      );
      expect(request.dispatchAttempts).toBe(firstRead);
      const stepped = steppingUnder(table, {
        2: () => {
          Object.assign(table.rows[0]!, {
            status: "failed",
            dispatch_attempts: 1,
          });
        },
      });
      const dispatcher = vi.fn(async () => {
        table.refusedElsewhere(table.rows[0]!.id, 1, false);
        return answer;
      });

      const result = await dispatchLedgerRequest(
        { client: stepped, dispatcher },
        request,
      );

      expect(dispatcher).toHaveBeenCalledTimes(1);
      expect(result.outcome).toBe(status);
      expect(result.error).toBe(error);
      expect(table.rows[0]).toMatchObject({
        status,
        dispatch_attempts: 2,
        event_ids: eventIds,
      });
    },
  );

  it.each([
    ["an accepted", "delivered", ACCEPTED, "dispatched", "dispatched", null],
    ["a refused", "delivered", REFUSED, "dispatched", "dispatched", null],
    ["a refused", "parked", REFUSED, "dead_letter", "failed", REFUSED.error],
  ])(
    "stops after one write and one reread when %s send reads the row %s by another sender",
    async (_own, what, answer, status, outcome, error) => {
      const parks = what === "parked";
      const { table, client } = ledgerTable();
      const { request } = await createOrReuseDispatchRequest(
        client,
        DISPATCH_INPUT,
      );
      let operations = 0;
      const stepped = steppingUnder(table, {
        1: () => {
          operations = 1;
        },
        2: () => {
          operations = 2;
        },
        3: () => {
          operations = 3;
          Object.assign(table.rows[0]!, {
            status: "failed",
            dispatch_attempts: 7,
          });
        },
      });
      const dispatcher = vi.fn(async () => {
        const row = table.rows[0]!;
        if (parks) table.refusedElsewhere(row.id, 1, true);
        else
          Object.assign(row, {
            status: "dispatched",
            dispatch_attempts: 1,
            event_ids: ["evt-other"],
            dispatched_at: table.now,
          });
        return answer;
      });

      const result = await dispatchLedgerRequest(
        { client: stepped, dispatcher },
        request,
      );

      expect(operations).toBe(2);
      expect(result.outcome).toBe(outcome);
      expect(result.error).toBe(error);
      expect(result.request.status).toBe(status);
      expect(table.rows[0]).toMatchObject({
        status,
        dispatch_attempts: 1,
      });
    },
  );

  it("never lowers the attempt count when two more refusals land under the fifth write of a refused send", async () => {
    const { table } = ledgerTable();
    const client = refusingUnder(table, [2, 3, 4], () => {
      table.refusedElsewhere(table.rows[0]!.id, 2, false);
    });
    const dispatcher = vi.fn(async () => {
      table.refusedElsewhere(table.rows[0]!.id, 1, false);
      return REFUSED;
    });

    const result = await requestWorkflowDispatch(
      { client, dispatcher },
      DISPATCH_INPUT,
    );

    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe("failed");
    expect(result.request.dispatchAttempts).toBe(6);
    expect(table.rows[0]).toMatchObject({
      status: "failed",
      dispatch_attempts: 6,
    });
  });

  it.each([
    ["delivered it", false, "dispatched", "dispatched", null],
    ["parked it", true, "dead_letter", "failed", REFUSED.error],
  ])(
    "returns the row as it stands, with no thrown error, when a refused send finds another sender %s under its fifth write",
    async (_what, parks, status, outcome, error) => {
      const { table } = ledgerTable();
      const client = refusingUnder(table, [2, 3, 4], () => {
        const row = table.rows[0]!;
        if (parks) {
          table.refusedElsewhere(row.id, 1, true);
          return;
        }
        Object.assign(row, {
          status: "dispatched",
          dispatch_attempts: row.dispatch_attempts + 1,
          event_ids: ["evt-other"],
          dispatched_at: table.now,
        });
      });
      const dispatcher = vi.fn(async () => {
        table.refusedElsewhere(table.rows[0]!.id, 1, false);
        return REFUSED;
      });

      const result = await requestWorkflowDispatch(
        { client, dispatcher },
        DISPATCH_INPUT,
      );

      expect(dispatcher).toHaveBeenCalledTimes(1);
      expect(result.outcome).toBe(outcome);
      expect(result.error).toBe(error);
      expect(result.request.status).toBe(status);
      expect(table.rows[0]).toMatchObject({
        status,
        dispatch_attempts: 5,
      });
    },
  );

  it("keeps a delivery that leaves the attempt count unchanged and lands under the second write of a refused send", async () => {
    const { table } = ledgerTable();
    const client = refusingUnder(table, [1], () => {
      Object.assign(table.rows[0]!, {
        status: "dispatched",
        event_ids: ["evt-other"],
        dispatched_at: table.now,
        last_error_code: null,
        last_error_message: null,
      });
    });
    const dispatcher = vi.fn(async () => REFUSED);

    const result = await requestWorkflowDispatch(
      { client, dispatcher },
      DISPATCH_INPUT,
    );

    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe("dispatched");
    expect(result.error).toBeNull();
    expect(table.rows[0]).toMatchObject({
      status: "dispatched",
      dispatch_attempts: 1,
      event_ids: ["evt-other"],
    });
  });

  it("keeps a delivery another sender recorded under the last write of an accepted send", async () => {
    const { table } = ledgerTable();
    const client = refusingUnder(table, [2, 3, 4, 5], () => {
      Object.assign(table.rows[0]!, {
        status: "dispatched",
        event_ids: ["evt-other"],
        dispatched_at: table.now,
      });
    });
    const dispatcher = vi.fn(async () => {
      table.refusedElsewhere(table.rows[0]!.id, 1, false);
      return ACCEPTED;
    });

    const result = await requestWorkflowDispatch(
      { client, dispatcher },
      DISPATCH_INPUT,
    );

    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe("dispatched");
    expect(table.rows[0]).toMatchObject({
      status: "dispatched",
      dispatch_attempts: 5,
      event_ids: ["evt-other"],
    });
  });

  it("a scan with room for one request sends the one that has been due longest", async () => {
    const { table, client } = ledgerTable();
    await createOrReuseDispatchRequest(client, DISPATCH_INPUT);
    await createOrReuseDispatchRequest(client, {
      ...DISPATCH_INPUT,
      subject: { type: "donation_saga_outbox", id: "outbox-2" },
      idempotencyKey: "donation-saga/outbox-2",
    });
    const [later, longest] = table.rows;
    Object.assign(later!, { next_attempt_at: "2026-06-11T00:10:00.000Z" });
    Object.assign(longest!, { next_attempt_at: "2026-06-11T00:05:00.000Z" });
    const dispatcher = vi.fn(async () => ACCEPTED);

    const scan = await runDispatchRecoveryScan(
      { client, dispatcher },
      { now: LONG_AFTER, limit: 1 },
    );

    expect(scan).toMatchObject({ scanned: 1, dispatched: 1 });
    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(dispatcher).toHaveBeenCalledWith(
      expect.objectContaining({
        envelope: expect.objectContaining({ dispatchRequestId: longest!.id }),
      }),
    );
    expect(longest!.status).toBe("dispatched");
    expect(later!.status).toBe("pending");
  });

  it("refuses dispatch when the envelope would carry sensitive context", async () => {
    const row = ledgerRow();
    const mock = createLedgerClientMock({
      upsertData: row,
      updateData: ledgerRow({ status: "failed" }),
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
  });
});

describe("dispatchWithWorkClaim reread and inbound ownership guard", () => {
  const CLAIM_ID = "55555555-5555-4555-8555-555555555555";
  const INVITATION_ID = "66666666-6666-4666-8666-666666666666";
  const INBOUND_ID = "77777777-7777-4777-8777-777777777777";
  const OTHER_DISPATCH_ID = "88888888-8888-4888-8888-888888888888";

  function createClaimLedgerClient(options: {
    storedRow: WorkflowDispatchRequestRow;
    inboundMessages?: Array<{
      id: string;
      tenant_id: string;
      initial_dispatch_request_id: string | null;
    }>;
  }) {
    let currentRow: WorkflowDispatchRequestRow = { ...options.storedRow };
    const inboundRows = [...(options.inboundMessages ?? [])];
    const queriedTables: string[] = [];

    const rpc = vi.fn(async (name: string) => {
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
      return { data: null, error: { message: `unexpected rpc ${name}` } };
    });

    const from = vi.fn((table: string) => {
      queriedTables.push(table);
      if (table === "workflow_dispatch_requests") {
        return {
          select: () => {
            const filters: Array<[string, unknown]> = [];
            const chain = {
              eq: (col: string, val: unknown) => {
                filters.push([col, val]);
                return chain;
              },
              single: async () => {
                const matches = filters.every(
                  ([col, val]) =>
                    (currentRow as unknown as Record<string, unknown>)[col] ===
                    val,
                );
                return matches
                  ? { data: { ...currentRow }, error: null }
                  : { data: null, error: { message: "missing row" } };
              },
            };
            return chain;
          },
          update: (patch: Partial<WorkflowDispatchRequestRow>) => {
            const eqFilters: Array<[string, unknown]> = [];
            let inFilter: [string, unknown[]] | null = null;
            const chain = {
              eq: (col: string, val: unknown) => {
                eqFilters.push([col, val]);
                return chain;
              },
              in: (col: string, vals: unknown[]) => {
                inFilter = [col, vals];
                return chain;
              },
              select: () => ({
                maybeSingle: async () => {
                  const rowRecord = currentRow as unknown as Record<
                    string,
                    unknown
                  >;
                  const eqMatches = eqFilters.every(
                    ([col, val]) => rowRecord[col] === val,
                  );
                  const inMatches =
                    !inFilter || inFilter[1].includes(rowRecord[inFilter[0]]);
                  if (!eqMatches || !inMatches) {
                    return { data: null, error: null };
                  }
                  currentRow = { ...currentRow, ...patch };
                  return { data: { ...currentRow }, error: null };
                },
              }),
            };
            return chain;
          },
        };
      }
      if (table === "email_inbound_messages") {
        return {
          select: () => {
            const filters: Array<[string, unknown]> = [];
            const chain = {
              eq: (col: string, val: unknown) => {
                filters.push([col, val]);
                return chain;
              },
              maybeSingle: async () => {
                const found =
                  inboundRows.find((row) =>
                    filters.every(
                      ([col, val]) =>
                        (row as unknown as Record<string, unknown>)[col] ===
                        val,
                    ),
                  ) ?? null;
                return { data: found, error: null };
              },
            };
            return chain;
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    });

    return {
      client: { from, rpc } as never,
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
    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(dispatcher).toHaveBeenCalledWith(
      expect.objectContaining({
        name: MEMBER_INVITATION_EVENT,
        dedupeId: `${MEMBER_INVITATION_EVENT}:${REQUEST_ID}`,
        envelope: expect.objectContaining({
          tenantId: TENANT_ID,
          workflowName: MEMBER_INVITATION_EVENT,
          dispatchRequestId: REQUEST_ID,
          subject: { type: "membership_invitation", id: INVITATION_ID },
        }),
      }),
    );
  });

  it("skips resending a member invitation request when reread sees it is already dispatched", async () => {
    const stalePending = ledgerRow({
      product_area: "identity",
      workflow_name: MEMBER_INVITATION_EVENT,
      subject_type: "membership_invitation",
      subject_id: INVITATION_ID,
      idempotency_key: `membership/invitation/${INVITATION_ID}`,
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
    const dispatcher = vi.fn();

    const result = await dispatchWithWorkClaim(
      { client: fake.client, dispatcher },
      mapWorkflowDispatchRequestRow(stalePending),
      "members",
    );

    expect(result.outcome).toBe("already_dispatched");
    expect(result.request.eventIds).toEqual(["evt-earlier"]);
    expect(dispatcher).not.toHaveBeenCalled();
    expect(fake.queriedTables).not.toContain("email_inbound_messages");
  });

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
    expect(result.request.status).toBe("dispatched");
    expect(result.request.lastErrorCode).toBe("inbound_dispatch_superseded");
    expect(fake.getRow().last_error_code).toBe("inbound_dispatch_superseded");
    expect(fake.queriedTables).toContain("email_inbound_messages");
    expect(dispatcher).not.toHaveBeenCalled();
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
    table.underUpdate = () => {
      table.underUpdate = null;
      table.rows[0]!.dispatch_attempts = 1;
    };

    const fenced = await dispatchWithWorkClaim(
      { client, dispatcher: blockedDispatcher },
      mapWorkflowDispatchRequestRow(seeded as WorkflowDispatchRequestRow),
      "inbound-email-resume",
    );

    expect(fenced.outcome).toBe("pending");
    expect(blockedDispatcher).not.toHaveBeenCalled();

    table.rows[0]!.dispatch_attempts = 0;
    const acceptedDispatcher = vi.fn(async () => ACCEPTED);
    const delivered = await dispatchWithWorkClaim(
      { client, dispatcher: acceptedDispatcher },
      mapWorkflowDispatchRequestRow(seeded as WorkflowDispatchRequestRow),
      "inbound-email-resume",
    );

    expect(delivered.outcome).toBe("dispatched");
    expect(delivered.request.dispatchAttempts).toBe(1);
    expect(table.rows[0]).toMatchObject({
      status: "dispatched",
      dispatch_attempts: 1,
      event_ids: ["evt-late"],
    });
    expect(acceptedDispatcher).toHaveBeenCalledTimes(1);
  });
});

describe("workflow dispatch ledger migration", () => {
  const migration = readFileSync(
    new URL(
      "../../../../../supabase/migrations/20260611134500_workflow_dispatch_ledger.sql",
      import.meta.url,
    ),
    "utf8",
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
