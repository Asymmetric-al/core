import { isText } from "../../../../../packages/auth/guards";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { POST } from "../../../../../packages/api/src/email/webhooks/resend";
import { WorkflowLedgerTable } from "../../../../../packages/api/tests/oracles/workflow-ledger-table";
import type * as LedgerModule from "../../../../../packages/api/src/workflows/ledger";

import type { Json } from "@asym/database/types";

type RpcArgs = Record<string, Json>;

type RpcAnswer = {
  data: Record<string, Json> | null;
  error: { code?: string; message?: string; details?: string } | null;
};

type ServerEnvState = {
  RESEND_API_KEY: string | undefined;
  RESEND_WEBHOOK_SECRET: string | undefined;
};

const appliedEvent = z.object({ p_event: z.looseObject({}) });

const dispatchInput = z.object({ idempotencyKey: z.string() });

const {
  verifyResendWebhookSignatureMock,
  getReceivedEmailMock,
  listReceivedEmailAttachmentsMock,
  getAdminClientMock,
  fromMock,
  lifecycle,
  upsertEmailEventsMock,
  insertEmailEventsMock,
  upsertSuppressionsMock,
  updateSendLogsMock,
  applyEventMock,
  storeInboundMock,
  emailSendLogsSelectMock,
  emailSendLogsSelectLimitMock,
  routeInboundToSupportHubMock,
  requestWorkflowDispatchMock,
  serverEnvMock,
} = vi.hoisted(() => {
  const upsertEmailEvents = vi
    .fn()
    .mockResolvedValue({ data: null, error: null });

  const insertEmailEvents = vi
    .fn()
    .mockResolvedValue({ data: null, error: null });

  const upsertSuppressions = vi
    .fn()
    .mockResolvedValue({ data: null, error: null });

  const storeInbound = vi.fn(
    async (_message: Json | undefined): Promise<RpcAnswer> => ({
      data: {
        stored: true,
        held: false,
        created: true,
        id: "inbound-row-1",
        tenant_id: "tenant_inbound",
      },
      error: null,
    }),
  );

  const emailSendLogsSelectLimit = vi
    .fn()
    .mockResolvedValue({ data: [], error: null });

  const emailSendLogsSelectEq = vi.fn(() => ({
    limit: emailSendLogsSelectLimit,
  }));

  const emailSendLogsSelect = vi.fn(() => ({ eq: emailSendLogsSelectEq }));

  const updateSendLogsIs = vi
    .fn()
    .mockResolvedValue({ data: null, error: null });

  const updateSendLogsEqSecond = vi.fn(() => ({ is: updateSendLogsIs }));

  const applyEvent = vi
    .fn<(fn: string, args: RpcArgs) => Promise<RpcAnswer>>()
    .mockResolvedValue({ data: { attached: false }, error: null });

  const updateSendLogsEqFirst = vi.fn(() => ({ eq: updateSendLogsEqSecond }));
  const updateSendLogs = vi.fn(() => ({ eq: updateSendLogsEqFirst }));

  const serverEnv: ServerEnvState = {
    RESEND_API_KEY: "re_test",
    RESEND_WEBHOOK_SECRET: "whsec_test",
  };

  const tenantLifecycle = { status: "active" };

  const read = <Result>(result: () => Result) => {
    const query = Object.assign(Promise.resolve().then(result), {
      select: vi.fn(() => query),
      eq: vi.fn(() => query),
      is: vi.fn(() => query),
      order: vi.fn(() => query),
      maybeSingle: vi.fn(async () => result()),
    });

    return query;
  };

  const from = vi.fn((table: string) => {
    if (table === "tenants") {
      return read(() => ({
        data: { status: tenantLifecycle.status },
        error: null,
      }));
    }

    if (table === "workflow_dispatch_requests") {
      return read(() => ({ data: [], count: 0, error: null }));
    }

    if (table === "email_inbound_messages") {
      return read(() => ({
        data: { initial_dispatch_request_id: null },
        error: null,
      }));
    }

    if (table === "email_events") {
      return {
        upsert: upsertEmailEvents,
        insert: insertEmailEvents,
      };
    }

    if (table === "email_suppressions") {
      return {
        upsert: upsertSuppressions,
      };
    }

    if (table === "email_send_logs") {
      return {
        select: emailSendLogsSelect,
        update: updateSendLogs,
      };
    }

    return {};
  });

  return {
    verifyResendWebhookSignatureMock: vi.fn(),
    getReceivedEmailMock: vi.fn(),
    listReceivedEmailAttachmentsMock: vi.fn(),
    getAdminClientMock: vi.fn(),
    fromMock: from,
    lifecycle: tenantLifecycle,
    upsertEmailEventsMock: upsertEmailEvents,
    insertEmailEventsMock: insertEmailEvents,
    upsertSuppressionsMock: upsertSuppressions,
    updateSendLogsMock: updateSendLogs,
    updateSendLogsEqFirstMock: updateSendLogsEqFirst,
    updateSendLogsEqSecondMock: updateSendLogsEqSecond,
    updateSendLogsIsMock: updateSendLogsIs,
    applyEventMock: applyEvent,
    storeInboundMock: storeInbound,
    emailSendLogsSelectMock: emailSendLogsSelect,
    emailSendLogsSelectEqMock: emailSendLogsSelectEq,
    emailSendLogsSelectLimitMock: emailSendLogsSelectLimit,
    routeInboundToSupportHubMock: vi.fn(),
    requestWorkflowDispatchMock: vi.fn(),
    serverEnvMock: serverEnv,
  };
});

