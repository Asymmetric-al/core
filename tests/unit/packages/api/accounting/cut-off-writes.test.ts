import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";

import { POST as START } from "../../../../../packages/api/src/admin/accounting";
import { POST as CONFIRM_CORRECTIONS } from "../../../../../packages/api/src/admin/accounting/corrections";
import { POST as CONFIRM } from "../../../../../packages/api/src/admin/accounting/policy";
import { POST as RELEASE } from "../../../../../packages/api/src/admin/accounting/releases";
import { staffRequests, staffRpc } from "../admin/staff-requests";

const TENANT = randomUUID();

const USER = randomUUID();

const RELEASED = {
  postedGiftIds: [randomUUID()],
  reviewSha256: "a".repeat(64),
  reason: "All checked.",
};

const CONFIRMED = {
  choices: {
    refunds: "within_contribution_income",
    lostDisputes: "within_contribution_income",
  },
  contentSha256: "a".repeat(64),
  expectedVersion: 0,
  accepted: true,
  reason: null,
};

const WRITES = [
  ["a release", RELEASE, RELEASED, "create_accounting_release"],
  [
    "the start of the setup",
    START,
    { expectedRevision: 0 },
    "start_accounting_setup",
  ],
  ["the rules for gifts", CONFIRM, CONFIRMED, "confirm_accounting_policy"],
  [
    "the rules for corrections",
    CONFIRM_CORRECTIONS,
    {
      ...CONFIRMED,
      choices: {
        hardClosedMonth: "first_open_month",
        beforeOpening: "accountant_decides",
      },
    },
    "confirm_accounting_policy",
  ],
] as const;

describe("AL-3702: what a write that failed in the database says", () => {
  let code = "";
  let called: string[] = [];

  const caller = staffRequests(
    "caller-token",
    async (url, request) =>
      await staffRpc(url, request, USER, TENANT, async (name) => {
        called.push(name);

        return await Promise.resolve({
          data: null,
          error: { code, message: "cut off", details: null, hint: null },
        });
      }),
  );

  beforeEach(() => {
    called = [];
    caller.select({
      tenantId: TENANT,
      userId: USER,
      profileId: randomUUID(),
      email: "staff@example.test",
      assignmentId: randomUUID(),
      role: "staff",
      staffRole: "finance",
      isTenantAdmin: true,
      revision: "1",
    });
  });

  const answerOf = async (post: typeof RELEASE, body: JsonObject) => {
    const response = await post(
      new NextRequest("https://admin.example.test/api/admin/accounting", {
        method: "POST",
        headers: { ...caller.headers(), "content-type": "application/json" },
        body: JSON.stringify({ ...body, commandId: randomUUID() }),
      }),
    );

    const answer: unknown = await response.json();

    return { status: response.status, body: answer };
  };

  it.each(WRITES)(
    "says that this try saved nothing when %s ran out of time and was rolled back",
    async (_name, post, body, command) => {
      code = "57014";
      await expect(answerOf(post, body)).resolves.toMatchObject({
        status: 409,
        body: {
          code: "not_saved",
          error:
            "This try couldn’t be finished and saved nothing. Check the page, then try again.",
        },
      });
      expect(called).toStrictEqual([command]);
    },
  );

  it.each(WRITES)(
    "keeps the careful words when the answer to %s doesn’t prove a rollback",
    async (_name, post, body) => {
      code = "08006";
      await expect(answerOf(post, body)).resolves.toMatchObject({
        status: 503,
        body: { code: "unavailable" },
      });
    },
  );
});
