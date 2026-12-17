import { describe, expect, it, vi } from "vitest";

import { membershipsForRole } from "../../../../fixtures/auth-memberships";

vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (handler: unknown) => handler,
}));

const RECORD = "00000000-0000-4000-8000-000000000001";
const STAGED = "00000000-0000-4000-8000-000000000002";

describe("AL-2681 part C-2b fix round F1: a bulk Replay Stripe event is refused before any write", () => {
  it("POST /api/admin/contribution-batches refuses stripe_replay as an unknown action type and makes no call on the caller's session", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

    const { POST } =
      await import("../../../../../packages/api/src/admin/contribution-batches/route");

    const records = [{ id: RECORD, stagedGiftId: STAGED, payload: {} }];
    const touched: string[] = [];

    const sessionClient = {
      from(table: string) {
        touched.push(table);
        throw new Error(`no table may be touched, but ${table} was`);
      },
      rpc(fn: string) {
        touched.push(fn);
        throw new Error(`no command may be called, but ${fn} was`);
      },
    };

    const response = await (
      POST as unknown as (context: unknown) => Promise<Response>
    )({
      auth: {
        tenantId: "tenant_1",
        profileId: "profile_1",
        role: "admin",
        isAuthenticated: true,
        memberships: membershipsForRole("admin", "tenant_1"),
      },
      requestId: "request_1",
      sessionClient,
      request: new Request(
        "https://admin.example.test/api/admin/contribution-batches",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            actionType: "stripe_replay",
            confirmationToken: "12345678-0000-4000-8000-123456789abc",
            reason: "Recover missed webhooks",
            records,
          }),
        },
      ),
    });

    expect(response.status).toBe(400);
    expect(touched).toEqual([]);
  }, 30_000);
});
