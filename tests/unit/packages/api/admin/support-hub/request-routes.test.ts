import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import type { JsonObject } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import { administrator, TENANT } from "../organization-funds-fixture";
import { staffRequests } from "../staff-requests";

const REQUEST = "5d0a7a0c-52c5-4f0e-9f0e-0f2d8d5f3a11";
const SEEDED_PERSON = "55555555-5555-5555-5555-555555555555";

const command = vi.fn<(name: string, input: unknown) => Response>();

const staff = staffRequests("support-request", async (url, request) =>
  command(url.pathname.slice("/rest/v1/rpc/".length), await request.json()),
);

const ROUTES = {
  inboxes: () =>
    import("../../../../../../apps/admin/app/api/admin/support/inboxes/route"),
  requests: () =>
    import("../../../../../../apps/admin/app/api/admin/support/requests/route"),
};

interface Added {
  what: string;
  route: keyof typeof ROUTES;
  body: JsonObject;
  name: string;
  input: JsonObject;
  done: JsonObject;
  answer: JsonObject;
  failure: string;
  refusal: { outcome: string; code: string; error: string };
}

async function post(
  route: keyof typeof ROUTES,
  body: JsonObject,
  requestsOn: "true" | "false" = "true",
) {
  vi.resetModules();
  vi.stubEnv("SUPPORT_REQUESTS_ENABLED", requestsOn);
  const { POST } = await ROUTES[route]();

  return await POST(
    new Request("https://admin.example.test/api/admin/support", {
      method: "POST",
      headers: { ...staff.headers(), "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  staff.select(administrator);
  command.mockReset();
});

afterEach(() => vi.unstubAllEnvs());

describe.each<Added>([
  {
    what: "an inbox without an address",
    route: "inboxes",
    body: {
      requestId: REQUEST,
      name: " Phone calls ",
      userIds: [SEEDED_PERSON],
    },
    name: "create_support_inbox",
    input: { p_name: "Phone calls", p_user_ids: [SEEDED_PERSON] },
    done: {
      outcome: "saved",
      inboxes: [
        {
          id: "phone",
          name: "Phone calls",
          people: [{ id: SEEDED_PERSON, name: "Ana" }],
        },
      ],
      agents: ["agent-ana"],
      staff: [],
    },
    answer: { inboxes: [{ id: "phone" }], takesRequests: true },
    failure: "Failed to add this inbox.",
    refusal: {
      outcome: "name_taken",
      code: "inbox_name_taken",
      error: "There is already an inbox with this name.",
    },
  },
  {
    what: "a request made by phone",
    route: "requests",
    body: {
      requestId: REQUEST,
      inboxId: "phone",
      channel: "phone",
      title: " A receipt ",
      account: "Wants a receipt for last year.",
      personName: null,
      callback: "+1 555 0100",
      receivedAt: null,
      receivedOn: "2026-12-28",
    },
    name: "record_support_request",
    input: {
      p_inbox_id: "phone",
      p_channel: "phone",
      p_title: "A receipt",
      p_details: "Wants a receipt for last year.",
      p_person_name: null,
      p_callback: "+1 555 0100",
      p_received_at: null,
      p_received_on: "2026-12-28",
    },
    done: { outcome: "recorded", conversationId: "conversation-1" },
    answer: { conversationId: "conversation-1" },
    failure: "Failed to record this request.",
    refusal: {
      outcome: "inbox_uncovered",
      code: "request_inbox_uncovered",
      error:
        "Nobody covers this inbox. Choose another one, or ask an administrator to choose who covers it.",
    },
  },
])(
  "adding $what",
  ({ route, body, name, input, done, answer, failure, refusal }) => {
    it("is one command", async () => {
      command.mockReturnValueOnce(Response.json(done));

      const response = await post(route, body);

      await expect(response.json()).resolves.toMatchObject(answer);
      expect(response.status).toBe(200);
      expect(command).toHaveBeenCalledExactlyOnceWith(name, {
        p_tenant_id: TENANT,
        p_request_id: REQUEST,
        ...input,
      });
    });

    it("says why nothing was added", async () => {
      command.mockReturnValueOnce(Response.json({ outcome: refusal.outcome }));

      const response = await post(route, body);

      expect(response.status).toBe(409);
      expect(response.headers.has(ROUTE_REFUSAL_HEADER)).toBe(true);
      await expect(response.json()).resolves.toEqual({
        code: refusal.code,
        error: refusal.error,
      });
    });

    it.each([
      ["no answer", () => new Response(null, { status: 204 })],
      [
        "an outcome this release does not know",
        () => Response.json({ outcome: "later" }),
      ],
    ])("leaves it unconfirmed after %s", async (_, unreadable) => {
      command.mockReturnValueOnce(unreadable());

      const response = await post(route, body);

      expect(response.status).toBe(500);
      expect(response.headers.has(ROUTE_REFUSAL_HEADER)).toBe(false);
      await expect(response.json()).resolves.toEqual({ error: failure });
    });

    it("adds nothing while requests are switched off", async () => {
      const response = await post(route, body, "false");

      expect(response.status).toBe(409);
      expect(response.headers.has(ROUTE_REFUSAL_HEADER)).toBe(true);
      await expect(response.json()).resolves.toEqual({
        code: "requests_off",
        error: "Support Hub can’t record requests yet.",
      });
      expect(command).not.toHaveBeenCalled();
    });
  },
);

test("adds an inbox for an email address while only addresses are switched on", async () => {
  vi.stubEnv("SUPPORT_ADDRESS_SETUP_ENABLED", "true");
  command.mockReturnValueOnce(
    Response.json({
      outcome: "saved",
      inboxes: [{ id: "care", name: "Care", people: [] }],
      agents: [],
      staff: [],
    }),
  );

  const response = await post(
    "inboxes",
    { requestId: REQUEST, name: "Care", userIds: [SEEDED_PERSON] },
    "false",
  );

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({
    inboxes: [{ id: "care" }],
    takesRequests: false,
  });
});
