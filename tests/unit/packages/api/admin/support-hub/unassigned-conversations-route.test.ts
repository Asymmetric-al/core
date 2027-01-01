import type { getAuthContext } from "@asym/auth/context";
import type { Tables } from "@asym/database/types";
import { aroundEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { GET } from "../../../../../../apps/admin/app/api/admin/support/conversations/unassigned/route";
import { supabaseSupportHubAdapter } from "../../../../../../packages/api/src/admin/support-hub/adapter";
import { supportUnassignedConversationsAnswer } from "../../../../../../packages/api/src/admin/support-hub/answers";
import { runWithSupportRouteServices } from "../../../../../../packages/api/src/admin/support-hub/route-services";
import { membershipsForRole } from "../../../../../fixtures/auth-memberships";
import { offlineRequests } from "../staff-requests";

const TENANT = "11111111-1111-4111-8111-111111111111";
const FUNCTION = "/rest/v1/rpc/unassigned_support_conversations";
const SAME_MOMENT = "2026-12-01T08:00:00.123456+00:00";

type Conversation = Tables<"support_conversations">;

const asked = z.strictObject({
  p_tenant_id: z.string(),
  p_status: z.string().nullable(),
  p_inbox_id: z.string().nullable(),
  p_label_slugs: z.array(z.string()).nullable(),
  p_term: z.string().nullable(),
  p_after_updated_at: z.string().nullable(),
  p_after_id: z.string().nullable(),
  p_limit: z.number(),
});

function stored(id: string, overrides: Partial<Conversation> = {}) {
  return {
    tenant_id: TENANT,
    id,
    inbox_id: "inbox",
    subject: `About ${id}`,
    status: "open",
    priority: "normal",
    channel: "email",
    assignee_agent_id: null,
    team_id: null,
    external_contact_email: "someone@example.test",
    external_contact_name: null,
    request_callback: null,
    request_received_at: null,
    request_received_on: null,
    contact_ref: null,
    unread_count: 0,
    message_count: 1,
    first_message_at: SAME_MOMENT,
    last_message_at: SAME_MOMENT,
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
    created_at: SAME_MOMENT,
    updated_at: SAME_MOMENT,
    ...overrides,
  } satisfies Conversation;
}

const label = (id: string, slug: string): Tables<"support_labels"> => ({
  tenant_id: TENANT,
  id,
  name: slug,
  slug,
  tone: "blue",
  description: null,
  created_at: SAME_MOMENT,
  updated_at: SAME_MOMENT,
});

const team: Tables<"support_teams"> = {
  tenant_id: TENANT,
  id: "team",
  name: "Gift support",
  slug: "gifts",
  description: null,
  initials: "GS",
  created_at: SAME_MOMENT,
  updated_at: SAME_MOMENT,
};

let queue: Conversation[] = [];
let answer: ((args: z.output<typeof asked>) => Response) | null = null;
const calls: z.output<typeof asked>[] = [];

function pageOf(args: z.output<typeof asked>) {
  const start = queue.findIndex(({ id }) => id === args.p_after_id) + 1;
  const conversations = queue.slice(start, start + args.p_limit);
  const listed = new Set(conversations.map(({ id }) => id));

  const having = (status: string) =>
    queue.filter((conversation) => conversation.status === status).length;

  return Response.json([
    {
      total: queue.length,
      open_total: having("open"),
      pending_total: having("pending"),
      snoozed_total: having("snoozed"),
      conversations,
      teams: [team],
      labels: [label("l-visit", "visit"), label("l-refund", "refund")],
      conversation_labels: [
        ["snoozed", "l-refund"],
        ["snoozed", "l-visit"],
      ].flatMap(([conversation_id = "", label_id = ""]) =>
        listed.has(conversation_id)
          ? [
              {
                tenant_id: TENANT,
                conversation_id,
                label_id,
                created_at: SAME_MOMENT,
              },
            ]
          : [],
      ),
    },
  ]);
}

offlineRequests(async (url, request) => {
  if (url.pathname === "/rest/v1/rpc/check_staff_session") {
    return Response.json({
      state: "active",
      user_id: "auth-user-staff",
      session_id: "session",
      proof: null,
    });
  }

  if (request.method !== "POST" || url.pathname !== FUNCTION) {
    throw new Error(`Unexpected ${request.method} ${url.pathname}`);
  }

  const args = asked.parse(await request.json());
  calls.push(args);

  return answer ? answer(args) : pageOf(args);
});

const getAuthContextMock = vi.fn<typeof getAuthContext>();

aroundEach(async (run) => {
  await runWithSupportRouteServices(
    { readAuth: getAuthContextMock, adapter: supabaseSupportHubAdapter },
    run,
  );
});

beforeEach(() => {
  queue = [];
  answer = null;
  calls.length = 0;
  getAuthContextMock.mockResolvedValue({
    userId: "auth-user-staff",
    email: "staff@example.test",
    tenantId: TENANT,
    role: "admin",
    assignment: {
      assignmentId: "00000000-0000-4000-8000-000000000001",
      tenantId: TENANT,
      userId: "auth-user-staff",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: false,
      revision: "1",
    },
    memberships: membershipsForRole("admin", TENANT),
    profileId: "profile-staff",
    isAuthenticated: true,
  });
});

const ask = (search = "") =>
  GET(
    new Request(
      `https://admin.example.test/api/admin/support/conversations/unassigned${search}`,
      {
        headers: {
          cookie: "__Host-sb-127-auth-token=session",
          authorization: "Bearer fixture",
        },
      },
    ),
  );

async function read(search = "") {
  const response = await ask(search);
  expect(response.status).toBe(200);

  return supportUnassignedConversationsAnswer.parse(await response.json());
}

describe("GET /api/admin/support/conversations/unassigned", () => {
  it("shows a snoozed conversation with its reminder and labels, and one a team has without a person", async () => {
    queue = [
      stored("snoozed", {
        status: "snoozed",
        snoozed_until: "2099-01-04T09:00:00+00:00",
      }),
      stored("with-a-team", { status: "pending", team_id: "team" }),
    ];

    const page = await read();

    expect(page).toMatchObject({
      total: 2,
      byStatus: { open: 0, pending: 1, snoozed: 1 },
      nextCursor: null,
      conversations: [
        {
          id: "snoozed",
          status: "snoozed",
          snoozedUntil: "2099-01-04T09:00:00.000Z",
          assignee: null,
          team: null,
          labels: [{ slug: "refund" }, { slug: "visit" }],
        },
        {
          id: "with-a-team",
          status: "pending",
          snoozedUntil: null,
          assignee: null,
          team: { name: "Gift support" },
          labels: [],
        },
      ],
    });
  });

  it("asks for the caller's organization, any status and no filter unless one is given", async () => {
    await read();
    await read("?status=all&inboxId=&label=&q=%20%20");

    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[0]).toMatchObject({
      p_tenant_id: TENANT,
      p_status: null,
      p_inbox_id: null,
      p_label_slugs: null,
      p_term: null,
      p_after_updated_at: null,
      p_after_id: null,
    });
  });

  it("gives every filter to the database, so they apply before the page and the total", async () => {
    await read(
      "?status=snoozed&inboxId=gifts&label=refund&label=visit,home&q=%20Quiñones%20",
    );

    expect(calls).toMatchObject([
      {
        p_status: "snoozed",
        p_inbox_id: "gifts",
        p_label_slugs: ["refund", "visit,home"],
        p_term: "Quiñones",
      },
    ]);
  });

  it("walks a long queue whose conversations all changed at one moment, each once and with one total", async () => {
    queue = Array.from({ length: 250 }, (_, index) =>
      stored(`conversation-${String(index).padStart(3, "0")}`),
    );

    const first = await read();
    const second = await read(`?cursor=${first.nextCursor}`);
    const third = await read(`?cursor=${second.nextCursor}`);

    expect(
      [first, second, third].flatMap(({ conversations }) =>
        conversations.map(({ id }) => id),
      ),
    ).toEqual(queue.map(({ id }) => id));
    expect([first, second, third].map(({ total }) => total)).toEqual([
      250, 250, 250,
    ]);
    expect(third.nextCursor).toBeNull();
    expect(calls.slice(1).map((call) => call.p_after_updated_at)).toEqual([
      SAME_MOMENT,
      SAME_MOMENT,
    ]);
  });

  it("offers no further page when the last one is exactly full", async () => {
    queue = Array.from({ length: 200 }, (_, index) => stored(`c-${index}`));

    const first = await read();
    const second = await read(`?cursor=${first.nextCursor}`);

    expect(second.conversations).toHaveLength(100);
    expect(second.nextCursor).toBeNull();
  });

  it.each([
    ["text that is no cursor", "cursor=zzz"],
    [
      "a cursor without a time",
      `cursor=${Buffer.from('{"id":"c-1"}').toString("base64url")}`,
    ],
    [
      "a cursor with a made-up time",
      `cursor=${Buffer.from('{"updatedAt":"soon","id":"c-1"}').toString("base64url")}`,
    ],
    ["an unknown status", "status=closed"],
  ])("refuses %s before it reads anything", async (_case, search) => {
    const response = await ask(`?${search}`);

    expect(response.status).toBe(422);
    expect(calls).toEqual([]);
  });

  it.each([
    [
      "the database fails",
      () => Response.json({ message: "down" }, { status: 503 }),
      500,
    ],
    ["the database answers nothing", () => Response.json([]), 500],
    [
      "row security refuses the read",
      () =>
        Response.json({ code: "42501", message: "denied" }, { status: 403 }),
      403,
    ],
  ])("never says there is no work when %s", async (_case, response, status) => {
    answer = response;

    const refused = await ask();

    expect(refused.status).toBe(status);
    const body: unknown = await refused.json();
    expect(body).toHaveProperty("error");
    expect(body).not.toHaveProperty("total");
    expect(body).not.toHaveProperty("conversations");
  });

  it.each([
    ["a caller who is signed out", null, 401],
    ["a donor", "donor", 403],
  ] as const)(
    "refuses %s without reading",
    async (_case, membershipRole, status) => {
      getAuthContextMock.mockResolvedValue({
        userId: membershipRole && "auth-user-donor",
        email: null,
        tenantId: membershipRole && TENANT,
        role: membershipRole,
        assignment: null,
        memberships: membershipRole
          ? membershipsForRole(membershipRole, TENANT)
          : [],
        profileId: null,
        isAuthenticated: membershipRole !== null,
      });

      const response = await ask();

      expect(response.status).toBe(status);
      expect(calls).toEqual([]);
    },
  );
});
