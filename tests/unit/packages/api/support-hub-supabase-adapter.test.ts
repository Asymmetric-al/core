import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { runWithSupportHubRequestContext } from "../../../../packages/api/src/admin/support-hub/request-context";
import { supabaseSupportHubAdapter } from "../../../../packages/api/src/admin/support-hub/adapter/supabase";
import { supportConversationsAnswer } from "../../../../packages/api/src/admin/support-hub/answers";
import { fetchSupportConversations } from "../../../../packages/database/collections/support-hub";
import { supportApiGet } from "../../../../apps/admin/features/support-hub/lib/api-client";

const failures: unknown[] = [];
const requests: URL[] = [];

function runWithSupportHubTenant<T>(
  tenantId: string,
  fn: () => Promise<T>,
  rows: {
    messages?: object[][];
    conversations?: object[];
    agents?: object[];
  } = {},
): Promise<T> {
  const pages = [...(rows.messages ?? [[]])];

  const sessionClient = createFakeSupabaseClient(async (input, init) => {
    try {
      const url = postgrestRequestUrl(input);
      requests.push(url);

      if (
        url.origin !== FAKE_SUPABASE_URL ||
        init?.method !== "GET" ||
        url.searchParams.get("tenant_id") !== `eq.${tenantId}`
      ) {
        throw new Error("Unexpected Support Hub read or tenant");
      }

      switch (url.pathname) {
        case "/rest/v1/support_messages": {
          const page = pages.shift();

          if (!page) {
            throw new Error("Unexpected message page");
          }

          return Response.json(page);
        }

        case "/rest/v1/support_message_attachments":
        case "/rest/v1/support_labels":
        case "/rest/v1/support_conversation_labels":
        case "/rest/v1/support_teams": {
          return Response.json([]);
        }

        case "/rest/v1/support_agents": {
          return Response.json(
            (rows.agents ?? []).slice(
              Number(url.searchParams.get("offset") ?? 0),
            ),
          );
        }

        case "/rest/v1/support_conversations": {
          return Response.json(
            (rows.conversations ?? []).slice(
              Number(url.searchParams.get("offset") ?? 0),
            ),
          );
        }

        default: {
          throw new Error(`Unexpected Support Hub table: ${url.pathname}`);
        }
      }
    } catch (error) {
      failures.push(error);
      throw error;
    }
  });

  return runWithSupportHubRequestContext({ tenantId, sessionClient }, fn);
}

function queries(table: string) {
  return requests.flatMap((url) =>
    url.pathname === `/rest/v1/${table}` ? [url.searchParams] : [],
  );
}

const TENANT = "tenant-test-001";

