import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GET } from "../../../../packages/api/src/missionaries/metrics";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "./admin/organization-funds-fixture";

const TENANT = "00000000-0000-4000-8000-0000000000e1";
const WORKER = "00000000-0000-4000-8000-0000000000e2";
const DONOR = "00000000-0000-4000-8000-0000000000e3";
const GIFT = "00000000-0000-4000-8000-0000000000e4";

const line = {
  posted_gift_id: GIFT,
  posted_gift_line_id: "00000000-0000-4000-8000-0000000000e5",
  donor_id: DONOR,
  effective_amount_cents: 2500,
  currency: "usd",
  gift_date: "2026-11-02",
  posted_at: "2026-11-02T00:00:00+00:00",
  is_anonymous: false,
  is_recurring: false,
};

const READS = new Map<string, object[]>([
  ["missionary_own_workspace_record", [{ id: WORKER, tenant_id: TENANT }]],
  ["missionaries", [{ id: WORKER, tenant_id: TENANT }]],
  ["missionary_posted_gift_history", [line]],
  ["posted_gift_effective_lines_for_staff", [line]],
  [
    "posted_gift_anonymity_for_staff",
    [{ posted_gift_id: GIFT, is_anonymous: false }],
  ],
  [
    "missionary_own_partners",
    [{ id: DONOR, named_to_worker: true, donor_is_restricted_party: false }],
  ],
  [
    "staff_donor_recipient_anonymity",
    [{ id: DONOR, is_anonymous_to_recipient: false }],
  ],
]);

async function metrics(role: "missionary" | "staff", failure?: Response) {
  const caller = {
    ...administrator,
    tenantId: TENANT,
    email: null,
    role,
    staffRole: role === "staff" ? ("development" as const) : null,
    isTenantAdmin: false,
  };

  const names =
    role === "staff"
      ? "staff_donor_recipient_anonymity"
      : "missionary_own_partners";

  vi.stubGlobal(
    "fetch",
    callerFetch(
      caller,
      async (url, request) => {
        const name = url.pathname.split("/").at(-1) ?? "";

        if (failure && name === names) {
          return failure;
        }

        const rows = READS.get(name) ?? [];

        const single = request.headers
          .get("accept")
          ?.includes("vnd.pgrst.object");

        return Response.json(single ? rows[0] : rows);
      },
      "caller-token",
    ),
  );

  const response = await GET(
    new NextRequest(`http://localhost/api/missionaries/${WORKER}/metrics`, {
      headers: callerHeaders(caller, "caller-token"),
    }),
    { params: Promise.resolve({ id: WORKER }) },
  );

  const body: unknown = await response.json();

  return { status: response.status, body };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(["missionary", "staff"] as const)(
  "partner names behind the giving figures, for a %s",
  (role) => {
    it("names the partner of a gift", async () => {
      await expect(metrics(role)).resolves.toMatchObject({
        status: 200,
        body: { donations: [{ id: GIFT, amount: 2500, donor_id: DONOR }] },
      });
    });

    it.each([
      ["57014", 500],
      ["42501", 403],
    ])(
      "answers no figures when that read ends with %s, never a page without partners",
      async (code, status) => {
        vi.spyOn(console, "error").mockReturnValue(undefined);

        const answer = await metrics(
          role,
          Response.json({ code, message: "no" }, { status }),
        );

        expect(answer.status).toBe(status);
        expect(answer.body).not.toHaveProperty("donations");
      },
    );
  },
);
