import { NextRequest } from "next/server";
import { expect, it, vi } from "vitest";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("../../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation:
    (
      handler: (ctx: {
        request: NextRequest;
        requestId: string;
        sessionClient: { rpc: typeof rpc };
      }) => Promise<Response>,
    ) =>
    (request: NextRequest) =>
      handler({ request, requestId: "approval", sessionClient: { rpc } }),
}));
import {
  postedChangesGET,
  postedChangesPOST,
} from "../../../../../../packages/api/src/admin/contribution-operations/posted-change-routes";

it.each([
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
    expect(await reply.json()).toEqual(body);
    if (status === 401)
      expect(reply.headers.get("cache-control")).toContain("no-store");
  },
);

it("uses the staff session for an explicit execution and keeps the original key and reviewed revision", async () => {
  const giftId = "10000000-0000-4000-8000-000000000001",
    key = "10000000-0000-4000-8000-000000000002";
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
