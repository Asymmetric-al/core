import { readFileSync } from "node:fs";

import * as email from "@asym/email";
import * as delivery from "../../../../../packages/api/src/email/inbound-delivery";
import * as crypto from "../../../../../packages/api/src/email/crypto";

import { describe, expect, it, vi } from "vitest";

import {
  acquireWorkClaim,
  releaseWorkClaim,
} from "../../../../../packages/api/src/workflows/claims";
import { EMAIL_INBOUND_PROCESS_EVENT } from "../../../../../packages/api/src/workflows/events";
import {
  HandoffAndReleaseError,
  mapWorkflowDispatchRequestRow,
  type WorkflowDispatchRequestRow,
} from "../../../../../packages/api/src/workflows/ledger";
import { runDispatchRecoveryScan } from "../../../../../packages/api/src/workflows/recovery";
import { WorkflowLedgerTable } from "../../../../../packages/api/tests/oracles/workflow-ledger-table";

import type { WorkflowDispatchInput } from "../../../../../packages/api/src/workflows/dispatch";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "44444444-4444-4444-8444-444444444444";
const CLAIM_ID = "55555555-5555-4555-8555-555555555555";

function recoverableRow(
  overrides: Partial<WorkflowDispatchRequestRow> = {},
): WorkflowDispatchRequestRow {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    tenant_id: TENANT_A,
    product_area: "donations",
    workflow_name: "donations/saga.recovery.requested",
    subject_type: "donation_saga_outbox",
    subject_id: "outbox-1",
    idempotency_key: "donation-saga/outbox-1",
    schema_version: 1,
    status: "failed",
    dispatch_attempts: 1,
    next_attempt_at: "2026-06-11T00:00:00.000Z",
    last_error_code: "workflow_dispatch_failed",
    last_error_message: "connect ECONNREFUSED",
    event_ids: [],
    context: {},
    dispatched_at: null,
    dead_letter_at: null,
    created_at: "2026-06-11T00:00:00.000Z",
    updated_at: "2026-06-11T00:00:00.000Z",
    ...overrides,
  };
}

function storedMessage(
  tenant: string,
): Awaited<ReturnType<typeof delivery.storeInboundMessage>> {
  return {
    success: true,
    error: null,
    count: null,
    status: 200,
    statusText: "OK",
    data: { stored: true, id: tenant, tenant_id: tenant },
  };
}

const recoveredMail = {
  id: "mail",
  created_at: new Date().toISOString(),
  from: "from@example.invalid",
  to: [],
  subject: "test",
  bcc: [],
  cc: [],
  reply_to: [],
  received_for: [],
  message_id: "mail",
  attachments: [],
};

describe("product work claims (#289)", () => {
  it("acquires a claim for a tenant-scoped work item", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        acquired: true,
        claim_id: CLAIM_ID,
        expires_at: "2026-06-11T00:05:00.000Z",
        tenant_id: TENANT_A,
      },
      error: null,
    });

    const result = await acquireWorkClaim({ rpc } as never, {
      tenantId: TENANT_A,
      subject: { type: "donation_saga_outbox", id: "outbox-1" },
      claimedBy: "dispatch-recovery-scan",
    });

    expect(result.acquired).toBe(true);
    expect(result.claimId).toBe(CLAIM_ID);
    expect(rpc).toHaveBeenCalledWith("acquire_workflow_work_claim", {
      p_tenant_id: TENANT_A,
      p_subject_type: "donation_saga_outbox",
      p_subject_id: "outbox-1",
      p_claimed_by: "dispatch-recovery-scan",
      p_ttl_seconds: 300,
    });
  });

  it("reports a duplicate attempt when an active claim already exists", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { acquired: false, tenant_id: TENANT_A },
      error: null,
    });

    const result = await acquireWorkClaim({ rpc } as never, {
      tenantId: TENANT_A,
      subject: { type: "donation_saga_outbox", id: "outbox-1" },
      claimedBy: "manual-replay",
    });

    expect(result.acquired).toBe(false);
    expect(result.claimId).toBeNull();
  });

  it("releases an acquired claim", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: { released: true, tenant_id: TENANT_A },
      error: null,
    });

    const released = await releaseWorkClaim({ rpc } as never, {
      tenantId: TENANT_A,
      claimId: CLAIM_ID,
    });

    expect(released).toBe(true);
    expect(rpc).toHaveBeenCalledWith("release_workflow_work_claim", {
      p_tenant_id: TENANT_A,
      p_claim_id: CLAIM_ID,
      p_status: "released",
    });
  });
});

interface ScanClientOptions {
  rows: WorkflowDispatchRequestRow[];
  inboundRows?: WorkflowDispatchRequestRow[];
  inboxReadFails?: boolean;
  releaseFails?: boolean;
  deferredOutcomeFails?: boolean | "both";
  deferredInboxes?: boolean;
  deferredOutcomeRejects?: boolean;
  deferredOutcomeNotAwaited?: boolean;
  settingsReadFails?: boolean;
  inboxRows?: Array<{ id: string; tenant_id: string; resend_email_id: string }>;
  tenantStatusFails?: boolean;
  acquireResults: Array<{ acquired: boolean; claim_id?: string }>;
}

type Call = [string, ...unknown[]];

function recordedQuery(calls: Call[], answer: (calls: Call[]) => unknown[]) {
  const query: Record<string, unknown> = {};
  for (const method of [
    "select",
    "in",
    "lte",
    "eq",
    "neq",
    "is",
    "not",
    "order",
    "limit",
  ])
    query[method] = (...args: unknown[]) => {
      calls.push([method, ...args]);
      return query;
    };
  const one = () =>
    Promise.resolve({ data: answer(calls)[0] ?? null, error: null });
  query.single = one;
  query.maybeSingle = one;
  query.then = (
    onFulfilled?: (value: { data: unknown[]; error: null }) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ) =>
    Promise.resolve({ data: answer(calls), error: null }).then(
      onFulfilled,
      onRejected,
    );
  return query;
}

const asksInbound = (calls: Call[]) =>
  calls.some(
    ([method, column, value]) =>
      method === "eq" &&
      column === "workflow_name" &&
      value === EMAIL_INBOUND_PROCESS_EVENT,
  );

