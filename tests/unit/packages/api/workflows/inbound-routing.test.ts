import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import type { InboundEmailRow } from "../../../../../packages/api/src/workflows/adapters/inbound-email";
import {
  deleteInboundRoute,
  ensureRoutingReview,
  resolveInboundRouteDecision,
  saveInboundRouteAndResume,
} from "../../../../../packages/api/src/workflows/adapters/inbound-routing";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const ROW_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ROUTE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function inboundRow(overrides: Partial<InboundEmailRow> = {}): InboundEmailRow {
  return {
    id: ROW_ID,
    tenant_id: TENANT_ID,
    received_via_connection: false,
    resend_email_id: "re_inbound_1",
    from_email: "brand-new-sender@example.com",
    subject: "An unusual subject with attachments!!",
    to_recipients: ["help@one.org"],
    cc_recipients: [],
    bcc_recipients: [],
    received_at: "2026-06-11T00:00:00.000Z",
    parsed_text: "body",
    parsed_html: null,
    message_id_header: null,
    in_reply_to_header: null,
    references_headers: [],
    attachment_count: 3,
    body_retrieval_status: "available",
    body_retrieval_attempts: 1,
    attachment_retrieval_status: "available",
    attachment_retrieval_attempts: 1,
    attachments_retrieved_at: null,
    conversation_id: null,
    support_message_id: null,
    ...overrides,
  };
}

const transport = vi.fn<typeof fetch>();

interface RoutingTables {
  routeInsertError?: { code: string; message: string };
  pendingReviews?: {
    id: string;
    inbound_email_id: string;
    email_inbound_messages: Pick<
      InboundEmailRow,
      "to_recipients" | "cc_recipients" | "bcc_recipients"
    >;
  }[];
  threadParent?: { conversation_id: string } | null;
  conversationInbox?: { inbox_id: string } | null;
  inboxes?: { id: string; inbound_address: string }[];
  routes?: {
    id: string;
    tenant_id: string;
    scope: string;
    match_value: string;
    inbox_id: string;
    is_active: boolean;
  }[];
}

function createRoutingClientMock(tables: RoutingTables) {
  const writes: { table: string; op: string; values?: unknown }[] = [];

  const rpc = vi.fn(
    (
      fn: string,
      args: {
        p_expected_tenant_id?: string;
        p_inbound_email_id?: string;
        p_reason?: string;
        p_candidate_inbox_ids?: string[];
      } = {},
    ): Promise<{
      data: { id: string; created: boolean } | null;
      error: { code: string; message: string } | null;
    }> => {
      if (fn === "inbound_email_ensure_routing_review") {
        writes.push({
          table: "support_inbound_routing_reviews",
          op: "insert",
          values: {
            tenant_id: args.p_expected_tenant_id,
            inbound_email_id: args.p_inbound_email_id,
            status: "pending",
            reason: args.p_reason,
            candidate_inbox_ids: args.p_candidate_inbox_ids,
          },
        });

        return Promise.resolve({
          data: { id: "review-1", created: true },
          error: null,
        });
      }

      return Promise.resolve({ data: null, error: null });
    },
  );

  transport.mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const { pathname, searchParams: params } = url;

    if (url.origin !== FAKE_SUPABASE_URL || !pathname.startsWith("/rest/v1/")) {
      throw new Error(`Unexpected routing destination ${url}`);
    }

    const table = pathname.slice("/rest/v1/".length);
    const own = params.get("tenant_id") === `eq.${TENANT_ID}`;

    if (request.method === "GET" && own) {
      switch (table) {
        case "email_inbound_messages": {
          return Response.json(
            tables.threadParent ? [tables.threadParent] : [],
          );
        }

        case "support_conversations": {
          return Response.json(
            tables.conversationInbox ? [tables.conversationInbox] : [],
          );
        }

        case "support_inboxes": {
          return Response.json(tables.inboxes ?? []);
        }

        case "support_inbound_routes": {
          return Response.json(tables.routes ?? []);
        }

        case "support_inbound_routing_reviews": {
          return Response.json(tables.pendingReviews ?? []);
        }

        default: {
          throw new Error(`Unexpected routing read ${url}`);
        }
      }
    }

    if (
      request.method === "POST" &&
      table === "rpc/inbound_email_ensure_routing_review"
    ) {
      const args = z
        .strictObject({
          p_expected_tenant_id: z.literal(TENANT_ID),
          p_inbound_email_id: z.literal(ROW_ID),
          p_reason: z.string(),
          p_candidate_inbox_ids: z.array(z.string()),
        })
        .parse(await request.json());

      const { data, error } = await rpc(table.slice(4), args);

      return Response.json(error ?? data, {
        status: error === null ? 200 : 400,
      });
    }

    if (table === "support_inbound_routes") {
      if (
        request.method === "DELETE" &&
        own &&
        params.get("id") === `eq.${ROUTE_ID}`
      ) {
        writes.push({ table, op: "delete" });

        return new Response(null, { status: 204 });
      }

      if (request.method === "POST" || (request.method === "PATCH" && own)) {
        const insert = request.method === "POST";
        writes.push({
          table,
          op: insert ? "insert" : "update",
          values: await request.json(),
        });

        if (insert && tables.routeInsertError) {
          return Response.json(tables.routeInsertError, { status: 409 });
        }

        return Response.json({ id: ROUTE_ID });
      }
    }

    if (
      table === "support_inbound_routing_reviews" &&
      request.method === "PATCH" &&
      (own || params.has("id"))
    ) {
      writes.push({ table, op: "update", values: await request.json() });

      return new Response(null, { status: 204 });
    }

    if (
      (table === "support_audit_log" ||
        table === "support_inbound_routing_reviews") &&
      request.method === "POST"
    ) {
      writes.push({ table, op: "insert", values: await request.json() });

      return new Response(null, { status: 201 });
    }

    throw new Error(`Unexpected routing call ${request.method} ${url}`);
  });
  const client = createFakeSupabaseClient(transport);

  return { client, writes, rpc };
}

