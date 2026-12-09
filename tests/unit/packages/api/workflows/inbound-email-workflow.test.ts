import { InngestTestEngine } from "@inngest/test";
import { getAdminClient } from "@asym/database/supabase/admin";
import { getReceivedEmail, listReceivedEmailAttachments } from "@asym/email";
import * as inboundAdapter from "../../../../../packages/api/src/workflows/adapters/inbound-email";
import { EMAIL_INBOUND_PROCESS_EVENT } from "../../../../../packages/api/src/workflows/events";
import { inboundEmailProcessing } from "../../../../../packages/api/src/workflows/functions/inbound-email-processing";
import { describe, expect, it, vi } from "vitest";

import { POST as retryInbound } from "../../../../../packages/api/src/admin/support-hub/inbound-retry";
import {
  listInboundAttachments,
  loadInboundEmailForWorkflow,
  recordInboundProcessingFailure,
  requestInboundEmailRetryDispatch,
  retrieveInboundBody,
  routeReadyInboundEmail,
  type InboundEmailRow,
} from "../../../../../packages/api/src/workflows/adapters/inbound-email";

import { strictTableClient } from "../../../../../packages/api/tests/fixtures/strict-table-client";

vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (handler: unknown) => handler,
  withPlatformOperation: (handler: unknown) => handler,
}));

vi.mock("@asym/database/supabase/admin", async (original) => ({
  ...(await original<typeof import("@asym/database/supabase/admin")>()),
  getAdminClient: vi.fn(),
}));
vi.mock("@asym/email", async (original) => ({
  ...(await original<typeof import("@asym/email")>()),
  getReceivedEmail: vi.fn(),
  listReceivedEmailAttachments: vi.fn(),
}));
vi.mock("@asym/env", async (original) => {
  const actual = await original<typeof import("@asym/env")>();
  return {
    ...actual,
    serverEnv: new Proxy(actual.serverEnv, {
      get: (target, key) =>
        key === "RESEND_API_KEY" ? "local-fixture" : Reflect.get(target, key),
    }),
  };
});

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const ROW_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FOREIGN_ROW_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const FOREIGN_TENANT_ID = "99999999-9999-4999-8999-999999999999";
const CLAIM_ID = "55555555-5555-4555-8555-555555555555";

function inboundRow(overrides: Partial<InboundEmailRow> = {}): InboundEmailRow {
  return {
    id: ROW_ID,
    tenant_id: TENANT_ID,
    received_via_connection: false,
    resend_email_id: "re_inbound_1",
    from_email: "sender@example.com",
    subject: "Need help",
    to_recipients: ["support@one.org"],
    cc_recipients: [],
    bcc_recipients: [],
    received_at: "2026-06-11T00:00:00.000Z",
    parsed_text: null,
    parsed_html: null,
    message_id_header: null,
    in_reply_to_header: null,
    references_headers: [],
    attachment_count: 0,
    body_retrieval_status: "pending",
    body_retrieval_attempts: 0,
    attachment_retrieval_status: "none",
    attachment_retrieval_attempts: 0,
    attachments_retrieved_at: null,
    conversation_id: null,
    support_message_id: null,
    ...overrides,
  };
}

interface InboundClientMockOptions {
  linkedRequestId?: string;
  /** Existing support message returned by the bridge-recovery lookup. */
  supportMessage?: { id: string; conversation_id: string | null } | null;
  /** Error returned by the bridge-recovery lookup itself. */
  supportMessageError?: { message: string } | null;
  /** Error returned by email_inbound_messages updates (bridge failure). */
  updateError?: { message: string } | null;
}

