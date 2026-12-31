import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  GET,
  POST,
} from "../../../../packages/api/src/field-accounts/support-updates";
import { administrator } from "./admin/organization-funds-fixture";
import { staffRequests, staffRpc } from "./admin/staff-requests";

const ROUTE =
  "https://admin.example.test/api/admin/field-accounts/support-updates";

const SUPPORT = "aaaaaaaa-0000-4000-8000-000000000001";
const LOGIN = "aaaaaaaa-0000-4000-8000-000000000002";
const COMMAND = "aaaaaaaa-0000-4000-8000-000000000003";
const WHEN = "2026-12-23T10:05:00Z";
const SECRET = "a private detail";
const ANY_ID: unknown = expect.stringMatching(/^[0-9a-f-]{36}$/u);
const TRY_AGAIN: unknown = expect.stringContaining("try again");

const rpc =
  vi.fn<
    (
      name: string,
      args: JsonObject,
    ) => Promise<{ data: JsonObject | null; error: JsonObject | null }>
  >();

const staff = staffRequests(
  "caller-token",
  async (url, request) =>
    await staffRpc(
      url,
      request,
      administrator.userId,
      administrator.tenantId,
      rpc,
    ),
);

const answers = (data: JsonObject) =>
  rpc.mockResolvedValue({ data, error: null });

const fails = (error: JsonObject) =>
  rpc.mockResolvedValue({
    data: null,
    error: { message: SECRET, details: null, hint: null, ...error },
  });

const read = (query = `?supportAssignmentId=${SUPPORT}`) =>
  GET(new NextRequest(`${ROUTE}${query}`, { headers: staff.headers() }));

const change = {
  supportAssignmentId: SUPPORT,
  membershipId: LOGIN,
  expectedVersion: 2,
  updates: {
    gift: { inApp: true, email: false },
    giftReversal: { inApp: false, email: true },
  },
  commandId: COMMAND,
};

const save = (more: JsonObject = {}, query = "") =>
  POST(
    new NextRequest(`${ROUTE}${query}`, {
      method: "POST",
      headers: { ...staff.headers(), "content-type": "application/json" },
      body: JSON.stringify({ ...change, ...more }),
    }),
  );

const NONE = {
  gift_in_app: false,
  gift_email: false,
  gift_reversal_in_app: false,
  gift_reversal_email: false,
};

const found = (more: JsonObject = {}) => ({
  outcome: "found",
  offered: { ...NONE, gift_in_app: true },
  choices: [
    {
      membership_id: LOGIN,
      version: 2,
      ...NONE,
      gift_reversal_email: true,
      changed_at: WHEN,
      recorded_by: SECRET,
    },
  ],
  observed_at: WHEN,
  donor: SECRET,
  ...more,
});

beforeEach(() => {
  rpc.mockReset();
  staff.select(administrator);
});

