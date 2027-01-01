import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as assign } from "../../../../../../apps/admin/app/api/admin/support/conversations/[id]/assign/route";
import { PATCH as labels } from "../../../../../../apps/admin/app/api/admin/support/conversations/[id]/labels/route";
import { PATCH as priority } from "../../../../../../apps/admin/app/api/admin/support/conversations/[id]/priority/route";
import { GET as detail } from "../../../../../../apps/admin/app/api/admin/support/conversations/[id]/route";
import { PATCH as status } from "../../../../../../apps/admin/app/api/admin/support/conversations/[id]/status/route";
import { GET as inbox } from "../../../../../../apps/admin/app/api/admin/support/conversations/route";
import { strictTableClient } from "../../../../../../packages/api/tests/fixtures/strict-table-client";
import {
  administrator,
  applyReadFilters,
  OTHER_TENANT,
  TENANT,
} from "../organization-funds-fixture";
import { staffRequests } from "../staff-requests";

const actions = { assign, labels, priority, status };

const visible = {
  tenant_id: TENANT,
  id: "visible",
  channel: "email",
  status: "open",
  priority: "high",
  last_message_direction: "inbound",
};

let conversationState: "present" | "withdrawn" | "failure" | "empty" =
  "present";

let unavailable: { table: string; method: string; status: number } | null =
  null;

const transferCheck = vi.fn(() => Response.json(false));

const assignCommand = vi.fn<(input: unknown) => Response>(() => {
  throw new Error("Unexpected assignment");
});

const assignment = {
  requestId: "5d0a7a0c-52c5-4f0e-9f0e-0f2d8d5f3a11",
  assigneeAgentId: "helper",
  expectedAssigneeAgentId: null,
};

const insertChild = vi.fn<(table: string, row: unknown) => Response>(() => {
  throw new Error("Unexpected conversation insert");
});

const staff = staffRequests("support-actions", async (url, request) => {
  const table = url.pathname.slice("/rest/v1/".length);

  if (table === "rpc/support_conversation_was_transferred") {
    return transferCheck();
  }

  if (table === "rpc/assign_support_conversation") {
    return assignCommand(await request.json());
  }

  if (unavailable?.table === table && unavailable.method === request.method) {
    return new Response(null, { status: unavailable.status });
  }

  if (request.method === "POST") {
    return insertChild(table, await request.json());
  }

  if (
    request.method !== "GET" &&
    !(request.method === "PATCH" && table === "support_conversations")
  ) {
    throw new Error(`Unexpected ${request.method} ${url.pathname}`);
  }

  if (table === "support_conversations" && conversationState === "empty") {
    return new Response(null, { status: 404 });
  }

  if (
    url.searchParams.get("id") === "eq.failure" ||
    (table === "support_conversations" && conversationState === "failure")
  ) {
    return Response.json(
      { code: "XX000", message: "Internal database failure" },
      { status: 500 },
    );
  }

  const query = strictTableClient<JsonObject>({
    support_conversations: [
      ...(conversationState === "present" ? [visible] : []),
      { tenant_id: OTHER_TENANT, id: "visible" },
      { tenant_id: OTHER_TENANT, id: "missing" },
      { tenant_id: TENANT, id: "ambiguous" },
      { tenant_id: TENANT, id: "ambiguous" },
    ],
    support_agents: [],
    support_teams: [],
    support_labels: [],
    support_conversation_labels: [],
  })
    .from(table)
    .select(url.searchParams.get("select") ?? "*");

  applyReadFilters(query, url.searchParams);

  if (request.headers.get("accept") === "application/vnd.pgrst.object+json") {
    query.single();
  }

  const { data, error } = await query;

  return Response.json(error ?? data, { status: error ? 406 : 200 });
});

function patch(action: keyof typeof actions, id: string, body: JsonObject) {
  return actions[action](
    new Request(
      `https://admin.example.test/api/admin/support/conversations/${id}/${action}`,
      {
        method: "PATCH",
        headers: { ...staff.headers(), "content-type": "application/json" },
        body: JSON.stringify({ conversationId: id, ...body }),
      },
    ),
    { params: Promise.resolve({ id }) },
  );
}

