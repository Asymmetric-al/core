import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { membershipsForRole } from "../../../../../fixtures/auth-memberships";

const getAuthContextMock = vi.hoisted(() => vi.fn());

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  getAuthContext: getAuthContextMock,
}));

vi.mock(
  "../../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: vi.fn(async () => ({})),
  }),
);

vi.mock(
  "../../../../../../packages/api/src/admin/support-hub/adapter",
  async () => {
    const actual = await vi.importActual<
      typeof import("../../../../../../packages/api/src/admin/support-hub/adapter")
    >("../../../../../../packages/api/src/admin/support-hub/adapter");

    return {
      ...actual,
      supportHubAdapter: actual.inMemorySupportHubAdapter,
    };
  },
);

import { SUPPORT_HUB_DEMO_TENANT_ID } from "../../../../../../packages/api/src/admin/support-hub/adapter/fixtures";
import {
  __resetInMemorySupportHubStore,
  inMemorySupportHubAdapter,
} from "../../../../../../packages/api/src/admin/support-hub/adapter";
import { POST } from "../../../../../../apps/admin/app/api/admin/support/conversations/[id]/run-macro/route";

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
      staffRole: "operations",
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
  vi.clearAllMocks();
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