describe("supabaseSupportHubAdapter — SQL filters", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requests.length = 0;
  });
  afterEach(() => {
    vi.unstubAllGlobals();

    if (failures.length > 0) {
      throw new AggregateError(
        failures.splice(0),
        "Unexpected Support Hub transport",
      );
    }
  });

  describe("listMessages", () => {
    it("queries support_messages with conversation_id eq filter", async () => {
      await runWithSupportHubTenant(TENANT, () =>
        supabaseSupportHubAdapter.conversations.listMessages("conv-1"),
      );

      expect(queries("support_messages")[0]?.getAll("conversation_id")).toEqual(
        ["eq.conv-1"],
      );
    });

    it("does NOT fetch support_message_attachments when there are zero messages", async () => {
      await runWithSupportHubTenant(TENANT, () =>
        supabaseSupportHubAdapter.conversations.listMessages("conv-empty"),
      );

      const tablesCalled = requests.map((url) =>
        url.pathname.slice("/rest/v1/".length),
      );

      expect(tablesCalled).not.toContain("support_message_attachments");
    });

    it("pages support_messages with range until a short page is returned", async () => {
      const firstPage = Array.from({ length: 1000 }, (_, index) => ({
        id: `msg-${index}`,
        tenant_id: TENANT,
        conversation_id: "conv-big",
        type: "email",
        direction: "inbound",
        is_private: false,
        delivery_state: "delivered",
        author: {
          id: "donor:a@b.com",
          role: "donor",
          name: "A",
          email: "a@b.com",
          avatarUrl: null,
        },
        body: { text: "hello", html: null },
        email_headers: null,
        outbound_send_log_id: null,
        inbound_email_id: null,
        posted_at: "2026-01-01T00:00:00.000Z",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      }));

      const secondPage = [
        {
          ...firstPage[0],
          id: "msg-1000",
        },
      ];

      const messages = await runWithSupportHubTenant(
        TENANT,
        () => supabaseSupportHubAdapter.conversations.listMessages("conv-big"),
        { messages: [firstPage, secondPage] },
      );

      const ranges = queries("support_messages").map((query) => [
        query.get("offset"),
        query.get("limit"),
      ]);

      expect(ranges).toContainEqual(["0", "1000"]);
      expect(ranges).toContainEqual(["1000", "1000"]);
      expect(messages).toHaveLength(1001);
    });

    it("fetches attachments via .in('message_id', [...]) with only returned message ids", async () => {
      const messageRow = {
        id: "msg-1",
        tenant_id: TENANT,
        conversation_id: "conv-1",
        type: "email",
        direction: "inbound",
        is_private: false,
        delivery_state: "delivered",
        author: {
          id: "donor:a@b.com",
          role: "donor",
          name: "A",
          email: "a@b.com",
          avatarUrl: null,
        },
        body: { text: "hello", html: null },
        email_headers: null,
        outbound_send_log_id: null,
        inbound_email_id: null,
        posted_at: "2026-01-01T00:00:00.000Z",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      };

      await runWithSupportHubTenant(
        TENANT,
        () => supabaseSupportHubAdapter.conversations.listMessages("conv-1"),
        { messages: [[messageRow]] },
      );

      const attachments = queries("support_message_attachments");
      expect(attachments[0]?.getAll("message_id")).toEqual(["in.(msg-1)"]);
      expect(attachments[0]?.getAll("tenant_id")).toEqual([`eq.${TENANT}`]);
    });
  });

  describe("conversations.list", () => {
    function getConversationQuery() {
      return queries("support_conversations").at(-1) ?? null;
    }

    it("finds a conversation by its contact's name without the accents (FR-76)", async () => {
      const conversation = (id: string, name: string) => ({
        id,
        tenant_id: TENANT,
        subject: "Question",
        external_contact_name: name,
        external_contact_email: `${id}@example.org`,
        channel: "email",
        priority: "normal",
        status: "open",
        last_message_direction: "inbound",
        created_at: "2026-05-01T00:00:00.000Z",
        updated_at: "2026-05-01T00:00:00.000Z",
      });

      const found = await runWithSupportHubTenant(
        TENANT,
        () =>
          supabaseSupportHubAdapter.conversations.list({
            status: "all",
            q: "quinones",
          }),
        {
          conversations: [
            conversation("match", "Ana Quiñones"),
            conversation("other", "Ana Quintero"),
          ],
        },
      );

      expect(found.map((row) => row.id)).toEqual(["match"]);
    });

    it("applies eq('status', ...) when status is not 'all'", async () => {
      await runWithSupportHubTenant(TENANT, () =>
        supabaseSupportHubAdapter.conversations.list({ status: "open" }),
      );

      const convQb = getConversationQuery();
      assert.isNotNull(convQb);
      expect(convQb.getAll("status")).toEqual(["eq.open"]);
    });

    it("does NOT add a status eq filter when status is 'all'", async () => {
      await runWithSupportHubTenant(TENANT, () =>
        supabaseSupportHubAdapter.conversations.list({ status: "all" }),
      );

      const convQb = getConversationQuery();
      assert.isNotNull(convQb);

      const eqStatusCalls = convQb
        .getAll("status")
        .filter((value) => value.startsWith("eq."));

      expect(eqStatusCalls).toHaveLength(0);
    });

    it("applies eq('inbox_id', ...) when inboxId is provided", async () => {
      await runWithSupportHubTenant(TENANT, () =>
        supabaseSupportHubAdapter.conversations.list({
          status: "all",
          inboxId: "inbox-1",
        }),
      );

      const convQb = getConversationQuery();
      assert.isNotNull(convQb);
      expect(convQb.getAll("inbox_id")).toEqual(["eq.inbox-1"]);
    });

    it("applies is('assignee_agent_id', null) when assigneeAgentId is null", async () => {
      await runWithSupportHubTenant(TENANT, () =>
        supabaseSupportHubAdapter.conversations.list({
          status: "all",
          assigneeAgentId: null,
        }),
      );

      const convQb = getConversationQuery();
      assert.isNotNull(convQb);
      expect(convQb.getAll("assignee_agent_id")).toEqual(["is.null"]);
    });

    it("applies eq('assignee_agent_id', id) when assigneeAgentId is a string", async () => {
      await runWithSupportHubTenant(TENANT, () =>
        supabaseSupportHubAdapter.conversations.list({
          status: "all",
          assigneeAgentId: "agent-42",
        }),
      );

      const convQb = getConversationQuery();
      assert.isNotNull(convQb);
      expect(convQb.getAll("assignee_agent_id")).toEqual(["eq.agent-42"]);
    });

    it("does NOT add assignee filter when assigneeAgentId is undefined", async () => {
      await runWithSupportHubTenant(TENANT, () =>
        supabaseSupportHubAdapter.conversations.list({ status: "all" }),
      );

      const convQb = getConversationQuery();
      assert.isNotNull(convQb);

      const filters = convQb.getAll("assignee_agent_id");

      const isAssigneeCalls = filters.filter((value) =>
        value.startsWith("is."),
      );

      const eqAssigneeCalls = filters.filter((value) =>
        value.startsWith("eq."),
      );

      expect(isAssigneeCalls).toHaveLength(0);
      expect(eqAssigneeCalls).toHaveLength(0);
    });

    it("normalizes empty subject, SQL-CHECK emails, and partial contact refs", async () => {
      const conversationRow = {
        id: "conv-adapter-1",
        tenant_id: TENANT,
        inbox_id: "inbox-1",
        subject: "   ",
        status: "open",
        priority: "normal",
        channel: "email",
        assignee_agent_id: "agent-internal",
        team_id: null,
        external_contact_email: "a@b",
        external_contact_name: "Pat",
        contact_ref: { donorId: "donor-1" },
        unread_count: 0,
        message_count: 1,
        first_message_at: "2026-01-01T00:00:00.000Z",
        last_message_at: "2026-01-01T00:00:00.000Z",
        last_customer_message_at: null,
        last_message_direction: "inbound",
        first_responded_at: null,
        first_response_due_at: null,
        next_response_due_at: null,
        resolved_at: null,
        snoozed_until: null,
        escalated_at: null,
        board_order: 0,
        sla_policy_id: null,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      };

      const conversations = await runWithSupportHubTenant(
        TENANT,
        () => supabaseSupportHubAdapter.conversations.list({ status: "all" }),
        {
          conversations: [conversationRow],
          agents: [
            {
              id: "agent-internal",
              name: "Staff",
              email: "a@b",
              avatar_url: null,
              title: null,
            },
          ],
        },
      );

      expect(conversations).toHaveLength(1);

      const expectedContact: unknown = expect.objectContaining({
        donorId: "donor-1",
        contactId: null,
        giftId: null,
      });

      expect(conversations[0]).toEqual(
        expect.objectContaining({
          id: "conv-adapter-1",
          subject: "(no subject)",
          externalContactEmail: "a@b",
          contact: expectedContact,
        }),
      );

      const unreadable = await runWithSupportHubTenant(
        TENANT,
        () => supabaseSupportHubAdapter.conversations.list({ status: "all" }),
        {
          conversations: [
            {
              ...conversationRow,
              external_contact_email: "unknown@example.invalid",
              external_contact_name: "nobody",
            },
          ],
          agents: [],
        },
      );

      expect(unreadable).toMatchObject([
        { externalContactEmail: null, externalContactName: "nobody" },
      ]);

      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(
            input instanceof Request ? input.url : input,
            "http://localhost",
          );

          if (
            url.origin !== "http://localhost" ||
            url.pathname !== "/api/admin/support/conversations" ||
            (init?.method ??
              (input instanceof Request ? input.method : "GET")) !== "GET"
          ) {
            const error = new Error("Unexpected conversations request");
            failures.push(error);
            throw error;
          }

          return Response.json(
            { conversations },
            {
              headers: { "Content-Type": "application/json" },
            },
          );
        },
      );

      const livePayload = await supportApiGet(
        "/api/admin/support/conversations",
        supportConversationsAnswer,
      );

      expect(livePayload.conversations[0]?.assignee?.email).toBe("a@b");
      await expect(fetchSupportConversations()).resolves.toEqual(
        livePayload.conversations,
      );
    });

    it("keeps a null contact_ref as null", async () => {
      const conversationRow = {
        id: "conv-adapter-2",
        tenant_id: TENANT,
        inbox_id: "inbox-1",
        subject: "Receipt",
        status: "open",
        priority: "normal",
        channel: "email",
        assignee_agent_id: null,
        team_id: null,
        external_contact_email: "donor@example.org",
        external_contact_name: "Donor",
        contact_ref: null,
        unread_count: 0,
        message_count: 1,
        first_message_at: "2026-01-01T00:00:00.000Z",
        last_message_at: "2026-01-01T00:00:00.000Z",
        last_customer_message_at: null,
        last_message_direction: "inbound",
        first_responded_at: null,
        first_response_due_at: null,
        next_response_due_at: null,
        resolved_at: null,
        snoozed_until: null,
        escalated_at: null,
        board_order: 0,
        sla_policy_id: null,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      };

      const conversations = await runWithSupportHubTenant(
        TENANT,
        () => supabaseSupportHubAdapter.conversations.list({ status: "all" }),
        { conversations: [conversationRow] },
      );

      expect(conversations[0]?.contact).toBeNull();
    });
  });
});
