import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { NextRequest } from "next/server";
import {
  administrator,
  callerFetch,
  callerHeaders,
  strictReadFetch,
} from "../admin/organization-funds-fixture";
import { z } from "zod";
import { InngestTestEngine } from "@inngest/test";
import { inngest } from "../../../../../packages/api/src/workflows/inngest/client";
import { EMAIL_INBOUND_PROCESS_EVENT } from "../../../../../packages/api/src/workflows/events";
import { createInboundEmailProcessing } from "../../../../../packages/api/src/workflows/functions/inbound-email-processing";
import {
  afterAll,
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { POST as retryInbound } from "../../../../../packages/api/src/admin/support-hub/inbound-retry";
import {
  listInboundAttachments,
  loadInboundEmailForWorkflow,
  recordInboundProcessingFailure,
  retrieveInboundBody,
  routeReadyInboundEmail,
} from "../../../../../packages/api/src/workflows/adapters/inbound-email";
import type { InboundEmailRow } from "../../../../../packages/api/src/workflows/adapters/inbound-email";

beforeEach(() => {
  const unexpected = vi.fn<typeof fetch>(async () => {
    throw new Error("Unexpected inbound workflow request");
  });

  handlers.push(unexpected);
  vi.stubGlobal("fetch", unexpected);
});

const handlers: ReturnType<typeof vi.fn<typeof fetch>>[] = [];

vi.hoisted(() => {
  vi.stubEnv("RESEND_API_KEY", "local-fixture");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-inbound");
});

afterEach(() => {
  vi.unstubAllGlobals();

  for (const transport of handlers.splice(0)) {
    for (const result of transport.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw result.value instanceof Error
          ? result.value
          : new Error("Unexpected offline request", { cause: result.value });
      }
    }
  }
});

