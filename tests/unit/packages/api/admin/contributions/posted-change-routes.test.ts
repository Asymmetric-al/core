import { withOperation } from "../../../../../../packages/api/src/shared/with-operation";
import { requireCapability } from "@asym/auth/context";
import { z } from "zod";
import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, expect, test, vi } from "vitest";
import {
  postedChangesHandler,
  postedChangesGET,
  postedChangesPOST,
  postedSplitPreviewGET,
} from "../../../../../../packages/api/src/admin/contribution-operations/posted-change-routes";

import { administrator, callerHeaders } from "../organization-funds-fixture";
import { stubCaller, stubCommands } from "../contribution-route-fixture";

const requestId = "00000000-0000-4000-8000-000000000009";
const rpc = vi.fn<Parameters<typeof stubCommands>[2]>();

async function expectGiftManagementGate(method: "GET" | "POST") {
  const donor = {
    ...administrator,
    role: "donor" as const,
    staffRole: null,
    isTenantAdmin: false,
  };

  const deniedRead = vi.fn<typeof fetch>(async () => {
    throw new Error("Unexpected donor query");
  });

  const observed = stubCaller(donor, deniedRead);

  const before = observed.rpc.mock.calls.length;
  const handle = method === "GET" ? postedChangesGET : postedChangesPOST;

  const denied = await handle(
    new NextRequest(
      "http://localhost/api/admin/contribution-operations/posted-changes?giftId=10000000-0000-4000-8000-000000000001",
      {
        method,
        headers: {
          ...callerHeaders(donor),
          "content-type": "application/json",
        },
      },
    ),
  );

  expect(denied.status).toBe(403);
  await expect(denied.json()).resolves.toMatchObject({
    error: "Forbidden: requires admin.gifts.manage",
  });
  expect(deniedRead).not.toHaveBeenCalled();
  expect(observed.rpc).toHaveBeenCalledTimes(before);
}

beforeEach(() => {
  rpc.mockReset();
  vi.spyOn(crypto, "randomUUID").mockReturnValue(requestId);
  stubCommands(
    administrator,
    [
      "read_contribution_change_approvals",
      "apply_posted_gift_item",
      "request_contribution_change",
      "preview_posted_gift_split",
    ],
    rpc,
  );
});

test.each([
  {
    hint: "SESSION_EXPIRED",
    status: 401,
    body: { requestId, code: "SESSION_EXPIRED", error: "Sign in again." },
  },
  {
    hint: null,
    status: 403,
    body: {
      error: "You do not have permission for this request.",
      requestId,
    },
  },
])(
  "maps a database staff refusal to $status",
  async ({ hint, status, body }) => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "42501", hint, message: "private diagnostic" },
    });

    const reply = await postedChangesGET(
      new NextRequest(
        "http://localhost/api/admin/contribution-operations/posted-changes?giftId=10000000-0000-4000-8000-000000000001",
        { headers: callerHeaders(administrator) },
      ),
    );

    expect(reply.status).toBe(status);
    await expect(reply.json()).resolves.toEqual(body);

    expect(reply.headers.get("cache-control")).toContain("no-store");
    await expectGiftManagementGate("GET");
  },
);

test("uses the staff session for an explicit execution and keeps the original key and reviewed revision", async () => {
  const giftId = "10000000-0000-4000-8000-000000000001";
  const key = "10000000-0000-4000-8000-000000000002";

  rpc.mockResolvedValue({ data: { id: key, status: "queued" }, error: null });

  const res = await postedChangesPOST(
    new NextRequest(
      "http://localhost/api/admin/contribution-operations/posted-changes",
      {
        method: "POST",
        headers: {
          ...callerHeaders(administrator),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          giftId,
          key,
          action: "refund",
          proposal: { amountCents: 750 },
          execute: true,
          revision: 2,
          reason: "Reviewed refund",
          confirmed: true,
        }),
      },
    ),
  );

  expect(res.status).toBe(200);
  expect(rpc).toHaveBeenLastCalledWith("apply_posted_gift_item", {
    p_gift_id: giftId,
    p_command: key,
    p_action: "refund",
    p_proposal: { amountCents: 750 },
    p_revision: 2,
    p_reason: "Reviewed refund",
    p_confirmed: true,
  });
  await expectGiftManagementGate("POST");
});

