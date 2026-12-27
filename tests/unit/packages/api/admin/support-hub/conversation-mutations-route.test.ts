import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it } from "vitest";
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

const staff = staffRequests("support-actions", async (url, request) => {
  const table = url.pathname.slice("/rest/v1/".length);

  if (
    request.method !== "GET" &&
    !(request.method === "PATCH" && table === "support_conversations")
  ) {
    throw new Error(`Unexpected ${request.method} ${url.pathname}`);
  }

  if (url.searchParams.get("id") === "eq.failure") {
    return Response.json(
      { code: "XX000", message: "Internal database failure" },
      { status: 500 },
    );
  }

  const query = strictTableClient<JsonObject>({
    support_conversations: [
      {
        tenant_id: TENANT,
        id: "visible",
        status: "open",
        priority: "high",
        last_message_direction: "inbound",
      },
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
