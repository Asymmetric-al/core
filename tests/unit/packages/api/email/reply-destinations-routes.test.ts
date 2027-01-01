import type { Json, JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { POST as confirmMailbox } from "../../../../../apps/admin/app/api/email/reply-destinations/mailbox-checks/[id]/confirm/route";
import { POST as startMailbox } from "../../../../../apps/admin/app/api/email/reply-destinations/mailbox-checks/route";
import { POST as acceptRoute } from "../../../../../apps/admin/app/api/email/reply-destinations/route-checks/[id]/accept/route";
import { POST as startRoute } from "../../../../../apps/admin/app/api/email/reply-destinations/route-checks/route";
import { GET as read } from "../../../../../apps/admin/app/api/email/reply-destinations/route";
import {
  replyDestinationsSchema,
  routeAcceptedSchema,
} from "../../../../../packages/api/src/email/reply-destination-answers";
import { administrator, rpcFetch } from "../admin/organization-funds-fixture";
import type { Caller } from "../admin/organization-funds-fixture";

const SETUP = "0a000000-0000-4000-8000-000000000001";
const CHECK = "0b000000-0000-4000-8000-000000000001";
const REQUEST = "0c000000-0000-4000-8000-000000000001";
const PERSON = "0d000000-0000-4000-8000-000000000001";
const LATER = "2026-12-29T10:15:00.000000+00:00";
const TENANT = administrator.tenantId;

const answerSchema = z.record(z.string(), z.json());

type Answer = { data: Json; error: JsonObject | null };

const rpc = vi.fn<(name: string, args: JsonObject) => Promise<Answer>>();

const NOTHING = { mailboxes: [], check: null };

const ROUTE = {
  id: CHECK,
  generation: 3,
  reference: "TEST-0A1B2C3D",
  public_address: "Help@public.example.test",
  mailbox: "j•••@outside.example.test",
  mailbox_label: null,
  expires_at: LATER,
  again_at: LATER,
  written: true,
  open: true,
  ended_reason: null,
  mail_status: "sent",
  mail_problem: null,
  new_message_at: LATER,
  new_message_problem: null,
  reply_at: null,
  reply_problem: "automatic",
  other_sender_at: null,
  unmet: ["reply_missing"],
  accepted_at: null,
  monitored_by: null,
};

const database = (
  answers: Record<string, Json>,
  proof: string | null = "password",
) => {
  rpc.mockImplementation(async (name) => {
    const data =
      name === "check_staff_session"
        ? {
            state: "active",
            user_id: administrator.userId,
            session_id: CHECK,
            proof,
          }
        : answers[name];

    if (data === undefined) {
      throw new Error(`Unexpected command ${name}`);
    }

    return { data, error: null };
  });
};

const commands = () =>
  rpc.mock.calls.filter(([name]) => name !== "check_staff_session");

type Handler = typeof read;

const ask = async (
  handler: Handler,
  {
    body,
    query = "",
    checkId = CHECK,
    caller = administrator,
  }: {
    body?: JsonObject;
    query?: string;
    checkId?: string;
    caller?: Caller;
  } = {},
) => {
  vi.stubGlobal("fetch", rpcFetch(caller, rpc));

  const response = await handler(
    new NextRequest(
      `https://admin.example.test/api/email/reply-destinations${query}`,
      {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: "Bearer fixture",
          "x-asym-role-class": caller.role,
          "content-type": "application/json",
          "sec-fetch-site": "same-origin",
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      },
    ),
    { params: Promise.resolve({ id: checkId }) },
  );

  return {
    status: response.status,
    cache: response.headers.get("cache-control"),
    body: answerSchema.parse(await response.json()),
  };
};

const ROUTE_REQUEST = {
  requestId: REQUEST,
  setupId: SETUP,
  generation: 3,
  testMailboxId: PERSON,
};

const CHANGES = [
  [
    "asking for a code",
    startMailbox,
    { requestId: REQUEST, mailbox: "jane@outside.example.test", label: null },
  ],
  ["typing the code", confirmMailbox, { code: "ASYM-0000-0000-0000-0000" }],
  ["asking for a test message", startRoute, ROUTE_REQUEST],
  [
    "accepting the address",
    acceptRoute,
    { requestId: REQUEST, monitoredBy: PERSON },
  ],
] as const;

describe("reply destination routes (AL-1806)", () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("reading", () => {
    it("answers what the organization has proved, for the browser only", async () => {
      database({ read_reply_mailboxes: NOTHING });

      await expect(ask(read)).resolves.toStrictEqual({
        status: 200,
        cache: "private, no-store",
        body: { enabled: false, mailboxes: [], check: null, route: null },
      });
      expect(commands()).toStrictEqual([
        ["read_reply_mailboxes", { p_tenant_id: TENANT }],
      ]);
    });

    it("adds the test of the address that the page is about", async () => {
      database({
        read_reply_mailboxes: NOTHING,
        read_reply_route_check: ROUTE,
      });

      const { status, body } = await ask(read, { query: `?setupId=${SETUP}` });

      expect(status).toBe(200);
      expect(replyDestinationsSchema.parse(body).route).toMatchObject({
        id: CHECK,
        generation: 3,
        state: "open",
        publicAddress: "Help@public.example.test",
        mail: "sent",
        newMessage: { arrivedAt: LATER, problem: null },
        reply: {
          arrivedAt: null,
          problem:
            "The last message looked automatic. Send one that you write yourself.",
        },
        unmet: [{ code: "reply_missing" }],
      });
      expect(commands()).toContainEqual([
        "read_reply_route_check",
        { p_tenant_id: TENANT, p_setup_id: SETUP },
      ]);
    });

    it("asks nothing for something that is no setup", async () => {
      database({});

      await expect(ask(read, { query: "?setupId=all" })).resolves.toMatchObject(
        { status: 400, body: { code: "invalid" } },
      );
      expect(commands()).toStrictEqual([]);
    });

    it("needs no fresh password", async () => {
      database({ read_reply_mailboxes: NOTHING }, null);

      await expect(ask(read)).resolves.toMatchObject({ status: 200 });
    });
  });

  describe.each(CHANGES)("%s", (_name, handler, body) => {
    it("needs a password from the last minutes", async () => {
      database({}, null);

      await expect(ask(handler, { body })).resolves.toMatchObject({
        status: 403,
        body: { code: "FRESH_PROOF_REQUIRED" },
      });
      expect(commands()).toStrictEqual([]);
    });

    it("takes a small request only", async () => {
      database({});

      await expect(
        ask(handler, { body: { ...body, more: "x".repeat(4096) } }),
      ).resolves.toMatchObject({ status: 413 });
      expect(commands()).toStrictEqual([]);
    });

    it("refuses a request with something else in it", async () => {
      database({});

      await expect(
        ask(handler, { body: { ...body, to: "all@example.test" } }),
      ).resolves.toMatchObject({ status: 400, body: { code: "invalid" } });
      expect(commands()).toStrictEqual([]);
    });
  });

  it.each([["reading", read, undefined], ...CHANGES] as const)(
    "%s is for tenant administrators only",
    async (_name, handler, body) => {
      database({});

      const others: Caller[] = [
        { ...administrator, isTenantAdmin: false },
        {
          ...administrator,
          role: "missionary",
          staffRole: null,
          isTenantAdmin: false,
        },
        {
          ...administrator,
          role: "donor",
          staffRole: null,
          isTenantAdmin: false,
        },
      ];

      for (const caller of others) {
        await expect(ask(handler, { body, caller })).resolves.toMatchObject({
          status: 403,
        });
      }

      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["a code", startMailbox, CHANGES[0][2]],
    ["a test message", startRoute, ROUTE_REQUEST],
  ] as const)(
    "sends nobody %s while the switch is off",
    async (_name, handler, body) => {
      database({});

      await expect(ask(handler, { body })).resolves.toMatchObject({
        status: 409,
        body: { code: "sending_off" },
      });
      expect(commands()).toStrictEqual([]);
    },
  );

  it.each([
    ["the code", confirmMailbox, CHANGES[1][2]],
    ["the address", acceptRoute, CHANGES[3][2]],
  ] as const)(
    "finds no check for %s under a name that is none",
    async (_name, handler, body) => {
      database({});

      await expect(
        ask(handler, { body, checkId: "latest" }),
      ).resolves.toMatchObject({ status: 404, body: { code: "not_found" } });
      expect(commands()).toStrictEqual([]);
    },
  );

  it("accepts an address as the person who asks, and says what is missing", async () => {
    database({
      accept_reply_route_check: { outcome: "unmet", unmet: ["reply_missing"] },
    });

    const { status, cache, body } = await ask(acceptRoute, {
      body: { requestId: REQUEST, monitoredBy: PERSON },
    });

    expect({ status, cache }).toStrictEqual({
      status: 200,
      cache: "private, no-store",
    });
    expect(routeAcceptedSchema.parse(body)).toStrictEqual({
      outcome: "unmet",
      unmet: [
        { code: "reply_missing", message: "The reply hasn’t arrived yet." },
      ],
    });
    expect(commands()).toStrictEqual([
      [
        "accept_reply_route_check",
        {
          p_tenant_id: TENANT,
          p_request_id: REQUEST,
          p_check_id: CHECK,
          p_monitored_by: PERSON,
        },
      ],
    ]);
  });
});
