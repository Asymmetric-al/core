import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import { afterEach, assert, describe, expect, it, vi } from "vitest";

import type { InboundEmailRow } from "../../../../../packages/api/src/workflows/adapters/inbound-email";
import {
  ensureRoutingReview,
  resolveInboundRouteDecision,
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
  answered?:
    | { inbox: string | null }
    | { error: { code: string; message: string } };
  unreadable?: "email_inbound_messages" | "support_conversations";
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
      if (table === tables.unreadable) {
        return Response.json(
          { code: "57014", message: "statement timeout" },
          { status: 400 },
        );
      }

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

    if (
      request.method === "POST" &&
      table === "rpc/inbound_email_answered_inbox"
    ) {
      z.strictObject({
        p_expected_tenant_id: z.literal(TENANT_ID),
        p_inbound_email_id: z.literal(ROW_ID),
      }).parse(await request.json());

      const answered = tables.answered ?? { inbox: null };

      return "error" in answered
        ? Response.json(answered.error, { status: 400 })
        : Response.json(answered.inbox);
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
    const mock = createRoutingClientMock({ answered: { inbox: "inbox-2" } });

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

describe("an answer to a reply that Support sent (#1743)", () => {
  const OURS = "<reply-1@mail.example.test>";
  const THEIRS = "<m1@example.com>";
  const inboxes = [{ id: "inbox-1", inbound_address: "help@one.org" }];

  const moved = {
    threadParent: { conversation_id: "conv-1" },
    conversationInbox: { inbox_id: "inbox-2" },
  };

  it.each<[string, Partial<InboundEmailRow>]>([
    ["it answers that reply", { in_reply_to_header: OURS }],
    ["it only refers to it", { references_headers: [OURS] }],
  ])(
    "goes to the inbox its conversation is in now when %s",
    async (_how, answering) => {
      const mock = createRoutingClientMock({
        inboxes,
        answered: { inbox: "inbox-9" },
      });

      await expect(
        resolveInboundRouteDecision(mock.client, inboundRow(answering)),
      ).resolves.toEqual({
        kind: "inbox",
        inboxId: "inbox-9",
        source: "thread_reply",
      });
    },
  );

  it.each<[string, NonNullable<RoutingTables["answered"]>]>([
    ["names no single conversation", { inbox: null }],
    [
      "meets a database that cannot say yet",
      { error: { code: "PGRST202", message: "no such function" } },
    ],
  ])("goes by its address when it %s", async (_when, answered) => {
    const mock = createRoutingClientMock({ inboxes, answered });

    await expect(
      resolveInboundRouteDecision(
        mock.client,
        inboundRow({ in_reply_to_header: OURS }),
      ),
    ).resolves.toEqual({
      kind: "inbox",
      inboxId: "inbox-1",
      source: "inbox_address",
    });
  });

  it.each<[string, NonNullable<RoutingTables["answered"]>, object]>([
    [
      "its address when it names another conversation too",
      { inbox: null },
      { inboxId: "inbox-1", source: "inbox_address" },
    ],
    [
      "that message's conversation while the database cannot say yet",
      { error: { code: "PGRST202", message: "no such function" } },
      { inboxId: "inbox-2", source: "thread_reply" },
    ],
  ])(
    "goes by %s when it answers a message that Support received",
    async (_what, answered, route) => {
      const mock = createRoutingClientMock({
        inboxes,
        threadParent: { conversation_id: "conv-1" },
        conversationInbox: { inbox_id: "inbox-2" },
        answered,
      });

      await expect(
        resolveInboundRouteDecision(
          mock.client,
          inboundRow({
            in_reply_to_header: "<m1@example.com>",
            references_headers: [OURS, "<m1@example.com>"],
          }),
        ),
      ).resolves.toEqual({ kind: "inbox", ...route });
    },
  );

  it("waits for staff when it names no single conversation and no inbox has its address", async () => {
    const mock = createRoutingClientMock({
      ...moved,
      answered: { inbox: null },
    });

    await expect(
      resolveInboundRouteDecision(
        mock.client,
        inboundRow({ in_reply_to_header: THEIRS }),
      ),
    ).resolves.toEqual({
      kind: "review",
      reason: "no_route",
      candidateInboxIds: [],
    });
  });

  it.each([
    ["57014", "statement timeout"],
    ["42883", "function does not exist"],
    ["42501", "permission denied"],
  ])(
    "goes nowhere while its conversation cannot be looked up (%s, %s)",
    async (code, message) => {
      const mock = createRoutingClientMock({
        inboxes,
        ...moved,
        answered: { error: { code, message } },
      });

      await expect(
        resolveInboundRouteDecision(
          mock.client,
          inboundRow({ in_reply_to_header: THEIRS }),
        ),
      ).rejects.toThrow(`inbound_route_thread_lookup_failed: ${message}`);
    },
  );

  it.each(["email_inbound_messages", "support_conversations"] as const)(
    "goes nowhere while the database cannot say yet and %s cannot be read",
    async (unreadable) => {
      const mock = createRoutingClientMock({
        inboxes,
        ...moved,
        answered: { error: { code: "PGRST202", message: "no such function" } },
        unreadable,
      });

      await expect(
        resolveInboundRouteDecision(
          mock.client,
          inboundRow({ in_reply_to_header: THEIRS }),
        ),
      ).rejects.toThrow(
        "inbound_route_thread_lookup_failed: statement timeout",
      );
    },
  );
});

describe("routing review replay (#295)", () => {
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
});

afterEach(() => {
  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});
