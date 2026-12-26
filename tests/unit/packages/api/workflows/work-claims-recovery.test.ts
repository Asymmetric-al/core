import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { PostgrestSingleResponse } from "@supabase/supabase-js";
import type { Database, JsonObject } from "@asym/database/types";
import type { WorkflowRecoveryClient } from "../../../../../packages/api/src/workflows/ledger-client";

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
const ROW_A = "66666666-6666-4666-8666-666666666666";
const ROW_B = "77777777-7777-4777-8777-777777777777";
const ROW_C = "88888888-8888-4888-8888-888888888888";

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

type RecoveryCommands = Pick<
  Database["public"]["Functions"],
  | "acquire_workflow_work_claim"
  | "release_workflow_work_claim"
  | "record_workflow_dispatch_outcome"
  | "mark_tenant_email_settings_inbound_proven"
  | "mail_inbound_store"
  | "inbound_email_record_attachments"
>;

type CommandHandlers = {
  [Name in keyof RecoveryCommands]: (
    args: JsonObject,
  ) => Name extends "mail_inbound_store"
    ? PromiseLike<PostgrestSingleResponse<RecoveryCommands[Name]["Returns"]>>
    : Promise<{
        data: RecoveryCommands[Name]["Returns"] | null;
        error: { message: string } | null;
      }>;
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
  retryingEmails?: {
    id: string;
    tenant_id: string;
    attachment_retrieval_attempts: number;
  }[];
  retryScanFails?: "emails" | "dispatches";
  acquireResults: { acquired: boolean; claim_id?: string }[];
}

type Call = [string, ...unknown[]];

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

