import { describe, expect, it, vi } from "vitest";

import { NextRequest } from "next/server";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "./organization-funds-fixture";

const RECORD = "00000000-0000-4000-8000-000000000001";

const STAGED = "00000000-0000-4000-8000-000000000002";

describe("AL-2681 part C-2b fix round F1: a bulk Replay Stripe event is refused before any write", () => {
  it("POST /api/admin/contribution-batches refuses stripe_replay as an unknown action type and makes no call on the caller's session", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";

    vi.resetModules();
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "batch-fixture");

    const caller = {
      ...administrator,
      tenantId: "00000000-0000-4000-8000-000000000101",
      profileId: "profile_1",
    };

    const calls: string[] = [];

    const session = callerFetch(caller, async () => {
      throw new Error("No batch or item may be touched");
    });

    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        calls.push(new URL(request.url).pathname);

        return await session(request);
      },
    );

    const records = [{ id: RECORD, stagedGiftId: STAGED, payload: {} }];

    try {
      const { POST } =
        await import("../../../../../packages/api/src/admin/contribution-batches/route");

      const response = await POST(
        new NextRequest(
          "https://admin.example.test/api/admin/contribution-batches",
          {
            method: "POST",
            headers: {
              ...callerHeaders(caller),
              "content-type": "application/json",
            },
            body: JSON.stringify({
              actionType: "stripe_replay",
              confirmationToken: "12345678-0000-4000-8000-123456789abc",
              reason: "Recover missed webhooks",
              records,
            }),
          },
        ),
      );

      expect(response.status).toBe(400);
      expect(calls).toEqual([
        "/auth/v1/user",
        "/rest/v1/profiles",
        "/rest/v1/rpc/current_user_assignments",
      ]);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  }, 30_000);
});
