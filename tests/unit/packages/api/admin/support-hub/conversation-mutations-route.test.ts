import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as assign } from "../../../../../../apps/admin/app/api/admin/support/conversations/[id]/assign/route";
import { PATCH as labels } from "../../../../../../apps/admin/app/api/admin/support/conversations/[id]/labels/route";
import { PATCH as priority } from "../../../../../../apps/admin/app/api/admin/support/conversations/[id]/priority/route";
import { PATCH as status } from "../../../../../../apps/admin/app/api/admin/support/conversations/[id]/status/route";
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
  status: "open",
  priority: "high",
  last_message_direction: "inbound",
};

let conversationState: "present" | "withdrawn" | "failure" | "empty" =
  "present";

const insertChild = vi.fn<(table: string, row: unknown) => Response>(() => {
  throw new Error("Unexpected conversation insert");
});

const staff = staffRequests("support-actions", async (url, request) => {
  const table = url.pathname.slice("/rest/v1/".length);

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
    insertChild.mockReset();
  });

  it.each([
    ["assign", { assigneeAgentId: "helper" }],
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

  describe.each([
    {
      action: "assign",
      body: { assigneeAgentId: "helper" },
      table: "support_assignments",
      conversationFk: "support_assignments_conversation_fk",
      otherFk: "support_assignments_assignee_fk",
      fallback: "Failed to assign conversation.",
    },
    {
      action: "labels",
      body: { labelId: "label-finance", mode: "add" },
      table: "support_conversation_labels",
      conversationFk: "support_conversation_labels_conversation_fk",
      otherFk: "support_conversation_labels_label_fk",
      fallback: "Failed to toggle label.",
    },
  ] as const)(
    "$action after the conversation was found",
    ({ action, body, table, conversationFk, otherFk, fallback }) => {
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
              message: `insert or update on table "${table}" violates foreign key constraint "${constraint}"`,
            },
            { status: 409 },
          );
        });

        const response = await patch(action, "visible", body);
        expect(insertChild).toHaveBeenCalledExactlyOnceWith(
          table,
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
        [
          "the conversation is still visible",
          "present",
          conversationFk,
          "23503",
        ],
        ["the recheck fails", "failure", conversationFk, "23503"],
        [
          "the recheck returns a bare HTTP 404",
          "empty",
          conversationFk,
          "23503",
        ],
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
          await expect(response.json()).resolves.toEqual({ error: fallback });
        },
      );
    },
  );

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
