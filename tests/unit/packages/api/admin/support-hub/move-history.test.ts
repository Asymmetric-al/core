import { beforeEach, expect, test } from "vitest";

import { GET as detail } from "../../../../../../apps/admin/app/api/admin/support/conversations/[id]/route";
import { GET as workload } from "../../../../../../apps/admin/app/api/admin/support/conversations/route";
import { GET as history } from "../../../../../../apps/admin/app/api/admin/support/inboxes/[id]/moves/route";
import {
  administrator,
  OTHER_TENANT,
  strictReadFetch,
  TENANT,
} from "../organization-funds-fixture";
import { staffRequests } from "../staff-requests";

const conversation = {
  tenant_id: TENANT,
  id: "conv-1",
  inbox_id: "care",
  channel: "email",
  subject: "Private subject",
  external_contact_email: "private@example.org",
  status: "open",
  priority: "normal",
  last_message_direction: "inbound",
  message_count: 1,
};

const tables = strictReadFetch({
  support_conversations: [
    conversation,
    { ...conversation, tenant_id: OTHER_TENANT, inbox_id: "general" },
  ],
  support_agents: [],
  support_teams: [],
  support_labels: [],
  support_conversation_labels: [],
  support_inboxes: [
    { tenant_id: TENANT, id: "general", name: "General" },
    { tenant_id: TENANT, id: "finance", name: "Finance" },
    { tenant_id: TENANT, id: "care", name: "Care" },
    { tenant_id: OTHER_TENANT, id: "care", name: "Other tenant" },
  ],
});

function audit(
  id: string,
  sourceInboxId: string,
  destinationInboxId: string,
  reason: string,
  marker = "moved_from",
) {
  return {
    id,
    conversation_id: "conv-1",
    created_at: `2026-12-01T10:0${id}:00.000Z`,
    metadata: {
      marker,
      sourceInboxId,
      destinationInboxId,
      reason,
      previousAssigneeId: "private-agent",
    },
  };
}

const auditQueries: URLSearchParams[] = [];

const staff = staffRequests("fixture", async (url, read) => {
  if (url.pathname !== "/rest/v1/support_audit_log") {
    return await tables(url, { method: read.method, headers: read.headers });
  }

  const query = url.searchParams;
  auditQueries.push(query);

  const rows =
    query.get("verb") === "eq.conversation_moved_out"
      ? [
          audit("1", "general", "finance", "Review payment", "moved_to"),
          audit("2", "general", "care", "Mismatched marker"),
          audit("3", "general", "unavailable", "Hidden reason", "moved_to"),
        ]
      : [
          audit("1", "general", "finance", "Review payment"),
          audit("2", "finance", "care", "Requires follow-up"),
          audit("3", "unavailable", "care", "Hidden reason"),
        ];

  const offset = Number(query.get("offset"));

  return Response.json(rows.slice(offset, offset + 1));
});

function request(path: string) {
  return new Request(`https://admin.example.test/api/admin/support/${path}`, {
    headers: staff.headers(),
  });
}

function departures() {
  return history(request("inboxes/general/moves"), {
    params: Promise.resolve({ id: "general" }),
  });
}

beforeEach(() => {
  staff.select(administrator);
  auditQueries.length = 0;
});

test("shows each arrival once on the live conversation across moves and short audit pages", async () => {
  const response = await detail(request("conversations/conv-1"), {
    params: Promise.resolve({ id: "conv-1" }),
  });

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({
    conversation: {
      inboxId: "care",
      channel: "email",
      messageCount: 1,
      moves: [
        {
          id: "1",
          conversationId: "conv-1",
          source: "General",
          destination: "Finance",
          reason: "Review payment",
          postedAt: "2026-12-01T10:01:00.000Z",
        },
        {
          id: "2",
          conversationId: "conv-1",
          source: "Finance",
          destination: "Care",
          reason: "Requires follow-up",
          postedAt: "2026-12-01T10:02:00.000Z",
        },
      ],
    },
  });
  expect(auditQueries).toHaveLength(4);

  for (const query of auditQueries) {
    expect(query.get("tenant_id")).toBe(`eq.${TENANT}`);
    expect(query.get("conversation_id")).toBe("eq.conv-1");
    expect(query.get("verb")).toBe("eq.conversation_moved");
  }
});

test("keeps departed work out of the source queue without reading history in workload queries", async () => {
  const source = await workload(request("conversations?inboxId=general"));
  await expect(source.json()).resolves.toMatchObject({ conversations: [] });
  const target = await workload(request("conversations?inboxId=care"));
  await expect(target.json()).resolves.toMatchObject({
    conversations: [{ id: "conv-1", messageCount: 1 }],
  });
  expect(auditQueries).toHaveLength(0);
});

test("limits the prior inbox to its own departures and returns only the activity fields", async () => {
  const response = await departures();
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({
    inboxId: "general",
    moves: [
      {
        id: "1",
        conversationId: "conv-1",
        source: "General",
        destination: "Finance",
        reason: "Review payment",
        postedAt: "2026-12-01T10:01:00.000Z",
      },
    ],
  });
  expect(auditQueries).toHaveLength(4);

  for (const query of auditQueries) {
    expect(query.get("tenant_id")).toBe(`eq.${TENANT}`);
    expect(query.get("verb")).toBe("eq.conversation_moved_out");
    expect(query.get("metadata->>sourceInboxId")).toBe("eq.general");
    expect(query.get("select")).toBe(
      "id,conversation_id,created_at,metadata,support_conversations!inner(id)",
    );
    expect(query.get("order")).toBe("created_at.asc,id.asc");
  }
});

test("refuses non-staff before reading audit history", async () => {
  staff.select({
    ...administrator,
    role: "donor",
    staffRole: null,
    isTenantAdmin: false,
  });
  const response = await departures();
  expect(response.status).toBe(403);
  expect(auditQueries).toHaveLength(0);
});
