import { describe, expect, it } from "vitest";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";
import { z } from "zod";
import { jsonObjectSchema } from "../../../../../packages/database/types/json";

import {
  projectMetricsMoney,
  readMissionaryGiftHistory,
} from "../../../../../packages/api/src/missionaries/metrics";
import { getMissionaryPortalSnapshot } from "../../../../../packages/api/src/missionary-portal/service";
import { recentGifts } from "../../../../../packages/missionary/components/home/home-model";

function homeSnapshot(
  snapshot: Awaited<ReturnType<typeof getMissionaryPortalSnapshot>>,
) {
  return {
    ...snapshot,
    publicPage: {
      ...snapshot.publicPage,
      socialLinks: jsonObjectSchema.parse(snapshot.publicPage.socialLinks),
    },
  };
}

const TENANT = "11111111-1111-4111-8111-111111111111";
const WORKER = "22222222-2222-4222-8222-222222222222";
const PROFILE = "33333333-3333-4333-8333-333333333333";
const ASSIGNMENT = "44444444-4444-4444-8444-444444444444";

const legacyGift = (
  id: string,
  donorId: string | null,
  missionaryId: string | null,
  amount: number,
  refund: number,
  day: string,
) => ({
  id,
  tenant_id: TENANT,
  donor_id: donorId,
  fund_id: "fund-1",
  missionary_id: missionaryId,
  amount,
  refund_amount: refund,
  currency: "usd",
  status: "completed",
  donation_type: "one_time",
  is_recurring: false,
  gift_date: `2026-08-${day}`,
  created_at: `2026-08-${day}T00:00:00.000Z`,
});

function fakeClient(calls: string[], named = true) {
  const tables = {
    profiles: [
      {
        id: PROFILE,
        email: "worker@example.test",
        first_name: "Sam",
        last_name: "Ortiz",
        full_name: "Sam Ortiz",
        display_name: "Sam Ortiz",
        phone: null,
      },
    ],
    missionaries: [
      {
        id: WORKER,
        tenant_id: TENANT,
        worker_public_profile: null,
        mission_field: "Tokyo",
        funding_goal: 500_000,
        current_funding: 200_000,
        location: "Tokyo",
        phone: null,
        timezone: "Asia/Tokyo",
        region: "Asia",
        social_links: {},
      },
    ],
    donors: [
      {
        id: "donor-1",
        tenant_id: TENANT,
        ministry_assignment_id: WORKER,
        name: "Ada Lovelace",
        email: "ada@example.test",
        status: "active",
        ...(named && { named_to_worker: true }),
        giving_preferences: named
          ? null
          : { defaultAnonymousToRecipient: false },
        donor_is_restricted_party: false,
      },
    ],
    legacy_gifts: [
      legacyGift("gift-moved-in", null, null, 7000, 0, "10"),
      legacyGift("gift-own", "donor-1", WORKER, 2000, 0, "11"),
      legacyGift("gift-split", "donor-1", WORKER, 6001, 200, "12"),
    ],
    adjustments: [
      {
        id: "adj-moved-in",
        donation_id: "gift-moved-in",
        status: "applied",
        effective_values: { missionaryId: WORKER },
        created_at: "2026-08-12T00:00:00.000Z",
      },
      {
        id: "adj-split",
        donation_id: "gift-split",
        status: "applied",
        effective_values: {
          designationLines: [
            {
              id: "line-own",
              amountCents: 6000,
              fundId: "fund-1",
              missionaryId: WORKER,
            },
            {
              id: "line-other",
              amountCents: 4000,
              fundId: null,
              missionaryId: null,
            },
          ],
        },
        created_at: "2026-08-13T00:00:00.000Z",
      },
    ],
  };

  return createFakeSupabaseClient(async (input, init) => {
    const url = postgrestRequestUrl(input);
    const name = defined(url.pathname.split("/").at(-1));
    const params = url.searchParams;
    const rpc = url.pathname.includes("/rpc/");
    calls.push(`${rpc ? "rpc" : "from"}:${name}`);

    if (rpc && name === "missionary_own_workspace_record") {
      return Response.json(tables.missionaries[0]);
    }

    if (rpc && name === "missionary_own_partners") {
      const after = params.get("id")?.replace(/^gt\./, "");

      return Response.json(
        tables.donors.filter((row) => after === undefined || row.id > after),
      );
    }

    if (rpc && name === "missionary_own_legacy_adjustments") {
      const args = z
        .object({ p_donation_ids: z.array(z.string()) })
        .parse(await new Response(init?.body).json());

      return Response.json(
        tables.adjustments.filter((row) =>
          args.p_donation_ids.includes(row.donation_id),
        ),
      );
    }

    if (rpc && name === "missionary_own_legacy_gifts") {
      const offset = Number(params.get("offset"));
      const limit = params.get("limit");

      const rows = tables.legacy_gifts.filter((row) => {
        const tenant = params.get("tenant_id");
        const since = params.get("created_at");

        return (
          (tenant === null || tenant === `eq.${row.tenant_id}`) &&
          (since === null ||
            (since.startsWith("gte.") && row.created_at >= since.slice(4)))
        );
      });

      return Response.json(
        rows.slice(offset, limit === null ? undefined : offset + Number(limit)),
      );
    }

    if (rpc && name === "missionary_task_page") {
      return Response.json({ tasks: [], next: null });
    }

    if (
      rpc &&
      !["missionary_posted_effective_lines", "crm_missionary_labels"].includes(
        name,
      )
    ) {
      throw new Error(`Unexpected RPC ${name}`);
    }

    if (!rpc && name === "donations") {
      throw new Error(
        "a worker's legacy gifts are read through missionary_own_legacy_gifts, not by the stored worker",
      );
    }

    if (!rpc && name === "profiles") {
      const profile = tables.profiles.find(
        (row) => params.get("id") === `eq.${row.id}`,
      );

      return profile
        ? Response.json(profile)
        : Response.json(
            { code: "PGRST116", message: "not found" },
            { status: 406 },
          );
    }

    return Response.json([]);
  });
}

