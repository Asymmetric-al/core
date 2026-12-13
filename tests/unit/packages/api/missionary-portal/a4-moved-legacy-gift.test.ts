import { describe, expect, it } from "vitest";

import {
  projectMetricsMoney,
  readMissionaryGiftHistory,
} from "../../../../../packages/api/src/missionaries/metrics";
import { getMissionaryPortalSnapshot } from "../../../../../packages/api/src/missionary-portal/service";
import { recentGifts } from "../../../../../packages/missionary/components/home/home-model";

const TENANT = "11111111-1111-4111-8111-111111111111";
const WORKER = "22222222-2222-4222-8222-222222222222";
const PROFILE = "33333333-3333-4333-8333-333333333333";
const ASSIGNMENT = "44444444-4444-4444-8444-444444444444";

type Row = Record<string, unknown>;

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

function fakeClient(calls: string[]) {
  const tables: Record<string, Row[]> = {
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
        named_to_worker: true,
        giving_preferences: null,
        donor_is_restricted_party: false,
      },
    ],
    legacy_gifts: [
      legacyGift("gift-moved-in", null, null, 7_000, 0, "10"),
      legacyGift("gift-own", "donor-1", WORKER, 2_000, 0, "11"),
      legacyGift("gift-split", "donor-1", WORKER, 6_001, 200, "12"),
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
              amountCents: 6_000,
              fundId: "fund-1",
              missionaryId: WORKER,
            },
            {
              id: "line-other",
              amountCents: 4_000,
              fundId: null,
              missionaryId: null,
            },
          ],
        },
        created_at: "2026-08-13T00:00:00.000Z",
      },
    ],
  };

  const client = {
    rpc(name: string, args?: Row) {
      calls.push(`rpc:${name}`);

      if (name === "missionary_own_workspace_record") {
        return query(tables.missionaries!);
      }

      if (name === "missionary_own_partners") {
        return query(tables.donors!);
      }

      if (name === "missionary_own_legacy_gifts") {
        return query(tables.legacy_gifts!);
      }

      if (name === "missionary_own_legacy_adjustments") {
        const ids = (args?.p_donation_ids as string[] | undefined) ?? [];

        return query(
          tables.adjustments!.filter((row) =>
            ids.includes(String(row.donation_id)),
          ),
        );
      }

      if (
        name === "missionary_posted_effective_lines" ||
        name === "crm_missionary_labels" ||
        name === "missionary_own_tasks"
      ) {
        return query([]);
      }

      throw new Error(`Unexpected RPC ${name}`);
    },
    from(table: string) {
      calls.push(`from:${table}`);

      if (table === "donations") {
        throw new Error(
          "a worker's legacy gifts are read through missionary_own_legacy_gifts, not by the stored worker",
        );
      }

      return query(tables[table] ?? []);
    },
  };

  return client;
}

function query(source: Row[]) {
  const filters: Array<(row: Row) => boolean> = [];
  let limitVal: number | null = null;
  let rangeVal: [number, number] | null = null;

  const rows = () => {
    let out = source.filter((r) => filters.every((f) => f(r)));

    if (rangeVal) {
      out = out.slice(rangeVal[0], rangeVal[1] + 1);
    } else if (limitVal !== null) {
      out = out.slice(0, limitVal);
    }

    return out;
  };

  const q = {
    select: () => q,
    eq: (col: string, val: unknown) => {
      filters.push((r) => r[col] === val);

      return q;
    },
    neq: (col: string, val: unknown) => {
      filters.push((r) => r[col] !== val);

      return q;
    },
    gte: (col: string, val: string) => {
      filters.push((r) => String(r[col] ?? "") >= val);

      return q;
    },
    gt: (col: string, val: string) => {
      filters.push((r) => String(r[col] ?? "") > val);

      return q;
    },
    in: (col: string, vals: unknown[]) => {
      filters.push((r) => vals.includes(r[col]));

      return q;
    },
    or: () => q,
    order: () => q,
    limit: (n: number) => {
      limitVal = n;

      return q;
    },
    range: (from: number, to: number) => {
      rangeVal = [from, to];

      return q;
    },
    maybeSingle: () =>
      Promise.resolve({ data: rows()[0] ?? null, error: null }),
    single: () =>
      Promise.resolve({
        data: rows()[0] ?? null,
        error: rows()[0] ? null : { code: "PGRST116", message: "not found" },
      }),
    then: (resolve: (val: { data: Row[]; error: null }) => unknown) =>
      Promise.resolve({ data: rows(), error: null }).then(resolve),
  };

  return q;
}

describe("a legacy gift moved onto a worker (AL-2671 lane A4, audit C1 #4; fix round B1, B2, N2)", () => {
  it("shows on the worker's Home as the reader returns it: the caller's own share, the moved gift unnamed, the ordinary gift from the same donor named, and no second split in the app", async () => {
    const calls: string[] = [];

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: fakeClient(calls) as never,
      assignmentId: ASSIGNMENT,
      profileId: PROFILE,
      tenantId: TENANT,
    });

    expect(
      recentGifts(snapshot, 10).map((g) => [g.id, g.amountCents, g.name]),
    ).toEqual([
      ["gift-split", 5_801, "Ada Lovelace"],
      ["gift-own", 2_000, "Ada Lovelace"],
      ["gift-moved-in", 7_000, "Anonymous partner"],
    ]);
    expect(calls).toContain("rpc:missionary_own_legacy_gifts");
    expect(calls).not.toContain("rpc:missionary_own_legacy_adjustments");
  });

  it("counts on the worker's Analytics as the same reader returns it, with the same total as Home", async () => {
    const calls: string[] = [];

    const history = await readMissionaryGiftHistory(
      fakeClient(calls) as never,
      WORKER,
      "2026-01-01T00:00:00.000Z",
      { tenantId: TENANT, useMissionaryReader: true },
    );

    expect(history.error).toBeNull();
    const donations = projectMetricsMoney(history.data ?? []).donations;
    expect(
      donations.map((g) => [g.id, g.amount, g.status, g.donor_id]),
    ).toEqual([
      ["gift-moved-in", 7_000, "completed", null],
      ["gift-own", 2_000, "completed", "donor-1"],
      ["gift-split", 5_801, "completed", "donor-1"],
    ]);
    expect(calls).toContain("rpc:missionary_own_legacy_gifts");
    expect(calls).not.toContain("rpc:missionary_own_legacy_adjustments");

    const home = await getMissionaryPortalSnapshot({
      sessionClient: fakeClient([]) as never,
      assignmentId: ASSIGNMENT,
      profileId: PROFILE,
      tenantId: TENANT,
    });

    const homeTotal = recentGifts(home, 10).reduce(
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
    const client = fakeClient(calls);
    const rpc = client.rpc.bind(client);
    client.rpc = (name: string, args?: Row) =>
      name === "missionary_own_partners"
        ? query([
            {
              id: "donor-1",
              tenant_id: TENANT,
              ministry_assignment_id: WORKER,
              name: "Ada Lovelace",
              email: "ada@example.test",
              status: "active",
              giving_preferences: { defaultAnonymousToRecipient: false },
              donor_is_restricted_party: false,
            },
          ])
        : rpc(name, args);

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: client as never,
      assignmentId: ASSIGNMENT,
      profileId: PROFILE,
      tenantId: TENANT,
    });

    expect(recentGifts(snapshot, 10).map((g) => [g.id, g.name])).toEqual([
      ["gift-split", "Anonymous partner"],
      ["gift-own", "Anonymous partner"],
      ["gift-moved-in", "Anonymous partner"],
    ]);
  });
});