describe("inbound route decision (#295)", () => {
  it("routes automatically when a recipient matches a Support Hub inbox", async () => {
    const mock = createRoutingClientMock({
      inboxes: [{ id: "inbox-1", inbound_address: "help@one.org" }],
    });

    // New sender, unusual subject, and attachments are present on the row —
    // none of that forces review when the route is known.
    const decision = await resolveInboundRouteDecision(
      mock.client,
      inboundRow(),
    );

    expect(decision).toEqual({
      kind: "inbox",
      inboxId: "inbox-1",
      source: "inbox_address",
    });
  });

  it("routes thread replies into the existing conversation inbox", async () => {
    const mock = createRoutingClientMock({
      threadParent: { conversation_id: "conv-1" },
      conversationInbox: { inbox_id: "inbox-2" },
    });

    const decision = await resolveInboundRouteDecision(
      mock.client,
      inboundRow({ in_reply_to_header: "<m1@example.com>" }),
    );

    expect(decision).toEqual({
      kind: "inbox",
      inboxId: "inbox-2",
      source: "thread_reply",
    });
  });

  it("routes via a saved recipient route", async () => {
    const mock = createRoutingClientMock({
      inboxes: [],
      routes: [
        {
          id: ROUTE_ID,
          tenant_id: TENANT_ID,
          scope: "recipient",
          match_value: "help@one.org",
          inbox_id: "inbox-3",
          is_active: true,
        },
      ],
    });

    const decision = await resolveInboundRouteDecision(
      mock.client,
      inboundRow(),
    );

    expect(decision).toEqual({
      kind: "inbox",
      inboxId: "inbox-3",
      source: "saved_route",
    });
  });

  it("routes via an approved tenant-domain default", async () => {
    const mock = createRoutingClientMock({
      inboxes: [],
      routes: [
        {
          id: ROUTE_ID,
          tenant_id: TENANT_ID,
          scope: "domain_default",
          match_value: "one.org",
          inbox_id: "inbox-4",
          is_active: true,
        },
      ],
    });

    const decision = await resolveInboundRouteDecision(
      mock.client,
      inboundRow(),
    );

    expect(decision).toEqual({
      kind: "inbox",
      inboxId: "inbox-4",
      source: "domain_default",
    });
  });

  it("holds unknown routes for tenant review", async () => {
    const mock = createRoutingClientMock({ inboxes: [], routes: [] });
    const row = inboundRow();

    const decision = await resolveInboundRouteDecision(mock.client, row);
    expect(decision).toEqual({
      kind: "review",
      reason: "no_route",
      candidateInboxIds: [],
    });

    assert(decision.kind === "review");
    await ensureRoutingReview(mock.client, row, decision);

    const reviewWrite = mock.writes.find(
      (write) => write.table === "support_inbound_routing_reviews",
    );

    expect(reviewWrite?.values).toMatchObject({
      tenant_id: TENANT_ID,
      inbound_email_id: ROW_ID,
      status: "pending",
      reason: "no_route",
    });
  });

  it("holds ambiguous safe routes for review with candidates", async () => {
    const mock = createRoutingClientMock({
      inboxes: [],
      routes: [
        {
          id: "r1",
          tenant_id: TENANT_ID,
          scope: "recipient",
          match_value: "help@one.org",
          inbox_id: "inbox-a",
          is_active: true,
        },
        {
          id: "r2",
          tenant_id: TENANT_ID,
          scope: "alias",
          match_value: "billing@one.org",
          inbox_id: "inbox-b",
          is_active: true,
        },
      ],
    });

    const decision = await resolveInboundRouteDecision(
      mock.client,
      inboundRow({ to_recipients: ["help@one.org", "billing@one.org"] }),
    );

    expect(decision).toEqual({
      kind: "review",
      reason: "ambiguous",
      candidateInboxIds: ["inbox-a", "inbox-b"],
    });
  });
});