function createInboundClientMock(
  row: InboundEmailRow | null,
  options: InboundClientMockOptions = {},
) {
  const updates: Array<{ values: Record<string, unknown> }> = [];

  const tenants = strictTableClient({
    tenants: [
      { id: TENANT_ID, status: "active" },
      { id: "44444444-4444-4444-8444-444444444444", status: "suspended" },
    ],
  });

  const inbox = strictTableClient({
    workflow_dispatch_requests: [
      {
        id: CLAIM_ID,
        tenant_id: TENANT_ID,
        idempotency_key: `inbound-email-resume/${ROW_ID}/1`,
      },
    ],
    email_inbound_messages: [
      ...(row
        ? [
            {
              ...row,
              initial_dispatch_request_id: options.linkedRequestId ?? null,
            },
          ]
        : []),
      { ...inboundRow({ id: FOREIGN_ROW_ID, tenant_id: FOREIGN_TENANT_ID }) },
    ],
  });

  const from = vi.fn((table: string) => {
    if (table === "tenants") return tenants.from(table);
    if (table === "workflow_dispatch_requests") return inbox.from(table);
    if (table === "support_messages") {
      const limit = vi.fn().mockResolvedValue({
        data: options.supportMessage ? [options.supportMessage] : [],
        error: options.supportMessageError ?? null,
      });
      const eqSecond = vi.fn(() => ({ limit }));
      const eqFirst = vi.fn(() => ({ eq: eqSecond }));
      return { select: vi.fn(() => ({ eq: eqFirst })) };
    }

    const query = inbox.from(table);
    const filters = vi.spyOn(query, "eq");
    const read = query.maybeSingle.bind(query);
    vi.spyOn(query, "maybeSingle").mockImplementation(() => {
      if (
        !filters.mock.calls.some(
          ([column, value]) => column === "tenant_id" && value === TENANT_ID,
        )
      ) {
        throw new Error("inbound read requires the requesting tenant");
      }
      return read();
    });
    const update = (values: Record<string, unknown>) => {
      const write = {
        eq(column: string, value: unknown) {
          query.eq(column, value);
          return write;
        },
        in(column: string, values: readonly unknown[]) {
          query.in(column, values);
          return write;
        },
        then(
          resolve: (value: {
            data: null;
            error: { message: string } | null;
          }) => unknown,
          reject: (error: unknown) => unknown,
        ) {
          if (
            !filters.mock.calls.some(
              ([column, value]) =>
                column === "tenant_id" && value === TENANT_ID,
            )
          ) {
            throw new Error("inbound update requires the requesting tenant");
          }
          return Promise.resolve(query)
            .then(({ data }) => {
              if (Array.isArray(data) && data.length) updates.push({ values });
              return { data: null, error: options.updateError ?? null };
            })
            .then(resolve, reject);
        },
      };
      return write;
    };

    return { select: query.select.bind(query), update };
  });

  const rpc = vi.fn((fn: string, args: Record<string, unknown> = {}) => {
    const targetTenant =
      (args.p_expected_tenant_id as string | undefined) ??
      (args.p_tenant_id as string | undefined);
    const targetRow = args.p_inbound_email_id as string | undefined;
    const matches = Boolean(
      row && targetTenant === TENANT_ID && targetRow === row.id,
    );
    if (fn === "support_request_inbound_retry") {
      if (!matches) {
        return Promise.resolve({
          data: { status: "not_found" },
          error: null,
        });
      }
      return Promise.resolve({
        data: { status: "retry_dispatched" },
        error: null,
      });
    }
    if (fn === "inbound_email_record_body") {
      if (matches) {
        if (args.p_status === "available") {
          updates.push({
            values: {
              parsed_text: args.p_parsed_text,
              parsed_html: args.p_parsed_html,
              body_retrieval_status: "available",
              body_retrieval_attempts: args.p_attempts,
              message_id_header: args.p_message_id_header,
              in_reply_to_header: args.p_in_reply_to_header,
              references_headers: args.p_references_headers,
            },
          });
        } else if (args.p_status === "attempt_failed") {
          updates.push({
            values: {
              body_retrieval_attempts: args.p_attempts,
              body_retrieval_error: args.p_error,
            },
          });
        } else if (args.p_status === "failed") {
          updates.push({ values: { body_retrieval_status: "failed" } });
        }
      }
      return Promise.resolve({
        data: null,
        error: options.updateError ?? null,
      });
    }
    if (fn === "inbound_email_record_attachments") {
      if (matches) {
        updates.push({
          values: {
            attachment_retrieval_status: args.p_status,
            attachment_retrieval_attempts: args.p_attempts,
            ...(args.p_count !== null
              ? { attachment_count: args.p_count }
              : {}),
            ...(args.p_error !== null
              ? { attachment_retrieval_error: args.p_error }
              : {}),
          },
        });
      }
      return Promise.resolve({
        data: null,
        error: options.updateError ?? null,
      });
    }
    if (fn === "inbound_email_link_support_message") {
      if (matches) {
        updates.push({
          values: {
            conversation_id: args.p_conversation_id,
            support_message_id: args.p_support_message_id,
          },
        });
      }
      return Promise.resolve({
        data: null,
        error: options.updateError ?? null,
      });
    }
    if (fn === "inbound_email_release_dispatch") {
      return Promise.resolve({
        data: null,
        error: options.updateError ?? null,
      });
    }
    return Promise.resolve({ data: null, error: null });
  });

  return { client: { from, rpc } as never, updates, rpc, from };
}

