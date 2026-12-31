import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { expect, test, vi } from "vitest";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "./organization-funds-fixture";

test("answers 400 to a refund batch before any proof or write, because the batch API sends receipts only", async () => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");
  const proof = vi.fn();
  const write = vi.fn();
  const caller = { ...administrator, staffRole: "development" } as const;

  const transport = vi.fn(
    callerFetch(caller, async (url) => {
      if (url.pathname === "/rest/v1/rpc/check_staff_session") {
        proof();

        return Response.json({
          state: "active",
          user_id: caller.userId,
          session_id: "fixture",
          proof: null,
        });
      }

      write(url.pathname);
      throw new Error("unexpected mutation");
    }),
  );

  vi.stubGlobal("fetch", transport);

  try {
    const { POST } =
      await import("../../../../../packages/api/src/admin/contribution-batches/route");

    const request = new NextRequest(
      "https://admin.example.test/api/admin/contribution-batches",
      {
        method: "POST",
        headers: {
          ...callerHeaders(caller),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          actionType: "refund",
          confirmationToken: "10000000-0000-4000-8000-000000000002",
          reason: "Fixture",
          previewSnapshot: {
            previewId: "fixture",
            totalCount: 1,
            selectionHash: "fixture",
          },
          records: [
            {
              id: "00000000-0000-4000-8000-000000000001",
              stagedGiftId: null,
              payload: {},
            },
          ],
        }),
      },
    );

    const response = await POST(request);

    expect(response.status).toBe(400);
    expect(write).not.toHaveBeenCalled();
    expect(proof).not.toHaveBeenCalled();
    expect(transport.mock.settledResults.map((result) => result.type)).toEqual([
      "fulfilled",
      "fulfilled",
      "fulfilled",
    ]);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

test("the batch route sends receipts only and reaches no refund or posted-gift change", () => {
  expect(
    readFileSync(
      "packages/api/src/admin/contribution-batches/route.ts",
      "utf-8",
    ),
  ).not.toMatch(
    /executePostedBatchItem|apply_(?:posted|reviewed)_gift_item|findPostedGiftId|"refund"/,
  );
});
