import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { GET as staffMetrics } from "../../../../apps/admin/app/api/missionaries/[id]/metrics/route";
import { GET as missionaryMetrics } from "../../../../apps/missionary/app/api/missionaries/[id]/metrics/route";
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

const MAX_ROWS = 1000;

const history = Array.from({ length: MAX_ROWS + 1 }, (_, index) => ({
  ...line,
  posted_gift_id: `gift-${String(index).padStart(4, "0")}`,
  donor_id: `partner-${index}`,
  effective_amount_cents: 1234 + index,
}));

async function metrics(
  role: "missionary" | "staff",
  {
    lines = [line],
    failure,
    failOn = 1,
  }: { lines?: (typeof line)[]; failure?: Response; failOn?: number } = {},
) {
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

  let lookups = 0;

  vi.stubGlobal(
    "fetch",
    callerFetch(
      caller,
      async (url, request) => {
        const name = url.pathname.split("/").at(-1) ?? "";

        if (name === names) {
          lookups += 1;

          if (failure && lookups === failOn) {
            return failure;
          }

          const { p_donor_ids } = z
            .object({ p_donor_ids: z.array(z.string()) })
            .parse(await request.json());

          const ids = p_donor_ids.filter((id) => id !== "missing").toReversed();

          return Response.json(
            ids.slice(0, MAX_ROWS).map((id) =>
              role === "staff"
                ? { id, is_anonymous_to_recipient: id === "hidden" }
                : {
                    id,
                    named_to_worker: id !== "hidden",
                    donor_is_restricted_party: false,
                  },
            ),
          );
        }

        if (
          name === "missionary_posted_gift_history" ||
          name === "posted_gift_effective_lines_for_staff"
        ) {
          const offset = Number(url.searchParams.get("offset"));

          const limit = Math.min(
            Number(url.searchParams.get("limit") ?? MAX_ROWS),
            MAX_ROWS,
          );

          return Response.json(lines.slice(offset, offset + limit));
        }

        if (name === "posted_gift_anonymity_for_staff") {
          const { p_posted_gift_ids } = z
            .object({ p_posted_gift_ids: z.array(z.string()) })
            .parse(await request.json());

          return Response.json(
            lines.filter((row) =>
              p_posted_gift_ids.includes(row.posted_gift_id),
            ),
          );
        }

        const rows =
          name === "missionaries" || name === "missionary_own_workspace_record"
            ? [{ id: WORKER, tenant_id: TENANT }]
            : [];

        const single = request.headers
          .get("accept")
          ?.includes("vnd.pgrst.object");

        return Response.json(single ? rows[0] : rows);
      },
      "caller-token",
    ),
  );

  const get = role === "missionary" ? missionaryMetrics : staffMetrics;

  const response = await get(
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

    it("keeps every gift with its own visible partner past the 1,000-row cap", async () => {
      const answer = await metrics(role, { lines: history });

      expect(answer.status).toBe(200);
      expect(answer.body).toMatchObject({
        donations: history.map((gift) => ({
          id: gift.posted_gift_id,
          amount: gift.effective_amount_cents,
          donor_id: gift.donor_id,
        })),
      });
    });

    it("still redacts hidden and missing partners and an anonymous gift from a named partner", async () => {
      const lines = [
        ...history,
        { ...line, posted_gift_id: "hidden-gift", donor_id: "hidden" },
        { ...line, posted_gift_id: "missing-gift", donor_id: "missing" },
        { ...line, posted_gift_id: "named-gift" },
        { ...line, posted_gift_id: "private-gift", is_anonymous: true },
      ];

      const answer = await metrics(role, { lines });
      expect(answer.status).toBe(200);

      const { donations } = z
        .object({
          donations: z.array(
            z.object({ id: z.string(), donor_id: z.string().nullable() }),
          ),
        })
        .parse(answer.body);

      expect(donations.slice(-4)).toEqual([
        { id: "hidden-gift", donor_id: null },
        { id: "missing-gift", donor_id: null },
        { id: "named-gift", donor_id: DONOR },
        { id: "private-gift", donor_id: null },
      ]);
    });

    it.each([
      ["57014", 500, 1],
      ["42501", 403, 1],
      ["57014", 500, 2],
      ["42501", 403, 2],
    ])(
      "answers no figures on %s (HTTP %i) in partner lookup %i",
      async (code, status, failOn) => {
        vi.spyOn(console, "error").mockReturnValue(undefined);

        const answer = await metrics(role, {
          lines: failOn === 1 ? [line] : history,
          failure: Response.json({ code, message: "no" }, { status }),
          failOn,
        });

        expect(answer.status).toBe(status);
        expect(answer.body).not.toHaveProperty("donations");
      },
    );
  },
);