afterAll(() => {
  vi.unstubAllEnvs();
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
  attachmentResponse?: () => Response;
  retryAttempt?: number;
  tenantStatus?: "active" | "suspended";
  /** Existing support message returned by the bridge-recovery lookup. */
  supportMessage?: { id: string; conversation_id: string | null } | null;
  /** Error returned by the bridge-recovery lookup itself. */
  supportMessageError?: { message: string } | null;
  /** Error returned by email_inbound_messages updates (bridge failure). */
  updateError?: { message: string } | null;
}

type InboundWrite = Partial<InboundEmailRow> & {
  reply_to_addresses?: string[] | null;
  body_retrieval_error?: string | null;
  attachment_retrieval_error?: string | null;
};

const inboundCommand = z.looseObject({
  p_expected_tenant_id: z.string().optional(),
  p_tenant_id: z.string().optional(),
  p_inbound_email_id: z.string().optional(),
  p_dispatch_request_id: z.string().optional(),
  p_status: z.string().optional(),
  p_attempts: z.number().nullish(),
  p_parsed_text: z.string().nullish(),
  p_parsed_html: z.string().nullish(),
  p_message_id_header: z.string().nullish(),
  p_in_reply_to_header: z.string().nullish(),
  p_references_headers: z.array(z.string()).nullish(),
  p_reply_to: z.array(z.string()).nullish(),
  p_count: z.number().nullish(),
  p_error: z.string().nullish(),
  p_conversation_id: z.string().optional(),
  p_support_message_id: z.string().optional(),
});

type InboundCommand = z.output<typeof inboundCommand>;

function createInboundClientMock(
  row: InboundEmailRow | null,
  options: InboundClientMockOptions = {},
) {
  const updates: { values: InboundWrite }[] = [];

  const tenants = strictReadFetch({
    tenants: [
      { id: TENANT_ID, status: options.tenantStatus ?? "active" },
      { id: "44444444-4444-4444-8444-444444444444", status: "suspended" },
    ],
  });

  const inboxRows = {
    workflow_dispatch_requests: [
      {
        id: CLAIM_ID,
        tenant_id: TENANT_ID,
        idempotency_key:
          options.retryAttempt === undefined
            ? `inbound-email-resume/${ROW_ID}/1`
            : `inbound-email-retry/${ROW_ID}/attachments/attempt-${options.retryAttempt}`,
        subject_id: ROW_ID,
        product_area: "email",
        subject_type: "email_inbound_message",
        workflow_name: EMAIL_INBOUND_PROCESS_EVENT,
        context:
          options.retryAttempt === undefined
            ? {}
            : { retryKind: "attachments" },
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
  };

  const inbox = strictReadFetch(inboxRows);
  const from = vi.fn<(table: string) => void>();
  const body = vi.fn<() => void>();
  const attachments = vi.fn<() => void>();

  const rpc = vi.fn(
    (
      fn: string,
      args: InboundCommand = {},
    ): Promise<{
      data:
        | { status: string }
        | { status: string | undefined; updated: boolean }
        | { outcome: string }
        | null;
      error: { message: string; code?: string } | null;
    }> => {
      const targetTenant = args.p_expected_tenant_id ?? args.p_tenant_id;

      const targetRow = args.p_inbound_email_id;

      const matches = Boolean(
        row && targetTenant === TENANT_ID && targetRow === row.id,
      );

      if (fn === "support_take_inbound_mail" && matches) {
        return Promise.resolve({ data: { outcome: "none" }, error: null });
      }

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

      if (
        (fn === "inbound_email_record_dispatch_body" ||
          fn === "inbound_email_record_dispatch_reply_body") &&
        args.p_dispatch_request_id !== CLAIM_ID
      ) {
        throw new Error("Missing current dispatch on body write");
      }

      if (fn === "inbound_email_record_reply_to") {
        if (matches) {
          updates.push({ values: { reply_to_addresses: args.p_reply_to } });
        }

        return Promise.resolve({
          data: null,
          error: options.updateError ?? null,
        });
      }

      if (
        fn === "inbound_email_record_body" ||
        fn === "inbound_email_record_dispatch_body" ||
        fn === "inbound_email_record_dispatch_reply_body"
      ) {
        if (matches) {
          const status = args.p_status?.replace(
            /^(human|automatic|delivery_report):/,
            "",
          );

          if (status === "available") {
            if (
              args.p_attempts === null ||
              args.p_references_headers === null
            ) {
              throw new Error("Invalid available message headers or attempts");
            }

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
          } else if (status === "attempt_failed") {
            if (args.p_attempts === null) {
              throw new Error("Invalid failed retrieval attempts");
            }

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
          data:
            fn === "inbound_email_record_dispatch_body" ||
            fn === "inbound_email_record_dispatch_reply_body"
              ? { outcome: matches ? "recorded" : "missing" }
              : null,
          error: options.updateError ?? null,
        });
      }

      if (fn === "inbound_email_record_attachments") {
        const status = args.p_status?.replace(/^unless_retrying:/, "");

        if (args.p_attempts === null) {
          throw new Error("Invalid attachment retrieval attempts");
        }

        if (matches) {
          const values: InboundWrite = {
            attachment_retrieval_status: status,
            attachment_retrieval_attempts: args.p_attempts,
          };

          if (args.p_count !== null) {
            values.attachment_count = args.p_count;
          }

          if (args.p_error !== null) {
            values.attachment_retrieval_error = args.p_error;
          }

          updates.push({ values });
        }

        return Promise.resolve({
          data: { status, updated: matches },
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

      if (
        fn === "inbound_email_release_dispatch" ||
        fn === "inbound_email_record_routing_failure"
      ) {
        return Promise.resolve({
          data: null,
          error: options.updateError ?? null,
        });
      }

      throw new Error(`Unexpected inbound RPC ${fn}`);
    },
  );

  const send = async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = new Request(input, init);
    const url = new URL(call.url);
    const { pathname, searchParams: params } = url;

    if (
      call.method === "GET" &&
      call.headers.get("authorization") === "Bearer local-fixture"
    ) {
      if (url.href === "https://api.resend.com/emails/receiving/re_inbound_1") {
        body();

        return Response.json({ text: "Hello" });
      }

      if (
        url.href ===
        "https://api.resend.com/emails/receiving/re_inbound_1/attachments?limit=100"
      ) {
        attachments();

        return (
          options.attachmentResponse?.() ??
          Response.json({ data: [], has_more: false })
        );
      }
    }

    if (
      (url.origin !== FAKE_SUPABASE_URL &&
        (url.origin !== "http://127.0.0.1:54321" ||
          call.headers.get("authorization") !== "Bearer fixture-inbound")) ||
      !pathname.startsWith("/rest/v1/")
    ) {
      throw new Error(`Unexpected inbound destination ${url}`);
    }

    if (call.method === "POST" && pathname.startsWith("/rest/v1/rpc/")) {
      const args = inboundCommand.parse(await call.json());

      if (pathname === "/rest/v1/rpc/inbound_email_dispatch_state") {
        if (
          args.p_expected_tenant_id !== TENANT_ID ||
          args.p_inbound_email_id !== row?.id ||
          !args.p_dispatch_request_id
        ) {
          throw new Error("Expected a scoped dispatch check");
        }

        return Response.json({
          outcome:
            args.p_dispatch_request_id === options.linkedRequestId
              ? "current"
              : "superseded",
        });
      }

      const { data, error } = await rpc(
        pathname.slice("/rest/v1/rpc/".length),
        args,
      );

      return Response.json(error ?? data, {
        status: error === null ? 200 : 400,
      });
    }

    const table = pathname.slice("/rest/v1/".length);
    from(table);

    if (call.method === "GET") {
      if (table === "tenants") {
        return await tenants(input, init);
      }

      if (params.get("tenant_id") !== `eq.${TENANT_ID}`) {
        throw new Error("inbound read requires the requesting tenant");
      }

      if (table === "support_messages") {
        return options.supportMessageError
          ? Response.json(options.supportMessageError, { status: 400 })
          : Response.json(
              options.supportMessage ? [options.supportMessage] : [],
            );
      }

      if (
        table === "email_inbound_messages" ||
        table === "workflow_dispatch_requests"
      ) {
        return await inbox(input, init);
      }
    }

    throw new Error(`Unexpected inbound call ${call.method} ${url}`);
  };

  const handler = vi.fn<typeof fetch>(send);
  handlers.push(handler);
  const client = createFakeSupabaseClient(handler);

  return { client, updates, rpc, from, body, attachments, handler };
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
  async function retry(ownsLink: boolean) {
    const mock = createInboundClientMock(inboundRow(), {
      linkedRequestId: ownsLink
        ? CLAIM_ID
        : "88888888-8888-4888-8888-888888888888",
    });

    const { body, attachments } = mock;
    vi.stubGlobal("fetch", mock.handler);

    const routing = vi.fn().mockResolvedValue({
      status: "skipped",
      conversationId: null,
      messageId: null,
      reason: "fixture",
    });

    const { result, error } = await new InngestTestEngine({
      function: createInboundEmailProcessing({
        routeReadyInboundEmail: routing,
      }),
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

    return { result, body, attachments, mock, routing };
  }

  it("only the current handoff can continue (owns link: false)", async () => {
    const { result, mock, body, attachments, routing } = await retry(false);
    expect(result).toEqual({ superseded: true });
    expect(mock.from).not.toHaveBeenCalledWith("tenants");
    expect(body).not.toHaveBeenCalled();
    expect(attachments).not.toHaveBeenCalled();
    expect(mock.updates).toEqual([]);
    expect(routing).not.toHaveBeenCalled();
  });

  it("only the current handoff can continue (owns link: true)", async () => {
    const { result, mock, body, attachments, routing } = await retry(true);
    expect(result).toMatchObject({ routing: { status: "skipped" } });
    expect(body).toHaveBeenCalledTimes(count === 1 ? 1 : 0);
    expect(attachments).toHaveBeenCalledTimes(count <= 2 ? 1 : 0);
    expect(mock.updates).toHaveLength(3 - count);
    expect(routing).toHaveBeenCalledOnce();
  });
});

describe("Support Hub routing exhaustion", () => {
  const event = {
    name: EMAIL_INBOUND_PROCESS_EVENT,
    data: {
      schemaVersion: 1,
      workflowName: EMAIL_INBOUND_PROCESS_EVENT,
      tenantId: TENANT_ID,
      subject: { type: "email_inbound_message", id: ROW_ID },
      dispatchRequestId: CLAIM_ID,
    },
  };

  function routedBody() {
    const mock = createInboundClientMock(
      inboundRow({
        parsed_text: "retrieved",
        body_retrieval_status: "available",
      }),
      { linkedRequestId: CLAIM_ID },
    );

    vi.stubGlobal("fetch", mock.handler);

    return mock;
  }

  it("records only identifiers after the routing step exhausts retries", async () => {
    const mock = routedBody();

    const workflow = createInboundEmailProcessing({
      routeReadyInboundEmail: async () => {
        throw new Error("inbound_route_reply_invalid: private reply details");
      },
    });

    const run = await new InngestTestEngine({ function: workflow }).execute({
      events: [event],
      steps: [...completedSteps],
    });

    const error = z.object({ message: z.string() }).parse(run.error);
    expect(mock.rpc).not.toHaveBeenCalled();
    const onFailure = workflow.opts.onFailure;

    if (!onFailure) {
      throw new Error("Missing inbound failure handler");
    }

    const callback = inngest.createFunction(
      {
        id: "inbound-test-failure",
        triggers: [{ event: EMAIL_INBOUND_PROCESS_EVENT }],
      },
      async (context) =>
        await onFailure({
          ...context,
          error: new Error(error.message),
          event: {
            name: "inngest/function.failed",
            data: {
              function_id: workflow.opts.id,
              run_id: run.ctx.runId,
              error: { name: "Error", message: error.message },
              event: context.event,
            },
          },
        }),
    );

    const handled = await new InngestTestEngine({ function: callback }).execute(
      { events: [event] },
    );

    expect(handled.error).toBeUndefined();
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith(
      "inbound_email_record_routing_failure",
      {
        p_expected_tenant_id: TENANT_ID,
        p_inbound_email_id: ROW_ID,
        p_dispatch_request_id: CLAIM_ID,
      },
    );
  });

  it.each([
    "inbound_route_reply_invalid: private reply",
    "inbound_route_to_support_hub_failed: private details",
    "inbound_bridge_persist_failed: private details",
  ])(
    "handles a pending failure callback from before cutover for %s",
    async (message) => {
      const mock = routedBody();

      await recordInboundProcessingFailure(
        mock.client,
        {
          tenantId: TENANT_ID,
          inboundEmailRowId: ROW_ID,
          dispatchRequestId: CLAIM_ID,
        },
        message,
      );

      expect(mock.rpc).toHaveBeenCalledExactlyOnceWith(
        "inbound_email_record_routing_failure",
        {
          p_expected_tenant_id: TENANT_ID,
          p_inbound_email_id: ROW_ID,
          p_dispatch_request_id: CLAIM_ID,
        },
      );
    },
  );

  it("fails closed for a missing dispatch or a rejected failure write", async () => {
    const mock = createInboundClientMock(inboundRow(), {
      updateError: { message: "private database detail" },
    });

    const input = { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID };

    await expect(
      recordInboundProcessingFailure(
        mock.client,
        input,
        "inbound_routing_failed",
      ),
    ).rejects.toThrow("inbound_routing_failure_missing_dispatch");
    expect(mock.rpc).not.toHaveBeenCalled();
    await expect(
      recordInboundProcessingFailure(
        mock.client,
        { ...input, dispatchRequestId: CLAIM_ID },
        "inbound_routing_failed",
      ),
    ).rejects.toThrow(/^inbound_routing_failure_record_failed$/);
    expect(mock.updates).toEqual([]);
  });

  it("still requires the system key when the body must be fetched", async () => {
    const readSystemKey = vi.fn(() => undefined);

    const mock = createInboundClientMock(inboundRow(), {
      linkedRequestId: CLAIM_ID,
    });

    vi.stubGlobal("fetch", mock.handler);
    const workflow = createInboundEmailProcessing({ readSystemKey });

    const run = await new InngestTestEngine({ function: workflow }).execute({
      events: [event],
    });

    expect(run.error).toMatchObject({
      message: "inbound_email_provider_unconfigured",
    });
    expect(mock.body).not.toHaveBeenCalled();
  });

  it("replays a retrieved message without a system provider key", async () => {
    const readSystemKey = vi.fn(() => undefined);

    const mock = createInboundClientMock(
      inboundRow({
        body_retrieval_status: "available",
        parsed_text: "retrieved",
        attachment_retrieval_status: "none",
        attachments_retrieved_at: "2026-06-11T00:01:00.000Z",
      }),
      { linkedRequestId: CLAIM_ID },
    );

    vi.stubGlobal("fetch", mock.handler);

    const workflow = createInboundEmailProcessing({
      readSystemKey,
      routeReadyInboundEmail: async () => ({
        status: "routed",
        conversationId: "conversation",
        messageId: "message",
        reason: "routed",
      }),
    });

    const replay = await new InngestTestEngine({ function: workflow }).execute({
      events: [event],
    });

    expect(replay.error).toBeUndefined();
    expect(replay.result).toMatchObject({
      body: { status: "already_available" },
      attachments: { status: "already_available" },
      routing: { status: "routed" },
    });
    expect(mock.body).not.toHaveBeenCalled();
    expect(mock.attachments).not.toHaveBeenCalled();
    expect(readSystemKey).not.toHaveBeenCalled();
  });

  it("routes a replay with failed attachment listing and no system key", async () => {
    const mock = createInboundClientMock(
      inboundRow({
        body_retrieval_status: "available",
        parsed_text: "retrieved",
        attachment_retrieval_status: "failed",
        attachment_retrieval_attempts: 1,
      }),
      { linkedRequestId: CLAIM_ID },
    );

    vi.stubGlobal("fetch", mock.handler);

    const workflow = createInboundEmailProcessing({
      readSystemKey: () => undefined,
      routeReadyInboundEmail: async () => ({
        status: "routed",
        conversationId: "conversation",
        messageId: "message",
        reason: "routed",
      }),
    });

    const replay = await new InngestTestEngine({ function: workflow }).execute({
      events: [event],
    });

    expect(replay.error).toBeUndefined();
    expect(replay.result).toMatchObject({
      body: { status: "already_available" },
      attachments: { status: "failed" },
      routing: { status: "routed" },
    });
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith(
      "inbound_email_record_attachments",
      {
        p_expected_tenant_id: TENANT_ID,
        p_inbound_email_id: ROW_ID,
        p_status: "unless_retrying:failed",
        p_attempts: 2,
        p_count: null,
        p_error: "inbound_email_provider_unconfigured",
      },
    );
    expect(mock.body).not.toHaveBeenCalled();
    expect(mock.attachments).not.toHaveBeenCalled();
  });

  it("retries the routing step without recording a transient error as terminal", async () => {
    const mock = routedBody();

    const route = vi
      .fn()
      .mockRejectedValueOnce(new Error("temporary outage"))
      .mockResolvedValueOnce({
        status: "routed",
        conversationId: "conversation",
        messageId: "message",
        reason: "routed",
      });

    const workflow = createInboundEmailProcessing({
      routeReadyInboundEmail: route,
    });

    const execute = () =>
      new InngestTestEngine({ function: workflow }).execute({
        events: [event],
        steps: [...completedSteps],
      });

    expect((await execute()).error).toMatchObject({
      message: "inbound_routing_failed",
    });
    expect((await execute()).result).toMatchObject({
      routing: { status: "routed" },
    });
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(mock.body).not.toHaveBeenCalled();
  });
});

describe("attachment persistence after listing", () => {
  const event = {
    name: EMAIL_INBOUND_PROCESS_EVENT,
    data: {
      schemaVersion: 1,
      workflowName: EMAIL_INBOUND_PROCESS_EVENT,
      tenantId: TENANT_ID,
      subject: { type: "email_inbound_message", id: ROW_ID },
      dispatchRequestId: CLAIM_ID,
    },
  };

  const retryEvent = {
    ...event,
    data: { ...event.data, context: { retryKind: "attachments" } },
  };

  const retryRow = inboundRow({
    body_retrieval_status: "available",
    support_message_id: "message",
    attachment_retrieval_status: "retrying",
    attachment_retrieval_attempts: 2,
  });

  const retrievedAt = "2026-06-11T00:00:00.000Z";

  it.each([
    ["available", 2, retrievedAt, 2, "active", 1],
    ["none", 0, retrievedAt, 2, "active", 1],
    ["failed", 0, null, 2, "active", 1],
    ["available", 2, retrievedAt, 1, "active", 0],
    ["failed", 0, null, 3, "active", 0],
    ["retrying", 0, null, 2, "active", 0],
    ["none", 0, null, 2, "active", 0],
    ["available", 2, null, 2, "active", 0],
    ["available", 2, retrievedAt, 2, "suspended", 0],
  ] as const)(
    "replays listing attempt 3 before its checkpoint (%s, %i files, retrieved %s, key %i, tenant %s)",
    async (status, count, retrieved, retryAttempt, tenantStatus, routes) => {
      const mock = createInboundClientMock(
        {
          ...retryRow,
          parsed_text: "Ready",
          support_message_id: null,
          attachment_retrieval_attempts: 3,
          attachment_retrieval_status: status,
          attachments_retrieved_at: retrieved,
          attachment_count: count,
        },
        { retryAttempt, tenantStatus },
      );

      vi.stubGlobal("fetch", mock.handler);
      const route = vi.fn().mockResolvedValue({ status: "routed" });

      const { result, error } = await new InngestTestEngine({
        function: createInboundEmailProcessing({
          routeReadyInboundEmail: route,
        }),
      }).execute({ events: [retryEvent], steps: completedSteps.slice(0, 2) });

      const skipped =
        tenantStatus === "suspended" ? { held: true } : { superseded: true };

      expect(error).toBeUndefined();
      expect(route).toHaveBeenCalledTimes(routes);
      expect(result).toMatchObject(
        routes
          ? { attachments: { status, count }, routing: { status: "routed" } }
          : skipped,
      );
      expect(mock.body).not.toHaveBeenCalled();
      expect(mock.attachments).not.toHaveBeenCalled();
      expect(mock.updates).toEqual([]);
    },
  );

  it.each([
    [1, 0, { superseded: true }],
    [2, 1, { attachments: { status: "none" } }],
  ] as const)(
    "only the matching staff request may list attempt 3 (key %i)",
    async (retryAttempt, listings, expected) => {
      const mock = createInboundClientMock(retryRow, { retryAttempt });
      vi.stubGlobal("fetch", mock.handler);

      const { result, error } = await new InngestTestEngine({
        function: createInboundEmailProcessing(),
      }).execute({ events: [retryEvent] });

      expect(error).toBeUndefined();
      expect(result).toMatchObject(expected);
      expect(mock.body).not.toHaveBeenCalled();
      expect(mock.attachments).toHaveBeenCalledTimes(listings);
      expect(mock.updates).toHaveLength(listings);
    },
  );

  it.each([
    null,
    { status: "none", updated: false },
    { status: "failed", updated: true },
  ])(
    "surfaces an unconfirmed write after routing when the RPC returns %j",
    async (data) => {
      const mock = createInboundClientMock(retryRow, { retryAttempt: 2 });
      vi.stubGlobal("fetch", mock.handler);
      mock.rpc.mockResolvedValue({ data, error: null });
      const route = vi.fn().mockResolvedValue({ status: "already_routed" });

      const { result, error } = await new InngestTestEngine({
        function: createInboundEmailProcessing({
          routeReadyInboundEmail: route,
        }),
      }).execute({ events: [retryEvent] });

      expect(result).toBeUndefined();
      expect(error).toMatchObject({
        message: "inbound_attachments_persist_unconfirmed",
      });
      expect(mock.attachments).toHaveBeenCalledOnce();
      expect(route).toHaveBeenCalledOnce();
      expect(mock.updates).toEqual([]);
    },
  );

  async function failRun(data: typeof event.data, message: string) {
    const { onFailure, id } = createInboundEmailProcessing().opts;
    assert(onFailure);

    const callback = inngest.createFunction(
      {
        id: "inbound-test-failure",
        triggers: [{ event: EMAIL_INBOUND_PROCESS_EVENT }],
      },
      async (context) =>
        await onFailure({
          ...context,
          error: new Error(message),
          event: {
            name: "inngest/function.failed",
            data: {
              function_id: id,
              run_id: "run",
              error: { name: "Error", message },
              event: context.event,
            },
          },
        }),
    );

    return await new InngestTestEngine({ function: callback }).execute({
      events: [{ ...event, data }],
    });
  }

  it.each([
    "inbound_attachments_persist_unconfirmed",
    "inbound_routing_failed",
    "inbound_email_run_claim_failed",
    "Unexpected provider failure: private details",
  ])(
    "ends a staff attachment retry as failed, so it can be tried again, when its run fails with %s",
    async (message) => {
      const mock = createInboundClientMock(retryRow, { retryAttempt: 2 });
      vi.stubGlobal("fetch", mock.handler);

      const { error } = await failRun(retryEvent.data, message);

      expect(error).toBeUndefined();
      expect(mock.rpc).toHaveBeenCalledWith(
        "inbound_email_record_attachments",
        {
          p_expected_tenant_id: TENANT_ID,
          p_inbound_email_id: ROW_ID,
          p_status: "failed",
          p_attempts: 3,
          p_count: null,
          p_error: "inbound_attachments_retry_failed",
        },
      );
    },
  );

  it.each([
    ["a run that is not an attachment retry", event.data, retryRow, 2],
    ["an earlier retry", retryEvent.data, retryRow, 1],
    [
      "a retry whose listing was saved",
      retryEvent.data,
      {
        ...retryRow,
        attachment_retrieval_status: "available",
        attachment_retrieval_attempts: 3,
        attachments_retrieved_at: retrievedAt,
      },
      2,
    ],
  ] as const)(
    "leaves the attachments alone when %s fails",
    async (_label, data, row, retryAttempt) => {
      const mock = createInboundClientMock(row, { retryAttempt });
      vi.stubGlobal("fetch", mock.handler);

      const { error } = await failRun(
        data,
        "inbound_attachments_persist_unconfirmed",
      );

      expect(error).toBeUndefined();
      expect(mock.rpc).not.toHaveBeenCalledWith(
        "inbound_email_record_attachments",
        expect.anything(),
      );
    },
  );

  const heldRetry = {
    p_expected_tenant_id: TENANT_ID,
    p_inbound_email_id: ROW_ID,
    p_status: "failed",
    p_attempts: 3,
    p_count: null,
    p_error: "inbound_attachments_retry_failed",
  };

  it.each([
    ["the body step", () => completedSteps.slice(0, 1)],
    ["the attachment step", () => completedSteps.slice(0, 2)],
    [
      "routing, after a listing that was not saved",
      () => unconfirmedSteps().slice(0, 3),
    ],
    ["confirming the listing", () => unconfirmedSteps()],
    [
      "confirming the listing after the route was superseded",
      () => [
        ...unconfirmedSteps().slice(0, 3),
        {
          id: "route-to-support-hub",
          handler: () => ({ superseded: true }),
        },
      ],
    ],
  ] as const)(
    "ends a staff attachment retry as failed when an inactive organization holds it at %s",
    async (_label, steps) => {
      const mock = createInboundClientMock(retryRow, {
        retryAttempt: 2,
        tenantStatus: "suspended",
      });

      vi.stubGlobal("fetch", mock.handler);

      const { result, error } = await new InngestTestEngine({
        function: createInboundEmailProcessing(),
      }).execute({
        events: [retryEvent],
        steps: steps(),
      });

      expect(error).toBeUndefined();
      expect(result).toEqual({ held: true });
      expect(mock.rpc).toHaveBeenCalledWith(
        "inbound_email_record_attachments",
        heldRetry,
      );
    },
  );

  it("leaves a pending staff retry alone when an ordinary run is held", async () => {
    const mock = createInboundClientMock(retryRow, {
      linkedRequestId: CLAIM_ID,
      tenantStatus: "suspended",
    });

    vi.stubGlobal("fetch", mock.handler);

    const { result } = await new InngestTestEngine({
      function: createInboundEmailProcessing(),
    }).execute({ events: [event] });

    expect(result).toEqual({ held: true });
    expect(mock.updates).toEqual([]);
  });

  it("fails the failure handler, so it runs again, when the failed retry can't be saved", async () => {
    const mock = createInboundClientMock(retryRow, {
      retryAttempt: 2,
      updateError: { message: "unavailable" },
    });

    vi.stubGlobal("fetch", mock.handler);

    const { error } = await failRun(
      retryEvent.data,
      "inbound_attachments_persist_unconfirmed",
    );

    expect(error).toMatchObject({
      message: "inbound_attachment_retry_failure_record_failed",
    });
  });

  const unconfirmedSteps = () => [
    ...completedSteps.slice(0, 2),
    {
      id: "list-inbound-attachments",
      handler: () => ({
        status: "unconfirmed",
        listing: {
          attempts: 3,
          status: "none",
          count: 0,
          errorCode: null,
        },
      }),
    },
    {
      id: "route-to-support-hub",
      handler: () => ({ status: "already_routed" }),
    },
  ];

  it("routes without taking over a pending staff retry at the same count", async () => {
    const mock = createInboundClientMock(retryRow, {
      linkedRequestId: CLAIM_ID,
    });

    vi.stubGlobal("fetch", mock.handler);
    const route = vi.fn().mockResolvedValue({ status: "routed" });

    const worker = createInboundEmailProcessing({
      routeReadyInboundEmail: route,
    });

    const first = await new InngestTestEngine({ function: worker }).execute({
      events: [event],
    });

    expect(first.error).toBeUndefined();
    expect(route).toHaveBeenCalledOnce();
    expect(mock.attachments).not.toHaveBeenCalled();
    expect(first.result).toMatchObject({ attachments: { status: "retrying" } });

    const late = await new InngestTestEngine({ function: worker }).execute({
      events: [event],
      steps: unconfirmedSteps(),
    });

    expect(late.error).toBeUndefined();
    expect(late.result).toEqual({ superseded: true });
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(mock.attachments).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "confirms a saved listing after bridge exhaustion and keeps the routing failure (confirmation exhausted: %s)",
    async (confirmationFailed) => {
      const mock = createInboundClientMock(
        inboundRow({
          body_retrieval_status: "available",
          attachment_retrieval_attempts: 2,
        }),
        {
          linkedRequestId: CLAIM_ID,
          supportMessage: { id: "message", conversation_id: "conversation" },
        },
      );

      vi.stubGlobal("fetch", mock.handler);
      mock.rpc.mockResolvedValueOnce({
        data: null,
        error: { message: "unavailable" },
      });
      const worker = createInboundEmailProcessing();

      const bridge = await new InngestTestEngine({
        function: worker,
      }).executeStep("route-to-support-hub", {
        events: [event],
        steps: unconfirmedSteps().slice(0, 3),
      });

      const failure = z.object({ message: z.string() }).parse(bridge.error);

      expect(failure.message).toBe("inbound_routing_failed");

      const { error } = await new InngestTestEngine({
        function: worker,
        transformCtx(ctx) {
          const run = ctx.step.run;
          ctx.step.run = (id, ...args) => {
            if (id === "route-to-support-hub") {
              return Promise.reject(new Error(failure.message));
            }

            if (id === "confirm-inbound-attachments" && confirmationFailed) {
              return Promise.reject(
                new Error("inbound_attachments_persist_unconfirmed"),
              );
            }

            return run(id, ...args);
          };

          return ctx;
        },
      }).execute({ events: [event], steps: unconfirmedSteps().slice(0, 3) });

      expect(error).toMatchObject({
        name: confirmationFailed ? "NonRetriableError" : "Error",
        message: failure.message,
      });
      expect(mock.attachments).not.toHaveBeenCalled();
      expect(mock.rpc).toHaveBeenCalledTimes(confirmationFailed ? 1 : 2);

      expect(mock.updates).toEqual(
        confirmationFailed
          ? []
          : [
              {
                values: {
                  attachment_retrieval_status: "none",
                  attachment_retrieval_attempts: 3,
                  attachment_count: 0,
                },
              },
            ],
      );
    },
  );

  it("does not release a routed message for a new handoff when suspended during write recovery", async () => {
    const mock = createInboundClientMock(retryRow, {
      linkedRequestId: CLAIM_ID,
      tenantStatus: "suspended",
    });

    vi.stubGlobal("fetch", mock.handler);

    const { result, error } = await new InngestTestEngine({
      function: createInboundEmailProcessing(),
    }).execute({ events: [event], steps: unconfirmedSteps() });

    expect(error).toBeUndefined();
    expect(result).toEqual({ held: true });
    expect(mock.attachments).not.toHaveBeenCalled();
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it.each([
    [3, "none", 0, true],
    [3, "none", 1, false],
    [3, "retrying", 0, false],
    [4, "available", 1, false],
  ] as const)(
    "reconciles a lost reply against attempt %i, status %s and count %i",
    async (attempt, status, count, matches) => {
      const mock = createInboundClientMock(
        {
          ...retryRow,
          attachment_retrieval_attempts: attempt,
          attachment_retrieval_status: status,
          attachment_count: count,
          attachments_retrieved_at: "2026-06-11T00:00:00.000Z",
        },
        { retryAttempt: 2 },
      );

      vi.stubGlobal("fetch", mock.handler);

      const { result, error } = await new InngestTestEngine({
        function: createInboundEmailProcessing(),
      }).execute({
        events: [retryEvent],
        steps: unconfirmedSteps(),
      });

      expect(error).toBeUndefined();
      expect(result).toMatchObject(
        matches
          ? { attachments: { status: "none", count: 0 } }
          : { superseded: true },
      );
      expect(mock.attachments).not.toHaveBeenCalled();
      expect(mock.rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["none", () => Response.json({ data: [], has_more: false }), 0, null],
    [
      "available",
      () =>
        Response.json({
          data: [{ id: "one", download_url: "private URL" }],
          has_more: false,
        }),
      1,
      null,
    ],
    [
      "failed",
      () => Response.json({ message: "private error" }, { status: 403 }),
      null,
      "inbound_attachments_provider_error",
    ],
  ] as const)(
    "routes a ready message then records %s without relisting",
    async (status, attachmentResponse, count, code) => {
      const mock = createInboundClientMock(
        inboundRow({
          body_retrieval_status: "available",
          attachment_retrieval_attempts: 2,
        }),
        { linkedRequestId: CLAIM_ID, attachmentResponse },
      );

      vi.stubGlobal("fetch", mock.handler);
      mock.rpc.mockResolvedValueOnce({
        data: null,
        error: { message: "private database error" },
      });
      const route = vi.fn().mockResolvedValue({ status: "routed" });

      const { result, error, state } = await new InngestTestEngine({
        function: createInboundEmailProcessing({
          routeReadyInboundEmail: route,
        }),
      }).execute({ events: [event] });

      expect(error).toBeUndefined();
      expect(result).toMatchObject({
        attachments: { status },
        routing: { status: "routed" },
      });
      expect(mock.attachments).toHaveBeenCalledOnce();
      expect(route).toHaveBeenCalledOnce();
      expect(mock.rpc).toHaveBeenCalledTimes(2);
      const recorded = mock.rpc.mock.invocationCallOrder[1];
      assert.isDefined(recorded);
      expect(route.mock.invocationCallOrder[0]).toBeLessThan(recorded);
      expect(mock.rpc.mock.calls[1]).toEqual([
        "inbound_email_record_attachments",
        {
          p_expected_tenant_id: TENANT_ID,
          p_inbound_email_id: ROW_ID,
          p_status: `unless_retrying:${status}`,
          p_attempts: 3,
          p_count: count,
          p_error: code,
        },
      ]);
      const steps = await Promise.all(Object.values(state));
      expect(steps).toContainEqual(
        expect.objectContaining({ status: "unconfirmed" }),
      );
      expect(JSON.stringify(steps)).not.toContain("private");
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

  it("rejects a routing retry that does not name the failed dispatch", async () => {
    const command = vi.fn(async () => Response.json({ status: "not_needed" }));
    const transport = vi.fn(callerFetch(administrator, command));
    handlers.push(transport);
    vi.stubGlobal("fetch", transport);

    const response = await retryInbound(
      new NextRequest("http://localhost/api/admin/support-hub/inbound/retry", {
        method: "POST",
        headers: {
          ...callerHeaders(administrator),
          "content-type": "application/json",
        },
        body: JSON.stringify({ inboundEmailRowId: ROW_ID, kind: "routing" }),
      }),
      {},
    );

    expect(response.status).toBe(400);
    expect(command).not.toHaveBeenCalled();
  });

  it("compares a body retry with the failed dispatch on the caller's session", async () => {
    const command = vi.fn(async (url: URL, request: Request) => {
      expect(url.pathname).toBe("/rest/v1/rpc/support_retry_inbound_body");
      await expect(request.json()).resolves.toEqual({
        p_tenant_id: TENANT_ID,
        p_inbound_email_id: ROW_ID,
        p_expected_dispatch_id: CLAIM_ID,
      });

      return Response.json({ status: "active_retry_in_progress" });
    });

    const transport = vi.fn(callerFetch(administrator, command));
    handlers.push(transport);
    vi.stubGlobal("fetch", transport);

    const send = (kind: string, failedDispatchRequestId: string) =>
      retryInbound(
        new NextRequest(
          "http://localhost/api/admin/support-hub/inbound/retry",
          {
            method: "POST",
            headers: {
              ...callerHeaders(administrator),
              "content-type": "application/json",
            },
            body: JSON.stringify({
              inboundEmailRowId: ROW_ID,
              kind,
              failedDispatchRequestId,
            }),
          },
        ),
        {},
      );

    expect((await send("attachments", CLAIM_ID)).status).toBe(400);
    expect((await send("body", "malformed")).status).toBe(400);
    expect(command).not.toHaveBeenCalled();
    const response = await send("body", CLAIM_ID);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      status: "active_retry_in_progress",
      dispatch: null,
    });
    expect(command).toHaveBeenCalledOnce();
  });

  it("queues a routing retry on the caller's session without sending a provider or workflow request", async () => {
    const command = vi.fn(async (url: URL, request: Request) => {
      expect(url.pathname).toBe("/rest/v1/rpc/support_retry_inbound_routing");
      await expect(request.json()).resolves.toEqual({
        p_tenant_id: TENANT_ID,
        p_inbound_email_id: ROW_ID,
        p_expected_dispatch_id: CLAIM_ID,
      });

      return Response.json({ status: "queued_for_recovery" });
    });

    const transport = vi.fn(callerFetch(administrator, command));
    handlers.push(transport);
    vi.stubGlobal("fetch", transport);

    const response = await retryInbound(
      new NextRequest("http://localhost/api/admin/support-hub/inbound/retry", {
        method: "POST",
        headers: {
          ...callerHeaders(administrator),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          inboundEmailRowId: ROW_ID,
          kind: "routing",
          failedDispatchRequestId: CLAIM_ID,
        }),
      }),
      {},
    );

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({
      status: "queued_for_recovery",
      dispatch: "queued_for_recovery",
    });
    expect(command).toHaveBeenCalledOnce();
  });

  it.each([FOREIGN_ROW_ID, "dddddddd-dddd-4ddd-8ddd-dddddddddddd"])(
    "returns the same not-found response for a foreign or missing retry id (%s)",
    async (id) => {
      const mock = createInboundClientMock(inboundRow());

      const caller = callerFetch(administrator, async (url, request) => {
        if (
          request.method !== "POST" ||
          url.pathname !== "/rest/v1/rpc/support_request_inbound_retry"
        ) {
          throw new Error("Unexpected retry request");
        }

        const args = inboundCommand.parse(await request.json());

        const { data, error } = await mock.rpc(
          "support_request_inbound_retry",
          args,
        );

        return Response.json(error ?? data, {
          status: error === null ? 200 : 400,
        });
      });

      const transport = vi.fn<typeof fetch>(async (input, init) => {
        const request = new Request(input, init);

        if (
          new URL(request.url).origin !== "http://127.0.0.1:54321" ||
          request.headers.get("apikey") !== "test-anon-key"
        ) {
          throw new Error("Unexpected retry client");
        }

        return await caller(request);
      });

      handlers.push(transport);
      vi.stubGlobal("fetch", transport);

      const response = await retryInbound(
        new NextRequest(
          "http://localhost/api/admin/support-hub/inbound/retry",
          {
            method: "POST",
            headers: {
              ...callerHeaders(administrator),
              "content-type": "application/json",
            },
            body: JSON.stringify({ inboundEmailRowId: id, kind: "body" }),
          },
        ),
        {},
      );

      expect(response.status).toBe(404);

      const { requestId, ...body } = z
        .looseObject({ requestId: z.uuid() })
        .parse(await response.json());

      expect(requestId).toBeTruthy();
      expect(body).toEqual({ error: "Inbound email not found." });
      expect(mock.rpc).toHaveBeenCalledExactlyOnceWith(
        "support_request_inbound_retry",
        {
          p_tenant_id: TENANT_ID,
          p_inbound_email_id: id,
          p_kind: "body",
        },
      );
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
    expect(fetchReceivedEmail).toHaveBeenCalledExactlyOnceWith(
      "fixture-tenant",
      "re_inbound_1",
    );
    fetchReceivedEmail.mockClear();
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
    expect(fetchReceivedEmail).not.toHaveBeenCalled();
  });

  it.each([
    [
      { "Auto-Submitted": " Auto-Replied; owner-email=team@example.org" },
      "automatic",
    ],
    [[{ name: "AUTO-SUBMITTED", value: "auto-generated" }], null],
    [{ "Auto-Submitted": "extension-token" }, null],
    [{ "Auto-Submitted": "false" }, null],
    [{ "Auto-Submitted": "none" }, null],
    [
      { "Auto-Submitted": "auto-generated", "X-Mailer": "Zendesk Mailer" },
      null,
    ],
    [{ "Auto-Submitted": "auto-generated", "Return-Path": "<>" }, "automatic"],
    [{ "Auto-Submitted": "auto-generated", "return-path": "" }, "automatic"],
    [
      {
        "Auto-Submitted": "auto-generated",
        "Return-Path": "person@example.org",
      },
      null,
    ],
    [
      {
        "Auto-Submitted": "auto-generated",
        "Return-Path": "person@example.org",
        "return-path": "<>",
      },
      null,
    ],
    [
      {
        "Auto-Submitted": "auto-replied",
        "Return-Path": "person@example.org",
        "return-path": "<>",
      },
      "automatic",
    ],
    [{ "Auto-Submitted": "auto-replied", "X-Autoreply": "yes" }, "automatic"],
    [{ "Auto-Submitted": "auto-generated", "X-Autoreply": "yes" }, "automatic"],
    [{ "Auto-Submitted": "no", "X-Autoreply": "yes" }, "human"],
    [{ "Auto-Submitted": "no", "X-Autorespond": "yes" }, "human"],
    [{ "Auto-Submitted": "not a token", "X-Autoreply": "yes" }, null],
    [
      [
        { name: "Auto-Submitted", value: "no" },
        { name: "auto-submitted", value: "auto-replied" },
      ],
      null,
    ],
    [
      [
        { name: "Content-Type", value: "text/plain" },
        { name: "content-type", value: "message/delivery-status" },
      ],
      null,
    ],
    [
      [
        { name: "X-Autoreply", value: "no" },
        { name: "X-Autoreply", value: "yes" },
      ],
      null,
    ],
    [{ "X-Autorespond": "no", "x-autorespond": "yes" }, null],
    [
      {
        "Auto-Submitted": "auto-replied",
        "X-Failed-Recipients": "person@example.org",
      },
      "delivery_report",
    ],
    [
      {
        "Content-Type": "message/disposition-notification",
        "X-Failed-Recipients": "",
      },
      "delivery_report",
    ],
    [{ "X-Failed-Recipients": "a", "x-failed-recipients": "b" }, null],
    [
      {
        "Auto-Submitted": "auto-replied",
        "Content-Type": "multipart/report; report-type=delivery-status (DSN)",
      },
      "delivery_report",
    ],
    [
      {
        "Auto-Submitted": "auto-replied",
        "Content-Type": "multipart/report; report-type = delivery-status",
      },
      "delivery_report",
    ],
    [
      {
        "Auto-Submitted": "auto-replied",
        "Content-Type":
          'multipart/report; report-type = "delivery-status" (DSN)',
      },
      "delivery_report",
    ],
    [
      {
        "Auto-Submitted": "auto-replied",
        "Content-Type": "multipart/report; report-type=feedback-report",
      },
      null,
    ],
    [
      { "Auto-Submitted": "auto-replied", "Content-Type": "multipart/report" },
      null,
    ],
    [{ "Auto-Submitted": "No (personal)" }, "human"],
    [{ "X-Autoreply": "YES" }, "automatic"],
    [{ "X-Autorespond": "yes" }, "automatic"],
    [{ "X-Autoreply": "no", "X-Autorespond": "false" }, "human"],
    [
      {
        "X-Auto-Response-Suppress": "All",
        "List-Id": "staff",
        Precedence: "bulk",
        "Disposition-Notification-To": "staff@example.org",
      },
      "human",
    ],
    [
      {
        "Content-Type":
          "multipart/report; report-type=disposition-notification",
      },
      "automatic",
    ],
    [{ "Content-Type": "message/disposition-notification" }, "automatic"],
    [
      {
        "Content-Type": "message/delivery-status",
        "Auto-Submitted": "auto-generated",
      },
      "delivery_report",
    ],
    [
      {
        "Content-Type": "multipart/report; report-type=delivery-status",
        "X-Autoreply": "yes",
      },
      "delivery_report",
    ],
    [{ "Auto-Submitted": "not a token" }, null],
    [{ "Auto-Submitted": 42 }, null],
    [[], null],
    [null, null],
  ] as const)(
    "records reply evidence from headers %j",
    async (headers, kind) => {
      const mock = createInboundClientMock(inboundRow());

      await retrieveInboundBody(
        mock.client,
        {
          apiKey: "fixture",
          fetchReceivedEmail: vi.fn().mockResolvedValue({
            success: true,
            data: { headers, text: "Reply" },
          }),
          fetchAttachments: vi.fn(),
        },
        { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
      );

      expect(mock.rpc).toHaveBeenCalledWith(
        "inbound_email_record_body",
        expect.objectContaining({
          p_status: kind ? `${kind}:available` : "available",
        }),
      );
    },
  );

  it("retries a qualified body status only when an older writer rejects it", async () => {
    const mock = createInboundClientMock(inboundRow());
    const error = { code: "22023", message: "Invalid body retrieval status." };

    const refuseFirstBody = (refusal: typeof error) =>
      mock.rpc
        .mockResolvedValueOnce({ data: null, error: null })
        .mockResolvedValueOnce({ data: null, error: refusal });

    refuseFirstBody(error);

    const retrieve = () =>
      retrieveInboundBody(
        mock.client,
        {
          apiKey: "fixture",
          fetchReceivedEmail: async () => ({
            success: true,
            data: {
              headers: { "Auto-Submitted": "auto-replied" },
              text: "Away",
            },
          }),
          fetchAttachments: vi.fn(),
        },
        { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
      );

    await expect(retrieve()).resolves.toMatchObject({ status: "available" });
    expect(
      mock.rpc.mock.calls.map(([fn, args]) => [fn, args?.p_status]),
    ).toEqual([
      ["inbound_email_record_reply_to", undefined],
      ["inbound_email_record_body", "automatic:available"],
      ["inbound_email_record_body", "available"],
    ]);
    mock.rpc.mockClear();
    refuseFirstBody({ ...error, message: "Invalid input." });
    await expect(retrieve()).rejects.toThrow("inbound_body_persist_failed");
    expect(mock.rpc.mock.calls.map(([fn]) => fn)).toEqual([
      "inbound_email_record_reply_to",
      "inbound_email_record_body",
    ]);
  });

  it("retries a qualified status through inbound_email_record_dispatch_reply_body and honors superseded", async () => {
    const mock = createInboundClientMock(inboundRow());
    const error = { code: "22023", message: "Invalid body retrieval status." };

    const provider = {
      apiKey: "fixture",
      fetchReceivedEmail: async () => ({
        success: true,
        data: {
          headers: { "Auto-Submitted": "auto-replied" },
          text: "Away",
        },
      }),
      fetchAttachments: vi.fn(),
    };

    const run = {
      tenantId: TENANT_ID,
      inboundEmailRowId: ROW_ID,
      dispatchRequestId: CLAIM_ID,
    };

    mock.rpc.mockResolvedValueOnce({ data: null, error });
    await expect(
      retrieveInboundBody(mock.client, provider, run),
    ).resolves.toMatchObject({ status: "available" });
    expect(
      mock.rpc.mock.calls.map(([fn, args]) => [fn, args?.p_status]),
    ).toEqual([
      ["inbound_email_record_dispatch_reply_body", "automatic:available"],
      ["inbound_email_record_dispatch_reply_body", "available"],
    ]);
    expect(mock.rpc.mock.calls.map(([, args]) => args?.p_reply_to)).toEqual([
      [],
      [],
    ]);

    mock.rpc.mockClear();
    mock.rpc.mockResolvedValueOnce({
      data: { outcome: "superseded" },
      error: null,
    });
    await expect(
      retrieveInboundBody(mock.client, provider, run),
    ).resolves.toMatchObject({ status: "superseded" });
  });

  it("keeps the dispatch check when the database cannot save Reply-To with the body yet", async () => {
    const mock = createInboundClientMock(inboundRow());
    mock.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "PGRST202", message: "Missing overload" },
    });
    mock.rpc.mockResolvedValueOnce({
      data: { outcome: "superseded" },
      error: null,
    });
    await expect(
      retrieveInboundBody(
        mock.client,
        {
          apiKey: "fixture",
          fetchReceivedEmail: async () => ({
            success: true,
            data: { text: "Hello", reply_to: ["sender@example.test"] },
          }),
          fetchAttachments: vi.fn(),
        },
        {
          tenantId: TENANT_ID,
          inboundEmailRowId: ROW_ID,
          dispatchRequestId: CLAIM_ID,
        },
      ),
    ).resolves.toMatchObject({ status: "superseded" });
    expect(
      mock.rpc.mock.calls.map(([fn, args]) => [
        fn,
        args?.p_dispatch_request_id,
        args?.p_reply_to,
      ]),
    ).toEqual([
      [
        "inbound_email_record_dispatch_reply_body",
        CLAIM_ID,
        ["sender@example.test"],
      ],
      ["inbound_email_record_dispatch_body", CLAIM_ID, undefined],
    ]);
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
    expect(mock.updates.at(-1)?.values).toMatchObject({
      parsed_text: "Hello support",
      body_retrieval_status: "available",
      body_retrieval_attempts: 1,
      message_id_header: "<m1@example.com>",
    });
  });

  it.each([
    [
      "the address the sender wants answers at",
      { reply_to: ["Jane <jane@home.example>"], headers: null },
      ["Jane <jane@home.example>"],
    ],
    [
      "every address it names, so that nobody guesses one",
      { reply_to: ["a@home.example", "b@home.example"], headers: null },
      ["a@home.example", "b@home.example"],
    ],
    [
      "the header when the provider lists none",
      { reply_to: null, headers: { "Reply-To": "jane@home.example" } },
      ["jane@home.example"],
    ],
    [
      "the address beside an empty entry",
      { reply_to: ["jane@home.example", " "], headers: null },
      ["jane@home.example"],
    ],
    [
      "every header, so that nobody guesses one",
      {
        reply_to: null,
        headers: [
          { name: "Reply-To", value: "a@home.example" },
          { name: "reply-to", value: "b@home.example" },
        ],
      },
      ["a@home.example", "b@home.example"],
    ],
    [
      "every spelling of the header",
      {
        reply_to: [],
        headers: { "Reply-To": "a@home.example", "reply-to": "b@home.example" },
      },
      ["a@home.example", "b@home.example"],
    ],
    ["that it names none", { reply_to: null, headers: {} }, []],
  ])("keeps %s before the body counts as read", async (_, answer, kept) => {
    const mock = createInboundClientMock(inboundRow());

    await retrieveInboundBody(
      mock.client,
      {
        apiKey: "re_test",
        fetchReceivedEmail: vi.fn().mockResolvedValue({
          success: true,
          data: { text: "Hello support", ...answer },
        }),
        fetchAttachments: vi.fn(),
      },
      { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
    );

    expect(mock.updates.map(({ values }) => values)).toEqual([
      { reply_to_addresses: kept },
      expect.objectContaining({ body_retrieval_status: "available" }),
    ]);
  });

  it.each([
    ["says nothing about it", {}],
    [
      "lists an entry that is not text",
      { reply_to: ["jane@home.example", { address: "a@home.example" }] },
    ],
    [
      "lists nothing and sends headers that cannot be read",
      { reply_to: null, headers: { "Reply-To": ["a@home.example"] } },
    ],
  ])(
    "leaves the reply address unknown when the provider %s",
    async (_, answer) => {
      const mock = createInboundClientMock(inboundRow());

      await retrieveInboundBody(
        mock.client,
        {
          apiKey: "re_test",
          fetchReceivedEmail: vi.fn().mockResolvedValue({
            success: true,
            data: { text: "Hello", ...answer },
          }),
          fetchAttachments: vi.fn(),
        },
        { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
      );

      expect(mock.updates).toHaveLength(1);
      expect(mock.updates[0]?.values).not.toHaveProperty("reply_to_addresses");
    },
  );

  it("tries the body again when the reply address could not be kept", async () => {
    const mock = createInboundClientMock(inboundRow(), {
      updateError: { message: "private database detail" },
    });

    await expect(
      retrieveInboundBody(
        mock.client,
        {
          apiKey: "re_test",
          fetchReceivedEmail: vi.fn().mockResolvedValue({
            success: true,
            data: { text: "Hello", reply_to: ["jane@home.example"] },
          }),
          fetchAttachments: vi.fn(),
        },
        { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
      ),
    ).rejects.toThrow(/^inbound_reply_to_persist_failed$/);
    expect(mock.rpc).toHaveBeenCalledOnce();
  });

  it("still reads the mail when the database cannot keep a reply address yet", async () => {
    const mock = createInboundClientMock(inboundRow());
    const error = { code: "PGRST202", message: "private database detail" };

    mock.rpc.mockResolvedValueOnce({ data: null, error });

    await expect(
      retrieveInboundBody(
        mock.client,
        {
          apiKey: "re_test",
          fetchReceivedEmail: vi.fn().mockResolvedValue({
            success: true,
            data: { text: "Hello", reply_to: ["jane@home.example"] },
          }),
          fetchAttachments: vi.fn(),
        },
        { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
      ),
    ).resolves.toMatchObject({ status: "available" });
    expect(mock.rpc.mock.calls.map(([fn]) => fn)).toEqual([
      "inbound_email_record_reply_to",
      "inbound_email_record_body",
    ]);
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

    expect(mock.updates.map(({ values }) => values)).toEqual([
      { reply_to_addresses: [] },
      {
        body_retrieval_attempts: 1,
        body_retrieval_error: "provider returned empty body",
      },
    ]);
  });

  it("saves reply headers while retrying a message with no text", async () => {
    const mock = createInboundClientMock(inboundRow());

    const provider = {
      apiKey: "re_test",
      fetchReceivedEmail: vi.fn().mockResolvedValue({
        success: true,
        data: {
          text: " ",
          html: null,
          headers: [
            { name: "Message-ID", value: "<reply@example.test>" },
            { name: "In-Reply-To", value: "<parent@example.test>" },
            {
              name: "References",
              value: "<first@example.test> <parent@example.test>",
            },
          ],
        },
      }),
      fetchAttachments: vi.fn(),
    };

    await expect(
      retrieveInboundBody(mock.client, provider, {
        tenantId: TENANT_ID,
        inboundEmailRowId: ROW_ID,
      }),
    ).rejects.toThrow(
      "inbound_body_retrieval_failed: provider returned empty body",
    );
    expect(mock.rpc).toHaveBeenCalledWith(
      "inbound_email_record_body",
      expect.objectContaining({
        p_status: "human:attempt_failed",
        p_message_id_header: "<reply@example.test>",
        p_in_reply_to_header: "<parent@example.test>",
        p_references_headers: ["<first@example.test>", "<parent@example.test>"],
      }),
    );
  });

  it("reports a write failure when saving headers without text", async () => {
    const mock = createInboundClientMock(inboundRow(), {
      updateError: { message: "private database detail" },
    });

    mock.rpc.mockResolvedValueOnce({ data: null, error: null });

    const provider = {
      apiKey: "re_test",
      fetchReceivedEmail: vi.fn().mockResolvedValue({
        success: true,
        data: {
          text: "",
          headers: [{ name: "In-Reply-To", value: "<parent@example.test>" }],
        },
      }),
      fetchAttachments: vi.fn(),
    };

    await expect(
      retrieveInboundBody(mock.client, provider, {
        tenantId: TENANT_ID,
        inboundEmailRowId: ROW_ID,
      }),
    ).rejects.toThrow(/^inbound_body_persist_failed$/);
  });

  it("reports a failed write when body retries are exhausted", async () => {
    const mock = createInboundClientMock(inboundRow(), {
      updateError: { message: "private database detail" },
    });

    await expect(
      recordInboundProcessingFailure(
        mock.client,
        { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
        "inbound_body_retrieval_failed",
      ),
    ).rejects.toThrow(/^inbound_body_failure_record_failed$/);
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

  it("routes a message without words that the organization's own account received", async () => {
    const mock = createInboundClientMock(
      inboundRow({
        received_via_connection: true,
        body_retrieval_status: "available",
        parsed_text: "",
        parsed_html: null,
      }),
    );

    const route = vi.fn().mockResolvedValue({
      status: "routed",
      conversationId: "conv-1",
      messageId: "msg-1",
      reason: "created a new Support Hub conversation.",
    });

    const result = await routeReadyInboundEmail(
      mock.client,
      { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
      route,
      vi.fn().mockResolvedValue({
        kind: "inbox",
        inboxId: "inbox-1",
        source: "inbox_address",
      }),
    );

    expect(result.status).toBe("routed");
    expect(route).toHaveBeenCalledWith(
      expect.objectContaining({ bodyText: "", bodyHtml: null }),
    );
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

  it("fails the step when Support cannot say whether it keeps the message, and does not fall back to today's settings", async () => {
    const mock = createInboundClientMock(
      inboundRow({
        body_retrieval_status: "available",
        parsed_text: "Hello support",
      }),
    );

    const route = vi.fn();
    const resolveDecision = vi.fn();
    const error = { message: "support_mail_not_read" };
    mock.rpc.mockResolvedValueOnce({ data: null, error });

    await expect(
      routeReadyInboundEmail(
        mock.client,
        { tenantId: TENANT_ID, inboundEmailRowId: ROW_ID },
        route,
        resolveDecision,
      ),
    ).rejects.toThrow("support_take_inbound_mail: support_mail_not_read");
    expect(mock.rpc.mock.calls).toEqual([
      [
        "support_take_inbound_mail",
        { p_expected_tenant_id: TENANT_ID, p_inbound_email_id: ROW_ID },
      ],
    ]);
    expect(resolveDecision).not.toHaveBeenCalled();
    expect(route).not.toHaveBeenCalled();
    expect(mock.updates).toEqual([]);
  });

  it("fails the step and writes no link when routing fails for a reason other than an inactive organization", async () => {
    const mock = createInboundClientMock(
      inboundRow({
        body_retrieval_status: "available",
        parsed_text: "Hello support",
      }),
    );

    const route = vi
      .fn()
      .mockRejectedValue(
        new Error("inbound_route_reply_invalid: outcome: Invalid input"),
      );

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
    ).rejects.toThrow(/^inbound_route_reply_invalid: /);
    expect(route).toHaveBeenCalledOnce();
    expect(mock.updates).toEqual([]);
    expect(mock.rpc).not.toHaveBeenCalledWith(
      "inbound_email_link_support_message",
      expect.anything(),
    );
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