test.each(["refund", "amount_correction"])(
  "Finance submits a direct %s through its own session",
  async (action) => {
    const finance = { ...administrator, isTenantAdmin: false };
    const status = action === "refund" ? "queued" : "applied";

    stubCommands(finance, ["apply_posted_gift_item"], rpc);
    rpc.mockResolvedValue({ data: { status }, error: null });

    const res = await postedChangesPOST(
      new NextRequest(
        "http://localhost/api/admin/contribution-operations/posted-changes",
        {
          method: "POST",
          headers: {
            ...callerHeaders(finance),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            giftId: "10000000-0000-4000-8000-000000000001",
            key: "10000000-0000-4000-8000-000000000002",
            action,
            proposal: { amountCents: 750 },
            execute: true,
            revision: 2,
            reason: "Reviewed gift",
            confirmed: true,
          }),
        },
      ),
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ status });
    expect(rpc).toHaveBeenCalledWith(
      "apply_posted_gift_item",
      expect.objectContaining({
        p_action: action,
        p_reason: "Reviewed gift",
        p_confirmed: true,
      }),
    );
  },
);

test.each([
  ["refund", true, "contributions.run_refunds", 200],
  ["amount_correction", true, "contributions.apply_corrections", 200],
  ["refund", true, "contributions.request_corrections", 403],
  ["amount_correction", true, "contributions.request_corrections", 403],
  ["amount_correction", false, "contributions.request_corrections", 200],
  ["amount_correction", false, "contributions.apply_corrections", 403],
] as const)(
  "gates %s execute=%s with %s at %i",
  async (action, execute, grant, status) => {
    const submit = withOperation(
      postedChangesHandler((auth, capability) => {
        requireCapability(auth, capability);

        if (grant !== capability) {
          throw new Error(`Forbidden: requires ${capability}`);
        }
      }),
      { capability: "admin.gifts.manage" },
    );

    rpc.mockResolvedValue({ data: {}, error: null });

    const changeRequest = (caller = administrator) =>
      new NextRequest(
        "http://localhost/api/admin/contribution-operations/posted-changes",
        {
          method: "POST",
          headers: {
            ...callerHeaders(caller),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            action,
            revision: 0,
            execute,
            giftId: "10000000-0000-4000-8000-000000000001",
            key: "10000000-0000-4000-8000-000000000002",
            proposal: { amountCents: 1200 },
            reason: "Staff reviewed",
            confirmed: true,
          }),
        },
      );

    const res = await submit(changeRequest());

    expect(res.status).toBe(status);

    const command = execute
      ? "apply_posted_gift_item"
      : "request_contribution_change";

    expect(rpc.mock.calls.map(([name]) => z.string().parse(name))).toEqual(
      status === 403 ? [] : [command],
    );

    const care = {
      ...administrator,
      isTenantAdmin: false,
      staffRole: "development" as const,
    };

    rpc.mockClear();
    stubCommands(care, ["request_contribution_change"], rpc);

    const limited = await postedChangesPOST(changeRequest(care));

    expect(limited.status).toBe(execute ? 403 : 200);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(
      execute ? [] : ["request_contribution_change"],
    );

    await expectGiftManagementGate("POST");
  },
);