describe("a legacy gift moved onto a worker (AL-2671 lane A4, audit C1 #4; fix round B1, B2, N2)", () => {
  it("shows on the worker's Home as the reader returns it: the caller's own share, the moved gift unnamed, the ordinary gift from the same donor named, and no second split in the app", async () => {
    const calls: string[] = [];

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: fakeClient(calls),
      assignmentId: ASSIGNMENT,
      profileId: PROFILE,
      tenantId: TENANT,
    });

    expect(
      recentGifts(homeSnapshot(snapshot), 10).map((g) => [
        g.id,
        g.amountCents,
        g.name,
      ]),
    ).toEqual([
      ["gift-split", 5801, "Ada Lovelace"],
      ["gift-own", 2000, "Ada Lovelace"],
      ["gift-moved-in", 7000, "Anonymous partner"],
    ]);
    expect(calls).toContain("rpc:missionary_own_legacy_gifts");
    expect(calls).not.toContain("rpc:missionary_own_legacy_adjustments");
  });

  it("counts on the worker's Analytics as the same reader returns it, with the same total as Home", async () => {
    const calls: string[] = [];

    const history = await readMissionaryGiftHistory(
      fakeClient(calls),
      WORKER,
      "2026-01-01T00:00:00.000Z",
      { tenantId: TENANT, useMissionaryReader: true },
    );

    expect(history.error).toBeNull();
    const donations = projectMetricsMoney(history.data ?? []).donations;
    expect(
      donations.map((g) => [g.id, g.amount, g.status, g.donor_id]),
    ).toEqual([
      ["gift-moved-in", 7000, "completed", null],
      ["gift-own", 2000, "completed", "donor-1"],
      ["gift-split", 5801, "completed", "donor-1"],
    ]);
    expect(calls).toContain("rpc:missionary_own_legacy_gifts");
    expect(calls).not.toContain("rpc:missionary_own_legacy_adjustments");

    const home = await getMissionaryPortalSnapshot({
      sessionClient: fakeClient([]),
      assignmentId: ASSIGNMENT,
      profileId: PROFILE,
      tenantId: TENANT,
    });

    const homeTotal = recentGifts(homeSnapshot(home), 10).reduce(
      (sum, gift) => sum + gift.amountCents,
      0,
    );

    expect(donations.reduce((sum, gift) => sum + gift.amount, 0)).toBe(
      homeTotal,
    );
    expect(homeTotal).toBe(14_801);
  });

  it("withholds the donor on Home when the partner row carries no naming flag, whatever its preferences say", async () => {
    const calls: string[] = [];
    const client = fakeClient(calls, false);

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: client,
      assignmentId: ASSIGNMENT,
      profileId: PROFILE,
      tenantId: TENANT,
    });

    expect(
      recentGifts(homeSnapshot(snapshot), 10).map((g) => [g.id, g.name]),
    ).toEqual([
      ["gift-split", "Anonymous partner"],
      ["gift-own", "Anonymous partner"],
      ["gift-moved-in", "Anonymous partner"],
    ]);
  });
});
