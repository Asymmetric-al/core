import { withOperation } from "../../../../../../packages/api/src/shared/with-operation";
import { requireCapability } from "@asym/auth/context";
import { z } from "zod";
import type { Json, JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, expect, test, vi } from "vitest";
import {
  postedChangeEffectPOST,
  postedChangesHandler,
  postedChangesGET,
  postedChangesPATCH,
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
      "apply_reviewed_gift_item",
      "request_reviewed_gift_change",
      "request_contribution_change",
      "decide_reviewed_gift_change",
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
          reviewedVersion: "seen-2",
          reason: "Reviewed refund",
          confirmed: true,
        }),
      },
    ),
  );

  expect(res.status).toBe(200);
  expect(rpc).toHaveBeenLastCalledWith("apply_reviewed_gift_item", {
    p_gift_id: giftId,
    p_command: key,
    p_action: "refund",
    p_proposal: { amountCents: 750 },
    p_revision: 2,
    p_reason: "Reviewed refund",
    p_confirmed: true,
    p_reviewed_version: "seen-2",
  });
  await expectGiftManagementGate("POST");
});

test.each(["refund", "amount_correction"])(
  "Finance submits a direct %s through its own session",
  async (action) => {
    const finance = { ...administrator, isTenantAdmin: false };
    const status = action === "refund" ? "queued" : "applied";

    stubCommands(finance, ["apply_reviewed_gift_item"], rpc);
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
            reviewedVersion: "seen-2",
            reason: "Reviewed gift",
            confirmed: true,
          }),
        },
      ),
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ status });
    expect(rpc).toHaveBeenCalledWith(
      "apply_reviewed_gift_item",
      expect.objectContaining({
        p_action: action,
        p_reviewed_version: "seen-2",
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
      ? "apply_reviewed_gift_item"
      : "request_reviewed_gift_change";

    expect(rpc.mock.calls.map(([name]) => z.string().parse(name))).toEqual(
      status === 403 ? [] : [command],
    );

    const care = {
      ...administrator,
      isTenantAdmin: false,
      staffRole: "development" as const,
    };

    rpc.mockClear();
    stubCommands(care, ["request_reviewed_gift_change"], rpc);

    const limited = await postedChangesPOST(changeRequest(care));

    expect(limited.status).toBe(execute ? 403 : 200);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(
      execute ? [] : ["request_reviewed_gift_change"],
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
    expect(rpc.mock.calls[0]?.[1]).toMatchObject({
      p_proposal: { anonymous: false },
      p_revision: 3,
      p_reviewed_version: null,
    });
    await expectGiftManagementGate("POST");
  },
);

const changeId = "10000000-0000-4000-8000-000000000001";

const changed = {
  giftId: changeId,
  key: "10000000-0000-4000-8000-000000000002",
  action: "amount_correction",
  proposal: { amountCents: 750 },
  revision: 3,
  reason: "Reviewed change",
  confirmed: true,
};

const decided = {
  requestId: changeId,
  reason: "Reviewed request",
  confirmed: true,
};

const sendChange = async (method: "POST" | "PATCH", body: JsonObject) => {
  const handle = method === "POST" ? postedChangesPOST : postedChangesPATCH;

  return await handle(
    new NextRequest(
      "http://localhost/api/admin/contribution-operations/posted-changes",
      {
        method,
        headers: {
          ...callerHeaders(administrator),
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
    ),
  );
};

test("passes the version that was read with a request and with a decision", async () => {
  rpc.mockResolvedValue({ data: {}, error: null });

  await sendChange("POST", { ...changed, reviewedVersion: "seen-3" });
  await sendChange("PATCH", {
    ...decided,
    decision: "approve",
    reviewedVersion: "seen-4",
  });
  await sendChange("PATCH", { ...decided, decision: "reject" });

  expect(rpc.mock.calls).toEqual([
    [
      "request_reviewed_gift_change",
      {
        p_gift_id: changeId,
        p_command: changed.key,
        p_action: "amount_correction",
        p_proposal: { amountCents: 750 },
        p_revision: 3,
        p_reason: "Reviewed change",
        p_confirmed: true,
        p_reviewed_version: "seen-3",
      },
    ],
    [
      "decide_reviewed_gift_change",
      {
        p_request_id: changeId,
        p_decision: "approve",
        p_reason: "Reviewed request",
        p_confirmed: true,
        p_reviewed_version: "seen-4",
      },
    ],
    [
      "decide_reviewed_gift_change",
      {
        p_request_id: changeId,
        p_decision: "reject",
        p_reason: "Reviewed request",
        p_confirmed: true,
        p_reviewed_version: null,
      },
    ],
  ]);
});

test("asks only whether a direct change needs approval without a version", async () => {
  rpc.mockResolvedValue({ data: { status: "approval_required" }, error: null });

  expect((await sendChange("POST", { ...changed, direct: true })).status).toBe(
    200,
  );
  expect(rpc.mock.calls).toMatchObject([
    [
      "request_contribution_change",
      { p_direct: true, p_proposal: { amountCents: 750, reviewedRevision: 3 } },
    ],
  ]);
});

const CHANGED =
  "What the donor will see has changed. Read it again, then confirm.";

const RELOAD =
  "Reload this page to see what the donor will see, then confirm again.";

test.each([
  ["40001", CHANGED, 409, CHANGED],
  [
    "40001",
    "Gift revision changed",
    409,
    "The gift or request changed. Refresh it before continuing.",
  ],
  ["22023", RELOAD, 400, RELOAD],
])(
  "tells the person what to do after %s %s",
  async (code, message, status, shown) => {
    rpc.mockResolvedValue({ data: null, error: { code, message } });

    for (const reply of [
      await sendChange("POST", { ...changed, execute: true }),
      await sendChange("PATCH", { ...decided, decision: "approve" }),
    ]) {
      expect(reply.status).toBe(status);
      await expect(reply.json()).resolves.toMatchObject({ error: shown });
    }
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

const effectId = "10000000-0000-4000-8000-000000000001";

const proposedEffect = {
  giftId: effectId,
  revision: 3,
  action: "amount_correction",
  proposal: { amountCents: 750 },
};

const effectAs = async (
  caller: typeof administrator,
  body: JsonObject = proposedEffect,
) => {
  stubCommands(caller, ["preview_posted_gift_change"], rpc);

  return await postedChangeEffectPOST(
    new NextRequest(
      "http://localhost/api/admin/contribution-operations/posted-changes/preview",
      {
        method: "POST",
        headers: {
          ...callerHeaders(caller),
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
    ),
  );
};

test.each([
  [
    "a change about to be made",
    proposedEffect,
    {
      p_action: "amount_correction",
      p_proposal: { amountCents: 750 },
      p_request_id: null,
    },
  ],
  [
    "a pending request",
    { giftId: effectId, revision: 3, requestId },
    { p_action: null, p_proposal: null, p_request_id: requestId },
  ],
])(
  "asks the staff session what the donor will see of %s",
  async (_name, body, asked) => {
    const answer = {
      giftId: effectId,
      currency: "usd",
      revision: 3,
      version: "seen-3",
      action: "amount_correction",
      amount: { from: 1100, to: 850 },
      receipt: "replaced",
    };

    const line = (fund: string, cents: number, worker = false) => ({
      id: `line-${fund}`,
      fund_id: fund,
      fund_name: `Fund ${fund}`,
      missionary_id: worker ? `worker-${fund}` : null,
      worker_public_name: worker ? "Sam Ortiz" : null,
      given_amount_cents: cents,
    });

    rpc.mockResolvedValue({
      data: {
        ...answer,
        feeCoverCents: 100,
        lines: {
          from: [line("a", 600), line("b", 400, true)],
          to: [line("a", 750), line("b", 0, true)],
        },
      },
      error: null,
    });
    const reply = await effectAs(administrator, body);

    expect(reply.status).toBe(200);
    await expect(reply.json()).resolves.toEqual({
      ...answer,
      shown: {
        from: {
          label: "2 purposes",
          purposes: [
            { name: "Fund a", amountCents: 600 },
            { name: "Sam Ortiz", amountCents: 400 },
          ],
          feeCoverCents: 100,
        },
        to: {
          label: "Fund a",
          purposes: [{ name: "Fund a", amountCents: 750 }],
          feeCoverCents: 100,
        },
      },
    });
    expect(reply.headers.get("cache-control")).toContain("no-store");
    expect(rpc.mock.calls).toEqual([
      [
        "preview_posted_gift_change",
        { p_gift_id: effectId, p_revision: 3, ...asked },
      ],
    ]);
  },
);

test.each([
  ["an unknown action", { ...proposedEffect, action: "delete" }],
  ["no revision", { ...proposedEffect, revision: undefined }],
  ["no proposal", { ...proposedEffect, proposal: undefined }],
  ["both a change and a request", { ...proposedEffect, requestId }],
  ["neither", { giftId: effectId, revision: 3 }],
  ["another organization named", { ...proposedEffect, tenantId: effectId }],
])("refuses %s before it asks", async (_name, body) => {
  expect((await effectAs(administrator, body)).status).toBe(400);
  expect(rpc).not.toHaveBeenCalled();
});

const lineId = "10000000-0000-4000-8000-000000000003";

const proposals = [
  ["amount_correction", { amountCents: 750 }],
  ["refund", { amountCents: 750 }],
  ["refund", { amountCents: 750, lines: { [lineId]: 750 } }],
  ["fund_correction", { fundId: effectId }],
  ["fund_correction", { fundId: effectId, lineId }],
  ["designation_correction", { designation: "Field work", lineId }],
  ["anonymity_correction", { anonymous: false }],
  ["imported_void", {}],
] as const;

test.each(proposals)(
  "passes a %s with its own proposal %j unchanged to the preview and the change",
  async (action, proposal) => {
    rpc.mockResolvedValue({ data: { action }, error: null });

    expect(
      (await sendChange("POST", { ...changed, action, proposal })).status,
    ).toBe(200);
    expect(
      (await effectAs(administrator, { ...proposedEffect, action, proposal }))
        .status,
    ).toBe(200);
    expect(rpc.mock.calls.map(([, args]) => args)).toMatchObject([
      { p_action: action, p_proposal: proposal },
      { p_action: action, p_proposal: proposal },
    ]);
  },
);

test.each([
  ["refund", { anonymous: true }],
  ["refund", { amountCents: 750, anonymous: true }],
  ["amount_correction", { amountCents: 750, lines: { [lineId]: 750 } }],
  ["amount_correction", { amountCents: 0 }],
  ["anonymity_correction", { amountCents: 5000 }],
  ["fund_correction", {}],
  ["designation_correction", { fundId: effectId }],
  ["imported_void", { amountCents: 750 }],
])(
  "refuses a %s that proposes %j before any database call",
  async (action, proposal) => {
    rpc.mockResolvedValue({ data: {}, error: null });

    for (const reply of [
      await sendChange("POST", { ...changed, action, proposal }),
      await sendChange("POST", {
        ...changed,
        action,
        proposal,
        execute: true,
      }),
      await sendChange("POST", { ...changed, action, proposal, direct: true }),
      await effectAs(administrator, { ...proposedEffect, action, proposal }),
    ]) {
      expect(reply.status).toBe(400);
    }

    expect(rpc).not.toHaveBeenCalled();
  },
);

test("refuses a request that asks for a status and an execution at once", async () => {
  rpc.mockResolvedValue({ data: {}, error: null });

  expect(
    (
      await sendChange("POST", {
        ...changed,
        direct: true,
        execute: true,
        reviewedVersion: "seen-3",
      })
    ).status,
  ).toBe(400);
  expect(rpc).not.toHaveBeenCalled();
});

test("lets the database answer a replayed approval that carries no version", async () => {
  rpc.mockResolvedValue({
    data: { id: changeId, status: "approved" },
    error: null,
  });

  const reply = await sendChange("PATCH", { ...decided, decision: "approve" });

  expect(reply.status).toBe(200);
  await expect(reply.json()).resolves.toMatchObject({ status: "approved" });
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "decide_reviewed_gift_change",
    expect.objectContaining({ p_reviewed_version: null }),
  );
});

test("a donor cannot ask what a correction would do", async () => {
  const donor = {
    ...administrator,
    role: "donor" as const,
    staffRole: null,
    isTenantAdmin: false,
  };

  expect((await effectAs(donor)).status).toBe(403);
  expect(rpc).not.toHaveBeenCalled();
});

test("lets Finance preview a refund and refuses Development before the preview call", async () => {
  const finance = { ...administrator, isTenantAdmin: false };

  const development = {
    ...finance,
    staffRole: "development" as const,
  };

  const refund = { ...proposedEffect, action: "refund" };
  const refused = await effectAs(development, refund);

  expect(refused.status).toBe(403);
  expect(rpc).not.toHaveBeenCalled();

  const effect = {
    giftId: effectId,
    revision: 3,
    action: "refund",
    version: "seen-3",
  };

  rpc.mockResolvedValue({ data: effect, error: null });
  const preview = await effectAs(finance, refund);

  expect(preview.status).toBe(200);
  await expect(preview.json()).resolves.toEqual(effect);
  expect(rpc).toHaveBeenCalledExactlyOnceWith("preview_posted_gift_change", {
    p_gift_id: effectId,
    p_revision: 3,
    p_action: "refund",
    p_proposal: proposedEffect.proposal,
    p_request_id: null,
  });
});

test.each([
  ["40001", "private diagnostic", 409],
  ["55000", "private diagnostic", 409],
  ["P0002", "private diagnostic", 404],
  ["42501", "private diagnostic", 403],
  ["PGRST202", "private diagnostic", 500],
  ["22023", "Choose a fund this gift can move to.", 400],
])(
  "answers a refused consequence %s as the change would be refused",
  async (code, message, status) => {
    rpc.mockResolvedValue({ data: null, error: { code, message } });
    const reply = await effectAs(administrator);

    expect(reply.status).toBe(status);
    const body = z.object({ error: z.string() }).parse(await reply.json());
    expect(body.error === message).toBe(status === 400);
  },
);

test.each([
  [
    JSON.stringify({
      currency: "usd",
      paidCents: 20_000,
      refundedCents: 5000,
      lostCents: 0,
      maximumCents: 15_000,
    }),
    "This gift was paid online. The donor paid $200.00 and got $50.00 back, so the amount can't be higher than $150.00.",
  ],
  [
    JSON.stringify({
      currency: "usd",
      paidCents: 10_000,
      refundedCents: null,
      lostCents: null,
      maximumCents: 7000,
    }),
    "This gift was paid online. The amount can't be higher than $70.00.",
  ],
  [
    JSON.stringify({
      currency: "usd",
      paidCents: 10_000,
      refundedCents: null,
      lostCents: null,
      maximumCents: 0,
    }),
    "This gift was paid online. Its amount can't be corrected any more.",
  ],
  [
    "private diagnostic",
    "This amount is higher than the online payment left for this gift.",
  ],
])(
  "explains an online payment limit without exposing diagnostics for %s",
  async (details, error) => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "P2671", message: "private diagnostic", details },
    });

    for (const reply of [
      await sendChange("POST", { ...changed, execute: true }),
      await sendChange("POST", changed),
      await sendChange("PATCH", { ...decided, decision: "approve" }),
      await previewAs(administrator, { action: "amount_correction" }),
      await effectAs(administrator),
    ]) {
      expect(reply.status).toBe(400);
      await expect(reply.json()).resolves.toMatchObject({ error });
    }
  },
);