describe("route save and continue (#295)", () => {
  it("requires explicit confirmation for tenant-domain defaults and audits the refusal", async () => {
    const mock = createRoutingClientMock({});
    const requestDispatch = vi.fn();

    const result = await saveInboundRouteAndResume(
      { client: mock.client, requestDispatch },
      {
        tenantId: TENANT_ID,
        inboundEmailRowId: ROW_ID,
        inboxId: "inbox-1",
        scope: "domain_default",
        matchValue: "one.org",
        actorProfileId: "profile-1",
      },
    );

    expect(result.status).toBe("confirmation_required");
    expect(requestDispatch).not.toHaveBeenCalled();

    const routeWrites = mock.writes.filter(
      (write) => write.table === "support_inbound_routes",
    );

    expect(routeWrites).toHaveLength(0);

    const audit = mock.writes.find(
      (write) => write.table === "support_audit_log",
    );

    expect(audit?.values).toMatchObject({
      verb: "inbound_route_confirmation_required",
      metadata: {
        domainDefaultConfirmationAccepted: false,
      },
    });
  });

  it("saves a confirmed domain default, audits the confirmation, and resumes the email", async () => {
    const mock = createRoutingClientMock({});

    const requestDispatch = vi.fn().mockResolvedValue({
      outcome: "dispatched",
      request: { id: "wdr-1" },
      reused: false,
      error: null,
    });

    const result = await saveInboundRouteAndResume(
      { client: mock.client, requestDispatch },
      {
        tenantId: TENANT_ID,
        inboundEmailRowId: ROW_ID,
        inboxId: "inbox-1",
        scope: "domain_default",
        matchValue: "one.org",
        domainDefaultConfirmed: true,
        actorProfileId: "profile-1",
      },
    );

    expect(result.status).toBe("saved");
    expect(result.dispatch).toBe("dispatched");

    const audit = mock.writes.find(
      (write) => write.table === "support_audit_log",
    );

    expect(audit?.values).toMatchObject({
      verb: "inbound_route_saved",
      metadata: {
        savedScope: "domain_default",
        domainDefaultConfirmationAccepted: true,
      },
    });
    expect(requestDispatch).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        idempotencyKey: `inbound-email-route-resume/${ROW_ID}/route-${ROUTE_ID}`,
      }),
    );
  });

  it("saves an exact recipient route and resolves the pending review", async () => {
    const mock = createRoutingClientMock({});

    const requestDispatch = vi.fn().mockResolvedValue({
      outcome: "dispatched",
      request: { id: "wdr-1" },
      reused: false,
      error: null,
    });

    const result = await saveInboundRouteAndResume(
      { client: mock.client, requestDispatch },
      {
        tenantId: TENANT_ID,
        inboundEmailRowId: ROW_ID,
        inboxId: "inbox-1",
        scope: "recipient",
        matchValue: "Help@One.org",
        actorProfileId: "profile-1",
      },
    );

    expect(result.status).toBe("saved");

    const routeWrite = mock.writes.find(
      (write) =>
        write.table === "support_inbound_routes" && write.op === "insert",
    );

    expect(routeWrite?.values).toMatchObject({
      scope: "recipient",
      match_value: "help@one.org",
    });

    const reviewUpdate = mock.writes.find(
      (write) =>
        write.table === "support_inbound_routing_reviews" &&
        write.op === "update",
    );

    expect(reviewUpdate?.values).toMatchObject({ status: "resolved" });
  });

  it("treats an existing pending review as an idempotent replay", async () => {
    const mock = createRoutingClientMock({ inboxes: [], routes: [] });
    mock.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "23505", message: "duplicate key value" },
    });

    // The partial unique index already holds an open pending review for this
    // email; the replay must resolve without throwing.
    await expect(
      ensureRoutingReview(mock.client, inboundRow(), {
        kind: "review",
        reason: "no_route",
        candidateInboxIds: [],
      }),
    ).resolves.toBeUndefined();
  });

  it("redirects an existing active route instead of failing on conflict", async () => {
    const mock = createRoutingClientMock({
      routeInsertError: { code: "23505", message: "duplicate key value" },
    });

    const requestDispatch = vi.fn().mockResolvedValue({
      outcome: "dispatched",
      request: { id: "wdr-1" },
      reused: false,
      error: null,
    });

    const result = await saveInboundRouteAndResume(
      { client: mock.client, requestDispatch },
      {
        tenantId: TENANT_ID,
        inboundEmailRowId: ROW_ID,
        inboxId: "inbox-9",
        scope: "recipient",
        matchValue: "help@one.org",
        actorProfileId: "profile-1",
      },
    );

    expect(result.status).toBe("saved");
    expect(result.routeId).toBe(ROUTE_ID);

    const redirect = mock.writes.find(
      (write) =>
        write.table === "support_inbound_routes" && write.op === "update",
    );

    expect(redirect?.values).toMatchObject({ inbox_id: "inbox-9" });
  });

  it("deletes a route while audit history stays in the audit log", async () => {
    const mock = createRoutingClientMock({});

    await deleteInboundRoute(mock.client, {
      tenantId: TENANT_ID,
      routeId: ROUTE_ID,
      actorProfileId: "profile-1",
    });

    expect(
      mock.writes.find(
        (write) =>
          write.table === "support_inbound_routes" && write.op === "delete",
      ),
    ).toBeTruthy();

    const audit = mock.writes.find(
      (write) => write.table === "support_audit_log",
    );

    expect(audit?.values).toMatchObject({ verb: "inbound_route_deleted" });
  });
});

