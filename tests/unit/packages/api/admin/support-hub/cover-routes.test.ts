import { ROUTE_REFUSAL_HEADER } from "@asym/database/request-scope-headers";
import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it, test, vi } from "vitest";

import { PATCH as setAgent } from "../../../../../../apps/admin/app/api/admin/support/agents/route";
import { PATCH as setCover } from "../../../../../../apps/admin/app/api/admin/support/inboxes/[id]/cover/route";
import { GET as readCover } from "../../../../../../apps/admin/app/api/admin/support/inboxes/cover/route";
import { administrator, TENANT } from "../organization-funds-fixture";
import { staffRequests } from "../staff-requests";

const REQUEST = "5d0a7a0c-52c5-4f0e-9f0e-0f2d8d5f3a11";
const SEEDED_PERSON = "55555555-5555-5555-5555-555555555555";

const stored = {
  inboxes: [
    { id: "help", name: "Help", people: [{ id: SEEDED_PERSON, name: "Ana" }] },
  ],
  agents: ["agent-ana"],
  staff: [
    {
      id: SEEDED_PERSON,
      name: "Ana",
      email: "ana@example.test",
      isAgent: true,
    },
  ],
};

const command = vi.fn<(name: string, input: unknown) => Response>();

const staff = staffRequests("support-cover", async (url, request) =>
  command(url.pathname.slice("/rest/v1/rpc/".length), await request.json()),
);

function send(body?: JsonObject) {
  return new Request("https://admin.example.test/api/admin/support", {
    method: body ? "PATCH" : "GET",
    headers: { ...staff.headers(), "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

beforeEach(() => {
  staff.select(administrator);
  command.mockReset();
});

describe.each([
  {
    route: "who is a support agent",
    name: "set_support_agent",
    write: () =>
      setAgent(
        send({ requestId: REQUEST, userId: SEEDED_PERSON, isAgent: true }),
      ),
    input: { p_user_id: SEEDED_PERSON, p_active: true },
    failure: "Failed to change this support agent.",
    refusal: {
      outcome: "incomplete",
      code: "agent_incomplete",
      error:
        "This person has no name or no email address that Support Hub may show, so they can’t answer anyone.",
    },
  },
  {
    route: "who covers an inbox",
    name: "set_support_inbox_cover",
    write: () =>
      setCover(
        send({
          requestId: REQUEST,
          userIds: [SEEDED_PERSON],
          expectedUserIds: [],
        }),
        { params: Promise.resolve({ id: "help" }) },
      ),
    input: {
      p_inbox_id: "help",
      p_user_ids: [SEEDED_PERSON],
      p_expected_user_ids: [],
    },
    failure: "Failed to save who covers this inbox.",
    refusal: {
      outcome: "changed",
      code: "cover_changed",
      error:
        "Somebody else changed who covers this inbox. Look at it again, then save.",
    },
  },
])("saving $route", ({ name, write, input, failure, refusal }) => {
  it("takes anybody by the ID Core gave them, with one command", async () => {
    command.mockReturnValueOnce(Response.json({ ...stored, outcome: "saved" }));

    const response = await write();

    await expect(response.json()).resolves.toMatchObject(stored);
    expect(response.status).toBe(200);
    expect(command).toHaveBeenCalledExactlyOnceWith(name, {
      p_tenant_id: TENANT,
      p_request_id: REQUEST,
      ...input,
    });
  });

  it("says why nothing was saved", async () => {
    command.mockReturnValueOnce(Response.json({ outcome: refusal.outcome }));

    const response = await write();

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
    [
      "an answer without the inboxes",
      () => Response.json({ outcome: "saved" }),
    ],
  ])("leaves the change unconfirmed after %s", async (_, answer) => {
    command.mockReturnValueOnce(answer());

    const response = await write();

    expect(response.status).toBe(500);
    expect(response.headers.has(ROUTE_REFUSAL_HEADER)).toBe(false);
    await expect(response.json()).resolves.toEqual({ error: failure });
  });
});

test("never shows an unreadable list of inboxes as an empty one", async () => {
  command.mockReturnValueOnce(new Response(null, { status: 204 }));

  const response = await readCover(send());

  expect(command).toHaveBeenCalledExactlyOnceWith("read_support_cover", {
    p_tenant_id: TENANT,
  });
  expect(response.status).toBe(500);
  await expect(response.json()).resolves.toEqual({
    error: "Failed to load who covers the inboxes.",
  });
});