const completedSteps = [
  {
    id: "load-inbound-placeholder",
    handler: () => ({
      receivedViaConnection: false,
      supportMessageId: null,
      bodyStatus: "pending",
      attachmentStatus: "pending",
    }),
  },
  {
    id: "retrieve-inbound-body",
    handler: () => ({ status: "available", attempts: 1 }),
  },
  {
    id: "list-inbound-attachments",
    handler: () => ({ status: "none", count: 0 }),
  },
];
describe.each([
  ["body retrieval", 1],
  ["attachment listing", 2],
  ["Support Hub routing", 3],
] as const)("retrying %s after earlier steps were saved", (_, count) => {
  it.each([false, true])(
    "only the current handoff can continue (owns link: %s)",
    async (ownsLink) => {
      const mock = createInboundClientMock(inboundRow(), {
        linkedRequestId: ownsLink
          ? CLAIM_ID
          : "88888888-8888-4888-8888-888888888888",
      });
      vi.mocked(getAdminClient).mockReturnValue({
        client: mock.client,
        error: null,
      });
      const body = vi
        .mocked(getReceivedEmail)
        .mockClear()
        .mockResolvedValue({ success: true, data: { text: "Hello" } });
      const attachments = vi
        .mocked(listReceivedEmailAttachments)
        .mockClear()
        .mockResolvedValue({ success: true, data: [] });
      const routing = vi
        .spyOn(inboundAdapter, "routeReadyInboundEmail")
        .mockResolvedValue({
          status: "skipped",
          conversationId: null,
          messageId: null,
          reason: "fixture",
        });
      try {
        const { result, error } = await new InngestTestEngine({
          function: inboundEmailProcessing,
        }).execute({
          events: [
            {
              name: EMAIL_INBOUND_PROCESS_EVENT,
              data: {
                schemaVersion: 1,
                workflowName: EMAIL_INBOUND_PROCESS_EVENT,
                tenantId: TENANT_ID,
                subject: { type: "email_inbound_message", id: ROW_ID },
                dispatchRequestId: CLAIM_ID,
              },
            },
          ],
          steps: completedSteps.slice(0, count),
        });
        expect(error).toBeUndefined();
        if (ownsLink) {
          expect(result).toMatchObject({ routing: { status: "skipped" } });
          expect(body).toHaveBeenCalledTimes(count === 1 ? 1 : 0);
          expect(attachments).toHaveBeenCalledTimes(count <= 2 ? 1 : 0);
          expect(mock.updates).toHaveLength(3 - count);
          expect(routing).toHaveBeenCalledOnce();
        } else {
          expect(result).toEqual({ superseded: true });
          expect(mock.from).not.toHaveBeenCalledWith("tenants");
          expect(body).not.toHaveBeenCalled();
          expect(attachments).not.toHaveBeenCalled();
          expect(mock.updates).toEqual([]);
          expect(routing).not.toHaveBeenCalled();
        }
      } finally {
        routing.mockRestore();
      }
    },
  );
});