describe("AL-1139: reading which updates people get", () => {
  it("answers what is offered and what is chosen for each login, and lets nobody keep it", async () => {
    answers(found());
    const response = await read();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toStrictEqual({
      offered: {
        gift: { inApp: true, email: false },
        giftReversal: { inApp: false, email: false },
      },
      choices: [
        {
          membershipId: LOGIN,
          version: 2,
          updates: {
            gift: { inApp: false, email: false },
            giftReversal: { inApp: false, email: true },
          },
          changedAt: WHEN,
        },
      ],
      observedAt: WHEN,
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("read_field_support_updates", {
      p_tenant_id: administrator.tenantId,
      p_support_id: SUPPORT,
    });
  });

  it("gives an account elsewhere and a lost right the same answer as one that doesn’t exist", async () => {
    answers({ outcome: "not_found" });
    const missing = await read();
    fails({ code: "42501" });
    const refused = await read();
    expect([missing.status, refused.status]).toEqual([404, 404]);

    const answer = {
      code: "not_permitted_or_not_found",
      error:
        "This support assignment or sign-in wasn’t found. Use Refresh, then try again.",
      requestId: ANY_ID,
    };

    await expect(missing.json()).resolves.toEqual(answer);
    await expect(refused.json()).resolves.toEqual(answer);
  });

  it("passes on the question who is there instead of calling the account missing", async () => {
    fails({ code: "42501", hint: "FRESH_PROOF_REQUIRED" });
    const response = await read();
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      code: "FRESH_PROOF_REQUIRED",
    });
  });

  it.each([
    "",
    "?supportAssignmentId=east",
    `?supportAssignmentId=${SUPPORT}&supportAssignmentId=${SUPPORT}`,
    `?supportAssignmentId=${SUPPORT}&tenantId=${LOGIN}`,
  ])("asks the database nothing for %j", async (query) => {
    const response = await read(query);
    expect(response.status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["an outcome it doesn’t know", { outcome: "partial" }],
    ["no word on what is offered", { offered: null }],
    [
      "a choice without a channel",
      {
        choices: [
          {
            membership_id: LOGIN,
            version: 1,
            gift_in_app: true,
            changed_at: WHEN,
          },
        ],
      },
    ],
    [
      "a login that isn’t an ID",
      {
        choices: [
          { ...NONE, membership_id: "me", version: 1, changed_at: WHEN },
        ],
      },
    ],
    [
      "a version below none",
      {
        choices: [
          { ...NONE, membership_id: LOGIN, version: -1, changed_at: WHEN },
        ],
      },
    ],
  ])(
    "calls an answer with %s unavailable, and repeats none of it",
    async (_what, more) => {
      answers(found(more));
      const response = await read();
      expect(response.status).toBe(503);
      const said = await response.text();
      expect(said).toContain("Try again.");
      expect(said).not.toContain(SECRET);
      expect(said).not.toContain(LOGIN);
    },
  );
});

describe("AL-1139: saving which updates somebody gets", () => {
  it("sends the choice as it was made, once, and answers with its version", async () => {
    answers({ outcome: "applied", version: 3, superseded: false });
    const response = await save();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toStrictEqual({
      outcome: "applied",
      version: 3,
      superseded: false,
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("save_field_support_updates", {
      p_tenant_id: administrator.tenantId,
      p_support_id: SUPPORT,
      p_membership_id: LOGIN,
      p_expected_version: 2,
      p_gift_in_app: true,
      p_gift_email: false,
      p_gift_reversal_in_app: false,
      p_gift_reversal_email: true,
      p_command_id: COMMAND,
      p_correlation_id: ANY_ID,
    });
  });

  it.each([
    { tenantId: LOGIN },
    { legalEntityId: LOGIN },
    { recordedBy: LOGIN },
    { effectiveAt: WHEN },
    { supportAssignmentId: "east" },
    { membershipId: null },
  ])("takes no scope, author or time from the request: %j", async (more) => {
    const response = await save(more);
    expect(response.status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("takes no scope from the address either", async () => {
    const response = await save({}, `?tenantId=${LOGIN}`);
    expect(response.status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    { expectedVersion: -1 },
    { expectedVersion: 1.5 },
    { expectedVersion: "2" },
    { commandId: "again" },
    { updates: { gift: { inApp: true, email: true } } },
    { updates: { ...change.updates, gift: { inApp: true } } },
    {
      updates: {
        ...change.updates,
        gift: { inApp: true, email: true, sms: true },
      },
    },
    {
      updates: {
        ...change.updates,
        recurringGiftFailed: { inApp: true, email: true },
      },
    },
  ])("refuses a choice that isn’t complete and exact: %j", async (more) => {
    const response = await save(more);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "invalid" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["stale", 409, "stale"],
    ["semantic_conflict", 409, "semantic_conflict"],
    ["not_found", 404, "not_permitted_or_not_found"],
  ])(
    "answers %s with %i and what to do next",
    async (outcome, status, code) => {
      answers({ outcome });
      const response = await save();
      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject({
        code,
        error: TRY_AGAIN,
      });
    },
  );

  it.each(["40001", "53100", "XX000"])(
    "never says that a save failed or succeeded when the database answers %s",
    async (code) => {
      fails({ code });
      const response = await save();
      expect(response.status).toBe(503);
      const said = await response.text();
      expect(said).toContain("We couldn’t confirm that this was saved.");
      expect(said).not.toContain(SECRET);
    },
  );
});

describe("AL-1139: who may read or save them", () => {
  it.each([
    [
      "an administrator",
      { staffRole: "development" as const, isTenantAdmin: true },
      200,
      403,
    ],
    [
      "finance staff",
      { staffRole: "finance" as const, isTenantAdmin: false },
      200,
      200,
    ],
    [
      "other staff",
      { staffRole: "development" as const, isTenantAdmin: false },
      403,
      403,
    ],
  ])(
    "lets %s do no more than their role allows",
    async (_who, more, reads, saves) => {
      staff.select({ ...administrator, ...more });
      answers(found());
      expect((await read()).status).toBe(reads);
      answers({ outcome: "applied", version: 3, superseded: false });
      expect((await save()).status).toBe(saves);
      expect(rpc).toHaveBeenCalledTimes(
        [reads, saves].filter((status) => status === 200).length,
      );
    },
  );
});
