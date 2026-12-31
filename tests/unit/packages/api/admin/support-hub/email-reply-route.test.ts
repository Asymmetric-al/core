import { offlineRequests } from "../staff-requests";
import { afterEach, aroundEach, describe, expect, it, vi } from "vitest";

import type { getAuthContext } from "@asym/auth/context";
import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";

import {
  GET,
  PATCH,
  POST,
} from "../../../../../../apps/admin/app/api/admin/support/conversations/[id]/email-reply/route";
import { SUPPORT_HUB_DEMO_TENANT_ID } from "../../../../../../packages/api/src/admin/support-hub/adapter/fixtures";
import { inMemorySupportHubAdapter } from "../../../../../../packages/api/src/admin/support-hub/adapter";
import { runWithSupportRouteServices } from "../../../../../../packages/api/src/admin/support-hub/route-services";
import { MAX_REPLY_REQUEST_BYTES } from "../../../../../../packages/api/src/admin/support-hub/schemas";
import { membershipsForRole } from "../../../../../fixtures/auth-memberships";

const requests: string[] = [];

const readAuth = vi.fn<typeof getAuthContext>(async () => ({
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
  memberships: membershipsForRole("admin", SUPPORT_HUB_DEMO_TENANT_ID),
  profileId: "profile-admin",
  isAuthenticated: true,
}));

aroundEach(async (run) => {
  await runWithSupportRouteServices(
    { readAuth, adapter: inMemorySupportHubAdapter },
    run,
  );
});

offlineRequests(async (input) => {
  requests.push(String(input instanceof Request ? input.url : input));

  throw new Error("The database was asked");
});

afterEach(() => {
  requests.length = 0;
});

const context = { params: Promise.resolve({ id: "conversation-1" }) };
const DRAFT = "0a000000-0000-4000-8000-000000000001";

const call = (method?: "PATCH" | "POST", body?: string) =>
  new Request(
    "https://admin.example.test/api/admin/support/conversations/conversation-1/email-reply",
    {
      headers: {
        "content-type": "application/json",
        cookie: "__Host-sb-127-auth-token=session",
        authorization: "Bearer fixture",
      },
      ...(method && { method, body }),
    },
  );

const save = (text: string) =>
  JSON.stringify({
    draftId: DRAFT,
    revision: 0,
    answersMessageId: null,
    messagesSeen: 0,
    fingerprint: "f".repeat(64),
    to: null,
    body: { type: "doc", content: [{ type: "paragraph", text }] },
    withSignature: true,
  });

const send = JSON.stringify({
  draftId: DRAFT,
  revision: 1,
  digest: "a".repeat(64),
  to: "jane@writer.example.test",
});

describe("the email reply of a Support conversation", () => {
  it("says that replies stay in Support Hub while the switch is off", async () => {
    const answer = await GET(call(), context);

    expect(answer.status).toBe(200);
    await expect(answer.json()).resolves.toEqual({ enabled: false });
    expect(requests).toEqual([]);
  });

  it("saves and sends nothing while the switch is off", async () => {
    for (const answer of [
      await PATCH(call("PATCH", save("Hello")), context),
      await POST(call("POST", send), context),
    ]) {
      expect(answer.status).toBe(409);
      expect(answer.headers.get(ROUTE_REFUSAL_HEADER)).toBe("1");
      await expect(answer.json()).resolves.toEqual({
        code: "sending_off",
        error: "Replies by email are not switched on.",
      });
    }

    expect(requests).toEqual([]);
  });

  it("refuses a body over the limit before it checks a word of it", async () => {
    const long = save("a".repeat(MAX_REPLY_REQUEST_BYTES));

    for (const answer of [
      await PATCH(call("PATCH", long), context),
      await POST(call("POST", long), context),
    ]) {
      expect(answer.status).toBe(413);
    }

    expect(requests).toEqual([]);
  });

  it("refuses what is not a draft or a reviewed reply", async () => {
    const unread = await PATCH(call("PATCH", send), context);

    const reviewed = { draftId: DRAFT, revision: 1, digest: "a".repeat(64) };

    const unreviewed = await POST(
      call(
        "POST",
        JSON.stringify({
          ...reviewed,
          digest: undefined,
          to: "jane@writer.example.test",
        }),
      ),
      context,
    );

    const toNobody = await POST(
      call("POST", JSON.stringify(reviewed)),
      context,
    );

    expect([unread.status, unreviewed.status, toNobody.status]).toEqual([
      422, 422, 422,
    ]);
    expect(requests).toEqual([]);
  });
});