function createScanClientMock(options: ScanClientOptions) {
  const ledgerReads: Call[][] = [];
  const otherReads: Record<string, Call[]> = {};
  const select = vi.fn((...args: unknown[]) => {
    const calls: Call[] = [["select", ...args]];
    ledgerReads.push(calls);
    return recordedQuery(calls, (seen) => {
      const id = seen.find(
        ([method, column]) => method === "eq" && column === "id",
      )?.[2];
      const all = [...options.rows, ...(options.inboundRows ?? [])];
      if (id) return all.filter((row) => row.id === id);
      return asksInbound(seen) ? (options.inboundRows ?? []) : options.rows;
    });
  });

  const from = vi.fn((table: string) => {
    if (table === "workflow_dispatch_requests") return { select };
    if (table === "tenants" && options.tenantStatusFails)
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              Promise.resolve({
                data: null,
                error: { message: "tenant status unavailable" },
              }),
          }),
        }),
      };
    if (table !== "email_inbound_messages" && table !== "tenant_email_settings")
      throw new Error(`unexpected table ${table}`);
    if (table === "email_inbound_messages" && options.inboxReadFails)
      throw new Error("inbox unavailable");
    if (table === "tenant_email_settings" && options.settingsReadFails)
      throw new Error("settings unavailable");
    const calls: Call[] = [];
    const previous = otherReads[table] ?? [];
    otherReads[table] = previous;
    const query = recordedQuery(calls, (seen) => {
      previous.push(...seen);
      if (
        table === "email_inbound_messages" &&
        String(seen[0]?.[1]).startsWith("id, tenant_id, resend_email_id")
      )
        return options.inboxRows ?? [];
      if (
        table === "tenant_email_settings" &&
        (options.deferredOutcomeFails || options.deferredInboxes)
      )
        return [TENANT_A, TENANT_B].map((tenantId) => ({
          id: tenantId,
          tenant_id: tenantId,
          connection_verified_at: "2026-06-11T00:00:00Z",
          resend_api_key_encrypted: "malformed-envelope",
        }));
      if (seen[0]?.[1] !== "initial_dispatch_request_id") return [];
      return (options.inboundRows ?? [])
        .filter(
          (row) =>
            seen.some(
              ([method, column, value]) =>
                method === "eq" && column === "id" && value === row.subject_id,
            ) &&
            seen.some(
              ([method, column, value]) =>
                method === "eq" &&
                column === "tenant_id" &&
                value === row.tenant_id,
            ),
        )
        .map((row) => ({ initial_dispatch_request_id: row.id }));
    });
    return query;
  });

  const recordedInboxOutcomes: Array<{ settingsId: string; outcome: string }> =
    [];
  const rpc = vi.fn();
  // Guarded RPCs echo the tenant they ran for (#2250).
  rpc.mockImplementation(
    (
      fn: string,
      args: {
        p_tenant_id?: string;
        p_settings_id?: string;
        p_outcome?: string;
        p_request_id?: string;
        p_dispatched?: boolean;
        p_attempt_already_counted?: boolean;
      },
    ) => {
      if (fn === "record_workflow_dispatch_outcome") {
        const row = [...options.rows, ...(options.inboundRows ?? [])].find(
          (item) => item.id === args.p_request_id,
        );
        return Promise.resolve({
          data: row
            ? {
                outcome: "recorded",
                request: {
                  ...row,
                  status: args.p_dispatched ? "dispatched" : "failed",
                  dispatch_attempts: args.p_attempt_already_counted
                    ? row.dispatch_attempts
                    : row.dispatch_attempts + 1,
                },
                tenant_id: row.tenant_id,
              }
            : { outcome: "unknown_anchor", request_id: args.p_request_id },
          error: null,
        });
      }
      if (
        fn === "mark_tenant_email_settings_inbound_proven" &&
        options.deferredOutcomeRejects &&
        args.p_settings_id === TENANT_A
      )
        return Promise.reject(new Error("connection reset"));
      if (
        (fn === "release_workflow_work_claim" && options.releaseFails) ||
        (fn === "mark_tenant_email_settings_inbound_proven" &&
          options.deferredOutcomeFails &&
          (args.p_settings_id === TENANT_A ||
            options.deferredOutcomeFails === "both"))
      )
        return Promise.resolve({
          data: null,
          error: { message: "unavailable" },
        });
      if (
        fn === "mark_tenant_email_settings_inbound_proven" &&
        options.deferredOutcomeNotAwaited
      )
        return Promise.resolve({ data: false, error: null });
      if (
        fn === "mark_tenant_email_settings_inbound_proven" &&
        args.p_settings_id &&
        args.p_outcome
      ) {
        recordedInboxOutcomes.push({
          settingsId: args.p_settings_id,
          outcome: args.p_outcome,
        });
        return Promise.resolve({ data: true, error: null });
      }
      const echo = { tenant_id: args.p_tenant_id };
      if (fn === "acquire_workflow_work_claim") {
        const next = options.acquireResults.shift() ?? {
          acquired: true,
          claim_id: CLAIM_ID,
        };
        return Promise.resolve({ data: { ...next, ...echo }, error: null });
      }
      return Promise.resolve({
        data: { released: true, ...echo },
        error: null,
      });
    },
  );

  return {
    client: { from, rpc } as never,
    from,
    rpc,
    recordedInboxOutcomes,
    ledgerReads,
    otherReads,
  };
}

