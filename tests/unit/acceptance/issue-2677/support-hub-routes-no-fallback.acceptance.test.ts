import { stripTypeScriptTypes } from "node:module";
import { expectUnusedAdminClient } from "../../../fixtures/expect-unused-admin-client";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import { createAuthRequests } from "../../auth/next-auth-request";
import { createClient } from "@supabase/supabase-js";
import type { Database, Json } from "@asym/database/types";
import { readFileSync } from "node:fs";
import path from "node:path";

import { NextRequest } from "next/server";
import {
  afterEach,
  afterAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { z } from "zod";
import {
  supportRouteServices,
  runWithSupportRouteServices,
} from "../../../../packages/api/src/admin/support-hub/route-services";
import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import { createAuditLogger } from "@asym/lib/audit/logger";
import type { AuthContext } from "@asym/auth/context";
import { membershipsForRole } from "../../../fixtures/auth-memberships";
import {
  resolvedMoveFailure,
  resolvedMoveRefusal,
} from "../../../fixtures/support-inbox-move";
import { GET as getSupportSummary } from "../../../../packages/api/src/admin/support/index";
import {
  loadSupportContacts,
  loadSupportHubReadModel,
  loadSupportTicketDetail,
  loadSupportTicketIntake,
  loadSupportTicketList,
} from "../../../../packages/api/src/admin/support/loaders";
import { GET as getSupportTicket } from "../../../../packages/api/src/admin/support/ticket";
import {
  GET as getSupportTickets,
  POST as postSupportTicket,
} from "../../../../packages/api/src/admin/support/tickets";
import { POST as retryInbound } from "../../../../packages/api/src/admin/support-hub/inbound-retry";
import {
  DELETE as deleteInboundRoute,
  PATCH as patchInboundRoute,
} from "../../../../packages/api/src/admin/support-hub/inbound-route";
import {
  GET as listInboundRoutesRoute,
  POST as saveInboundRoute,
} from "../../../../packages/api/src/admin/support-hub/inbound-routes";
import {
  bulkMovePOST,
  POST as movePOST,
  retryPOST,
} from "../../../../packages/api/src/admin/support-hub/move";
import { sendSupportReply } from "../../../../packages/api/src/admin/support-hub/mutations/conversations";
import { withSupportHubAccess } from "../../../../packages/api/src/admin/support-hub/route-helpers";
import { listSupportConversations } from "../../../../packages/api/src/admin/support-hub/reads/conversations";
import {
  listInboundAttachments,
  recordInboundProcessingFailure,
  retrieveInboundBody,
} from "../../../../packages/api/src/workflows/adapters/inbound-email";

const failures: unknown[] = [];
const requests = createAuthRequests();

const getAdminClientMock = vi.fn(() => {
  throw new Error("getAdminClient fallback forbidden");
});

const sessionRpcMock = vi.fn<
  (
    name: string,
    args: Json,
  ) => Promise<{
    data: Json;
    error: { code: string; message: string } | null;
  }>
>();

const dispatchWorkflowEventMock =
  vi.fn<(event: { dedupeId: string }) => void>();

const authorization = "Bearer support-session";

function supportRequest(
  url: string,
  init?: ConstructorParameters<typeof NextRequest>[1],
) {
  const headers = new Headers(init?.headers);
  headers.set("authorization", authorization);
  headers.set("x-asym-role-class", "staff");

  return new NextRequest(url, { ...init, headers });
}

const tables = new Set([
  "support_tickets",
  "support_contacts",
  "support_inbound_routes",
  "support_conversations",
  "support_agents",
  "support_labels",
  "support_teams",
  "support_conversation_labels",
]);

const commands = new Set([
  "support_create_ticket",
  "support_move_conversation",
  "support_bulk_move_conversations",
  "support_retry_bulk_move",
  "support_request_inbound_retry",
  "support_save_inbound_route_and_resume",
  "support_update_inbound_route",
  "support_delete_inbound_route",
  "support_send_reply",
  "support_finish_inbound_dispatch",
]);

async function transport(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  try {
    const request = new Request(input, init);
    const { origin, pathname, searchParams } = new URL(request.url);

    if (
      request.method === "POST" &&
      request.url === "https://support-workflows.example.test/e/offline-support"
    ) {
      const [event] = z
        .tuple([
          z.object({
            id: z.string(),
            name: z.enum([
              "email/inbound-email.process.requested",
              "workflows/chunk.requested",
            ]),
            data: z.object({ tenantId: z.literal(TENANT_A) }),
          }),
        ])
        .parse(await request.json());

      dispatchWorkflowEventMock({ dedupeId: event.id });

      return Response.json({ status: 200, ids: ["evt-1"] });
    }

    if (
      origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
      request.headers.get("authorization") !== authorization ||
      request.headers.get("apikey") !== "test-anon-key"
    ) {
      throw new Error(`Unexpected support caller for ${pathname}`);
    }

    const { assignment } = adminAuth;

    if (request.method === "GET" && pathname === "/auth/v1/user") {
      return Response.json({ id: USER_A, email: adminAuth.email });
    }

    if (
      request.method === "GET" &&
      pathname === "/rest/v1/profiles" &&
      searchParams.get("user_id") === `eq.${USER_A}`
    ) {
      return Response.json({ id: USER_A });
    }

    if (
      request.method === "POST" &&
      pathname === "/rest/v1/rpc/current_user_assignments"
    ) {
      return Response.json([
        {
          id: assignment.assignmentId,
          user_id: USER_A,
          tenant_id: TENANT_A,
          role: assignment.membershipRole,
          staff_role: assignment.staffRole,
          is_tenant_admin: assignment.isTenantAdmin,
          updated_at: assignment.revision,
        },
      ]);
    }

    if (
      request.headers.get("x-asym-tenant") !== TENANT_A ||
      request.headers.get("x-asym-assignment") !== assignment.assignmentId
    ) {
      throw new Error("Wrong support scope");
    }

    if (
      request.method === "GET" &&
      pathname.startsWith("/rest/v1/") &&
      tables.has(pathname.slice("/rest/v1/".length)) &&
      searchParams.get("tenant_id") === `eq.${TENANT_A}`
    ) {
      return Response.json([]);
    }

    const rpc = "/rest/v1/rpc/";
    const name = pathname.slice(rpc.length);

    if (
      request.method === "POST" &&
      pathname.startsWith(rpc) &&
      commands.has(name)
    ) {
      const args = z.record(z.string(), z.json()).parse(await request.json());

      if (args.p_tenant_id !== TENANT_A) {
        throw new Error(`Wrong support tenant: ${name}`);
      }

      const { data, error } = z
        .object({
          data: z.json(),
          error: z.object({ code: z.string(), message: z.string() }).nullable(),
        })
        .parse(await sessionRpcMock(name, args));

      return error
        ? Response.json(error, { status: 400 })
        : Response.json(data);
    }

    throw new Error(
      `Unexpected support request: ${request.method} ${pathname}`,
    );
  } catch (error) {
    failures.push(error);
    throw error;
  }
}

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-support-admin");
  vi.stubEnv("INNGEST_EVENT_KEY", "offline-support");
  vi.stubEnv("INNGEST_BASE_URL", "https://support-workflows.example.test");
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    transport(input, init),
  );
});