test.each([false, true])(
  "refuses an unreviewed posted change before its RPC (execute=%s)",
  async (execute) => {
    rpc.mockResolvedValue({ data: {}, error: null });

    const body = {
      giftId: "10000000-0000-4000-8000-000000000001",
      key: "10000000-0000-4000-8000-000000000002",
      proposal: { anonymous: false },
      action: "anonymity_correction",
      execute,
      reason: "Reviewed visibility",
      confirmed: true,
    };

    const req = (fields: Record<string, Json>) =>
      new NextRequest(
        "http://localhost/api/admin/contribution-operations/posted-changes",
        {
          method: "POST",
          headers: {
            ...callerHeaders(administrator),
            "content-type": "application/json",
          },
          body: JSON.stringify(fields),
        },
      );

    expect((await postedChangesPOST(req(body))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
    expect(
      (await postedChangesPOST(req({ ...body, revision: 3 }))).status,
    ).toBe(200);
    expect(rpc.mock.calls[0]?.[1]).toMatchObject(
      execute
        ? { p_revision: 3 }
        : { p_proposal: { anonymous: false, reviewedRevision: 3 } },
    );
    await expectGiftManagementGate("POST");
  },
);

const previewUrl = (fields: Record<string, string>) =>
  `http://localhost/api/admin/contribution-operations/posted-changes/preview?${new URLSearchParams(
    {
      giftId: "10000000-0000-4000-8000-000000000001",
      action: "refund",
      amountCents: "750",
      revision: "0",
      ...fields,
    },
  )}`;

const previewAs = async (
  caller: typeof administrator,
  fields: Record<string, string> = {},
) => {
  stubCommands(caller, ["preview_posted_gift_split"], rpc);

  return await postedSplitPreviewGET(
    new NextRequest(previewUrl(fields), { headers: callerHeaders(caller) }),
  );
};

test.each([
  ["A tenant administrator", administrator],
  ["Finance", { ...administrator, isTenantAdmin: false }],
] as const)("%s previews a refund", async (_name, caller) => {
  const answer = {
    giftId: "10000000-0000-4000-8000-000000000001",
    currency: "usd",
    revision: 0,
    action: "refund",
    amountCents: 750,
    lines: [
      {
        id: "10000000-0000-4000-8000-000000000003",
        number: 1,
        isFeeCover: false,
        currentCents: 1000,
        availableCents: 900,
        changeCents: -750,
      },
    ],
  };

  rpc.mockResolvedValue({ data: answer, error: null });
  const reply = await previewAs(caller, { action: "refund" });

  expect(reply.status).toBe(200);
  await expect(reply.json()).resolves.toEqual(answer);
  expect(reply.headers.get("cache-control")).toContain("no-store");
  expect(rpc.mock.calls).toEqual([
    [
      "preview_posted_gift_split",
      {
        p_gift_id: "10000000-0000-4000-8000-000000000001",
        p_revision: 0,
        p_action: "refund",
        p_amount_cents: 750,
      },
    ],
  ]);
});

test.each([
  ["an unknown action", { action: "imported_void" }],
  ["a missing revision", { revision: "" }],
  ["a revision no gift can have", { revision: "2147483648" }],
  ["a zero amount", { amountCents: "0" }],
  ["a part of a cent", { amountCents: "7.5" }],
  ["an exponent", { amountCents: "1e3" }],
  ["an unknown field", { lines: "{}" }],
])("refuses %s before the preview RPC", async (_name, fields) => {
  expect((await previewAs(administrator, { ...fields })).status).toBe(400);
  expect(rpc).not.toHaveBeenCalled();
});

test.each([
  ["40001", "private diagnostic", 409],
  ["P0002", "private diagnostic", 404],
  ["42501", "private diagnostic", 403],
  ["22023", "Refund exceeds available balance", 400],
])(
  "answers a refused preview %s as a refused change",
  async (code, message, status) => {
    rpc.mockResolvedValue({ data: null, error: { code, message } });
    const reply = await previewAs(administrator);

    expect(reply.status).toBe(status);
    const body = z.object({ error: z.string() }).parse(await reply.json());
    expect(body.error === message).toBe(status === 400);
  },
);

test("previews a correction, but not a refund, for staff who may only ask for one", async () => {
  const fundraiser = {
    ...administrator,
    isTenantAdmin: false,
    staffRole: "development" as const,
  };

  rpc.mockResolvedValue({ data: {}, error: null });

  expect((await previewAs(fundraiser)).status).toBe(403);
  expect(rpc).not.toHaveBeenCalled();
  expect(
    (await previewAs(fundraiser, { action: "amount_correction" })).status,
  ).toBe(200);
});

test("refuses a donor before the preview RPC", async () => {
  const donor = {
    ...administrator,
    role: "donor" as const,
    staffRole: null,
    isTenantAdmin: false,
  };

  const observed = stubCaller(donor, async () => {
    throw new Error("Unexpected donor query");
  });

  const before = observed.rpc.mock.calls.length;

  const denied = await postedSplitPreviewGET(
    new NextRequest(previewUrl({}), { headers: callerHeaders(donor) }),
  );

  expect(denied.status).toBe(403);
  expect(observed.rpc).toHaveBeenCalledTimes(before);
});