describe("dispatch recovery scan (#289)", () => {
  it("keeps a rival scan from sending again while the accepted outcome is being recorded", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-12T00:00:00.000Z";
    const row = recoverableRow();
    table.rows.push(row);
    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: true,
      eventIds: ["receipt"],
      error: null,
    });
    const options = { now: new Date(table.now) };
    const rival = table.client();
    let rivalSummary:
      Awaited<ReturnType<typeof runDispatchRecoveryScan>> | undefined;
    const beforeRecord = async () => {
      rivalSummary = await runDispatchRecoveryScan(
        { client: rival, dispatcher },
        options,
      );
    };
    const owner = table.client(beforeRecord);
    await runDispatchRecoveryScan({ client: owner, dispatcher }, options);
    expect(dispatcher).toHaveBeenCalledOnce();
    expect(rivalSummary).toMatchObject({
      scanned: 1,
      skippedClaimed: 1,
      dispatched: 0,
    });
    expect(row).toMatchObject({
      status: "dispatched",
      dispatch_attempts: 2,
      event_ids: ["receipt"],
    });
  });

  it("redispatches recoverable requests after acquiring a work claim", async () => {
    const row = recoverableRow();
    const mock = createScanClientMock({
      rows: [row],
      acquireResults: [{ acquired: true, claim_id: CLAIM_ID }],
    });
    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: true,
      eventIds: ["evt-2"],
      error: null,
    });

    const summary = await runDispatchRecoveryScan(
      { client: mock.client, dispatcher },
      { limit: 10 },
    );

    expect(summary.scanned).toBe(1);
    expect(summary.dispatched).toBe(1);
    expect(dispatcher).toHaveBeenCalledTimes(1);
    expect(mock.rpc).toHaveBeenCalledWith(
      "acquire_workflow_work_claim",
      expect.objectContaining({
        p_tenant_id: TENANT_A,
        p_subject_type: "donation_saga_outbox",
        p_subject_id: "outbox-1",
      }),
    );
    expect(mock.rpc).toHaveBeenCalledWith("record_workflow_dispatch_outcome", {
      p_request_id: row.id,
      p_dispatched: true,
      p_event_ids: ["evt-2"],
      p_error_code: null,
      p_error_message: null,
      p_retry_backoff_seconds: null,
      p_attempt_already_counted: false,
    });
    expect(mock.rpc).toHaveBeenCalledWith(
      "release_workflow_work_claim",
      expect.objectContaining({ p_tenant_id: TENANT_A, p_claim_id: CLAIM_ID }),
    );
  });

  it.each([
    ["release_workflow_work_claim", { releaseFails: true }],
    [
      "mark_tenant_email_settings_inbound_proven",
      { deferredOutcomeFails: true },
    ],
  ] as const)(
    "requests a retry when %s fails after durable work",
    async (operation, fault) => {
      const row = recoverableRow();
      const mock = createScanClientMock({
        rows: [row],
        acquireResults: [],
        ...fault,
      });
      const dispatcher = vi.fn().mockResolvedValue({
        dispatched: true,
        eventIds: ["accepted"],
        error: null,
      });
      const scan = runDispatchRecoveryScan({ client: mock.client, dispatcher });
      await expect(scan).rejects.toMatchObject({
        name: "DispatchRecoveryRunError",
        summary: { dispatched: 1 },
      });
      await expect(scan).rejects.toHaveProperty("failures", [
        operation === "release_workflow_work_claim"
          ? { operation: "release-claim", requestId: row.id }
          : { operation: "record-inbound-outcome", settingsId: TENANT_A },
      ]);
      expect(mock.rpc).toHaveBeenCalledWith(operation, expect.any(Object));
      expect(dispatcher).toHaveBeenCalledOnce();
    },
  );

  it("identifies both failed settings writes", async () => {
    const mock = createScanClientMock({
      rows: [],
      acquireResults: [],
      deferredOutcomeFails: "both",
    });
    await expect(
      runDispatchRecoveryScan({ client: mock.client }),
    ).rejects.toHaveProperty(
      "failures",
      [TENANT_A, TENANT_B].map((settingsId) => ({
        operation: "record-inbound-outcome",
        settingsId,
      })),
    );
  });

  it("reports a thrown handoff and its failed release", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-12T00:00:00.000Z";
    const row = recoverableRow();
    table.rows.push(row);
    table.failedReleaseTenants.add(row.tenant_id);
    table.fault = "update";
    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: true,
      eventIds: ["accepted"],
      error: null,
    });
    await expect(
      runDispatchRecoveryScan(
        { client: table.client(), dispatcher },
        { now: new Date(table.now) },
      ),
    ).rejects.toMatchObject({
      failures: [
        { operation: "dispatch-request", requestId: row.id },
        { operation: "release-claim", requestId: row.id },
      ],
      summary: { failed: 1, dispatched: 0 },
    });
    expect(dispatcher).toHaveBeenCalledOnce();
  });

  it("reports deferred message releases even when a settings write also fails", async () => {
    const mock = createScanClientMock({
      rows: [],
      acquireResults: [],
      deferredOutcomeFails: true,
    });
    using decrypt = vi.spyOn(crypto, "decryptResendApiKey").mockReturnValue("");
    using active = vi
      .spyOn(delivery, "isInboundTenantActive")
      .mockResolvedValue(true);
    using list = vi
      .spyOn(email, "listReceivedEmails")
      .mockResolvedValue([recoveredMail]);
    using store = vi
      .spyOn(delivery, "storeInboundMessage")
      .mockResolvedValueOnce(storedMessage(TENANT_A))
      .mockResolvedValueOnce(storedMessage(TENANT_B));
    using dispatch = vi
      .spyOn(delivery, "dispatchInboundMessage")
      .mockImplementation(async (_client, tenant) => ({
        outcome: "dispatched",
        request: mapWorkflowDispatchRequestRow(
          recoverableRow({ id: tenant, tenant_id: tenant }),
        ),
        reused: true,
        error: null,
        claimReleaseFailed: "refused",
      }));
    await expect(
      runDispatchRecoveryScan({ client: mock.client }),
    ).rejects.toHaveProperty("failures", [
      { operation: "release-claim", requestId: TENANT_A },
      { operation: "record-inbound-outcome", settingsId: TENANT_A },
      { operation: "release-claim", requestId: TENANT_B },
    ]);
    expect(mock.recordedInboxOutcomes).toEqual([
      { settingsId: TENANT_B, outcome: "recovered" },
    ]);
  });

  it("records the second deferred inbox outcome even when the first write fails", async () => {
    const mock = createScanClientMock({
      rows: [],
      acquireResults: [],
      deferredOutcomeFails: true,
    });
    await expect(
      runDispatchRecoveryScan({ client: mock.client }),
    ).rejects.toMatchObject({
      name: "DispatchRecoveryRunError",
      failures: [{ operation: "record-inbound-outcome", settingsId: TENANT_A }],
    });
    expect(mock.recordedInboxOutcomes).toEqual([
      { settingsId: TENANT_B, outcome: "incomplete" },
    ]);
  });

  it("ends the run as succeeded when the deferred inboxes no longer await the outcome it records", async () => {
    const mock = createScanClientMock({
      rows: [],
      acquireResults: [],
      deferredInboxes: true,
      deferredOutcomeNotAwaited: true,
    });
    await expect(
      runDispatchRecoveryScan({ client: mock.client }),
    ).resolves.toMatchObject({ failed: 0 });
    expect(
      mock.rpc.mock.calls.filter(
        ([fn]) => fn === "mark_tenant_email_settings_inbound_proven",
      ),
    ).toHaveLength(2);
  });

  it("records the next deferred inbox outcome after a write that rejects, then ends the run as failed", async () => {
    const mock = createScanClientMock({
      rows: [],
      acquireResults: [],
      deferredInboxes: true,
      deferredOutcomeRejects: true,
    });
    await expect(
      runDispatchRecoveryScan({ client: mock.client }),
    ).rejects.toMatchObject({
      name: "DispatchRecoveryRunError",
      failures: [{ operation: "record-inbound-outcome", settingsId: TENANT_A }],
    });
    expect(mock.recordedInboxOutcomes).toEqual([
      { settingsId: TENANT_B, outcome: "incomplete" },
    ]);
  });

  it("reports a recovered message's thrown handoff and its failed release, then records the inbox as incomplete", async () => {
    const mock = createScanClientMock({
      rows: [],
      acquireResults: [],
      deferredInboxes: true,
    });
    using decrypt = vi.spyOn(crypto, "decryptResendApiKey").mockReturnValue("");
    using active = vi
      .spyOn(delivery, "isInboundTenantActive")
      .mockResolvedValue(true);
    using list = vi
      .spyOn(email, "listReceivedEmails")
      .mockResolvedValue([recoveredMail]);
    using store = vi
      .spyOn(delivery, "storeInboundMessage")
      .mockResolvedValueOnce(storedMessage(TENANT_A))
      .mockResolvedValueOnce(storedMessage(TENANT_B));
    using dispatch = vi
      .spyOn(delivery, "dispatchInboundMessage")
      .mockImplementation(async (_client, tenant) => {
        throw new HandoffAndReleaseError(
          "request-" + tenant,
          new Error("handoff unavailable"),
        );
      });
    await expect(
      runDispatchRecoveryScan({ client: mock.client }),
    ).rejects.toHaveProperty(
      "failures",
      [TENANT_A, TENANT_B].flatMap((tenant) => [
        { operation: "dispatch-message", messageId: tenant },
        { operation: "release-claim", requestId: "request-" + tenant },
      ]),
    );
    expect(mock.recordedInboxOutcomes).toEqual([
      { settingsId: TENANT_A, outcome: "incomplete" },
      { settingsId: TENANT_B, outcome: "incomplete" },
    ]);
  });

  it("reports a recovered message whose handoff throws without a release failure, then works the next inbox", async () => {
    const mock = createScanClientMock({
      rows: [],
      acquireResults: [],
      deferredInboxes: true,
    });
    using decrypt = vi.spyOn(crypto, "decryptResendApiKey").mockReturnValue("");
    using active = vi
      .spyOn(delivery, "isInboundTenantActive")
      .mockResolvedValue(true);
    using list = vi
      .spyOn(email, "listReceivedEmails")
      .mockResolvedValue([recoveredMail]);
    using store = vi
      .spyOn(delivery, "storeInboundMessage")
      .mockResolvedValueOnce(storedMessage(TENANT_A))
      .mockResolvedValueOnce(storedMessage(TENANT_B));
    using dispatch = vi
      .spyOn(delivery, "dispatchInboundMessage")
      .mockRejectedValue(new Error("inbound_dispatch_history_failed"));
    await expect(
      runDispatchRecoveryScan({ client: mock.client }),
    ).rejects.toHaveProperty("failures", [
      { operation: "dispatch-message", messageId: TENANT_A },
      { operation: "dispatch-message", messageId: TENANT_B },
    ]);
    for (const step of [decrypt, active, list, store, dispatch])
      expect(step).toHaveBeenCalledTimes(2);
    expect(mock.recordedInboxOutcomes).toEqual([
      { settingsId: TENANT_A, outcome: "incomplete" },
      { settingsId: TENANT_B, outcome: "incomplete" },
    ]);
  });

  it.each([false, true])(
    "delivers the later due request after the first release fails (second release fails: %s)",
    async (secondReleaseFails) => {
      const table = new WorkflowLedgerTable();
      table.now = "2026-06-12T00:00:00.000Z";
      const first = recoverableRow();
      const second = recoverableRow({
        id: "66666666-6666-4666-8666-666666666666",
        tenant_id: TENANT_B,
        subject_id: "outbox-2",
      });
      table.rows.push(first, second);
      table.failedReleaseTenants.add(TENANT_A);
      if (secondReleaseFails) table.failedReleaseTenants.add(TENANT_B);
      const dispatcher = vi
        .fn()
        .mockResolvedValueOnce({
          dispatched: true,
          eventIds: ["first"],
          error: null,
        })
        .mockResolvedValueOnce({
          dispatched: true,
          eventIds: ["second"],
          error: null,
        });
      const scan = runDispatchRecoveryScan(
        { client: table.client(), dispatcher },
        { now: new Date(table.now) },
      );
      await expect(scan).rejects.toHaveProperty(
        "failures",
        (secondReleaseFails ? [first, second] : [first]).map((row) => ({
          operation: "release-claim",
          requestId: row.id,
        })),
      );
      expect(second).toMatchObject({
        status: "dispatched",
        dispatch_attempts: 2,
        event_ids: ["second"],
      });
      expect(first).toMatchObject({
        status: "dispatched",
        dispatch_attempts: 2,
        event_ids: ["first"],
      });
      expect(dispatcher).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    { send: "an accepted", throws: false },
    { send: "a thrown", throws: true },
  ])(
    "reports $send handoff whose claim another worker took over before its release, and keeps that worker's claim",
    async ({ throws }) => {
      const table = new WorkflowLedgerTable();
      table.now = "2026-06-12T00:00:00.000Z";
      const row = recoverableRow();
      table.rows.push(row);
      table.claimsTakenOver.add(TENANT_A);
      if (throws) table.fault = "update";
      const dispatcher = vi.fn().mockResolvedValue({
        dispatched: true,
        eventIds: ["recovered"],
        error: null,
      });
      await expect(
        runDispatchRecoveryScan(
          { client: table.client(), dispatcher },
          { now: new Date(table.now) },
        ),
      ).rejects.toHaveProperty("failures", [
        ...(throws
          ? [{ operation: "dispatch-request", requestId: row.id }]
          : []),
        {
          operation: "release-claim",
          requestId: row.id,
          claimNoLongerHeld: true,
        },
      ]);
      expect(row).toMatchObject(
        throws
          ? { status: "failed", event_ids: [] }
          : { status: "dispatched", event_ids: ["recovered"] },
      );
      expect([...table.claims]).toEqual([
        [
          [row.tenant_id, row.subject_type, row.subject_id].join("/"),
          expect.stringMatching(/^bbbbbbbb-/),
        ],
      ]);
    },
  );

  it("counts a refused redispatch as failed, and nothing else", async () => {
    const mock = createScanClientMock({
      rows: [recoverableRow()],
      acquireResults: [{ acquired: true, claim_id: CLAIM_ID }],
    });
    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: false,
      eventIds: [],
      error: "executor refused",
    });

    const summary = await runDispatchRecoveryScan(
      { client: mock.client, dispatcher },
      { limit: 10 },
    );

    expect(summary).toEqual({
      scanned: 1,
      dispatched: 0,
      failed: 1,
      skippedClaimed: 0,
      deadLettered: 0,
    });
  });

  it("works every later due request after a claim that did not answer, then ends the run as failed", async () => {
    const first = recoverableRow();
    const second = recoverableRow({
      id: TENANT_B,
      tenant_id: TENANT_B,
      subject_id: "outbox-2",
    });
    const mock = createScanClientMock({
      rows: [first, second],
      acquireResults: [],
    });
    mock.rpc.mockRejectedValueOnce(new Error("claim unavailable"));
    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: true,
      eventIds: ["accepted"],
      error: null,
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        runDispatchRecoveryScan({ client: mock.client, dispatcher }),
      ).rejects.toMatchObject({
        message: expect.stringMatching(/^workflow_recovery_run_failed\b/),
        summary: { scanned: 2, dispatched: 1, failed: 1 },
      });
      expect(dispatcher).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          envelope: expect.objectContaining({ dispatchRequestId: second.id }),
        }),
      );
      expect(mock.from).toHaveBeenCalledWith("email_inbound_messages");
      expect(log).toHaveBeenCalledWith("[workflows] recovery_request_failed", {
        requestId: first.id,
      });
    } finally {
      log.mockRestore();
    }
  });

  it("attributes a thrown handoff and an unavailable inbox in the same scan", async () => {
    const row = recoverableRow();
    const mock = createScanClientMock({
      rows: [row],
      acquireResults: [],
      inboxReadFails: true,
    });
    const dispatcher = vi
      .fn()
      .mockRejectedValue(new Error("handoff unavailable"));
    await expect(
      runDispatchRecoveryScan({ client: mock.client, dispatcher }),
    ).rejects.toMatchObject({
      name: "DispatchRecoveryRunError",
      failures: [
        { operation: "scan-inbox" },
        { operation: "dispatch-request", requestId: row.id },
      ],
    });
  });

  it("hands over a due gift when the inbox read fails, then ends the run as failed", async () => {
    const mock = createScanClientMock({
      rows: [recoverableRow()],
      acquireResults: [],
      inboxReadFails: true,
    });
    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: true,
      eventIds: ["accepted"],
      error: null,
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        runDispatchRecoveryScan({ client: mock.client, dispatcher }),
      ).rejects.toMatchObject({
        message: expect.stringMatching(/^workflow_recovery_run_failed\b/),
        summary: { dispatched: 1 },
      });
      expect(dispatcher).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledWith(
        "[workflows] inbound_dispatch_scan_failed",
      );
    } finally {
      log.mockRestore();
    }
  });

  it("ends the run as failed when a stored inbound message's organization cannot be read", async () => {
    const mock = createScanClientMock({
      rows: [recoverableRow()],
      acquireResults: [],
      inboxRows: [
        {
          id: "99999999-9999-4999-8999-999999999999",
          tenant_id: TENANT_B,
          resend_email_id: "provider-1",
        },
      ],
      tenantStatusFails: true,
    });
    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: true,
      eventIds: ["accepted"],
      error: null,
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        runDispatchRecoveryScan({ client: mock.client, dispatcher }),
      ).rejects.toMatchObject({
        message: expect.stringMatching(/^workflow_recovery_run_failed\b/),
        summary: { scanned: 2, dispatched: 1, failed: 1 },
        failures: [
          {
            operation: "dispatch-message",
            messageId: "99999999-9999-4999-8999-999999999999",
          },
        ],
      });
      expect(dispatcher).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledWith(
        "[workflows] inbound_message_dispatch_failed",
        { messageId: "99999999-9999-4999-8999-999999999999" },
      );
    } finally {
      log.mockRestore();
    }
  });

  it("reports a discovered message's thrown handoff and its failed release by message and request, then hands over the due gift", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-12T00:00:00.000Z";
    const message = {
      id: "99999999-9999-4999-8999-999999999999",
      tenant_id: TENANT_B,
      resend_email_id: "provider-1",
      initial_dispatch_request_id: null,
    };
    table.inbox.push(message);
    const gift = recoverableRow();
    table.rows.push(gift);
    table.failedReleaseTenants.add(TENANT_B);
    const dispatcher = vi
      .fn()
      .mockRejectedValueOnce(new Error("handoff unavailable"))
      .mockResolvedValueOnce({
        dispatched: true,
        eventIds: ["accepted"],
        error: null,
      });
    const scan = runDispatchRecoveryScan(
      { client: table.client(), dispatcher },
      { now: new Date("2026-06-11T12:00:00.000Z") },
    );
    await expect(scan).rejects.toMatchObject({
      name: "DispatchRecoveryRunError",
      summary: { failed: 1, dispatched: 1 },
    });
    const request = table.rows.find((row) => row.subject_id === message.id)!;
    expect(message.initial_dispatch_request_id).toBe(request.id);
    await expect(scan).rejects.toHaveProperty("failures", [
      { operation: "dispatch-message", messageId: message.id },
      { operation: "release-claim", requestId: request.id },
    ]);
    expect(gift).toMatchObject({
      status: "dispatched",
      event_ids: ["accepted"],
    });
    expect(dispatcher).toHaveBeenCalledTimes(2);
  });

  it("reports each failed step once, in the order the scan meets it, by operation and record", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-12T00:00:00.001Z";
    const settings = {
      id: "ffffffff-ffff-4fff-8fff-000000000001",
      tenant_id: TENANT_A,
      connection_verified_at: "2026-06-11T00:00:00.000Z",
      resend_api_key_encrypted: "unreadable-stored-key",
    };
    table.deferredInboxes.push(settings);
    table.inboxFault = "outcome";
    const message = {
      id: "99999999-9999-4999-8999-999999999999",
      tenant_id: TENANT_A,
      resend_email_id: "provider-1",
      initial_dispatch_request_id: null,
    };
    table.inbox.push(message);
    const due = recoverableRow();
    table.rows.push(due);
    table.failedReleaseTenants.add(TENANT_A);
    const dispatcher = vi
      .fn()
      .mockRejectedValue(new Error("handoff unavailable"));
    const scan = runDispatchRecoveryScan(
      { client: table.client(), dispatcher },
      { now: new Date("2026-06-12T00:00:00.000Z") },
    );
    await expect(scan).rejects.toMatchObject({
      name: "DispatchRecoveryRunError",
    });
    const request = table.rows.find((row) => row.subject_id === message.id)!;
    await expect(scan).rejects.toHaveProperty("failures", [
      { operation: "record-inbound-outcome", settingsId: settings.id },
      { operation: "dispatch-message", messageId: message.id },
      { operation: "release-claim", requestId: request.id },
      { operation: "dispatch-request", requestId: due.id },
      { operation: "release-claim", requestId: due.id },
    ]);
    expect(dispatcher).toHaveBeenCalledTimes(2);
  });

  it("reports an unreadable due request queue together with the steps that failed before it", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-12T00:00:00.000Z";
    const settings = {
      id: "ffffffff-ffff-4fff-8fff-000000000001",
      tenant_id: TENANT_A,
      connection_verified_at: "2026-06-11T00:00:00.000Z",
      resend_api_key_encrypted: "unreadable-stored-key",
    };
    table.deferredInboxes.push(settings);
    table.inboxFault = "outcome";
    table.rows.push(recoverableRow());
    table.fault = "read";
    const dispatcher = vi.fn();
    using log = vi.spyOn(console, "error").mockImplementation(() => {});
    const scan = runDispatchRecoveryScan(
      { client: table.client(), dispatcher },
      { now: new Date(table.now) },
    );
    await expect(scan).rejects.toMatchObject({
      name: "DispatchRecoveryRunError",
      summary: { scanned: 0, dispatched: 0, failed: 1 },
      failures: [
        { operation: "record-inbound-outcome", settingsId: settings.id },
        { operation: "scan-ledger" },
      ],
      cause: {
        message: "workflow_recovery_scan_failed: scripted storage failure",
      },
    });
    expect(log).toHaveBeenCalledWith("[workflows] recovery_scan_failed");
    expect(table.failureOperation).toBe("read");
    expect(dispatcher).not.toHaveBeenCalled();
  });

  it.each([
    {
      handoff: "is accepted",
      answer: { dispatched: true, eventIds: ["accepted"], error: null },
      rival: false,
      sends: 1,
      counts: { dispatched: 1, failed: 0, skippedClaimed: 0 },
    },
    {
      handoff: "is refused",
      answer: { dispatched: false, eventIds: [], error: "executor refused" },
      rival: false,
      sends: 1,
      counts: { dispatched: 0, failed: 1, skippedClaimed: 0 },
    },
    {
      handoff: "is claimed by another worker",
      answer: { dispatched: true, eventIds: ["accepted"], error: null },
      rival: true,
      sends: 0,
      counts: { dispatched: 0, failed: 0, skippedClaimed: 1 },
    },
  ])(
    "counts a discovered message whose handoff $handoff, and ends the run as succeeded",
    async ({ answer, rival, sends, counts }) => {
      const table = new WorkflowLedgerTable();
      table.now = "2026-06-12T00:00:00.000Z";
      const message = {
        id: "99999999-9999-4999-8999-999999999999",
        tenant_id: TENANT_B,
        resend_email_id: "provider-1",
        initial_dispatch_request_id: null,
      };
      table.inbox.push(message);
      if (rival) table.held = `${TENANT_B}/email_inbound_message/${message.id}`;
      const dispatcher = vi.fn().mockResolvedValue(answer);
      await expect(
        runDispatchRecoveryScan(
          { client: table.client(), dispatcher },
          { now: new Date("2026-06-11T12:00:00.000Z") },
        ),
      ).resolves.toEqual({ scanned: 1, deadLettered: 0, ...counts });
      expect(dispatcher).toHaveBeenCalledTimes(sends);
    },
  );

  it("hands over a due gift when held inbound mail cannot be resumed, then ends the run as failed", async () => {
    const mock = createScanClientMock({
      rows: [recoverableRow()],
      acquireResults: [],
      settingsReadFails: true,
    });
    const dispatcher = vi.fn().mockResolvedValue({
      dispatched: true,
      eventIds: ["accepted"],
      error: null,
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        runDispatchRecoveryScan({ client: mock.client, dispatcher }),
      ).rejects.toMatchObject({
        message: expect.stringMatching(/^workflow_recovery_run_failed\b/),
        summary: { dispatched: 1 },
      });
      expect(dispatcher).toHaveBeenCalledOnce();
      expect(log).toHaveBeenCalledWith(
        "[workflows] inbound_recovery_resume_failed",
      );
    } finally {
      log.mockRestore();
    }
  });

  it("ends the run as succeeded when the only failure is a row's own refused handoff", async () => {
    const refused = recoverableRow();
    const accepted = recoverableRow({
      id: TENANT_B,
      tenant_id: TENANT_B,
      subject_id: "outbox-2",
    });
    const mock = createScanClientMock({
      rows: [refused, accepted],
      acquireResults: [],
    });
    const dispatcher = vi
      .fn()
      .mockResolvedValueOnce({
        dispatched: false,
        eventIds: [],
        error: "executor refused",
      })
      .mockResolvedValueOnce({
        dispatched: true,
        eventIds: ["accepted"],
        error: null,
      });

    await expect(
      runDispatchRecoveryScan({ client: mock.client, dispatcher }),
    ).resolves.toEqual({
      scanned: 2,
      dispatched: 1,
      failed: 1,
      skippedClaimed: 0,
      deadLettered: 0,
    });
  });

  it.each([
    ["2026-12-07T10:00:00+00:00", "2026-12-07T10:00:00.25+00:00"],
    ["2026-12-07T12:00:00.000001+02:00", "2026-12-07T10:00:00.000002Z"],
  ])(
    "takes the earliest instant across the two due queues before applying the limit (%s, %s)",
    async (firstTime, secondTime) => {
      const earlier = recoverableRow({
        id: "88888888-8888-4888-8888-888888888888",
        next_attempt_at: firstTime,
      });
      const later = recoverableRow({
        id: TENANT_B,
        workflow_name: EMAIL_INBOUND_PROCESS_EVENT,
        next_attempt_at: secondTime,
      });
      const mock = createScanClientMock({
        rows: [earlier],
        inboundRows: [later],
        acquireResults: [],
      });
      const dispatcher = vi.fn().mockResolvedValue({
        dispatched: true,
        eventIds: ["accepted"],
        error: null,
      });
      await runDispatchRecoveryScan(
        { client: mock.client, dispatcher },
        { limit: 1 },
      );
      expect(dispatcher).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          envelope: expect.objectContaining({ dispatchRequestId: earlier.id }),
        }),
      );
    },
  );
  it("skips work items that already hold an active claim", async () => {
    const mock = createScanClientMock({
      rows: [recoverableRow()],
      acquireResults: [{ acquired: false }],
    });
    const dispatcher = vi.fn();

    const summary = await runDispatchRecoveryScan(
      { client: mock.client, dispatcher },
      { limit: 10 },
    );

    expect(summary.skippedClaimed).toBe(1);
    expect(summary.dispatched).toBe(0);
    expect(dispatcher).not.toHaveBeenCalled();
  });

  it("skips a work item when the claim answers acquired without a claim id", async () => {
    const mock = createScanClientMock({
      rows: [recoverableRow()],
      acquireResults: [{ acquired: true }],
    });
    const dispatcher = vi.fn();

    const summary = await runDispatchRecoveryScan(
      { client: mock.client, dispatcher },
      { limit: 10 },
    );

    expect(summary).toMatchObject({
      scanned: 1,
      skippedClaimed: 1,
      dispatched: 0,
      failed: 0,
    });
    expect(dispatcher).not.toHaveBeenCalled();
  });

  describe("dead-letter update failures", () => {
    function mixedBatch() {
      const table = new WorkflowLedgerTable();
      table.now = "2026-06-12T00:00:00.000Z";
      const exhausted = recoverableRow({ dispatch_attempts: 10 });
      const due = recoverableRow({
        id: TENANT_B,
        tenant_id: TENANT_B,
        subject_id: "outbox-2",
      });
      table.rows.push(exhausted, due);
      return { table, exhausted, due, options: { now: new Date(table.now) } };
    }

    it("keeps earlier failures when the batch write rejects", async () => {
      const { table, due, options } = mixedBatch();
      const cause = new Error("write interrupted");
      table.beforeWrite = () => {
        throw cause;
      };
      const dispatcher = vi
        .fn()
        .mockRejectedValue(new Error("handoff unavailable"));
      await expect(
        runDispatchRecoveryScan(
          { client: table.client(), dispatcher },
          options,
        ),
      ).rejects.toMatchObject({
        name: "DispatchRecoveryRunError",
        failures: [
          { operation: "dispatch-request", requestId: due.id },
          { operation: "dead-letter" },
        ],
        cause,
      });
    });

    it.each([
      ["fails", "scripted storage failure", "failed"],
      ["returns no count", "missing affected row count", "dead_letter"],
    ] as const)(
      "dispatches the in-budget row once and rejects when the update %s",
      async (failure, message, exhaustedStatus) => {
        const { table, exhausted, due, options } = mixedBatch();
        if (failure === "fails") table.fault = "deadLetter";
        else table.omitDeadLetterCount = true;
        const dispatcher = vi.fn().mockResolvedValue({
          dispatched: true,
          eventIds: ["receipt"],
          error: null,
        });
        await expect(
          runDispatchRecoveryScan(
            { client: table.client(), dispatcher },
            options,
          ),
        ).rejects.toMatchObject({
          name: "DispatchRecoveryRunError",
          failures: [{ operation: "dead-letter" }],
          summary: { scanned: 2, dispatched: 1, failed: 1, deadLettered: 0 },
          cause: {
            message: `workflow_recovery_dead_letter_failed: ${message}`,
          },
        });
        expect(dispatcher).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            envelope: expect.objectContaining({ dispatchRequestId: due.id }),
          }),
        );
        expect(due).toMatchObject({
          status: "dispatched",
          dispatch_attempts: 2,
          event_ids: ["receipt"],
        });
        expect(exhausted.status).toBe(exhaustedStatus);
      },
    );

    it.each([false, true])(
      "reports each failure once in order when the handoff throws and the dead-letter write fails (release failed: %s)",
      async (releaseFailed) => {
        const { table, due, options } = mixedBatch();
        table.fault = "deadLetter";
        if (releaseFailed) table.failedReleaseTenants.add(due.tenant_id);
        using log = vi.spyOn(console, "error").mockImplementation(() => {});
        const dispatcher = vi
          .fn()
          .mockRejectedValue(new Error("handoff unavailable"));
        await expect(
          runDispatchRecoveryScan(
            { client: table.client(), dispatcher },
            options,
          ),
        ).rejects.toMatchObject({
          name: "DispatchRecoveryRunError",
          summary: { scanned: 2, dispatched: 0, failed: 2, deadLettered: 0 },
          failures: [
            { operation: "dispatch-request", requestId: due.id },
            ...(releaseFailed
              ? [{ operation: "release-claim", requestId: due.id }]
              : []),
            { operation: "dead-letter" },
          ],
          cause: {
            message:
              "workflow_recovery_dead_letter_failed: scripted storage failure",
          },
        });
        expect(log).toHaveBeenCalledWith(
          "[workflows] recovery_request_failed",
          {
            requestId: due.id,
          },
        );
        expect(dispatcher).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            envelope: expect.objectContaining({ dispatchRequestId: due.id }),
          }),
        );
        expect(due).toMatchObject({ status: "failed", event_ids: [] });
      },
    );
  });

  it.each([
    ["fails", "scripted storage failure"],
    ["returns no count", "missing affected row count"],
    ["succeeds", null],
  ] as const)(
    "dispatches every due request once when the dead-letter update %s",
    async (outcome, error) => {
      const table = new WorkflowLedgerTable();
      table.now = "2026-06-12T00:00:00.000Z";
      const exhausted = recoverableRow({ dispatch_attempts: 10 });
      const due = [2, 3, 4].map((n) =>
        recoverableRow({
          id: `22222222-2222-4222-8222-00000000000${n}`,
          tenant_id: `11111111-1111-4111-8111-00000000000${n}`,
          subject_id: `outbox-${n}`,
          idempotency_key: `donation-saga/outbox-${n}`,
        }),
      );
      table.rows.push(exhausted, ...due);
      if (outcome === "fails") table.fault = "deadLetter";
      if (outcome === "returns no count") table.omitDeadLetterCount = true;
      const dispatcher = vi.fn(async ({ envelope }: WorkflowDispatchInput) => ({
        dispatched: true,
        eventIds: [`receipt-${envelope.subject.id}`],
        error: null,
      }));
      const scan = runDispatchRecoveryScan(
        { client: table.client(), dispatcher },
        { now: new Date(table.now) },
      );
      if (error) {
        await expect(scan).rejects.toMatchObject({
          name: "DispatchRecoveryRunError",
          failures: [{ operation: "dead-letter" }],
          summary: { scanned: 4, dispatched: 3, failed: 1, deadLettered: 0 },
          cause: { message: `workflow_recovery_dead_letter_failed: ${error}` },
        });
      } else {
        await expect(scan).resolves.toMatchObject({
          deadLettered: 1,
          dispatched: 3,
        });
      }
      expect(
        dispatcher.mock.calls
          .map(([{ envelope }]) => envelope.dispatchRequestId)
          .sort(),
      ).toEqual(due.map((row) => row.id).sort());
      for (const row of due) {
        expect(row).toMatchObject({
          status: "dispatched",
          event_ids: [`receipt-${row.subject_id}`],
        });
      }
      expect(exhausted.status).toBe(
        outcome === "fails" ? "failed" : "dead_letter",
      );
    },
  );

  it("parks only still-recoverable exhausted rows when another writer delivers one after the scan", async () => {
    const table = new WorkflowLedgerTable();
    table.now = "2026-06-12T00:00:00.000Z";
    const delivered = recoverableRow({ dispatch_attempts: 10 });
    const exhausted = recoverableRow({
      id: TENANT_B,
      tenant_id: TENANT_B,
      dispatch_attempts: 10,
    });
    table.rows.push(delivered, exhausted);
    table.beforeWrite = () => {
      Object.assign(delivered, {
        status: "dispatched",
        dispatched_at: table.now,
        event_ids: ["rival-receipt"],
      });
    };
    const dispatcher = vi.fn();
    const summary = await runDispatchRecoveryScan(
      { client: table.client(), dispatcher },
      { now: new Date(table.now) },
    );
    expect(summary.deadLettered).toBe(1);
    expect(delivered).toMatchObject({
      status: "dispatched",
      dead_letter_at: null,
      event_ids: ["rival-receipt"],
    });
    expect(exhausted).toMatchObject({
      status: "dead_letter",
      dead_letter_at: table.now,
    });
    expect(dispatcher).not.toHaveBeenCalled();
  });

  it("keeps claims tenant-scoped when scanning work from multiple tenants", async () => {
    const rows = [
      recoverableRow(),
      recoverableRow({
        id: "66666666-6666-4666-8666-666666666666",
        tenant_id: TENANT_B,
        subject_id: "outbox-1",
        idempotency_key: "donation-saga/outbox-1",
      }),
    ];
    const mock = createScanClientMock({
      rows,
      acquireResults: [
        { acquired: true, claim_id: CLAIM_ID },
        { acquired: true, claim_id: "77777777-7777-4777-8777-777777777777" },
      ],
    });
    const dispatcher = vi
      .fn()
      .mockResolvedValue({ dispatched: true, eventIds: ["evt"], error: null });

    const summary = await runDispatchRecoveryScan(
      { client: mock.client, dispatcher },
      { limit: 10 },
    );

    expect(summary.dispatched).toBe(2);
    const acquireCalls = mock.rpc.mock.calls.filter(
      ([fn]) => fn === "acquire_workflow_work_claim",
    );
    expect(acquireCalls[0]?.[1]).toMatchObject({ p_tenant_id: TENANT_A });
    expect(acquireCalls[1]?.[1]).toMatchObject({ p_tenant_id: TENANT_B });
  });

  it("reads due inbound handoffs only for active organizations, before the limit, beside every other workflow's", async () => {
    const inbound = recoverableRow({
      id: "88888888-8888-4888-8888-888888888888",
      tenant_id: TENANT_B,
      product_area: "email",
      workflow_name: EMAIL_INBOUND_PROCESS_EVENT,
      subject_type: "email_inbound_message",
      subject_id: "99999999-9999-4999-8999-999999999999",
      idempotency_key: "inbound-email/provider-1",
      next_attempt_at: "2026-06-10T00:00:00.000Z",
    });
    const mock = createScanClientMock({
      rows: [recoverableRow()],
      inboundRows: [inbound],
      acquireResults: [],
    });
    const dispatcher = vi
      .fn()
      .mockResolvedValue({ dispatched: true, eventIds: ["evt"], error: null });

    const summary = await runDispatchRecoveryScan(
      { client: mock.client, dispatcher },
      { limit: 1 },
    );

    expect(summary).toMatchObject({ dispatched: 1, deadLettered: 0 });
    expect(dispatcher).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        envelope: expect.objectContaining({ dispatchRequestId: inbound.id }),
      }),
    );
    const [others, inboundRead] = [
      mock.ledgerReads.find((calls) => !asksInbound(calls)),
      mock.ledgerReads.find(asksInbound),
    ];
    expect(others).toContainEqual([
      "neq",
      "workflow_name",
      EMAIL_INBOUND_PROCESS_EVENT,
    ]);
    expect(inboundRead).toContainEqual(["select", "*, tenants!inner(status)"]);
    expect(inboundRead).toContainEqual(["eq", "tenants.status", "active"]);
    for (const calls of [others, inboundRead]) {
      expect(
        calls?.filter(([method]) => method === "order" || method === "limit"),
      ).toEqual([
        ["order", "next_attempt_at", { ascending: true }],
        ["order", "id", { ascending: true }],
        ["limit", 1],
      ]);
    }
    expect(mock.otherReads.email_inbound_messages).toContainEqual([
      "select",
      "id, tenant_id, resend_email_id, tenants!inner(status)",
    ]);
    expect(mock.otherReads.email_inbound_messages).toContainEqual([
      "eq",
      "tenants.status",
      "active",
    ]);
    expect(mock.otherReads.tenant_email_settings).toContainEqual([
      "eq",
      "tenants.status",
      "active",
    ]);
  });
});

describe("workflow work claims migration", () => {
  const migration = readFileSync(
    new URL(
      "../../../../../supabase/migrations/20260611181000_workflow_work_claims.sql",
      import.meta.url,
    ),
    "utf8",
  );

  it("allows only one active claim per tenant-scoped work item", () => {
    expect(migration).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS idx_workflow_work_claims_active[\s\S]*\(tenant_id, subject_type, subject_id\)[\s\S]*WHERE status = 'active'/,
    );
  });

  it("expires stale claims before acquiring inside the rpc", () => {
    expect(migration).toMatch(/expires_at < NOW\(\)/);
    expect(migration).toMatch(
      /ON CONFLICT \(tenant_id, subject_type, subject_id\) WHERE status = 'active' DO NOTHING/,
    );
  });

  it("restricts claim rpc execution to the service role", () => {
    expect(migration).toMatch(
      /REVOKE ALL ON FUNCTION public\.acquire_workflow_work_claim[\s\S]*FROM PUBLIC/,
    );
    expect(migration).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.acquire_workflow_work_claim[\s\S]*TO service_role/,
    );
  });
});