stubSupabasePublicEnv(process.env.NEXT_PUBLIC_SUPABASE_URL, "test-anon-key");

afterEach(async () => {
  await requests.settle();

  if (failures.length > 0) {
    throw new AggregateError(
      failures.splice(0),
      "Unexpected support transport",
    );
  }
});

afterAll(() => {
  try {
    expectUnusedAdminClient();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const USER_A = "22222222-2222-4222-8222-222222222222";
const ROW_ID = "33333333-3333-4333-8333-333333333333";
const ROUTE_ID = "44444444-4444-4444-8444-444444444444";
const BATCH_ID = "55555555-5555-4555-8555-555555555555";

const adminAuth = {
  isAuthenticated: true,
  userId: USER_A,
  email: "admin@example.org",
  tenantId: TENANT_A,
  role: "admin",
  profileId: USER_A,
  memberships: membershipsForRole("admin", TENANT_A),
  assignment: {
    tenantId: TENANT_A,
    userId: USER_A,
    assignmentId: "66666666-6666-4666-8666-666666666666",
    revision: "1",
    membershipRole: "staff",
    staffRole: "development",
    isTenantAdmin: true,
  },
} satisfies AuthContext;

describe("AL-2677 WP4b PR 2: no service-role fallback, session requirement, P12 spoofing, and log hygiene", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionRpcMock.mockImplementation((fn: string) => {
      if (fn === "support_create_ticket") {
        return Promise.resolve({
          data: {
            id: ROW_ID,
            public_id: "SUP-1",
            tenant_id: TENANT_A,
            contact_id: null,
            contact_name_snapshot: "Grace",
            contact_email_snapshot: "grace@example.org",
            created_by: USER_A,
            assigned_to_profile_id: null,
            queue_id: "donor_care",
            status: "open",
            priority: "normal",
            channel: "form",
            subject: "Help",
            summary: "Summary",
            tags: [],
            follow_up_at: null,
            created_at: "2026-06-01T00:00:00.000Z",
            updated_at: "2026-06-01T00:00:00.000Z",
          },
          error: null,
        });
      }

      if (fn === "support_move_conversation") {
        return Promise.resolve({
          data: {
            status: "moved",
            conversationId: "conv-1",
            sourceInboxId: "inbox-1",
            destinationInboxId: "inbox-2",
            assigneeCleared: false,
          },
          error: null,
        });
      }

      if (fn === "support_bulk_move_conversations") {
        return Promise.resolve({
          data: {
            batchOperationId: BATCH_ID,
            status: "completed",
            moved: 1,
            failed: 0,
            items: [{ conversationId: "conv-1", status: "moved" }],
          },
          error: null,
        });
      }

      if (fn === "support_retry_bulk_move") {
        return Promise.resolve({
          data: { status: "nothing_to_retry" },
          error: null,
        });
      }

      if (fn === "support_request_inbound_retry") {
        return Promise.resolve({
          data: { status: "not_needed" },
          error: null,
        });
      }

      if (fn === "support_save_inbound_route_and_resume") {
        return Promise.resolve({
          data: {
            status: "saved",
            route_id: ROUTE_ID,
            primary_request: null,
            resumed_requests: [],
            resumed_pending_reviews: 0,
          },
          error: null,
        });
      }

      if (fn === "support_update_inbound_route") {
        return Promise.resolve({
          data: { updated: true, route_id: ROUTE_ID },
          error: null,
        });
      }

      if (fn === "support_delete_inbound_route") {
        return Promise.resolve({
          data: { deleted: true, route_id: ROUTE_ID },
          error: null,
        });
      }

      if (fn === "support_send_reply") {
        return Promise.resolve({
          data: {
            message: {
              id: "msg-1",
              tenant_id: TENANT_A,
              conversation_id: "conv-1",
              type: "email",
              direction: "outbound",
              is_private: false,
              delivery_state: "queued",
              author: {
                id: "agent-caller",
                role: "agent",
                name: "Caller",
                email: "caller@example.org",
                avatarUrl: null,
              },
              body: { json: null, html: "<p>Hi</p>", text: "Hi" },
              email_headers: null,
              outbound_send_log_id: null,
              inbound_email_id: null,
              posted_at: "2026-06-01T00:00:00.000Z",
              created_at: "2026-06-01T00:00:00.000Z",
              updated_at: "2026-06-01T00:00:00.000Z",
            },
            attachments: [],
          },
          error: null,
        });
      }

      throw new Error(`Unexpected support RPC: ${fn}`);
    });
  });

  it("never calls getAdminClient on any Support or Support Hub route or loader", async () => {
    await runWithOperationResources(
      { createAuditLogger, getAdminClient: getAdminClientMock },
      async () => {
        for (const source of [
          "support/index",
          "support/ticket",
          "support/tickets",
          "support/loaders",
          "support/service",
          "support-hub/route-helpers",
          "support-hub/adapter/supabase",
          "support-hub/inbound-retry",
          "support-hub/inbound-route",
          "support-hub/inbound-routes",
          "support-hub/move",
          "support-hub/reads/conversations",
          "support-hub/mutations/conversations",
        ]) {
          expect(
            readFileSync(`packages/api/src/admin/${source}.ts`, "utf-8"),
            source,
          ).not.toMatch(/supabase\/admin|(?:create|get)AdminClient/);
        }

        const summaryRes = await getSupportSummary(
          supportRequest("http://localhost/api/admin/support"),
        );

        expect(summaryRes.status).toBe(200);

        const ticketsRes = await getSupportTickets(
          supportRequest("http://localhost/api/admin/support/tickets"),
        );

        expect(ticketsRes.status).toBe(200);

        const ticketCreateRes = await postSupportTicket(
          supportRequest("http://localhost/api/admin/support/tickets", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              contactName: "Grace",
              contactEmail: "grace@example.org",
              priority: "normal",
              queueId: "donor_care",
              subject: "Help",
              summary: "Need receipt",
            }),
          }),
        );

        expect(ticketCreateRes.status).toBe(201);

        const ticketDetailRes = await getSupportTicket(
          supportRequest("http://localhost/api/admin/support/tickets/SUP-1"),
          { params: Promise.resolve({ id: "SUP-1" }) },
        );

        expect(ticketDetailRes.status).toBe(404);

        const session = Buffer.from(
          JSON.stringify({
            access_token: "support-session",
            refresh_token: "offline-refresh",
            expires_at: 4_102_444_800,
            user: { id: USER_A },
          }),
        ).toString("base64url");

        await requests.inRequest(
          new Request("http://localhost/admin/support", {
            headers: {
              host: "localhost",
              "x-asym-role-class": "staff",
              cookie: `sb-127-auth-token=base64-${session}`,
            },
          }),
          async () => {
            await loadSupportHubReadModel();
            await loadSupportTicketList(new URLSearchParams());
            await loadSupportTicketDetail("SUP-1");
            await loadSupportContacts();
            await loadSupportTicketIntake();

            return new Response();
          },
        );

        const moveRes = await movePOST(
          supportRequest("http://localhost/api/admin/support/move", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              conversationId: "conv-1",
              destinationInboxId: "inbox-2",
              reason: "Belongs in finance queue",
            }),
          }),
        );

        expect(moveRes.status).toBe(200);
        expect(sessionRpcMock).toHaveBeenCalledWith(
          "support_move_conversation",
          {
            p_tenant_id: TENANT_A,
            p_conversation_id: "conv-1",
            p_destination_inbox_id: "inbox-2",
            p_reason: "Belongs in finance queue",
            p_confirm_resolved: false,
          },
        );

        const bulkRes = await bulkMovePOST(
          supportRequest("http://localhost/api/admin/support/move/bulk", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              conversationIds: ["conv-1"],
              destinationInboxId: "inbox-2",
              reason: "Belongs in finance queue",
            }),
          }),
        );

        expect(bulkRes.status).toBe(200);

        const bulkRetryRes = await retryPOST(
          supportRequest("http://localhost/api/admin/support/move/bulk/retry", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ batchOperationId: BATCH_ID }),
          }),
        );

        expect(bulkRetryRes.status).toBe(200);

        const inboundRetryRes = await retryInbound(
          supportRequest("http://localhost/api/admin/support/inbound/retry", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ inboundEmailRowId: ROW_ID, kind: "body" }),
          }),
        );

        expect(inboundRetryRes.status).toBe(200);

        const routesGetRes = await listInboundRoutesRoute(
          supportRequest("http://localhost/api/admin/support/inbound/routes"),
        );

        expect(routesGetRes.status).toBe(200);

        const routesPostRes = await saveInboundRoute(
          supportRequest("http://localhost/api/admin/support/inbound/routes", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              inboundEmailRowId: ROW_ID,
              inboxId: "inbox-1",
              scope: "recipient",
              matchValue: "help@example.org",
            }),
          }),
        );

        expect(routesPostRes.status).toBe(200);

        const routePatchRes = await patchInboundRoute(
          supportRequest(
            `http://localhost/api/admin/support/inbound/routes/${ROUTE_ID}`,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ isActive: false }),
            },
          ),
          { params: Promise.resolve({ routeId: ROUTE_ID }) },
        );

        expect(routePatchRes.status).toBe(200);

        const routeDeleteRes = await deleteInboundRoute(
          supportRequest(
            `http://localhost/api/admin/support/inbound/routes/${ROUTE_ID}`,
            { method: "DELETE" },
          ),
          { params: Promise.resolve({ routeId: ROUTE_ID }) },
        );

        expect(routeDeleteRes.status).toBe(200);

        const hubRes = await withSupportHubAccess(
          supportRequest("http://localhost/api/admin/support/conversations"),
          async () => {
            const conversations = await listSupportConversations({});

            return Response.json({ conversations });
          },
        );

        expect(hubRes.status).toBe(200);

        expect(getAdminClientMock).not.toHaveBeenCalled();

        const routing = readFileSync(
          "packages/api/src/workflows/adapters/inbound-routing.ts",
          "utf-8",
        );

        expect(stripTypeScriptTypes(routing), "listInboundRoutes").not.toMatch(
          /supabase\/admin|(?:create|get)AdminClient/,
        );
      },
    );
  });

  it("returns 401 SESSION_REQUIRED on withSupportHubAccess when no Supabase session is present", async () => {
    await runWithOperationResources(
      { createAuditLogger, getAdminClient: getAdminClientMock },
      async () => {
        const response = await runWithSupportRouteServices(
          { ...supportRouteServices(), readAuth: async () => adminAuth },
          () =>
            withSupportHubAccess(
              new Request("http://localhost/api/admin/support/conversations"),
              async () => Response.json({ ok: true }),
            ),
        );

        expect(response.status).toBe(401);
        await expect(response.json()).resolves.toMatchObject({
          code: "SESSION_REQUIRED",
        });
        expect(getAdminClientMock).not.toHaveBeenCalled();
      },
    );
  });

  const moveFromDialog = (input: {
    sourceInboxId: string | null;
    confirmResolved?: boolean;
    tenantId?: string;
  }) =>
    movePOST(
      supportRequest(
        "http://localhost/api/admin/support-hub/conversations/move",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            conversationId: "conv-1",
            destinationInboxId: "inbox-2",
            reason: "Belongs in finance queue",
            ...input,
          }),
        },
      ),
    );

  it.each([
    ["conv-1", 404],
    ["another", 500],
  ] as const)(
    "confirms absence only for the requested move target (%s)",
    async (conversationId, status) => {
      sessionRpcMock.mockResolvedValueOnce({
        data: {
          status: "failed",
          conversationId,
          code: "conversation_not_found",
          message: "This conversation is not available to move.",
        },
        error: null,
      });

      const response = await moveFromDialog({ sourceInboxId: "inbox-1" });

      expect(response.status).toBe(status);
      expect(response.headers.has("x-asym-route-refusal")).toBe(status === 404);
    },
  );

  it("marks the resolved move refusal so the dialog can ask for confirmation", async () => {
    sessionRpcMock.mockResolvedValueOnce({
      data: { ...resolvedMoveFailure, conversationId: "conv-1" },
      error: null,
    });

    const response = await moveFromDialog({ sourceInboxId: "inbox-1" });

    expect(response.status).toBe(resolvedMoveRefusal.status);
    expect(response.headers.get("x-asym-route-refusal")).toBe(
      resolvedMoveRefusal.headers["x-asym-route-refusal"],
    );
    await expect(response.json()).resolves.toMatchObject(
      resolvedMoveRefusal.json,
    );
  });

  it("binds a handoff to the reviewed inbox and reports a stale source as a conflict without retrying", async () => {
    const message = "This conversation has moved to another inbox.";

    sessionRpcMock.mockResolvedValueOnce({
      data: {
        status: "failed",
        conversationId: "conv-1",
        code: "source_inbox_changed",
        message,
      },
      error: null,
    });

    const response = await moveFromDialog({
      sourceInboxId: "inbox-1",
      confirmResolved: true,
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      status: "failed",
      code: "source_inbox_changed",
      error: message,
    });
    expect(sessionRpcMock).toHaveBeenCalledExactlyOnceWith(
      "support_move_conversation",
      {
        p_tenant_id: TENANT_A,
        p_conversation_id: "conv-1",
        p_source_inbox_id: "inbox-1",
        p_destination_inbox_id: "inbox-2",
        p_reason: "Belongs in finance queue",
        p_confirm_resolved: true,
      },
    );
  });

  it.each([
    { sourceInboxId: null },
    { sourceInboxId: "" },
    { sourceInboxId: "   " },
    { sourceInboxId: "inbox-1", tenantId: TENANT_A },
  ])(
    "refuses malformed handoff input %j before calling a command",
    async (input) => {
      const response = await moveFromDialog(input);

      expect(response.status).toBe(400);
      expect(sessionRpcMock).not.toHaveBeenCalled();
    },
  );

  it("ignores spoofed authorAgentId in sendSupportReply and passes no authorAgentId to the command", async () => {
    const response = await withSupportHubAccess(
      supportRequest(
        "http://localhost/api/admin/support/conversations/conv-1/replies",
        {
          method: "POST",
        },
      ),
      async () => {
        const message = await sendSupportReply({
          conversationId: "conv-1",
          authorAgentId: "agent-spoofed-other",
          mode: "send",
          payload: { json: null, html: "<p>Hi</p>", text: "Hi" },
        });

        return Response.json({ message });
      },
    );

    expect(response.status).toBe(200);

    const rpcCall = sessionRpcMock.mock.calls.find(
      ([fn]) => fn === "support_send_reply",
    );

    expect(rpcCall).toBeDefined();
    expect(JSON.stringify(rpcCall?.[1])).not.toContain("agent-spoofed-other");
  });

  it("logs no secret, signed URL, payload, or attachment bytes on inbound-retry success or failure", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await retryInbound(
        supportRequest("http://localhost/api/admin/support/inbound/retry", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ inboundEmailRowId: ROW_ID, kind: "body" }),
        }),
      );

      sessionRpcMock.mockResolvedValueOnce({
        data: null,
        error: {
          code: "50000",
          message:
            "re_live_secret https://signed.example/att SECRET_BODY_PAYLOAD SECRET_ATTACHMENT_BYTES",
        },
      });
      await retryInbound(
        supportRequest("http://localhost/api/admin/support/inbound/retry", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ inboundEmailRowId: ROW_ID, kind: "body" }),
        }),
      );

      const allLogs = JSON.stringify([
        ...logSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...errSpy.mock.calls,
      ]);

      expect(allLogs).not.toMatch(
        /re_live_secret|signed\.example|SECRET_BODY_PAYLOAD|SECRET_ATTACHMENT_BYTES/,
      );
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it("logs no secret, signed URL, payload, or attachment bytes on inbound worker processing success or failure", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const inbound = {
        id: ROW_ID,
        tenant_id: TENANT_A,
        resend_email_id: "re_1",
        received_via_connection: false,
        from_email: "donor@example.org",
        subject: "Receipt",
        to_recipients: ["help@example.org"],
        cc_recipients: [],
        bcc_recipients: [],
        received_at: "2026-06-01T00:00:00.000Z",
        parsed_text: null,
        parsed_html: null,
        message_id_header: null,
        in_reply_to_header: null,
        references_headers: [],
        attachment_count: 0,
        body_retrieval_status: "pending",
        body_retrieval_attempts: 0,
        attachment_retrieval_status: "pending",
        attachment_retrieval_attempts: 0,
        attachments_retrieved_at: null,
        conversation_id: null,
        support_message_id: null,
      };

      const workerRpc = vi.fn<(name: string, args: unknown) => void>();
      const refused: string[] = [];
      const origin = "https://inbound.example.test";

      const workerClient = createClient<Database>(origin, "worker-test-key", {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          fetch: async (input, init) => {
            const request = new Request(input, init);

            const {
              origin: host,
              pathname,
              searchParams,
            } = new URL(request.url);

            if (host === origin && request.method === "GET") {
              if (
                pathname === "/rest/v1/tenants" &&
                searchParams.get("id") === `eq.${TENANT_A}`
              ) {
                return Response.json([{ status: "active" }]);
              }

              if (
                pathname === "/rest/v1/email_inbound_messages" &&
                searchParams.get("id") === `eq.${ROW_ID}` &&
                searchParams.get("tenant_id") === `eq.${TENANT_A}`
              ) {
                return Response.json([inbound]);
              }
            }

            if (
              host === origin &&
              request.method === "POST" &&
              (pathname === "/rest/v1/rpc/inbound_email_record_body" ||
                pathname === "/rest/v1/rpc/inbound_email_record_attachments")
            ) {
              const args = z
                .record(z.string(), z.json())
                .parse(await request.json());

              workerRpc(pathname.slice("/rest/v1/rpc/".length), args);

              const status = z
                .string()
                .parse(args.p_status)
                .replace(/^unless_retrying:/, "");

              return Response.json({ status, updated: true });
            }

            refused.push(`${request.method} ${request.url}`);
            throw new Error("Unexpected inbound worker request");
          },
        },
      });

      const provider = {
        apiKey: "re_live_secret_key",
        fetchReceivedEmail: vi
          .fn()
          .mockResolvedValueOnce({
            success: true,
            data: {
              text: "SECRET_BODY_PAYLOAD",
              html: "<p>SECRET_BODY_PAYLOAD</p>",
              headers: null,
            },
          })
          .mockResolvedValueOnce({
            success: false,
            error:
              "re_live_secret_key https://signed.example/doc SECRET_BODY_PAYLOAD",
            data: null,
          }),
        fetchAttachments: vi
          .fn()
          .mockResolvedValueOnce({
            success: true,
            data: [
              {
                download_url: "https://signed.example/att",
                content: "SECRET_ATTACHMENT_BYTES",
              },
            ],
          })
          .mockResolvedValueOnce({
            success: false,
            error:
              "re_live_secret_key https://signed.example/att SECRET_ATTACHMENT_BYTES",
            data: null,
          }),
      };

      await retrieveInboundBody(workerClient, provider, {
        tenantId: TENANT_A,
        inboundEmailRowId: ROW_ID,
      });
      await listInboundAttachments(workerClient, provider, {
        tenantId: TENANT_A,
        inboundEmailRowId: ROW_ID,
      });
      let bodyFailureError: unknown;

      try {
        await retrieveInboundBody(workerClient, provider, {
          tenantId: TENANT_A,
          inboundEmailRowId: ROW_ID,
        });
      } catch (error) {
        bodyFailureError = error;
      }

      expect(bodyFailureError).toBeInstanceOf(Error);
      expect(
        bodyFailureError instanceof Error
          ? bodyFailureError.message
          : undefined,
      ).toBe("inbound_body_retrieval_failed: inbound_body_provider_error");

      const attachmentFailure = await listInboundAttachments(
        workerClient,
        provider,
        {
          tenantId: TENANT_A,
          inboundEmailRowId: ROW_ID,
        },
      );

      expect(attachmentFailure.status).toBe("failed");
      await recordInboundProcessingFailure(
        workerClient,
        { tenantId: TENANT_A, inboundEmailRowId: ROW_ID },
        "re_live_secret_key https://signed.example/att SECRET_BODY_PAYLOAD SECRET_ATTACHMENT_BYTES",
      );

      const allLogs = JSON.stringify([
        ...logSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...errSpy.mock.calls,
      ]);

      expect(allLogs).not.toMatch(
        /re_live_secret_key|signed\.example|SECRET_BODY_PAYLOAD|SECRET_ATTACHMENT_BYTES/,
      );
      expect(refused).toEqual([]);
      expect(workerRpc).toHaveBeenCalledWith(
        "inbound_email_record_body",
        expect.objectContaining({
          p_expected_tenant_id: TENANT_A,
          p_inbound_email_id: ROW_ID,
          p_status: "attempt_failed",
          p_error: "inbound_body_provider_error",
        }),
      );
      expect(workerRpc).toHaveBeenCalledWith(
        "inbound_email_record_attachments",
        expect.objectContaining({
          p_expected_tenant_id: TENANT_A,
          p_inbound_email_id: ROW_ID,
          p_status: "unless_retrying:failed",
          p_error: "inbound_attachments_provider_error",
        }),
      );
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it("decouples inbound-router from adapter/supabase and removes getAdminClient and SYSTEM_PARTICIPANT from adapter/supabase", () => {
    const routerSource = readFileSync(
      path.resolve("packages/api/src/admin/support-hub/inbound-router.ts"),
      "utf-8",
    );

    expect(routerSource).not.toMatch(/adapter\/supabase/);

    const adapterSource = readFileSync(
      path.resolve("packages/api/src/admin/support-hub/adapter/supabase.ts"),
      "utf-8",
    );

    expect(adapterSource).not.toMatch(/getAdminClient/);
    expect(adapterSource).not.toMatch(/SYSTEM_PARTICIPANT/);
  });

  it.each([
    {
      status: "pending",
      reused: true,
      attempts: 10,
      dispatch: "queued_for_recovery",
    },
    {
      status: "failed",
      reused: true,
      attempts: 10,
      dispatch: "queued_for_recovery",
    },
    {
      status: "failed",
      reused: true,
      attempts: 1,
      dispatch: "queued_for_recovery",
    },
    {
      status: "pending",
      reused: false,
      attempts: 0,
      dispatch: "queued_for_recovery",
    },
    {
      status: "dispatched",
      reused: true,
      attempts: 1,
      dispatch: "already_dispatched",
    },
  ])(
    "answers $dispatch for a $status attachment request with $attempts attempts",
    async ({ status, reused, attempts, dispatch }) => {
      const claimId = "88888888-8888-4888-8888-888888888888";
      sessionRpcMock
        .mockResolvedValueOnce({
          data: {
            status: "retry_dispatched",
            reused,
            claim_id: claimId,
            request: {
              id: "77777777-7777-4777-8777-777777777777",
              tenant_id: TENANT_A,
              workflow_name: "email/inbound-email.process.requested",
              subject_type: "email_inbound_message",
              subject_id: ROW_ID,
              idempotency_key: `inbound-email-retry/${ROW_ID}/attachments/attempt-1`,
              status,
              dispatch_attempts: attempts,
              context: { retryKind: "attachments", requestedBy: USER_A },
            },
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: { outcome: "released_only", claim_released: true },
          error: null,
        });

      const answer = await retryInbound(
        supportRequest("http://localhost/api/admin/support/inbound/retry", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            inboundEmailRowId: ROW_ID,
            kind: "attachments",
          }),
        }),
      );

      expect(dispatchWorkflowEventMock).not.toHaveBeenCalled();
      expect(sessionRpcMock).toHaveBeenCalledWith(
        "support_finish_inbound_dispatch",
        expect.objectContaining({
          p_tenant_id: TENANT_A,
          p_claim_id: claimId,
          p_request_id: null,
          p_inbound_email_id: ROW_ID,
          p_kind: "attachments",
        }),
      );
      expect(answer.status).toBe(200);
      await expect(answer.json()).resolves.toEqual({
        status: "retry_dispatched",
        dispatch,
      });
    },
  );

  it("uses shared workflowName:requestId dedupeId, preserves accepted sends without marking dispatched on human lane, and handles dead_letter and P0002 honestly", async () => {
    const reqId = "77777777-7777-4777-8777-777777777777";
    const claimId = "88888888-8888-4888-8888-888888888888";

    const dispatchRow = {
      id: reqId,
      tenant_id: TENANT_A,
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      subject_id: ROW_ID,
      idempotency_key: `inbound-email-retry/${ROW_ID}/body/attempt-1`,
      status: "pending",
      context: { retryKind: "body", requestedBy: USER_A },
    };

    sessionRpcMock.mockImplementation((fn: string) => {
      if (fn === "support_request_inbound_retry") {
        return Promise.resolve({
          data: {
            status: "retry_dispatched",
            claim_id: claimId,
            request: dispatchRow,
            reused: false,
          },
          error: null,
        });
      }

      if (fn === "support_finish_inbound_dispatch") {
        return Promise.resolve({
          data: null,
          error: { code: "50000", message: "transient claim release error" },
        });
      }

      throw new Error(`Unexpected retry RPC: ${fn}`);
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const okRes = await retryInbound(
        supportRequest("http://localhost/api/admin/support/inbound/retry", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ inboundEmailRowId: ROW_ID, kind: "body" }),
        }),
      );

      expect(okRes.status).toBe(200);
      await expect(okRes.json()).resolves.toEqual({
        status: "retry_dispatched",
        dispatch: "dispatched",
      });
      expect(dispatchWorkflowEventMock).toHaveBeenCalledWith(
        expect.objectContaining({
          dedupeId: `email/inbound-email.process.requested:${reqId}`,
        }),
      );
      expect(sessionRpcMock).toHaveBeenCalledWith(
        "support_finish_inbound_dispatch",
        {
          p_tenant_id: TENANT_A,
          p_request_id: null,
          p_claim_id: claimId,
          p_inbound_email_id: ROW_ID,
          p_kind: "body",
          p_error_code: null,
          p_error_message: null,
        },
      );
      expect(warnSpy).toHaveBeenCalledWith(
        "[support-hub] inbound_dispatch_finish_failed",
        { code: "50000" },
      );

      sessionRpcMock.mockResolvedValueOnce({
        data: {
          status: "dead_letter",
          claim_id: null,
          request: { ...dispatchRow, status: "dead_letter" },
          reused: true,
        },
        error: null,
      });

      const dlRetry = await retryInbound(
        supportRequest("http://localhost/api/admin/support/inbound/retry", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ inboundEmailRowId: ROW_ID, kind: "body" }),
        }),
      );

      expect(dlRetry.status).toBe(409);
      await expect(dlRetry.json()).resolves.toMatchObject({
        status: "dead_letter",
        dispatch: "dead_letter",
      });

      sessionRpcMock.mockResolvedValueOnce({
        data: null,
        error: { code: "P0002", message: "Inbound email not found." },
      });

      const missingRouteEmail = await saveInboundRoute(
        supportRequest("http://localhost/api/admin/support/inbound/routes", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            inboundEmailRowId: ROW_ID,
            inboxId: "inbox-1",
            scope: "recipient",
            matchValue: "help@example.org",
          }),
        }),
      );

      expect(missingRouteEmail.status).toBe(404);

      sessionRpcMock.mockResolvedValueOnce({
        data: {
          status: "saved",
          route_id: ROUTE_ID,
          primary_request: { ...dispatchRow, status: "dead_letter" },
          resumed_requests: [],
          resumed_pending_reviews: 0,
        },
        error: null,
      });

      const dlRoute = await saveInboundRoute(
        supportRequest("http://localhost/api/admin/support/inbound/routes", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            inboundEmailRowId: ROW_ID,
            inboxId: "inbox-1",
            scope: "recipient",
            matchValue: "help@example.org",
          }),
        }),
      );

      expect(dlRoute.status).toBe(409);
      await expect(dlRoute.json()).resolves.toMatchObject({
        status: "saved",
        routeId: ROUTE_ID,
        dispatch: "dead_letter",
      });
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("sends the primary email and every other review the new route resolved", async () => {
    const request = (requestId: string, emailId: string) => ({
      id: requestId,
      tenant_id: TENANT_A,
      product_area: "email",
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      subject_id: emailId,
      idempotency_key: `inbound-email-route-resume/${emailId}/route-${ROUTE_ID}`,
      status: "pending",
      context: { resumedByRouteId: ROUTE_ID },
    });

    const primaryRequestId = "77777777-7777-4777-8777-777777777771";

    const resumedRequestIds = [
      "77777777-7777-4777-8777-777777777772",
      "77777777-7777-4777-8777-777777777773",
    ];

    sessionRpcMock.mockResolvedValueOnce({
      data: {
        status: "saved",
        route_id: ROUTE_ID,
        primary_request: request(primaryRequestId, ROW_ID),
        resumed_requests: resumedRequestIds.map((requestId, index) =>
          request(requestId, `88888888-8888-4888-8888-88888888888${index}`),
        ),
        resumed_pending_reviews: resumedRequestIds.length,
      },
      error: null,
    });

    const response = await saveInboundRoute(
      supportRequest("http://localhost/api/admin/support/inbound/routes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          inboundEmailRowId: ROW_ID,
          inboxId: "inbox-1",
          scope: "recipient",
          matchValue: "help@example.org",
        }),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      status: "saved",
      routeId: ROUTE_ID,
      dispatch: "dispatched",
      resumedPendingReviews: 2,
    });
    expect(
      dispatchWorkflowEventMock.mock.calls.map(([event]) => event.dedupeId),
    ).toEqual(
      [primaryRequestId, ...resumedRequestIds].map(
        (requestId) => `email/inbound-email.process.requested:${requestId}`,
      ),
    );
  });
});

