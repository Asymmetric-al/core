import { SupabaseQuery } from "../../../../../packages/api/tests/fixtures/supabase-query";
import { describe, expect, it, vi } from "vitest";

import { TENANT_A, TENANT_B, recoverableRow } from "./recovery-fixtures";
import type { storeInboundMessage } from "../../../../../packages/api/src/email/inbound-delivery";
import { EMAIL_INBOUND_PROCESS_EVENT } from "../../../../../packages/api/src/workflows/events";
import {
  HandoffAndReleaseError,
  mapWorkflowDispatchRequestRow,
} from "../../../../../packages/api/src/workflows/ledger";
import type { WorkflowDispatchRequestRow } from "../../../../../packages/api/src/workflows/ledger";
import { runDispatchRecoveryScan } from "../../../../../packages/api/src/workflows/recovery";

const CLAIM_ID = "55555555-5555-4555-8555-555555555555";

function storedMessage(
  tenant: string,
): Awaited<ReturnType<typeof storeInboundMessage>> {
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
  inboxRows?: { id: string; tenant_id: string; resend_email_id: string }[];
  tenantStatusFails?: boolean;
  acquireResults: { acquired: boolean; claim_id?: string }[];
}

type Call = [string, ...unknown[]];

function recordedQuery(calls: Call[], answer: (calls: Call[]) => unknown[]) {
  class RecordedQuery extends SupabaseQuery<{ data: unknown[]; error: null }> {
    private record(method: string) {
      return (...args: unknown[]) => {
        calls.push([method, ...args]);

        return this;
      };
    }

    select = this.record("select");
    in = this.record("in");
    lte = this.record("lte");
    eq = this.record("eq");
    neq = this.record("neq");
    is = this.record("is");
    not = this.record("not");
    order = this.record("order");
    limit = this.record("limit");

    single = () =>
      Promise.resolve({ data: answer(calls)[0] ?? null, error: null });

    maybeSingle = this.single;

    protected result() {
      return Promise.resolve({ data: answer(calls), error: null });
    }
  }

  return new RecordedQuery();
}

const asksInbound = (calls: Call[]) =>
  calls.some(
    ([method, column, value]) =>
      method === "eq" &&
      column === "workflow_name" &&
      value === EMAIL_INBOUND_PROCESS_EVENT,
  );