vi.mock("@asym/email", () => ({
  verifyResendWebhookSignature: verifyResendWebhookSignatureMock,
  getReceivedEmail: getReceivedEmailMock,
  listReceivedEmailAttachments: listReceivedEmailAttachmentsMock,
}));

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: getAdminClientMock,
}));

vi.mock("@asym/env", () => ({
  serverEnv: serverEnvMock,
}));

vi.mock("@asym/api/admin/support-hub/inbound-router", () => ({
  routeInboundToSupportHub: routeInboundToSupportHubMock,
}));

vi.mock(
  "../../../../../packages/api/src/admin/support-hub/inbound-router",
  () => ({
    routeInboundToSupportHub: routeInboundToSupportHubMock,
  }),
);

vi.mock("../../../../../packages/api/src/workflows/ledger", async () => {
  const actual = await vi.importActual<
    typeof import("../../../../../packages/api/src/workflows/ledger")
  >("../../../../../packages/api/src/workflows/ledger");

  return {
    ...actual,
    requestWorkflowDispatch: requestWorkflowDispatchMock,
  };
});

function createWebhookRequest(payload: unknown): NextRequest {
  return new NextRequest("https://example.com/api/email/webhooks/resend", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "svix-id": "evt_1",
      "svix-timestamp": "1700000000",
      "svix-signature": "v1,test",
    },
    body: isText(payload) ? payload : JSON.stringify(payload),
  });
}

