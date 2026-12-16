import type { Json } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, expect, test, vi } from "vitest";
import {
  postedChangesGET,
  postedChangesPOST,
} from "../../../../../../packages/api/src/admin/contribution-operations/posted-change-routes";

const { rpc, auth } = vi.hoisted(() => ({
  rpc: vi.fn(),
  auth: { grants: new Set<string>() },
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asym/auth/context")>()),
  requireCapability: (ctx: typeof auth, capability: string) => {
    if (!ctx.grants.has(capability)) {
      throw new Error(`Forbidden: requires ${capability}`);
    }
  },
}));

vi.mock("../../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation:
    (
      handler: (ctx: {
        request: NextRequest;
        requestId: string;
        sessionClient: { rpc: typeof rpc };
        auth: typeof auth;
      }) => Promise<Response>,
      options: { capability: string },
    ) =>
    (request: NextRequest) =>
      auth.grants.has(options.capability)
        ? handler({
            request,
            requestId: "approval",
            sessionClient: { rpc },
            auth,
          })
        : Response.json({ error: "Forbidden" }, { status: 403 }),
}));

beforeEach(() => {
  rpc.mockReset();
  auth.grants = new Set([
    "admin.gifts.manage",
    "contributions.apply_corrections",
    "contributions.run_refunds",
    "contributions.request_corrections",
  ]);
});

test.each([
  {
    hint: "SESSION_EXPIRED",
    status: 401,
    body: { code: "SESSION_EXPIRED", error: "Sign in again." },
  },
  {
    hint: null,
    status: 403,
    body: {
      error: "You do not have permission for this request.",
      requestId: "approval",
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
      ),
    );

    expect(reply.status).toBe(status);
    await expect(reply.json()).resolves.toEqual(body);

    if (status === 401) {
      expect(reply.headers.get("cache-control")).toContain("no-store");
    }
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
        headers: { "Content-Type": "application/json" },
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
});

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
    auth.grants = new Set(["admin.gifts.manage", grant]);
    rpc.mockResolvedValue({ data: {}, error: null });

    const res = await postedChangesPOST(
      new NextRequest(
        "http://localhost/api/admin/contribution-operations/posted-changes",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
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
      ),
    );

    expect(res.status).toBe(status);

    if (status === 403) {
      expect(rpc).not.toHaveBeenCalled();
    } else {
      expect(rpc.mock.calls[0]?.[0]).toBe(
        execute ? "apply_posted_gift_item" : "request_contribution_change",
      );
    }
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
          headers: { "content-type": "application/json" },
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
  },
);