describe("AL-1806 the answers of a saved Support route", () => {
  const MAIL_REQUEST_ID = "77777777-7777-4777-8777-777777777771";
  const JOB_REQUEST_ID = "77777777-7777-4777-8777-777777777772";

  const nothing = {
    route_id: null,
    primary_request: null,
    resumed_requests: [],
    resumed_pending_reviews: 0,
    continuation_request: null,
  };

  const saved = {
    ...nothing,
    status: "saved",
    route_id: ROUTE_ID,
    primary_request: {
      id: MAIL_REQUEST_ID,
      tenant_id: TENANT_A,
      product_area: "email",
      workflow_name: "email/inbound-email.process.requested",
      subject_type: "email_inbound_message",
      subject_id: ROW_ID,
      idempotency_key: `inbound-email-route-resume/${ROW_ID}/route-${ROUTE_ID}/review-${BATCH_ID}`,
      status: "pending",
      context: { resumedByRouteId: ROUTE_ID },
    },
  };

  const job = {
    id: JOB_REQUEST_ID,
    tenant_id: TENANT_A,
    product_area: "email",
    workflow_name: "workflows/chunk.requested",
    subject_type: "support_route_resume",
    subject_id: ROUTE_ID,
    idempotency_key: `workflow-chunk/support_route_resume/${ROUTE_ID}/1/1`,
    status: "pending",
    context: { planRevision: 1, chunk: 1, actorId: USER_A },
  };

  const sent = () =>
    dispatchWorkflowEventMock.mock.calls.map(([event]) => event.dedupeId);

  const saveRoute = () =>
    saveInboundRoute(
      supportRequest("http://localhost/api/admin/support/inbound/routes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          inboundEmailRowId: ROW_ID,
          inboxId: "inbox-1",
          scope: "recipient",
          matchValue: "help@example.org",
        }),
      }),
    );

  const changeRoute = () =>
    patchInboundRoute(
      supportRequest(
        `http://localhost/api/admin/support/inbound/routes/${ROUTE_ID}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ inboxId: "inbox-2" }),
        },
      ),
      { params: Promise.resolve({ routeId: ROUTE_ID }) },
    );

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    {
      answer: { status: "conflict", route_id: ROUTE_ID },
      body: {
        status: "conflict",
        routeId: ROUTE_ID,
        error:
          "Another inbox already gets this mail, so nothing was saved. A tenant administrator can change that.",
      },
    },
    {
      answer: { status: "conflict" },
      body: {
        status: "conflict",
        error:
          "Another inbox already gets this mail, so nothing was saved. A tenant administrator can change that.",
      },
    },
    {
      answer: { status: "reserved" },
      body: {
        status: "reserved",
        error:
          "A Support email setup already uses this address, so nothing was saved. A tenant administrator can change that setup.",
      },
    },
    {
      answer: { status: "not_waiting" },
      body: {
        status: "not_waiting",
        error:
          "This email is not waiting for a route, so nothing was saved. Reload to see where it is.",
      },
    },
  ])("answers $body and sends nothing", async ({ answer, body }) => {
    const requestId: unknown = expect.any(String);

    sessionRpcMock.mockResolvedValueOnce({
      data: { ...nothing, ...answer },
      error: null,
    });

    const response = await saveRoute();

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ ...body, requestId });
    expect(sent()).toEqual([]);
  });

  it("sends the job for the emails that still wait, and says that more follow", async () => {
    sessionRpcMock.mockResolvedValueOnce({
      data: { ...saved, continuation_request: job },
      error: null,
    });

    const response = await saveRoute();

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      status: "saved",
      routeId: ROUTE_ID,
      dispatch: "dispatched",
      resumedPendingReviews: 0,
      morePendingReviews: true,
    });
    expect(sent()).toEqual([
      `email/inbound-email.process.requested:${MAIL_REQUEST_ID}`,
      `workflows/chunk.requested:${JOB_REQUEST_ID}`,
    ]);
  });

  it.each([
    {
      code: "23505",
      message: "support_route_conflict",
      status: 409,
      error:
        "Another route or inbox already gets this mail, so nothing was changed.",
    },
    {
      code: "55000",
      message: "support_address_reserved",
      status: 409,
      error:
        "A Support email setup already uses this address, so nothing was changed.",
    },
    {
      code: "22023",
      message: "support_inbox_has_no_address",
      status: 400,
      error: "Invalid route update.",
    },
  ])(
    "tells an administrator why a route can't change: $message",
    async ({ code, message, status, error }) => {
      sessionRpcMock.mockResolvedValueOnce({
        data: null,
        error: { code, message },
      });

      const response = await changeRoute();

      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject({ error });
    },
  );
});
