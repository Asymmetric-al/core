import { expectUnusedAdminClient } from "../../../../fixtures/expect-unused-admin-client";
import { NextRequest } from "next/server";
import { afterAll, aroundEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createAuditLogger } from "@asym/lib/audit/logger";
import { partnerGiftsGET } from "../../../../../packages/api/src/missionary-portal";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import { offlineFetch } from "../../../../../packages/api/tests/unit/offline-supabase";
import {
  callerFetch,
  callerHeaders,
} from "../admin/organization-funds-fixture";
import type { Caller } from "../admin/organization-funds-fixture";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const DONOR = "00000000-0000-4000-8000-0000000000d1";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
});

afterAll(expectUnusedAdminClient);

aroundEach(async (run) => {
  await runWithOperationResources(
    {
      createAuditLogger,
      getAdminClient: () => {
        throw new Error("a partner's gifts used the service key");
      },
    },
    run,
  );
});

const GIFT_FACTS = [
  "first_gift_date",
  "gift_count",
  "last_gift_amount",
  "last_gift_date",
  "total_given",
];

const GIFT = {
  gift_id: "00000000-0000-4000-8000-0000000000e1",
  gift_date: "2027-03-31",
  currency: "usd",
  amount_cents: 2500,
  is_recurring: true,
};

function ask(
  answer: { data?: unknown; error?: unknown },
  options: {
    role?: "missionary" | "staff";
    donorId?: string;
    hidden?: string;
  } = {},
) {
  const { role = "missionary", donorId = DONOR, hidden } = options;

  const caller: Caller = {
    userId: "00000000-0000-4000-9000-000000000001",
    profileId: "00000000-0000-4000-9000-000000000001",
    tenantId: TENANT,
    assignmentId: "00000000-0000-4000-9000-0000000000a1",
    revision: "1",
    role,
    email: "worker@example.org",
    staffRole: role === "staff" ? "finance" : null,
    isTenantAdmin: false,
  };

  const asked: unknown[] = [];

  const session = callerFetch(
    caller,
    async (url, request) => {
      if (url.pathname === "/rest/v1/field_policies") {
        return Response.json(
          GIFT_FACTS.map((field_key) => ({
            record_type: "donors",
            field_key,
            surface: "missionary",
            tenant_id: null,
            visible: field_key !== hidden,
            editable: false,
            exportable: false,
            sensitivity_category: "financial",
          })),
        );
      }

      expect(url.pathname).toBe("/rest/v1/rpc/missionary_partner_gifts");
      asked.push(z.record(z.string(), z.json()).parse(await request.json()));

      return Response.json(answer.error ?? answer.data, {
        status: answer.error === undefined ? 200 : 400,
      });
    },
    "caller-token",
  );

  offlineFetch((_url, request) => session(request));

  const response = partnerGiftsGET(
    new NextRequest(`http://localhost/api/missionary/donors/${donorId}/gifts`, {
      headers: callerHeaders(caller, "caller-token"),
    }),
    { params: Promise.resolve({ donorId }) },
  );

  return { response, asked };
}

describe("one partner's gifts for the Giving tab", () => {
  it("reads them on the caller's session and never lets them be cached", async () => {
    const { response, asked } = ask({ data: [GIFT] });
    const answer = await response;

    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toContain("no-store");
    await expect(answer.json()).resolves.toEqual({ gifts: [GIFT] });
    expect(asked).toEqual([{ p_donor_id: DONOR }]);
  });

  it.each(GIFT_FACTS)(
    "lists no gift when the organization hides %s from missionaries",
    async (hidden) => {
      const answer = await ask({ data: [GIFT] }, { hidden }).response;

      expect(answer.status).toBe(200);
      await expect(answer.json()).resolves.toEqual({ gifts: [] });
    },
  );

  it("refuses staff and a malformed partner id before any read", async () => {
    const staff = ask({ data: [GIFT] }, { role: "staff" });
    expect((await staff.response).status).toBe(403);
    expect(staff.asked).toEqual([]);

    const malformed = ask({ data: [GIFT] }, { donorId: "nobody" });
    expect((await malformed.response).status).toBe(404);
    expect(malformed.asked).toEqual([]);
  });

  it.each<[string, { data?: unknown; error?: unknown }]>([
    [
      "the read fails",
      { error: { code: "57014", message: `timeout for ${DONOR}` } },
    ],
    ["a gift has no amount", { data: [{ ...GIFT, amount_cents: null }] }],
    ["a gift is worth nothing", { data: [{ ...GIFT, amount_cents: 0 }] }],
  ])("says it could not load gifts when %s", async (_label, answer) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await ask(answer).response;

    expect(response.status).toBeGreaterThanOrEqual(500);
    await expect(response.text()).resolves.not.toContain(DONOR);
  });
});
