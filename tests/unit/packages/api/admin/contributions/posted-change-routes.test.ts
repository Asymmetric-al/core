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
import { postedChangesGET } from "../../../../../../packages/api/src/admin/contribution-operations/posted-change-routes";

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
