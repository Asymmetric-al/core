import { offlineRequests } from "../staff-requests";
import {
  aroundEach,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { membershipsForRole } from "../../../../../fixtures/auth-memberships";
import { SUPPORT_HUB_DEMO_TENANT_ID } from "../../../../../../packages/api/src/admin/support-hub/adapter/fixtures";
import {
  __resetInMemorySupportHubStore,
  inMemorySupportHubAdapter,
} from "../../../../../../packages/api/src/admin/support-hub/adapter";
import { POST } from "../../../../../../apps/admin/app/api/admin/support/conversations/[id]/run-macro/route";

import type { getAuthContext } from "@asym/auth/context";
import { runWithSupportRouteServices } from "../../../../../../packages/api/src/admin/support-hub/route-services";

const getAuthContextMock = vi.fn<typeof getAuthContext>();

aroundEach(async (run) => {
  await runWithSupportRouteServices(
    { readAuth: getAuthContextMock, adapter: inMemorySupportHubAdapter },
    run,
  );
});

offlineRequests(async () => {
  throw new Error("Unexpected Support Hub request");
});

beforeEach(() => {
  __resetInMemorySupportHubStore();
  getAuthContextMock.mockResolvedValue({
    userId: "auth-user-admin",
    email: "admin@givehope.org",
    tenantId: SUPPORT_HUB_DEMO_TENANT_ID,
    role: "admin",
    assignment: {
      assignmentId: "00000000-0000-4000-8000-000000000001",
      tenantId: SUPPORT_HUB_DEMO_TENANT_ID,
      userId: "auth-user-admin",
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: true,
      revision: "1",
    },
    // AL-2675: the tenant administrator is the flagged staff row.
    memberships: membershipsForRole("admin", SUPPORT_HUB_DEMO_TENANT_ID),
    profileId: "profile-admin",
    isAuthenticated: true,
  });
});

afterEach(() => {
  __resetInMemorySupportHubStore();

  getAuthContextMock.mockReset();
});

describe("POST /api/admin/support/conversations/[id]/run-macro", () => {
  it("ignores spoofed authorAgentId and attributes notes to the authenticated agent", async () => {
    const [conversation] = await inMemorySupportHubAdapter.conversations.list(
      {},
    );

    if (!conversation) {
      throw new Error("seed missing");
    }

    const macro = await inMemorySupportHubAdapter.macros.save({
      name: "Add internal note",
      description: null,
      ownerAgentId: null,
      actions: [
        {
          kind: "add_private_note",
          bodyText: "Server-side attribution check.",
        },
      ],
    });

    const response = await POST(
      new Request(
        `https://admin.example.test/api/admin/support/conversations/${conversation.id}/run-macro`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: "__Host-sb-127-auth-token=session",
            authorization: "Bearer fixture",
          },
          body: JSON.stringify({
            conversationId: conversation.id,
            macroId: macro.id,
            authorAgentId: "agent-rachel-kim",
          }),
        },
      ),
      { params: Promise.resolve({ id: conversation.id }) },
    );

    expect(response.status).toBe(200);

    const messages = await inMemorySupportHubAdapter.conversations.listMessages(
      conversation.id,
    );

    const note = messages.find((message) =>
      message.body.text.includes("Server-side attribution check."),
    );

    expect(note?.author.name).toBe("Emily Thompson");
    expect(note?.author.name).not.toBe("Rachel Kim");
  });
});
