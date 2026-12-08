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
  const updateEq = {
    in: updateIn,
    select: vi.fn().mockReturnValue({ maybeSingle: updateMaybeSingle }),
  };
  const update = vi.fn().mockReturnValue({
    eq: vi.fn().mockReturnValue(updateEq),
  });

  const from = vi.fn().mockReturnValue({ upsert, select, update });

  return { client: { from } as never, from, upsert, select, update };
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
    const request: WorkflowDispatchRequest = {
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
    const updateEq = { in: updateIn };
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