describe("Support conversation actions", () => {
  beforeEach(() => {
    staff.select(administrator);
    conversationState = "present";
    unavailable = null;
    transferCheck.mockReset();
    assignCommand.mockReset();
    insertChild.mockReset();
  });

  it.each([
    ["status", { status: "resolved" }],
    ["priority", { priority: "high" }],
    ["labels", { labelId: "label-finance" }],
  ] as const)(
    "returns the neutral 404 for %s when the conversation is absent from this tenant",
    async (action, body) => {
      const response = await patch(action, "missing", body);
      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({ error: "Not found." });
    },
  );

  describe("labels after the conversation was found", () => {
    const conversationFk = "support_conversation_labels_conversation_fk";
    const otherFk = "support_conversation_labels_label_fk";

    async function failedInsert(
      state: typeof conversationState,
      constraint: string,
      code = "23503",
    ) {
      insertChild.mockImplementationOnce(() => {
        conversationState = state;

        return Response.json(
          {
            code,
            message: `insert or update on table "support_conversation_labels" violates foreign key constraint "${constraint}"`,
          },
          { status: 409 },
        );
      });

      const response = await patch("labels", "visible", {
        labelId: "label-finance",
        mode: "add",
      });

      expect(insertChild).toHaveBeenCalledExactlyOnceWith(
        "support_conversation_labels",
        expect.objectContaining({
          tenant_id: TENANT,
          conversation_id: "visible",
        }),
      );

      return response;
    }

    it("returns the neutral 404 when a transfer withdraws the conversation before insert", async () => {
      const response = await failedInsert("withdrawn", conversationFk);
      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({ error: "Not found." });
    });

    it.each([
      ["the conversation is still visible", "present", conversationFk, "23503"],
      ["the recheck fails", "failure", conversationFk, "23503"],
      ["the recheck returns a bare HTTP 404", "empty", conversationFk, "23503"],
      ["a different target is missing", "withdrawn", otherFk, "23503"],
      [
        "the insert reports another error",
        "withdrawn",
        conversationFk,
        "XX000",
      ],
    ] as const)(
      "keeps the generic 500 when %s",
      async (_, state, constraint, code) => {
        const response = await failedInsert(state, constraint, code);
        expect(response.status).toBe(500);
        await expect(response.json()).resolves.toEqual({
          error: "Failed to toggle label.",
        });
      },
    );
  });

  describe("assign", () => {
    it("assigns with one command and answers the conversation", async () => {
      assignCommand.mockReturnValueOnce(Response.json({ outcome: "assigned" }));

      const response = await patch("assign", "visible", assignment);

      expect(assignCommand).toHaveBeenCalledExactlyOnceWith({
        p_tenant_id: TENANT,
        p_request_id: assignment.requestId,
        p_conversation_id: "visible",
        p_assignee_agent_id: "helper",
        p_expected_agent_id: null,
        p_reason: "manual",
      });
      expect(insertChild).not.toHaveBeenCalled();
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        conversation: { id: "visible", tenantId: TENANT },
      });
    });

    it.each([
      [{ name: "Ben" }, "Ben already has this conversation."],
      [{ name: null }, "Somebody already has this conversation."],
      [null, "Nobody has this conversation any more. Look at it again first."],
    ])("says who has the conversation now: %j", async (assignee, error) => {
      assignCommand.mockReturnValueOnce(
        Response.json({ outcome: "changed", assignee }),
      );

      const response = await patch("assign", "visible", assignment);

      expect(response.status).toBe(409);
      expect(response.headers.has(ROUTE_REFUSAL_HEADER)).toBe(true);
      await expect(response.json()).resolves.toEqual({
        code: "assignment_changed",
        error,
      });
    });

    it("returns the neutral 404 when the conversation is absent or was transferred", async () => {
      assignCommand.mockReturnValueOnce(
        Response.json(
          { code: "P0002", message: "support_conversation_not_found" },
          { status: 400 },
        ),
      );

      const response = await patch("assign", "visible", assignment);
      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({ error: "Not found." });
    });

    it.each([
      ["a bodyless 200", () => new Response(null, { status: 200 })],
      ["a bodyless 204", () => new Response(null, { status: 204 })],
      ["a bodyless 404", () => new Response(null, { status: 404 })],
      [
        "an outcome this release does not know",
        () => Response.json({ outcome: "later" }),
      ],
    ])("keeps %s from the command unconfirmed", async (_, answer) => {
      assignCommand.mockReturnValueOnce(answer());

      const response = await patch("assign", "visible", assignment);

      expect(assignCommand).toHaveBeenCalledOnce();
      expect(response.status).toBe(500);
      expect(response.headers.has(ROUTE_REFUSAL_HEADER)).toBe(false);
      await expect(response.json()).resolves.toEqual({
        error: "Failed to assign conversation.",
      });
    });

    it("keeps an assignment unconfirmed when the conversation cannot be read back", async () => {
      unavailable = {
        method: "GET",
        table: "support_conversations",
        status: 404,
      };
      assignCommand.mockReturnValueOnce(Response.json({ outcome: "assigned" }));

      const response = await patch("assign", "visible", assignment);

      expect(response.status).toBe(500);
      expect(response.headers.has(ROUTE_REFUSAL_HEADER)).toBe(false);
      await expect(response.json()).resolves.toEqual({
        error: "Failed to assign conversation.",
      });
    });
  });

  it("keeps a bodyless transfer lookup unconfirmed when a conversation is missing", async () => {
    transferCheck.mockReturnValueOnce(new Response(null, { status: 204 }));

    const response = await detail(
      new Request(
        "https://admin.example.test/api/admin/support/conversations/missing",
        {
          headers: staff.headers(),
        },
      ),
      { params: Promise.resolve({ id: "missing" }) },
    );

    expect(transferCheck).toHaveBeenCalledOnce();
    expect(response.status).toBe(500);
    expect(response.headers.has(ROUTE_REFUSAL_HEADER)).toBe(false);
    await expect(response.json()).resolves.toEqual({
      error: "Failed to load conversation.",
    });
  });

  it.each([200, 204, 404])(
    "rejects a bodyless Data API %i instead of confirming a missing or empty conversation",
    async (code) => {
      unavailable = {
        method: "GET",
        table: "support_conversations",
        status: code,
      };
      const base = "https://admin.example.test/api/admin/support/conversations";

      const read = await detail(
        new Request(`${base}/visible`, { headers: staff.headers() }),
        {
          params: Promise.resolve({ id: "visible" }),
        },
      );

      expect.soft(read.status).toBe(500);
      expect.soft(read.headers.has(ROUTE_REFUSAL_HEADER)).toBe(false);
      expect.soft(transferCheck).not.toHaveBeenCalled();

      const list = await inbox(new Request(base, { headers: staff.headers() }));
      expect.soft(list.status).toBe(500);

      const label = await patch("labels", "visible", {
        labelId: "label-finance",
      });

      expect.soft(label.status).toBe(500);
      expect.soft(label.headers.has(ROUTE_REFUSAL_HEADER)).toBe(false);
      expect(insertChild).not.toHaveBeenCalled();
    },
  );

  it("does not acknowledge a label removal without the existing label rows", async () => {
    unavailable = {
      table: "support_conversation_labels",
      method: "GET",
      status: 404,
    };

    const response = await patch("labels", "visible", {
      labelId: "label-finance",
      mode: "remove",
    });

    expect(response.status).toBe(500);
    expect(response.headers.has(ROUTE_REFUSAL_HEADER)).toBe(false);
  });

  it("returns the visible conversation when reapplying its priority", async () => {
    const response = await patch("priority", "visible", { priority: "high" });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      conversation: { id: "visible", tenantId: TENANT, priority: "high" },
    });
  });

  it.each([
    { id: "ambiguous", outcome: "multiple rows" },
    { id: "failure", outcome: "a database failure" },
  ])("returns 500 when a priority update reports $outcome", async ({ id }) => {
    const response = await patch("priority", id, { priority: "high" });
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Failed to set priority.",
    });
  });

  it("keeps the generic 500 when the label lookup fails", async () => {
    const response = await patch("labels", "failure", {
      labelId: "label-finance",
    });

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: "Failed to toggle label.",
    });
  });
});