const recoveryFailure: unknown = expect.stringMatching(
  /^workflow_recovery_run_failed\b/,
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

      const hasId = Boolean(id);

      if (hasId) {
        return all.filter((row) => row.id === id);
      }

      return asksInbound(seen) ? (options.inboundRows ?? []) : options.rows;
    });
  });

  const from = vi.fn((table: string) => {
    if (table === "workflow_dispatch_requests") {
      return { select };
    }

    if (table === "tenants" && options.tenantStatusFails) {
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
    }

    if (
      table !== "email_inbound_messages" &&
      table !== "tenant_email_settings"
    ) {
      throw new Error(`unexpected table ${table}`);
    }

    if (table === "email_inbound_messages" && options.inboxReadFails) {
      throw new Error("inbox unavailable");
    }

    if (table === "tenant_email_settings" && options.settingsReadFails) {
      throw new Error("settings unavailable");
    }

    const calls: Call[] = [];
    const previous = otherReads[table] ?? [];
    otherReads[table] = previous;

    const query = recordedQuery(calls, (seen) => {
      previous.push(...seen);

      if (
        table === "email_inbound_messages" &&
        String(seen[0]?.[1]).startsWith("id, tenant_id, resend_email_id")
      ) {
        return options.inboxRows ?? [];
      }

      if (
        table === "tenant_email_settings" &&
        (options.deferredOutcomeFails === true ||
          options.deferredOutcomeFails === "both" ||
          options.deferredInboxes)
      ) {
        return [TENANT_A, TENANT_B].map((tenantId) => ({
          id: tenantId,
          tenant_id: tenantId,
          connection_verified_at: "2026-06-11T00:00:00Z",
          resend_api_key_encrypted: "malformed-envelope",
        }));
      }

      if (seen[0]?.[1] !== "initial_dispatch_request_id") {
        return [];
      }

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

  const recordedInboxOutcomes: { settingsId: string; outcome: string }[] = [];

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
      ) {
        return Promise.reject(new Error("connection reset"));
      }

      if (
        (fn === "release_workflow_work_claim" && options.releaseFails) ||
        (fn === "mark_tenant_email_settings_inbound_proven" &&
          (options.deferredOutcomeFails === true ||
            options.deferredOutcomeFails === "both") &&
          (args.p_settings_id === TENANT_A ||
            options.deferredOutcomeFails === "both"))
      ) {
        return Promise.resolve({
          data: null,
          error: { message: "unavailable" },
        });
      }

      if (
        fn === "mark_tenant_email_settings_inbound_proven" &&
        options.deferredOutcomeNotAwaited
      ) {
        return Promise.resolve({ data: false, error: null });
      }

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
    expect(dispatcher).toHaveBeenCalledOnce();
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

  it("reports deferred message releases even when a settings write also fails", async () => {
    const mock = createScanClientMock({
      rows: [],
      acquireResults: [],
      deferredOutcomeFails: true,
    });

    const decrypt = vi.fn(() => "");
    const active = vi.fn(async () => true);
    const list = vi.fn(async () => [recoveredMail]);

    const store = vi
      .fn()
      .mockResolvedValueOnce(storedMessage(TENANT_A))
      .mockResolvedValueOnce(storedMessage(TENANT_B));

    const dispatch = vi.fn(async (_client: unknown, tenant: string) => ({
      outcome: "dispatched" as const,
      request: mapWorkflowDispatchRequestRow(
        recoverableRow({ id: tenant, tenant_id: tenant }),
      ),
      reused: true,
      error: null,
      claimReleaseFailed: "refused" as const,
    }));

    await expect(
      runDispatchRecoveryScan({
        client: mock.client,
        inboundRecovery: {
          decryptResendApiKey: decrypt,
          isInboundTenantActive: active,
          listReceivedEmails: list,
          storeInboundMessage: store,
          dispatchInboundMessage: dispatch,
        },
      }),
    ).rejects.toHaveProperty("failures", [
      { operation: "release-claim", requestId: TENANT_A },
      { operation: "record-inbound-outcome", settingsId: TENANT_A },
      { operation: "release-claim", requestId: TENANT_B },
    ]);

    for (const step of [decrypt, active, list, store, dispatch]) {
      expect(step).toHaveBeenCalledTimes(2);
    }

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

    const decrypt = vi.fn(() => "");
    const active = vi.fn(async () => true);
    const list = vi.fn(async () => [recoveredMail]);

    const store = vi
      .fn()
      .mockResolvedValueOnce(storedMessage(TENANT_A))
      .mockResolvedValueOnce(storedMessage(TENANT_B));

    const dispatch = vi.fn(async (_client: unknown, tenant: string) => {
      throw new HandoffAndReleaseError(
        `request-${tenant}`,
        new Error("handoff unavailable"),
      );
    });

    await expect(
      runDispatchRecoveryScan({
        client: mock.client,
        inboundRecovery: {
          decryptResendApiKey: decrypt,
          isInboundTenantActive: active,
          listReceivedEmails: list,
          storeInboundMessage: store,
          dispatchInboundMessage: dispatch,
        },
      }),
    ).rejects.toHaveProperty(
      "failures",
      [TENANT_A, TENANT_B].flatMap((tenant) => [
        { operation: "dispatch-message", messageId: tenant },
        { operation: "release-claim", requestId: `request-${tenant}` },
      ]),
    );

    for (const step of [decrypt, active, list, store, dispatch]) {
      expect(step).toHaveBeenCalledTimes(2);
    }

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

    const decrypt = vi.fn(() => "");
    const active = vi.fn(async () => true);
    const list = vi.fn(async () => [recoveredMail]);

    const store = vi
      .fn()
      .mockResolvedValueOnce(storedMessage(TENANT_A))
      .mockResolvedValueOnce(storedMessage(TENANT_B));

    const dispatch = vi
      .fn()
      .mockRejectedValue(new Error("inbound_dispatch_history_failed"));

    await expect(
      runDispatchRecoveryScan({
        client: mock.client,
        inboundRecovery: {
          decryptResendApiKey: decrypt,
          isInboundTenantActive: active,
          listReceivedEmails: list,
          storeInboundMessage: store,
          dispatchInboundMessage: dispatch,
        },
      }),
    ).rejects.toHaveProperty("failures", [
      { operation: "dispatch-message", messageId: TENANT_A },
      { operation: "dispatch-message", messageId: TENANT_B },
    ]);

    for (const step of [decrypt, active, list, store, dispatch]) {
      expect(step).toHaveBeenCalledTimes(2);
    }

    expect(mock.recordedInboxOutcomes).toEqual([
      { settingsId: TENANT_A, outcome: "incomplete" },
      { settingsId: TENANT_B, outcome: "incomplete" },
    ]);
  });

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
        message: recoveryFailure,
        summary: { scanned: 2, dispatched: 1, failed: 1 },
      });

      const expectedEnvelope: unknown = expect.objectContaining({
        dispatchRequestId: second.id,
      });

      expect(dispatcher).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ envelope: expectedEnvelope }),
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
        message: recoveryFailure,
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
        message: recoveryFailure,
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
        message: recoveryFailure,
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

      const expectedEnvelope: unknown = expect.objectContaining({
        dispatchRequestId: earlier.id,
      });

      expect(dispatcher).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ envelope: expectedEnvelope }),
      );
    },
  );

  it("breaks a tie between the two due queues by request id before applying the limit", async () => {
    const otherQueue = recoverableRow({
      id: "88888888-8888-4888-8888-888888888888",
    });

    const inboundQueue = recoverableRow({
      workflow_name: EMAIL_INBOUND_PROCESS_EVENT,
    });

    const mock = createScanClientMock({
      rows: [otherQueue],
      inboundRows: [inboundQueue],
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

    const inboundEnvelope: unknown = expect.objectContaining({
      dispatchRequestId: inboundQueue.id,
    });

    expect(dispatcher).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ envelope: inboundEnvelope }),
    );
  });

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

    const expectedEnvelope: unknown = expect.objectContaining({
      dispatchRequestId: inbound.id,
    });

    expect(dispatcher).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ envelope: expectedEnvelope }),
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