describe("api/email/webhooks/resend", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    lifecycle.status = "active";
    verifyResendWebhookSignatureMock.mockReset();
    requestWorkflowDispatchMock.mockReset();
    applyEventMock.mockReset();
    applyEventMock.mockResolvedValue({
      data: { attached: false },
      error: null,
    });
    serverEnvMock.RESEND_WEBHOOK_SECRET = "whsec_test";
    serverEnvMock.RESEND_API_KEY = "re_test";
    getReceivedEmailMock.mockResolvedValue({
      success: true,
      data: { text: "body", html: "<p>body</p>" },
    });
    listReceivedEmailAttachmentsMock.mockResolvedValue({
      success: true,
      data: [],
    });
    emailSendLogsSelectLimitMock.mockResolvedValue({ data: [], error: null });
    routeInboundToSupportHubMock.mockResolvedValue({
      status: "skipped",
      conversationId: null,
      messageId: null,
      reason: "No Support Hub inbox matched the inbound recipients.",
    });
    requestWorkflowDispatchMock.mockResolvedValue({
      outcome: "dispatched",
      request: { id: "wdr-1" },
      reused: false,
      error: null,
    });
    getAdminClientMock.mockReturnValue({
      client: {
        from: fromMock,
        rpc: (fn: string, args: RpcArgs) =>
          fn === "mail_inbound_store"
            ? storeInboundMock(args.p_message)
            : applyEventMock(fn, args),
      },
      error: null,
    });
  });

  afterEach(() => {
    serverEnvMock.RESEND_WEBHOOK_SECRET = "whsec_test";
    serverEnvMock.RESEND_API_KEY = "re_test";
  });

  it("returns 503 when webhook verification secret is not configured", async () => {
    serverEnvMock.RESEND_WEBHOOK_SECRET = undefined;

    const response = await POST(createWebhookRequest({ hello: "world" }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: "webhook_verification_unconfigured",
    });
    expect(verifyResendWebhookSignatureMock).not.toHaveBeenCalled();
  });

  it("returns 503 when Resend API access is not configured", async () => {
    serverEnvMock.RESEND_API_KEY = undefined;

    const response = await POST(createWebhookRequest({ hello: "world" }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: "resend_api_key_unconfigured",
    });
    expect(verifyResendWebhookSignatureMock).not.toHaveBeenCalled();
  });

  it("returns 401 when webhook signature verification fails", async () => {
    verifyResendWebhookSignatureMock.mockReturnValueOnce({
      success: false,
      error: "invalid signature",
      errorCode: "webhook_signature_invalid",
    });

    const response = await POST(createWebhookRequest({ hello: "world" }));
    expect(response.status).toBe(401);
    expect(verifyResendWebhookSignatureMock).toHaveBeenCalledWith(
      expect.objectContaining({ payload: '{"hello":"world"}' }),
    );
    await expect(response.json()).resolves.toMatchObject({
      code: "webhook_signature_invalid",
    });
  });

  it("returns 503 when webhook persistence is unavailable", async () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockReturnValue(undefined);

    try {
      getAdminClientMock.mockReturnValueOnce({
        client: null,
        error: "Admin client unavailable",
      });
      verifyResendWebhookSignatureMock.mockReturnValueOnce({
        success: true,
        event: {
          type: "email.delivered",
          created_at: "2026-02-23T10:00:00.000Z",
          data: {
            tenant_id: "tenant_direct",
            email_id: "msg_123",
          },
        },
      });

      const response = await POST(createWebhookRequest({ hello: "world" }));
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        code: "webhook_persistence_unavailable",
        accepted: false,
      });
      expect(upsertEmailEventsMock).not.toHaveBeenCalled();
      expect(insertEmailEventsMock).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  const held = (cause: string, duplicate = false) => ({
    data: { attached: false, held: true, duplicate, cause },
    error: null,
  });

  it("uses the failed email's provider ID and nested reason without an RFC message ID", async () => {
    applyEventMock.mockResolvedValueOnce({
      data: {
        attached: true,
        tenant_id: "tenant_record",
        id: "delivery",
        status: "failed",
      },
      error: null,
    });
    verifyResendWebhookSignatureMock.mockReturnValueOnce({
      success: true,
      event: {
        type: "email.failed",
        created_at: "2026-12-05T10:00:00.000Z",
        data: {
          email_id: "msg_failed",
          failed: { reason: "reached_daily_quota" },
        },
      },
    });
    const response = await POST(createWebhookRequest({}));
    expect(response.status).toBe(200);

    const expectedEvent: unknown = expect.objectContaining({
      message_id: "msg_failed",
      event_id: "evt_1",
      type: "email.failed",
      failure_reason: "reached_daily_quota",
    });

    expect(applyEventMock).toHaveBeenCalledWith("mail_delivery_apply_event", {
      p_event: expectedEvent,
    });
  });

  const tableCalls = () => fromMock.mock.calls.map(([table]) => table);

  it("AL-2681 P3b-2b: an outbound event naming an organization in its payload, metadata and tags, whose message no record carries, is held by the record function and never written under that organization", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

    try {
      applyEventMock.mockResolvedValueOnce(held("no_record"));
      verifyResendWebhookSignatureMock.mockReturnValueOnce({
        success: true,
        event: {
          type: "email.bounced",
          created_at: "2026-12-05T10:00:00.000Z",
          data: {
            tenant_id: "tenant_direct",
            metadata: { tenant_id: "tenant_metadata" },
            tags: [{ name: "tenant_id", value: "tenant_tag" }],
            resend_event_id: "evt_123",
            email_id: "msg_123",
            to: ["recipient@example.com"],
            subject: "Quarterly letter",
          },
        },
      });

      const response = await POST(createWebhookRequest({ hello: "world" }));
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        accepted: true,
        held: true,
        duplicate: false,
        eventType: "email.bounced",
        messageId: "msg_123",
      });

      const expectedEvent: unknown = expect.objectContaining({
        message_id: "msg_123",
        type: "email.bounced",
        event_id: "evt_1",
        legacy_event_id: "evt_123",
      });

      expect(applyEventMock).toHaveBeenCalledExactlyOnceWith(
        "mail_delivery_apply_event",
        {
          p_event: expectedEvent,
        },
      );
      expect(tableCalls()).toEqual([]);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        expect.stringMatching(/held/i),
        expect.objectContaining({
          eventType: "email.bounced",
          messageId: "msg_123",
          cause: "no_record",
        }),
      );
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).not.toContain("@");
      expect(logged).not.toContain("Quarterly letter");
      expect(logged).not.toContain("tenant_direct");
    } finally {
      warn.mockRestore();
    }
  });

  it("AL-2681 P3b-2b: a held event delivered again answers duplicate and writes no second warning", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

    try {
      applyEventMock.mockResolvedValueOnce(held("no_record", true));
      verifyResendWebhookSignatureMock.mockReturnValueOnce({
        success: true,
        event: {
          type: "email.delivered",
          created_at: "2026-12-05T10:00:00.000Z",
          data: { resend_event_id: "evt_again", email_id: "msg_again" },
        },
      });

      const response = await POST(createWebhookRequest({ hello: "world" }));

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        accepted: true,
        held: true,
        duplicate: true,
      });
      expect(warn).not.toHaveBeenCalled();
      expect(tableCalls()).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it("AL-2681 P3b-2b: an outbound event with no message id goes to the record function and is held there", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

    try {
      applyEventMock.mockResolvedValueOnce(held("no_message"));
      verifyResendWebhookSignatureMock.mockReturnValueOnce({
        success: true,
        event: {
          type: "email.complained",
          created_at: "2026-12-05T10:00:00.000Z",
          data: {
            tenant_id: "tenant_direct",
            resend_event_id: "evt_no_message",
            email: "recipient@example.com",
          },
        },
      });

      const response = await POST(createWebhookRequest({ hello: "world" }));

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        accepted: true,
        held: true,
        messageId: null,
      });

      const expectedEvent: unknown = expect.objectContaining({
        message_id: null,
        type: "email.complained",
        event_id: "evt_1",
        legacy_event_id: "evt_no_message",
      });

      expect(applyEventMock).toHaveBeenCalledWith("mail_delivery_apply_event", {
        p_event: expectedEvent,
      });
      expect(tableCalls()).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it("AL-2681 P3b-2b: an answer that neither attaches nor holds the event makes the provider retry, and nothing is written", async () => {
    const error = vi.spyOn(console, "error").mockReturnValue(undefined);

    try {
      applyEventMock.mockResolvedValueOnce({
        data: { attached: false },
        error: null,
      });
      verifyResendWebhookSignatureMock.mockReturnValueOnce({
        success: true,
        event: {
          type: "email.delivered",
          created_at: "2026-12-05T10:00:00.000Z",
          data: {
            tenant_id: "tenant_direct",
            resend_event_id: "evt_lost",
            email_id: "msg_lost",
          },
        },
      });

      const response = await POST(createWebhookRequest({ hello: "world" }));
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({ accepted: false });
      expect(tableCalls()).toEqual([]);
    } finally {
      error.mockRestore();
    }
  });

  it("AL-2681 P3b-2b: a marked event the record function holds answers 503 so the provider retries until the record carries its message", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

    try {
      applyEventMock.mockResolvedValueOnce(held("no_record"));
      verifyResendWebhookSignatureMock.mockReturnValueOnce({
        success: true,
        event: {
          type: "email.delivered",
          created_at: "2026-12-05T10:00:00.000Z",
          data: {
            resend_event_id: "evt_early",
            email_id: "msg_early",
            tags: { asym_record: "1" },
          },
        },
      });

      const response = await POST(createWebhookRequest({ hello: "world" }));

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        accepted: false,
        code: "mail_record_not_found",
        messageId: "msg_early",
      });
      expect(tableCalls()).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it("AL-2681 P3b-2b fix 7: the verified svix-id goes to the record function as the event's id, with the id the older build used as the older id", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

    try {
      applyEventMock.mockResolvedValueOnce(held("no_record"));
      verifyResendWebhookSignatureMock.mockReturnValueOnce({
        success: true,
        event: {
          type: "email.delivered",
          created_at: "2026-12-05T10:00:00.000Z",
          data: { resend_event_id: "evt_body", email_id: "msg_svix" },
        },
      });

      const response = await POST(createWebhookRequest({ hello: "world" }));

      expect(response.status).toBe(200);

      const expectedEvent: unknown = expect.objectContaining({
        event_id: "evt_1",
        legacy_event_id: "evt_body",
        message_id: "msg_svix",
      });

      expect(applyEventMock).toHaveBeenCalledWith("mail_delivery_apply_event", {
        p_event: expectedEvent,
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("AL-2681 P3b-2b fix 9: a failure is logged by its operation and SQLSTATE, and a message only without an address", async () => {
    const error = vi.spyOn(console, "error").mockReturnValue(undefined);

    try {
      const marked = {
        success: true,
        event: {
          type: "email.delivered",
          created_at: "2026-12-05T10:00:00.000Z",
          data: { email_id: "msg_logged", tags: { asym_record: "1" } },
        },
      };

      applyEventMock.mockResolvedValueOnce({
        data: null,
        error: {
          code: "23505",
          message:
            'duplicate key value (email)=(donor@example.org) violates "x"',
          details: "Key (email)=(donor@example.org) already exists.",
        },
      });
      verifyResendWebhookSignatureMock.mockReturnValueOnce(marked);

      const refused = await POST(createWebhookRequest({ hello: "world" }));

      expect(refused.status).toBe(503);
      expect(error).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          operation: "mail_delivery_apply_event",
          sqlstate: "23505",
        }),
      );

      applyEventMock.mockRejectedValueOnce(
        new Error("socket closed while writing for donor@example.org"),
      );
      verifyResendWebhookSignatureMock.mockReturnValueOnce(marked);

      const thrown = await POST(createWebhookRequest({ hello: "world" }));

      expect(thrown.status).toBe(503);
      const logged = JSON.stringify(error.mock.calls);
      expect(logged).not.toContain("@");
      expect(logged).not.toContain("donor");
    } finally {
      error.mockRestore();
    }
  });

  it("AL-2681 P3b-2b fix 11: a marked event that is already held answers 503 again without a second warning", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

    try {
      applyEventMock.mockResolvedValueOnce(held("no_record", true));
      verifyResendWebhookSignatureMock.mockReturnValueOnce({
        success: true,
        event: {
          type: "email.delivered",
          created_at: "2026-12-05T10:00:00.000Z",
          data: { email_id: "msg_still_early", tags: { asym_record: "1" } },
        },
      });

      const response = await POST(createWebhookRequest({ hello: "world" }));

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        code: "mail_record_not_found",
      });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it.each(["domain.updated", "contact.created"])(
    "AL-2681 P3b-2b fix 12: a %s notification is not mail: it is answered 200 as ignored, with one log line, no hold and no write",
    async (type) => {
      const info = vi.spyOn(console, "info").mockReturnValue(undefined);

      const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

      try {
        verifyResendWebhookSignatureMock.mockReturnValueOnce({
          success: true,
          event: {
            type,
            created_at: "2026-12-05T10:00:00.000Z",
            data: { id: "d_1", name: "example.org", email: "a@example.org" },
          },
        });

        const response = await POST(createWebhookRequest({ hello: "world" }));

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({
          accepted: true,
          ignored: true,
          eventType: type,
        });
        expect(applyEventMock).not.toHaveBeenCalled();
        expect(tableCalls()).toEqual([]);
        expect(info).toHaveBeenCalledOnce();
        expect(JSON.stringify(info.mock.calls)).not.toContain("@");
        expect(warn).not.toHaveBeenCalled();
      } finally {
        info.mockRestore();
        warn.mockRestore();
      }
    },
  );

  it("uses deterministic synthetic event ids when resend_event_id is missing", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

    try {
      applyEventMock
        .mockResolvedValueOnce(held("no_record"))
        .mockResolvedValueOnce(held("no_record", true));
      verifyResendWebhookSignatureMock.mockReturnValue({
        success: true,
        event: {
          type: "email.delivered",
          created_at: "2026-02-23T10:00:00.000Z",
          data: {
            email_id: "msg_synthetic_1",
            email: "recipient@example.com",
          },
        },
      });

      const firstResponse = await POST(
        createWebhookRequest({ hello: "world" }),
      );

      const secondResponse = await POST(
        createWebhookRequest({ hello: "world" }),
      );

      expect(firstResponse.status).toBe(200);
      expect(secondResponse.status).toBe(200);

      const ids = applyEventMock.mock.calls.map(
        ([, args]) =>
          z
            .object({
              p_event: z.object({ legacy_event_id: z.string().optional() }),
            })
            .parse(args).p_event.legacy_event_id,
      );

      expect(ids).toHaveLength(2);
      expect(ids[0]).toMatch(/^synthetic_[a-f0-9]{64}$/);
      expect(ids[1]).toBe(ids[0]);
    } finally {
      warn.mockRestore();
    }
  });

  it("resolves inbound tenant from recipient domain, ignoring an organization the payload names, and stores no provider event row", async () => {
    verifyResendWebhookSignatureMock.mockReturnValueOnce({
      success: true,
      event: {
        type: "email.received",
        created_at: "2026-02-23T10:00:00.000Z",
        data: {
          tenant_id: "tenant_payload",
          metadata: { tenant_id: "tenant_metadata" },
          tags: [{ name: "tenant_id", value: "tenant_tag" }],
          resend_event_id: "evt_inbound",
          email_id: "inbound_1",
          from: "sender@example.com",
          to: ["Receiver <user@one.org>"],
          cc: [],
          bcc: [],
          subject: "hello",
        },
      },
    });

    const response = await POST(createWebhookRequest({ hello: "world" }));
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      tenantId: "tenant_inbound",
      resolutionSource: "inbound_recipients",
    });
    expect(tableCalls()).toEqual([
      "tenants",
      "email_inbound_messages",
      "workflow_dispatch_requests",
    ]);
    expect(storeInboundMock).toHaveBeenCalledOnce();
    const firstUpsertCall = storeInboundMock.mock.calls[0];
    expect(firstUpsertCall?.[0]).not.toHaveProperty("tenant_id");
    expect(firstUpsertCall?.[0]).toMatchObject({
      resend_email_id: "inbound_1",
    });
    expect(requestWorkflowDispatchMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tenantId: "tenant_inbound" }),
    );
    expect(insertEmailEventsMock).not.toHaveBeenCalled();
    expect(upsertEmailEventsMock).not.toHaveBeenCalled();
    expect(applyEventMock).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).not.toContain("tenant_payload");
  });

  it("AL-2681 P3b-2b: an inbound email whose recipient domain maps to two organizations is held, answered 200, stored nowhere and dispatched nowhere", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

    try {
      storeInboundMock.mockResolvedValueOnce(
        held("inbound_many_organizations"),
      );
      verifyResendWebhookSignatureMock.mockReturnValueOnce({
        success: true,
        event: {
          type: "email.received",
          created_at: "2026-02-23T10:00:00.000Z",
          data: {
            tenant_id: "tenant_a",
            resend_event_id: "evt_inbound_ambiguous",
            email_id: "inbound_ambiguous_1",
            from: "sender@example.com",
            to: ["user@shared.org"],
            subject: "ambiguous",
          },
        },
      });

      const response = await POST(createWebhookRequest({ hello: "world" }));
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        accepted: true,
        held: true,
        duplicate: false,
        eventType: "email.received",
        emailId: "inbound_ambiguous_1",
      });
      expect(storeInboundMock).toHaveBeenCalledOnce();
      expect(applyEventMock).not.toHaveBeenCalled();
      expect(tableCalls()).toEqual([]);
      expect(requestWorkflowDispatchMock).not.toHaveBeenCalled();
      expect(getReceivedEmailMock).not.toHaveBeenCalled();
      expect(listReceivedEmailAttachmentsMock).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/held/i),
        expect.objectContaining({ cause: "inbound_many_organizations" }),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain("@");
    } finally {
      warn.mockRestore();
    }
  });

  it("AL-2681 P3b-2b: an inbound email whose recipient domain maps to no organization is held, answered 200, stored nowhere and dispatched nowhere", async () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

    try {
      storeInboundMock.mockResolvedValueOnce(held("inbound_no_organization"));
      verifyResendWebhookSignatureMock.mockReturnValueOnce({
        success: true,
        event: {
          type: "email.received",
          created_at: "2026-02-23T10:00:00.000Z",
          data: {
            tenant_id: "tenant_payload",
            email_id: "inbound_invalid_1",
            from: "sender@example.com",
            to: ["not-an-email"],
            subject: "invalid recipient",
          },
        },
      });

      const response = await POST(createWebhookRequest({ hello: "world" }));
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        accepted: true,
        held: true,
        emailId: "inbound_invalid_1",
      });
      expect(storeInboundMock).toHaveBeenCalledOnce();
      expect(applyEventMock).not.toHaveBeenCalled();
      expect(tableCalls()).toEqual([]);
      expect(requestWorkflowDispatchMock).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("returns 503 for retryable inbound tenant lookup failures", async () => {
    storeInboundMock.mockResolvedValueOnce({
      data: null,
      error: { code: "MI001", message: "mail_inbound_resolution_unavailable" },
    });
    verifyResendWebhookSignatureMock.mockReturnValueOnce({
      success: true,
      event: {
        type: "email.received",
        created_at: "2026-02-23T10:00:00.000Z",
        data: {
          resend_event_id: "evt_inbound_lookup_error",
          email_id: "inbound_lookup_error_1",
          from: "sender@example.com",
          to: ["user@one.org"],
          subject: "lookup failed",
        },
      },
    });

    const response = await POST(createWebhookRequest({ hello: "world" }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      accepted: false,
      code: "tenant_resolution_dependency_unavailable",
    });
    expect(getReceivedEmailMock).not.toHaveBeenCalled();
    expect(listReceivedEmailAttachmentsMock).not.toHaveBeenCalled();
    expect(storeInboundMock).toHaveBeenCalledOnce();
  });

  it("AL-2681 P3: an outbound event goes to its delivery record first; the record's answer is the response and today's writes are skipped", async () => {
    applyEventMock.mockResolvedValueOnce({
      data: {
        attached: true,
        duplicate: false,
        tenant_id: "tenant_record",
        id: "record-1",
        status: "sent",
        suppression: null,
      },
      error: null,
    });
    verifyResendWebhookSignatureMock.mockReturnValueOnce({
      success: true,
      event: {
        type: "email.delivered",
        created_at: "2026-12-03T10:00:00.000Z",
        data: {
          email_id: "msg_record",
          to: ["Donor <Donor@Example.com>"],
          tags: { asym_record: "1" },
          url: "https://staff.example.test/auth/link/selP3b#v1.verP3b",
          click: {
            link: "https://staff.example.test/auth/link/selP3b#v1.verP3b",
            userAgent: "Fixture Agent",
            ipAddress: "203.0.113.7",
          },
          useragent: "Fixture Agent",
          ip: "203.0.113.7",
        },
      },
    });

    const response = await POST(createWebhookRequest({ hello: "world" }));
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      accepted: true,
      tenantId: "tenant_record",
      recordId: "record-1",
      resolutionSource: "record",
    });

    const expectedEvent: unknown = expect.objectContaining({
      message_id: "msg_record",
      type: "email.delivered",
      recipients: ["Donor <Donor@Example.com>"],
    });

    expect(applyEventMock).toHaveBeenCalledWith("mail_delivery_apply_event", {
      p_event: expectedEvent,
    });

    const sent = appliedEvent.parse(applyEventMock.mock.calls[0]?.[1]).p_event;

    expect(Object.keys(sent).sort()).toEqual([
      "bounce_sub_type",
      "bounce_type",
      "event_id",
      "legacy_event_id",
      "message_id",
      "occurred_at",
      "reason",
      "recipients",
      "type",
    ]);
    expect(JSON.stringify(sent)).not.toMatch(
      /selP3b|verP3b|Fixture Agent|203\.0\.113\.7/,
    );
    expect(emailSendLogsSelectMock).not.toHaveBeenCalled();
    expect(insertEmailEventsMock).not.toHaveBeenCalled();
    expect(upsertSuppressionsMock).not.toHaveBeenCalled();
    expect(updateSendLogsMock).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).not.toContain("@");
  });

  it("AL-2681 P3: when the delivery record cannot be read the provider is told to retry and nothing else is written", async () => {
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockReturnValue(undefined);

    try {
      applyEventMock.mockResolvedValueOnce({
        data: null,
        error: { code: "57014", message: "canceling statement" },
      });
      verifyResendWebhookSignatureMock.mockReturnValueOnce({
        success: true,
        event: {
          type: "email.delivered",
          created_at: "2026-12-03T10:00:00.000Z",
          data: { email_id: "msg_down", tags: { asym_record: "1" } },
        },
      });

      const response = await POST(createWebhookRequest({ hello: "world" }));
      const body: unknown = await response.json();

      expect(response.status).toBe(503);

      const correlationId: unknown = expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );

      expect(body).toEqual({
        accepted: false,
        code: "webhook_persistence_failed",
        correlationId,
        error: "Failed to persist Resend webhook event.",
      });
      expect(body).not.toHaveProperty("operation");
      expect(body).not.toHaveProperty("messageId");
      expect(insertEmailEventsMock).not.toHaveBeenCalled();
      expect(updateSendLogsMock).not.toHaveBeenCalled();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("stores a metadata-only placeholder and dispatches the inbound workflow (#293)", async () => {
    verifyResendWebhookSignatureMock.mockReturnValueOnce({
      success: true,
      event: {
        type: "email.received",
        created_at: "2026-02-23T10:00:00.000Z",
        data: {
          resend_event_id: "evt_inbound_placeholder",
          email_id: "inbound_placeholder_1",
          from: "sender@example.com",
          to: ["user@one.org"],
          subject: "placeholder",
        },
      },
    });

    const response = await POST(createWebhookRequest({ hello: "world" }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      accepted: true,
      dispatch: "dispatched",
    });

    // The webhook never calls the provider for content; the placeholder
    // carries verified metadata only.
    expect(getReceivedEmailMock).not.toHaveBeenCalled();
    expect(listReceivedEmailAttachmentsMock).not.toHaveBeenCalled();
    expect(routeInboundToSupportHubMock).not.toHaveBeenCalled();

    expect(storeInboundMock).toHaveBeenCalledOnce();

    const placeholder = storeInboundMock.mock.calls[0]?.[0];

    expect(placeholder).toMatchObject({
      resend_email_id: "inbound_placeholder_1",
    });
    expect(placeholder).not.toHaveProperty("parsed_text");
    expect(placeholder).not.toHaveProperty("parsed_html");
    expect(placeholder).not.toHaveProperty("attachment_count");
    // The workflow is the single writer of threading headers; a webhook
    // redelivery must not clobber the enriched values with placeholders.
    expect(placeholder).not.toHaveProperty("message_id_header");
    expect(placeholder).not.toHaveProperty("in_reply_to_header");
    expect(placeholder).not.toHaveProperty("references_headers");

    const expectedSubject: unknown = expect.objectContaining({
      type: "email_inbound_message",
    });

    expect(requestWorkflowDispatchMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        tenantId: "tenant_inbound",
        productArea: "email",
        subject: expectedSubject,
        idempotencyKey: "inbound-email/inbound_placeholder_1",
      }),
    );
  });

  it("acknowledges stored inbound events when immediate dispatch fails (#293)", async () => {
    requestWorkflowDispatchMock.mockResolvedValueOnce({
      outcome: "failed",
      request: { id: "wdr-1" },
      reused: false,
      error: "connect ECONNREFUSED",
    });
    verifyResendWebhookSignatureMock.mockReturnValueOnce({
      success: true,
      event: {
        type: "email.received",
        created_at: "2026-02-23T10:00:00.000Z",
        data: {
          resend_event_id: "evt_inbound_dispatch_fail",
          email_id: "inbound_dispatch_fail_1",
          from: "sender@example.com",
          to: ["user@one.org"],
          subject: "dispatch failure",
        },
      },
    });

    const response = await POST(createWebhookRequest({ hello: "world" }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      accepted: true,
      dispatch: "failed",
    });
  });

  it("stores a suspended organization's inbound event without a handoff and answers as a pending handoff", async () => {
    lifecycle.status = "suspended";
    verifyResendWebhookSignatureMock.mockReturnValueOnce({
      success: true,
      event: {
        type: "email.received",
        created_at: "2026-02-23T10:00:00.000Z",
        data: {
          resend_event_id: "evt_inbound_quiet",
          email_id: "inbound_quiet_1",
          from: "sender@example.com",
          to: ["user@one.org"],
          subject: "quiet",
        },
      },
    });

    const response = await POST(createWebhookRequest({ hello: "world" }));
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ accepted: true, dispatch: "pending" });
    expect(storeInboundMock).toHaveBeenCalledOnce();
    expect(requestWorkflowDispatchMock).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).not.toMatch(/suspend|held/i);
  });

  it("lets the provider retry when the workflow handoff cannot be recorded (#293)", async () => {
    requestWorkflowDispatchMock.mockRejectedValueOnce(
      new Error("ledger unavailable"),
    );
    verifyResendWebhookSignatureMock.mockReturnValueOnce({
      success: true,
      event: {
        type: "email.received",
        created_at: "2026-02-23T10:00:00.000Z",
        data: {
          resend_event_id: "evt_inbound_no_ledger",
          email_id: "inbound_no_ledger_1",
          from: "sender@example.com",
          to: ["user@one.org"],
          subject: "no ledger",
        },
      },
    });

    const response = await POST(createWebhookRequest({ hello: "world" }));
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      accepted: false,
      code: "workflow_dispatch_unrecorded",
    });
  });

  it("acknowledges a stored inbound event when another sender refuses the same handoff just before its own refused send is recorded, and counts both", async () => {
    const tenantId = "11111111-1111-4111-8111-111111111111";
    storeInboundMock.mockResolvedValueOnce({
      data: {
        stored: true,
        held: false,
        created: true,
        id: "inbound-row-1",
        tenant_id: tenantId,
      },
      error: null,
    });

    const ledger = await vi.importActual<typeof LedgerModule>(
      "../../../../../packages/api/src/workflows/ledger",
    );

    const table = new WorkflowLedgerTable();
    table.now = "2026-02-23T10:00:00.000Z";
    table.autoOwnInbound = true;
    requestWorkflowDispatchMock.mockImplementationOnce(
      (_deps, input: Parameters<typeof ledger.requestWorkflowDispatch>[1]) =>
        ledger.requestWorkflowDispatch(
          {
            client: table.client(),
            dispatcher: async () => {
              table.beforeWrite = () => {
                const row = table.rows[0];
                assert.isDefined(row);
                table.refusedElsewhere(row.id, 1, false);
              };

              return {
                dispatched: false,
                eventIds: [],
                error: "connect ECONNREFUSED",
              };
            },
          },
          input,
        ),
    );
    verifyResendWebhookSignatureMock.mockReturnValueOnce({
      success: true,
      event: {
        type: "email.received",
        created_at: "2026-02-23T10:00:00.000Z",
        data: {
          resend_event_id: "evt_inbound_contended",
          email_id: "inbound_contended_1",
          from: "sender@example.com",
          to: ["user@one.org"],
          subject: "contended handoff",
        },
      },
    });

    const response = await POST(createWebhookRequest({ hello: "world" }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      accepted: true,
      dispatch: "failed",
    });
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0]).toMatchObject({
      status: "failed",
      dispatch_attempts: 2,
    });
  });

  it("reuses the same handoff for duplicate inbound webhook replays (#293)", async () => {
    requestWorkflowDispatchMock
      .mockResolvedValueOnce({
        outcome: "dispatched",
        request: { id: "wdr-1" },
        reused: false,
        error: null,
      })
      .mockResolvedValueOnce({
        outcome: "already_dispatched",
        request: { id: "wdr-1" },
        reused: true,
        error: null,
      });

    const inboundEvent = {
      type: "email.received",
      created_at: "2026-02-23T10:00:00.000Z",
      data: {
        resend_event_id: "evt_inbound_replay",
        email_id: "inbound_replay_1",
        from: "sender@example.com",
        to: ["user@one.org"],
        subject: "replay",
      },
    };

    verifyResendWebhookSignatureMock
      .mockReturnValueOnce({ success: true, event: inboundEvent })
      .mockReturnValueOnce({ success: true, event: inboundEvent });

    const first = await POST(createWebhookRequest({ hello: "world" }));
    const second = await POST(createWebhookRequest({ hello: "world" }));

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    await expect(second.json()).resolves.toMatchObject({
      dispatch: "already_dispatched",
    });

    const idempotencyKeys = requestWorkflowDispatchMock.mock.calls.map(
      ([, input]) => dispatchInput.parse(input).idempotencyKey,
    );

    expect(idempotencyKeys).toEqual([
      "inbound-email/inbound_replay_1",
      "inbound-email/inbound_replay_1",
    ]);
  });
});