describe("inbound email workflow adapter (#294)", () => {
  it("loads the requested organization's own inbound row", async () => {
    const mock = createInboundClientMock(inboundRow());
    await expect(
      loadInboundEmailForWorkflow(mock.client, {
        tenantId: TENANT_ID,
        inboundEmailRowId: ROW_ID,
      }),
    ).resolves.toMatchObject({ id: ROW_ID, tenant_id: TENANT_ID });
  });

  it("finds no inbound row when the requested id belongs to a second organization", async () => {
    const mock = createInboundClientMock(inboundRow());
    await expect(
      loadInboundEmailForWorkflow(mock.client, {
        tenantId: TENANT_ID,
        inboundEmailRowId: FOREIGN_ROW_ID,
      }),
    ).rejects.toThrow(/^inbound_email_not_found$/);
  });

  it.each([FOREIGN_ROW_ID, "dddddddd-dddd-4ddd-8ddd-dddddddddddd"])(
    "returns the same not-found response for a foreign or missing retry id (%s)",
    async (id) => {
      const mock = createInboundClientMock(inboundRow());
      const response = await retryInbound(
        {
          sessionClient: mock.client,
          auth: { tenantId: TENANT_ID, userId: "staff" },
          request: new Request(
            "http://localhost/api/admin/support-hub/inbound/retry",
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ inboundEmailRowId: id, kind: "body" }),
            },
          ),
        } as never,
        {} as never,
      );
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        error: "Inbound email not found.",
      });
      expect(mock.rpc).toHaveBeenCalledWith("support_request_inbound_retry", {
        p_tenant_id: TENANT_ID,
        p_inbound_email_id: id,
        p_kind: "body",
      });
      expect(mock.updates).toEqual([]);
    },
  );

  it("uses the organization's saved provider connection for a recovered body and its attachments", async () => {
    const mock = createInboundClientMock({
      ...inboundRow(),
      received_via_connection: true,
    });
    const fetchReceivedEmail = vi
      .fn()
      .mockResolvedValue({ success: true, data: { text: "Recovered reply" } });
    const fetchAttachments = vi
      .fn()
      .mockResolvedValue({ success: true, data: [] });
    const tenantKey = vi.fn().mockResolvedValue("fixture-tenant");
    const provider = {
      apiKey: "fixture-platform",
      tenantKey,
      fetchReceivedEmail,
      fetchAttachments,
    };
    const target = { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID };
    await retrieveInboundBody(mock.client, provider, target);
    await listInboundAttachments(mock.client, provider, target);
    expect(tenantKey.mock.calls).toEqual([[TENANT_ID], [TENANT_ID]]);
    expect(fetchReceivedEmail).toHaveBeenCalledWith(
      "fixture-tenant",
      "re_inbound_1",
    );
    expect(fetchAttachments).toHaveBeenCalledWith(
      "fixture-tenant",
      "re_inbound_1",
    );
    tenantKey.mockRejectedValueOnce(new Error("connection unavailable"));
    await expect(
      retrieveInboundBody(mock.client, provider, target),
    ).rejects.toThrow(
      "inbound_body_retrieval_failed: inbound_email_connection_unavailable",
    );
    expect(fetchReceivedEmail).toHaveBeenCalledTimes(1);
  });

  it("retrieves the body and marks the placeholder available", async () => {
    const mock = createInboundClientMock(inboundRow());
    const provider = {
      apiKey: "re_test",
      fetchReceivedEmail: vi.fn().mockResolvedValue({
        success: true,
        data: {
          text: "Hello support",
          html: "<p>Hello support</p>",
          headers: [{ name: "Message-Id", value: "<m1@example.com>" }],
        },
      }),
      fetchAttachments: vi.fn(),
    };

    const result = await retrieveInboundBody(mock.client, provider, {
      tenantId: TENANT_ID,
      inboundEmailRowId: ROW_ID,
    });

    expect(result.status).toBe("available");
    expect(mock.updates[0]?.values).toMatchObject({
      parsed_text: "Hello support",
      body_retrieval_status: "available",
      body_retrieval_attempts: 1,
      message_id_header: "<m1@example.com>",
    });
  });

  it("records the attempt and throws when the provider returns an empty body", async () => {
    const mock = createInboundClientMock(inboundRow());
    const provider = {
      apiKey: "re_test",
      fetchReceivedEmail: vi.fn().mockResolvedValue({
        success: true,
        data: { text: "", html: null, headers: [] },
      }),
      fetchAttachments: vi.fn(),
    };

    await expect(
      retrieveInboundBody(mock.client, provider, {
        tenantId: TENANT_ID,
        inboundEmailRowId: ROW_ID,
      }),
    ).rejects.toThrow(
      /inbound_body_retrieval_failed: provider returned empty body/,
    );

    expect(mock.updates[0]?.values).toMatchObject({
      body_retrieval_attempts: 1,
      body_retrieval_error: "provider returned empty body",
    });
    expect(mock.updates[0]?.values).not.toHaveProperty("body_retrieval_status");
  });

  it("records the attempt and throws on body retrieval failure so the step retries", async () => {
    const mock = createInboundClientMock(inboundRow());
    const provider = {
      apiKey: "re_test",
      fetchReceivedEmail: vi
        .fn()
        .mockResolvedValue({ success: false, error: "rate limited" }),
      fetchAttachments: vi.fn(),
    };

    await expect(
      retrieveInboundBody(mock.client, provider, {
        tenantId: TENANT_ID,
        inboundEmailRowId: ROW_ID,
      }),
    ).rejects.toThrow(/inbound_body_retrieval_failed/);

    expect(mock.updates[0]?.values).toMatchObject({
      body_retrieval_attempts: 1,
      body_retrieval_error: "inbound_body_provider_error",
    });
  });

  it("marks exhausted body retrieval failed while keeping the placeholder visible", async () => {
    const mock = createInboundClientMock(inboundRow());

    await recordInboundProcessingFailure(
      mock.client,
      { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
      "inbound_body_retrieval_failed",
    );

    expect(mock.updates[0]?.values).toEqual({
      body_retrieval_status: "failed",
    });
  });

  it("keeps an exhausted failure in the requesting organization", async () => {
    const mock = createInboundClientMock(inboundRow());
    await recordInboundProcessingFailure(
      mock.client,
      { tenantId: TENANT_ID, inboundEmailRowId: FOREIGN_ROW_ID },
      "inbound_body_retrieval_failed",
    );
    expect(mock.updates).toEqual([]);
  });

  it("logs an exhausted failure with no organization and makes no database request", async () => {
    const mock = createInboundClientMock(inboundRow());
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await recordInboundProcessingFailure(
        mock.client,
        { inboundEmailRowId: ROW_ID },
        "inbound_body_retrieval_failed",
      );
      expect(mock.from).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith(
        "[workflows] inbound_processing_failure_missing_tenant",
      );
    } finally {
      log.mockRestore();
    }
  });

  it("records attachment failures without blocking the workflow", async () => {
    const mock = createInboundClientMock(
      inboundRow({ body_retrieval_status: "available" }),
    );
    const provider = {
      apiKey: "re_test",
      fetchReceivedEmail: vi.fn(),
      fetchAttachments: vi
        .fn()
        .mockResolvedValue({ success: false, error: "boom" }),
    };

    const result = await listInboundAttachments(mock.client, provider, {
      tenantId: TENANT_ID,
      inboundEmailRowId: ROW_ID,
    });

    expect(result.status).toBe("failed");
    expect(mock.updates[0]?.values).toMatchObject({
      attachment_retrieval_status: "failed",
      attachment_retrieval_attempts: 1,
      attachment_retrieval_error: "inbound_attachments_provider_error",
    });
  });

  it("never routes a placeholder without a retrieved body", async () => {
    const mock = createInboundClientMock(
      inboundRow({ body_retrieval_status: "pending" }),
    );
    const route = vi.fn();

    const result = await routeReadyInboundEmail(
      mock.client,
      { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
      route,
    );

    expect(result.status).toBe("skipped_no_body");
    expect(route).not.toHaveBeenCalled();
  });

  it("never routes a placeholder marked available with empty content", async () => {
    const mock = createInboundClientMock(
      inboundRow({
        body_retrieval_status: "available",
        parsed_text: "",
        parsed_html: null,
      }),
    );
    const route = vi.fn();

    const result = await routeReadyInboundEmail(
      mock.client,
      { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
      route,
    );

    expect(result.status).toBe("skipped_no_body");
    expect(route).not.toHaveBeenCalled();
  });

  it("prevents duplicate routing when a support message already exists", async () => {
    const mock = createInboundClientMock(
      inboundRow({
        body_retrieval_status: "available",
        support_message_id: "msg-1",
        conversation_id: "conv-1",
      }),
    );
    const route = vi.fn();

    const result = await routeReadyInboundEmail(
      mock.client,
      { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
      route,
    );

    expect(result.status).toBe("already_routed");
    expect(result.messageId).toBe("msg-1");
    expect(route).not.toHaveBeenCalled();
  });

  it("recovers a lost bridge link instead of routing twice", async () => {
    // A previous run inserted the support message but lost the bridge write;
    // re-dispatch must backfill the link, never create a duplicate message.
    const mock = createInboundClientMock(
      inboundRow({ body_retrieval_status: "available" }),
      { supportMessage: { id: "msg-9", conversation_id: "conv-9" } },
    );
    const route = vi.fn();

    const result = await routeReadyInboundEmail(
      mock.client,
      { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
      route,
    );

    expect(result).toMatchObject({
      status: "already_routed",
      conversationId: "conv-9",
      messageId: "msg-9",
    });
    expect(route).not.toHaveBeenCalled();
    expect(mock.updates[0]?.values).toEqual({
      conversation_id: "conv-9",
      support_message_id: "msg-9",
    });
  });

  it("throws when the recovery lookup fails instead of routing a duplicate", async () => {
    // A transport failure (or duplicate rows) in the recovery lookup must not
    // be treated as "not routed yet" — that would mint another support
    // message. The step throws so the run retries.
    const mock = createInboundClientMock(
      inboundRow({ body_retrieval_status: "available" }),
      { supportMessageError: { message: "connection reset" } },
    );
    const route = vi.fn();

    await expect(
      routeReadyInboundEmail(
        mock.client,
        { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
        route,
      ),
    ).rejects.toThrow("inbound_recovery_lookup_failed");
    expect(route).not.toHaveBeenCalled();
  });

  it("throws when the bridge write fails so the step retries", async () => {
    const mock = createInboundClientMock(
      inboundRow({
        body_retrieval_status: "available",
        parsed_text: "Hello support",
      }),
      { updateError: { message: "boom" } },
    );
    const route = vi.fn().mockResolvedValue({
      status: "routed",
      conversationId: "conv-1",
      messageId: "msg-1",
      reason: "created a new Support Hub conversation.",
    });
    const resolveDecision = vi.fn().mockResolvedValue({
      kind: "inbox",
      inboxId: "inbox-1",
      source: "inbox_address",
    });

    await expect(
      routeReadyInboundEmail(
        mock.client,
        { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
        route,
        resolveDecision,
      ),
    ).rejects.toThrow(/inbound_bridge_persist_failed/);
  });

  it("routes a ready inbound email and records the bridge ids", async () => {
    const mock = createInboundClientMock(
      inboundRow({
        body_retrieval_status: "available",
        parsed_text: "Hello support",
      }),
    );
    const route = vi.fn().mockResolvedValue({
      status: "routed",
      conversationId: "conv-1",
      messageId: "msg-1",
      reason: "created a new Support Hub conversation.",
    });
    const resolveDecision = vi.fn().mockResolvedValue({
      kind: "inbox",
      inboxId: "inbox-1",
      source: "inbox_address",
    });

    const result = await routeReadyInboundEmail(
      mock.client,
      { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
      route,
      resolveDecision,
    );

    expect(result.status).toBe("routed");
    expect(route).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        bodyText: "Hello support",
        inboxId: "inbox-1",
      }),
    );
    expect(mock.updates[0]?.values).toEqual({
      conversation_id: "conv-1",
      support_message_id: "msg-1",
    });
  });
});

describe("staff inbound retry dispatch (#294)", () => {
  function createRetryClientMock(
    row: InboundEmailRow,
    acquireResult: { acquired: boolean; claim_id?: string },
  ) {
    const base = createInboundClientMock(row);
    // Guarded RPCs echo the tenant they ran for (#2250).
    (base.rpc as ReturnType<typeof vi.fn>).mockImplementation(
      (fn: string, args: { p_tenant_id: string }) => {
        const echo = { tenant_id: args.p_tenant_id };
        return Promise.resolve({
          data:
            fn === "acquire_workflow_work_claim"
              ? { ...acquireResult, ...echo }
              : { released: true, ...echo },
          error: null,
        });
      },
    );
    return base;
  }

  it("dispatches a retry through claims and the workflow ledger", async () => {
    const mock = createRetryClientMock(
      inboundRow({
        body_retrieval_status: "failed",
        body_retrieval_attempts: 4,
      }),
      { acquired: true, claim_id: CLAIM_ID },
    );
    const requestDispatch = vi.fn().mockResolvedValue({
      outcome: "dispatched",
      request: { id: "wdr-1" },
      reused: false,
      error: null,
    });

    const result = await requestInboundEmailRetryDispatch(
      { client: mock.client, requestDispatch },
      {
        tenantId: TENANT_ID,
        inboundEmailRowId: ROW_ID,
        kind: "body",
        requestedBy: "user-1",
      },
    );

    expect(result).toEqual({
      status: "retry_dispatched",
      dispatch: "dispatched",
    });
    expect(requestDispatch).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        idempotencyKey: `inbound-email-retry/${ROW_ID}/body/attempt-4`,
        subject: { type: "email_inbound_message", id: ROW_ID },
      }),
    );
    expect(mock.rpc).toHaveBeenCalledWith(
      "release_workflow_work_claim",
      expect.objectContaining({ p_tenant_id: TENANT_ID, p_claim_id: CLAIM_ID }),
    );

    const dispatchInput = requestDispatch.mock.calls[0]?.[1] as {
      context: Record<string, unknown>;
    };
    const serialized = JSON.stringify(dispatchInput.context);
    expect(serialized).not.toMatch(/re_|signed|url|bytes/i);
  });

  it("leaves the failed status untouched when the handoff cannot be recorded", async () => {
    // The visible status flips only after the ledger write succeeds —
    // otherwise the row stays 'failed' and the staff Retry button remains.
    const mock = createRetryClientMock(
      inboundRow({ body_retrieval_status: "failed" }),
      { acquired: true, claim_id: CLAIM_ID },
    );
    const requestDispatch = vi
      .fn()
      .mockRejectedValue(new Error("ledger unavailable"));

    await expect(
      requestInboundEmailRetryDispatch(
        { client: mock.client, requestDispatch },
        {
          tenantId: TENANT_ID,
          inboundEmailRowId: ROW_ID,
          kind: "body",
          requestedBy: "user-1",
        },
      ),
    ).rejects.toThrow("ledger unavailable");

    const statusWrites = mock.updates.filter(
      (update) =>
        "body_retrieval_status" in update.values ||
        "attachment_retrieval_status" in update.values,
    );
    expect(statusWrites).toHaveLength(0);
    expect(mock.rpc).toHaveBeenCalledWith(
      "release_workflow_work_claim",
      expect.objectContaining({ p_tenant_id: TENANT_ID, p_claim_id: CLAIM_ID }),
    );
  });

  it("reuses the active retry instead of duplicating provider work", async () => {
    const mock = createRetryClientMock(
      inboundRow({ body_retrieval_status: "failed" }),
      { acquired: false },
    );
    const requestDispatch = vi.fn();

    const result = await requestInboundEmailRetryDispatch(
      { client: mock.client, requestDispatch },
      {
        tenantId: TENANT_ID,
        inboundEmailRowId: ROW_ID,
        kind: "body",
        requestedBy: "user-1",
      },
    );

    expect(result.status).toBe("active_retry_in_progress");
    expect(requestDispatch).not.toHaveBeenCalled();
  });

  it("reports not_needed when the body is already available", async () => {
    const mock = createRetryClientMock(
      inboundRow({ body_retrieval_status: "available" }),
      { acquired: true, claim_id: CLAIM_ID },
    );
    const requestDispatch = vi.fn();

    const result = await requestInboundEmailRetryDispatch(
      { client: mock.client, requestDispatch },
      {
        tenantId: TENANT_ID,
        inboundEmailRowId: ROW_ID,
        kind: "body",
        requestedBy: "user-1",
      },
    );

    expect(result.status).toBe("not_needed");
    expect(requestDispatch).not.toHaveBeenCalled();
  });
});