describe("pending email resume (#295)", () => {
  it("resumes other pending reviews that the new route resolves", async () => {
    const secondReviewEmailId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

    const mock = createRoutingClientMock({
      pendingReviews: [
        {
          id: "review-2",
          inbound_email_id: secondReviewEmailId,
          email_inbound_messages: {
            to_recipients: ["help@one.org"],
            cc_recipients: [],
            bcc_recipients: [],
          },
        },
      ],
    });

    const requestDispatch = vi.fn().mockResolvedValue({
      outcome: "dispatched",
      request: { id: "wdr-1" },
      reused: false,
      error: null,
    });

    const result = await saveInboundRouteAndResume(
      { client: mock.client, requestDispatch },
      {
        tenantId: TENANT_ID,
        inboundEmailRowId: ROW_ID,
        inboxId: "inbox-1",
        scope: "recipient",
        matchValue: "help@one.org",
        actorProfileId: "profile-1",
      },
    );

    expect(result.resumedPendingReviews).toBe(1);

    const dispatchedSubjects = requestDispatch.mock.calls.map(
      ([, input]) =>
        z.object({ subject: z.object({ id: z.string() }) }).parse(input).subject
          .id,
    );

    expect(dispatchedSubjects).toContain(ROW_ID);
    expect(dispatchedSubjects).toContain(secondReviewEmailId);
  });
});

afterEach(() => {
  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});