function readCalls(params: URLSearchParams): Call[] {
  const calls: Call[] = [];

  for (const [field, value] of params) {
    if (field === "select") {
      calls.push(["select", value]);
    } else if (field === "order") {
      for (const token of value.split(",")) {
        const [column, direction] = token.split(".");
        calls.push(["order", column, { ascending: direction === "asc" }]);
      }
    } else if (field === "limit") {
      calls.push(["limit", Number(value)]);
    } else if (value.startsWith("eq.")) {
      calls.push(["eq", field, value.slice(3)]);
    } else if (value.startsWith("gt.")) {
      calls.push(["gt", field, value.slice(3)]);
    } else if (value.startsWith("neq.") || value.startsWith("lte.")) {
      calls.push([value.slice(0, 3), field, value.slice(4)]);
    } else if (value.startsWith("in.(")) {
      calls.push(["in", field, value.slice(4, -1).split(",")]);
    } else if (value === "is.null") {
      calls.push(["is", field, null]);
    } else if (value === "not.is.null") {
      calls.push(["not", field, "is", null]);
    } else {
      throw new Error(`Unexpected recovery filter on ${field}`);
    }
  }

  return calls;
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

  const from = vi.fn<(table: string) => void>();

  const reader: WorkflowRecoveryClient = createFakeSupabaseClient(
    checkedFetch(async (input, init) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);
      const table = pathname.slice(9);

      if (init?.method !== "GET" || !pathname.startsWith("/rest/v1/")) {
        throw new Error(`Unexpected recovery request ${pathname}`);
      }

      from(table);
      const calls = readCalls(searchParams);

      if (table === "workflow_dispatch_requests") {
        ledgerReads.push(calls);

        if (searchParams.get("status") === "eq.dead_letter") {
          return options.retryScanFails === "dispatches"
            ? Response.json({ message: "ledger unavailable" }, { status: 400 })
            : Response.json([]);
        }

        const id = searchParams.get("id");

        if (id) {
          const rows = [...options.rows, ...(options.inboundRows ?? [])];

          return Response.json(
            rows.find(
              (row) =>
                id === `eq.${row.id}` &&
                searchParams.get("tenant_id") === `eq.${row.tenant_id}`,
            ) ?? null,
          );
        }

        return Response.json(
          asksInbound(calls) ? (options.inboundRows ?? []) : options.rows,
        );
      }

      if (table === "tenants" && options.tenantStatusFails) {
        return Response.json(
          { message: "tenant status unavailable" },
          { status: 400 },
        );
      }

      if (searchParams.get("attachment_retrieval_status") === "eq.retrying") {
        return options.retryScanFails === "emails"
          ? Response.json({ message: "inbox unavailable" }, { status: 400 })
          : Response.json(
              searchParams.has("id") ? [] : (options.retryingEmails ?? []),
            );
      }

      if (table === "email_inbound_messages" && options.inboxReadFails) {
        return Response.json({ message: "inbox unavailable" }, { status: 400 });
      }

      if (table === "tenant_email_settings" && options.settingsReadFails) {
        return Response.json(
          { message: "settings unavailable" },
          { status: 400 },
        );
      }

      const previous = otherReads[table] ?? [];
      previous.push(...calls);
      otherReads[table] = previous;

      if (table === "tenant_email_settings") {
        const deferred =
          options.deferredOutcomeFails === true ||
          options.deferredOutcomeFails === "both" ||
          options.deferredInboxes;

        return Response.json(
          deferred
            ? [TENANT_A, TENANT_B].map((tenantId) => ({
                id: tenantId,
                tenant_id: tenantId,
                connection_verified_at: "2026-06-11T00:00:00Z",
                resend_api_key_encrypted: "malformed-envelope",
              }))
            : [],
        );
      }

      if (table === "email_inbound_messages") {
        const columns = searchParams.get("select");

        if (columns === "id,tenant_id,resend_email_id,tenants!inner(status)") {
          return Response.json(options.inboxRows ?? []);
        }

        if (columns === "initial_dispatch_request_id") {
          const matches = (options.inboundRows ?? []).filter(
            (row) =>
              searchParams.get("id") === `eq.${row.subject_id}` &&
              searchParams.get("tenant_id") === `eq.${row.tenant_id}`,
          );

          return Response.json(
            matches.map((row) => ({ initial_dispatch_request_id: row.id })),
          );
        }
      }

      throw new Error(`Unexpected recovery read ${table}`);
    }),
  );

  const recordedInboxOutcomes: { settingsId: string; outcome: string }[] = [];

  const rpc = vi.fn(async (_name: string, _args: JsonObject) => {});

  const commands: CommandHandlers = {
    record_workflow_dispatch_outcome: async (args: JsonObject) => {
      await rpc("record_workflow_dispatch_outcome", args);

      const row = [...options.rows, ...(options.inboundRows ?? [])].find(
        (item) => item.id === args.p_request_id,
      );

      if (!row) {
        return {
          data: { outcome: "unknown_anchor", request_id: args.p_request_id },
          error: null,
        };
      }

      return {
        data: {
          outcome: "recorded",
          request: {
            ...row,
            status: args.p_dispatched === true ? "dispatched" : "failed",
            dispatch_attempts:
              args.p_attempt_already_counted === true
                ? row.dispatch_attempts
                : row.dispatch_attempts + 1,
          },
          tenant_id: row.tenant_id,
        },
        error: null,
      };
    },
    mark_tenant_email_settings_inbound_proven: async (args: JsonObject) => {
      await rpc("mark_tenant_email_settings_inbound_proven", args);

      if (options.deferredOutcomeRejects && args.p_settings_id === TENANT_A) {
        throw new Error("connection reset");
      }

      if (
        options.deferredOutcomeFails === "both" ||
        (options.deferredOutcomeFails === true &&
          args.p_settings_id === TENANT_A)
      ) {
        return { data: null, error: { message: "unavailable" } };
      }

      if (options.deferredOutcomeNotAwaited) {
        return { data: false, error: null };
      }

      recordedInboxOutcomes.push({
        settingsId: z.string().parse(args.p_settings_id),
        outcome: z.string().parse(args.p_outcome),
      });

      return { data: true, error: null };
    },
    acquire_workflow_work_claim: async (args: JsonObject) => {
      await rpc("acquire_workflow_work_claim", args);

      const next = options.acquireResults.shift() ?? {
        acquired: true,
        claim_id: CLAIM_ID,
      };

      return { data: { ...next, tenant_id: args.p_tenant_id }, error: null };
    },
    release_workflow_work_claim: async (args: JsonObject) => {
      await rpc("release_workflow_work_claim", args);

      if (options.releaseFails) {
        return { data: null, error: { message: "unavailable" } };
      }

      return {
        data: { released: true, tenant_id: args.p_tenant_id },
        error: null,
      };
    },
    inbound_email_record_attachments: () => {
      const error = new Error("Unexpected attachment result command");
      transportFailures.push(error);

      throw error;
    },
    mail_inbound_store: () => {
      const error = new Error("Unexpected mail storage command");
      transportFailures.push(error);

      throw error;
    },
  };

  const client: WorkflowRecoveryClient = {
    from: reader.from.bind(reader),
    rpc: <Name extends keyof RecoveryCommands>(
      name: Name,
      args: JsonObject,
    ) => {
      if (!Object.hasOwn(commands, name)) {
        const error = new Error(`Unexpected recovery RPC ${name}`);
        transportFailures.push(error);

        throw error;
      }

      return commands[name](args);
    },
  };

  return {
    client,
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

    const list = vi.fn(async () => ({
      messages: [recoveredMail],
      complete: true,
    }));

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

    const list = vi.fn(async () => ({
      messages: [recoveredMail],
      complete: true,
    }));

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

    const list = vi.fn(async () => ({
      messages: [recoveredMail],
      complete: true,
    }));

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

  const retryingEmails = [
    { id: ROW_A, tenant_id: TENANT_A, attachment_retrieval_attempts: 1 },
    { id: ROW_B, tenant_id: TENANT_A, attachment_retrieval_attempts: 1 },
    { id: ROW_C, tenant_id: TENANT_B, attachment_retrieval_attempts: 1 },
  ];

  it("looks up dead-lettered attachment retries only among the inbound runs of the waiting emails' organizations", async () => {
    const mock = createScanClientMock({
      rows: [],
      acquireResults: [],
      retryingEmails,
    });

    await runDispatchRecoveryScan({ client: mock.client });

    expect(mock.ledgerReads.at(-1)).toEqual(
      expect.arrayContaining([
        ["in", "tenant_id", [TENANT_A, TENANT_B]],
        ["eq", "subject_type", "email_inbound_message"],
        ["in", "subject_id", [ROW_A, ROW_B, ROW_C]],
      ]),
    );
  });

  it.each(["emails", "dispatches"] as const)(
    "reports a failed read of the waiting attachment retries' %s",
    async (retryScanFails) => {
      const mock = createScanClientMock({
        rows: [],
        acquireResults: [],
        retryingEmails,
        retryScanFails,
      });

      await expect(
        runDispatchRecoveryScan({ client: mock.client }),
      ).rejects.toMatchObject({
        failures: [{ operation: "scan-attachment-retries" }],
        summary: { failed: 1 },
      });
    },
  );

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
    expect(inboundRead).toContainEqual(["select", "*,tenants!inner(status)"]);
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
      "id,tenant_id,resend_email_id,tenants!inner(status)",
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
