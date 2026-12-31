import { afterEach, describe, expect, it, vi } from "vitest";

import type { getAuthContext } from "@asym/auth/context";
import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";

import { membershipsForRole } from "../../../../../fixtures/auth-memberships";

const TENANT = "0a000000-0000-4000-8000-000000000001";

const readAuth = async (): ReturnType<typeof getAuthContext> => ({
  userId: "auth-user-admin",
  email: "ana@staff.example.test",
  tenantId: TENANT,
  role: "admin",
  assignment: {
    assignmentId: "00000000-0000-4000-8000-000000000001",
    tenantId: TENANT,
    userId: "auth-user-admin",
    membershipRole: "staff",
    staffRole: "development",
    isTenantAdmin: true,
    revision: "1",
  },
  memberships: membershipsForRole("admin", TENANT),
  profileId: "profile-admin",
  isAuthenticated: true,
});

async function record(value: string | undefined, mode: "send" | "draft") {
  const commands: string[] = [];

  vi.resetModules();
  vi.stubEnv("SUPPORT_REPLY_SENDING_ENABLED", value);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    commands.push(new URL(new Request(input).url).pathname);

    return Response.json(
      { code: "XX000", message: "stopped" },
      { status: 400 },
    );
  });

  const { POST } =
    await import("../../../../../../apps/admin/app/api/admin/support/conversations/[id]/replies/route");

  const { runWithSupportRouteServices, supportRouteServices } =
    await import("../../../../../../packages/api/src/admin/support-hub/route-services");

  const answer = await runWithSupportRouteServices(
    { ...supportRouteServices(), readAuth },
    () =>
      POST(
        new Request(
          "https://admin.example.test/api/admin/support/conversations/conversation-1/replies",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: "__Host-sb-127-auth-token=session",
              authorization: "Bearer fixture",
            },
            body: JSON.stringify({
              conversationId: "conversation-1",
              mode,
              payload: { json: null, html: "<p>Hello</p>", text: "Hello" },
            }),
          },
        ),
        { params: Promise.resolve({ id: "conversation-1" }) },
      ),
  );

  return { answer, commands };
}

describe("a reply that is only recorded in Support Hub", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(["send", "draft"] as const)(
    "is refused and not stored while replies go out by email (%s)",
    async (mode) => {
      const { answer, commands } = await record("true", mode);

      expect(answer.status).toBe(409);
      expect(answer.headers.get(ROUTE_REFUSAL_HEADER)).toBe("1");
      await expect(answer.json()).resolves.toEqual({
        code: "sending_on",
        error:
          "Replies now go out by email, so this one was not stored and not sent. Copy your words, load this page again and send the reply from there.",
      });
      expect(commands).toEqual([]);
    },
  );

  it.each([undefined, "false"])(
    "is still stored while the switch is %s",
    async (value) => {
      const { commands } = await record(value, "send");

      expect(commands).toContain("/rest/v1/rpc/support_send_reply");
    },
  );
});
