import { NextRequest } from "next/server";
import { beforeEach, expect, test, vi } from "vitest";

import { approvalPolicySettingsSchema } from "../../../../../../packages/api/src/admin/contribution-operations/approval-policy-answer";
import {
  postedPolicyGET,
  postedPolicyPUT,
} from "../../../../../../packages/api/src/admin/contribution-operations/posted-change-routes";
import { stubCaller, stubCommands } from "../contribution-route-fixture";
import { administrator, callerHeaders } from "../organization-funds-fixture";

const PATH = "http://localhost/api/admin/contribution-operations/policy";
const rpc = vi.fn<Parameters<typeof stubCommands>[2]>();

const stored = {
  ownershipMode: "one_approver",
  stronger: [],
  suppressed: [],
  secondApproverAmountCents: 50_000,
  source: "chosen",
  approvers: 2,
  waiting: 1,
  revision: "a".repeat(64),
};

const reviewed = {
  ownershipMode: "one_approver",
  stronger: [],
  suppressed: ["metadata_update"],
  reason: "The board asked for this",
  confirmed: true,
};

const running = {
  p_mode: "one_approver",
  p_stronger: [],
  p_suppressed: ["metadata_update"],
  p_reason: "The board asked for this",
  p_confirmed: true,
};

const read = (caller = administrator) =>
  postedPolicyGET(new NextRequest(PATH, { headers: callerHeaders(caller) }));

type SaveBody = typeof reviewed & {
  revision?: string;
  secondApproverAmountCents?: number | string | null;
};

const save = (body: SaveBody) =>
  postedPolicyPUT(
    new NextRequest(PATH, {
      method: "PUT",
      headers: {
        ...callerHeaders(administrator),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }),
  );

beforeEach(() => {
  rpc.mockReset();
  stubCommands(
    administrator,
    ["read_contribution_approval_policy", "set_contribution_approval_policy"],
    rpc,
  );
});

test("reads the policy, where it came from and who can approve, and stores no copy", async () => {
  rpc.mockResolvedValue({ data: stored, error: null });

  const reply = await read();

  expect(reply.status).toBe(200);
  expect(reply.headers.get("cache-control")).toContain("no-store");
  expect(approvalPolicySettingsSchema.parse(await reply.json())).toEqual(
    stored,
  );
});

test("refuses a caller who may not manage the settings before any read", async () => {
  const donor = {
    ...administrator,
    role: "donor" as const,
    staffRole: null,
    isTenantAdmin: false,
  };

  const deniedRead = vi.fn<typeof fetch>(async () => {
    throw new Error("Unexpected query");
  });

  stubCaller(donor, deniedRead);

  const reply = await read(donor);

  expect(reply.status).toBe(403);
  await expect(reply.json()).resolves.toMatchObject({
    error: "Forbidden: requires contributions.manage_settings",
  });
  expect(deniedRead).not.toHaveBeenCalled();
});

test.each([50_000, null])(
  "saves the amount %s together with the revision the person reviewed",
  async (secondApproverAmountCents) => {
    rpc.mockResolvedValue({ data: {}, error: null });

    const reply = await save({
      ...reviewed,
      secondApproverAmountCents,
      revision: "none",
    });

    expect(reply.status).toBe(200);
    expect(rpc).toHaveBeenLastCalledWith("set_contribution_approval_policy", {
      ...running,
      p_second_approver_amount_cents: secondApproverAmountCents,
      p_revision: "none",
    });
  },
);

test("keeps the stored amount for a caller that does not know about it", async () => {
  rpc.mockResolvedValue({ data: {}, error: null });

  expect((await save(reviewed)).status).toBe(200);
  expect(rpc).toHaveBeenLastCalledWith(
    "set_contribution_approval_policy",
    running,
  );
});

test.each([
  { secondApproverAmountCents: 50_000 },
  { revision: "none" },
  { secondApproverAmountCents: 0, revision: "none" },
  { secondApproverAmountCents: 10.5, revision: "none" },
  { secondApproverAmountCents: "500", revision: "none" },
])("refuses %j without calling the database", async (part) => {
  expect((await save({ ...reviewed, ...part })).status).toBe(400);
  expect(rpc).not.toHaveBeenCalled();
});

test("says that the policy changed when somebody saved in between", async () => {
  rpc.mockResolvedValue({
    data: null,
    error: { code: "40001", hint: null, message: "private diagnostic" },
  });

  const reply = await save({
    ...reviewed,
    secondApproverAmountCents: 100,
    revision: "none",
  });

  expect(reply.status).toBe(409);
  await expect(reply.json()).resolves.toMatchObject({
    error:
      "The approval policy changed while you were reviewing it. Nothing was saved. Read the policy again before you save.",
  });
});
