import { expectUnusedAdminClient } from "../../../../fixtures/expect-unused-admin-client";
import "next/dist/server/node-environment-baseline";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { NextRequest } from "next/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import { GET } from "../../../../../packages/api/src/admin/contribution-operations/route";
import { z } from "zod";

import { staffGiftReaderResponse } from "../../../../../packages/api/tests/fixtures/staff-gift-readers";
import { callerHeaders, strictReadFetch } from "./organization-funds-fixture";
import {
  stubCaller,
  getAdminClient,
  inContributionRequest,
} from "./contribution-route-fixture";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
});

afterAll(expectUnusedAdminClient);

const root = fileURLToPath(new URL("../../../../../", import.meta.url));
const TENANT = "6f1c2a4e-9b3d-4c5e-8f7a-0b1c2d3e4f5a";
const PROFILE = "00000000-0000-4000-8000-0000000000aa";
const CONTRIBUTION = "00000000-0000-4000-8000-0000000000cc";

const caller = {
  userId: "00000000-0000-4000-8000-0000000000dd",
  email: "admin@example.test",
  tenantId: TENANT,
  profileId: PROFILE,
  role: "staff",
  staffRole: "finance",
  isTenantAdmin: true,
  assignmentId: "00000000-0000-4000-8000-0000000000b1",
  revision: "r1",
} satisfies import("./organization-funds-fixture").Caller;

const stagedGift = "00000000-0000-4000-8000-0000000000ee";

function lookupReceipt(lookupMessage?: string) {
  const history = vi.fn();

  const read = strictReadFetch(
    {
      donations: [
        {
          id: CONTRIBUTION,
          tenant_id: TENANT,
          amount: 10_000,
          currency: "usd",
          status: "completed",
          intake_format: "legacy_header",
          gift_date: "2026-06-01",
          created_at: "2026-06-01",
          updated_at: "2026-06-01",
        },
      ],
      staged_gifts: [
        {
          id: stagedGift,
          tenant_id: TENANT,
          donation_id: CONTRIBUTION,
          status: "posted",
          receipt_status: "pending",
        },
      ],
      contribution_adjustments: [],
      contribution_approval_policies: [],
      contribution_receipt_delivery_policies: [],
      contribution_corrections: [],
      contribution_correction_requests: [],
      contribution_operation_audit_events: [],
      staged_gift_allocations: [],
      donation_crm_links: [],
      audit_logs: [],
      posted_gifts: [],
    },
    undefined,
    async (name, args) => {
      if (name === "staff_receipt_delivery_states") {
        z.strictObject({
          p_contribution_ids: z.tuple([z.literal(CONTRIBUTION)]),
          p_include_attempts: z.literal(true),
        }).parse(args);

        return Response.json([]);
      }

      if (
        name !== "staff_staged_gift_holds" ||
        args.p_staged_gift_id !== stagedGift
      ) {
        throw new Error("Unexpected gift lookup");
      }

      return Response.json([]);
    },
  );

  stubCaller(caller, async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);

    if (url.pathname !== "/rest/v1/rpc/staff_gift_receipt_attempt") {
      return await read(input, init);
    }

    history(await new Request(input, init).json());

    return lookupMessage
      ? Response.json({ message: lookupMessage }, { status: 400 })
      : staffGiftReaderResponse([], init?.headers);
  });

  const request = new NextRequest(
    `https://admin.example.test/api/admin/contribution-operations/${CONTRIBUTION}`,
    { method: "GET", headers: callerHeaders(caller) },
  );

  return {
    history,
    response: inContributionRequest(request, () =>
      GET(request, {
        params: Promise.resolve({ contributionId: CONTRIBUTION }),
      }),
    ),
  };
}

describe("AL-2681 #2857 item 77: contribution operations route returns 500 Internal error regardless of tenant Stripe lookup error text", () => {
  it("mounts GET /api/admin/contribution-operations/[contributionId] from the contribution-operations route", () => {
    expect(
      readFileSync(
        `${root}apps/admin/app/api/admin/contribution-operations/[contributionId]/route.ts`,
        "utf-8",
      ).trim(),
    ).toBe(
      'export { GET } from "@asym/api/admin/contribution-operations/route";',
    );
  });

  it.each([
    "Unauthorized: upstream key vault rejected credentials",
    "Forbidden: tenants policy refused lookup",
  ])(
    "GET /api/admin/contribution-operations/[contributionId] answers 500 Internal error when a read on the caller's session fails with %s",
    async (lookupMessage) => {
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      try {
        const control = lookupReceipt();
        expect((await control.response).status).toBe(200);
        expect(control.history.mock.calls).toEqual([
          [{ p_staged_gift_id: stagedGift }],
        ]);
        const failure = lookupReceipt(lookupMessage);
        const response = await failure.response;
        expect(failure.history.mock.calls).toEqual([
          [{ p_staged_gift_id: stagedGift }],
        ]);
        expect(getAdminClient).not.toHaveBeenCalled();

        const body = z.looseObject({}).parse(await response.json());

        expect(response.status).toBe(500);
        expect(body.error).toBe("Internal error");
        expect(body.requestId).toBeTypeOf("string");
        expect(JSON.stringify(body)).not.toContain(lookupMessage);
        expect(JSON.stringify(body)).not.toContain("Unauthorized");
        expect(JSON.stringify(body)).not.toContain("Forbidden");
      } finally {
        consoleError.mockRestore();
      }
    },
  );
});
