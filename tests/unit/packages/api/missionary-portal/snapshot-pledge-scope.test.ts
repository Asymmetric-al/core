import { describe, expect, it } from "vitest";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { defined } from "../../../../../packages/api/tests/fixtures/defined";

import { getMissionaryPortalSnapshot } from "../../../../../packages/api/src/missionary-portal/service";

type Row = Record<string, string | number | string[] | null>;

/**
 * A small table-backed stand-in for the admin client: each query applies its
 * eq/in filters to the table's rows, so the test sees what the database would
 * return rather than which calls were made.
 */
function fakeDatabase(
  tables: Record<string, Row[]>,
  afterRead?: (table: string, rows: Row[]) => void,
) {
  const rpcTables = new Map([
    ["missionary_own_workspace_record", "missionaries"],
    ["missionary_workspace_record", "missionaries"],
    ["missionary_own_partners", "donors"],
    ["missionary_own_tasks", "missionary_tasks"],
    ["missionary_workspace_tasks", "missionary_tasks"],
    ["missionary_posted_effective_lines", "posted_gift_effective_lines"],
    ["posted_gift_effective_lines_for_tenant", "posted_gift_effective_lines"],
    ["missionary_own_legacy_gifts", "donations"],
  ]);

  return createFakeSupabaseClient(async (input, init) => {
    const url = postgrestRequestUrl(input);
    const name = defined(url.pathname.split("/").at(-1));
    const rpc = url.pathname.includes("/rpc/");
    const table = rpc ? rpcTables.get(name) : name;

    if (table === undefined) {
      throw new Error(`Unexpected RPC ${name}`);
    }

    const params = url.searchParams;
    let rows = tables[table] ?? [];

    if (rpc && table !== "posted_gift_effective_lines") {
      rows = rows.filter((row) => row.tenant_id === TENANT);
    }

    for (const [column, filter] of params) {
      if (filter.startsWith("eq.")) {
        rows = rows.filter((row) => row[column] === filter.slice(3));
      }

      if (filter.startsWith("neq.")) {
        rows = rows.filter((row) => row[column] !== filter.slice(4));
      }

      if (filter.startsWith("gt.")) {
        rows = rows.filter((row) => String(row[column]) > filter.slice(3));
      }

      if (filter.startsWith("in.(")) {
        const values = filter.slice(4, -1).split(",");
        rows = rows.filter((row) => values.includes(String(row[column])));
      }
    }

    const order = params.get("order")?.split(",") ?? [];
    const offset = Number(params.get("offset"));
    const limit = params.get("limit");

    const data = [...rows]
      .sort((a, b) => {
        for (const clause of order) {
          const [column, direction] = clause.split(".");
          const left = a[defined(column)] ?? null;
          const right = b[defined(column)] ?? null;

          if (left === right) {
            continue;
          }

          const sign = direction === "asc" ? 1 : -1;

          if (left === null) {
            return sign;
          }

          if (right === null) {
            return -sign;
          }

          return sign * String(left).localeCompare(String(right));
        }

        return 0;
      })
      .slice(offset, limit === null ? undefined : offset + Number(limit))
      .map((row) => ({ ...row }));

    if (
      new Headers(init?.headers).get("accept") ===
      "application/vnd.pgrst.object+json"
    ) {
      return data[0]
        ? Response.json(data[0])
        : Response.json({ message: "not found" }, { status: 406 });
    }

    const response = Response.json(data);
    afterRead?.(table, data);

    return response;
  });
}

const TENANT = "tenant-1";
const PROFILE = "profile-jordan";
const MISSIONARY = "missionary-jordan";

const donor = (id: string) => ({
  id,
  tenant_id: TENANT,
  missionary_id: PROFILE,
  ministry_assignment_id: MISSIONARY,
  name: id,
  status: "active",
  total_given: 0,
  last_gift_amount: 0,
  last_gift_date: null,
  tags: [],
});

const pledge = (donorId: string, missionaryId: string, amount: number) => ({
  id: `pledge-${donorId}-${missionaryId}`,
  created_at: "2026-11-01T00:00:00.000Z",
  donor_id: donorId,
  missionary_id: missionaryId,
  tenant_id: TENANT,
  amount,
  currency: "USD",
  frequency: "monthly",
  status: "active",
});

describe("missionary portal committed support", () => {
  function unlinkedPledges(currency: string) {
    const unlinked = {
      ...pledge("unlinked", MISSIONARY, 2000),
      donor_id: null,
      currency,
    };

    return [
      {
        ...unlinked,
        id: "a-older",
        amount: 3000,
        created_at: "2026-10-01T00:00:00.000Z",
      },
      unlinked,
      {
        ...unlinked,
        id: "another",
        tenant_id: "tenant-2",
        amount: 4000,
        created_at: "2026-12-01T00:00:00.000Z",
      },
    ];
  }

  async function snapshotWithPledges(
    extra: ReturnType<typeof unlinkedPledges> = [],
  ) {
    const supabase = fakeDatabase({
      profiles: [
        {
          id: PROFILE,
          tenant_id: TENANT,
          first_name: "Jordan",
          last_name: "Hale",
        },
      ],
      missionaries: [
        {
          id: MISSIONARY,
          profile_id: PROFILE,
          tenant_id: TENANT,
          funding_goal: 600_000,
        },
      ],
      donors: [donor("taylor"), donor("avery")],
      donor_pledges: [
        pledge("taylor", MISSIONARY, 5000),
        // Avery also supports someone else; that commitment isn't Jordan's.
        pledge("avery", "missionary-someone-else", 9000),
        ...extra,
      ],
      donations: [],
      missionary_tasks: [],
      posts: [],
    });

    return await getMissionaryPortalSnapshot({
      sessionClient: supabase,
      assignmentId: "assignment-1",
      profileId: PROFILE,
      tenantId: TENANT,
      loginEmail: null,
    });
  }

  it.each([
    { currency: "USD", amount: 7000, expectedCurrency: "USD" },
    { currency: "CAD", amount: null, expectedCurrency: null },
  ])(
    "counts the newest authorized $currency pledge without a donor link",
    async ({ currency, amount, expectedCurrency }) => {
      const snapshot = await snapshotWithPledges(unlinkedPledges(currency));

      expect(snapshot.support.recurringMonthlyCents).toBe(amount);
      expect(snapshot.support.recurringCurrency).toBe(expectedCurrency);
      expect(snapshot.support.monthlyPartnerCount).toBe(2);
      expect(snapshot.donorRelationships.map((partner) => partner.id)).toEqual([
        "avery",
        "taylor",
      ]);
    },
  );

  it("counts only recurring gifts made to this missionary", async () => {
    const snapshot = await snapshotWithPledges();

    expect(snapshot.support.recurringMonthlyCents).toBe(5000);
    // One count for every page: partners giving monthly to this missionary.
    expect(snapshot.support.monthlyPartnerCount).toBe(1);

    const monthly = snapshot.donorRelationships
      .filter((partner) => partner.hasActivePledge)
      .map((partner) => partner.id);

    expect(monthly).toEqual(["taylor"]);
  });

  // Large ministries have more active pledges than one page holds; every one
  // counts toward committed support.
  it("counts every active pledge, past one page of rows", async () => {
    const donors = Array.from({ length: 1200 }, (_, i) => `partner-${i}`);

    const supabase = fakeDatabase({
      profiles: [{ id: PROFILE, tenant_id: TENANT, first_name: "Jordan" }],
      missionaries: [
        { id: MISSIONARY, profile_id: PROFILE, tenant_id: TENANT },
      ],
      donors: donors.map(donor),
      donor_pledges: donors.map((id) => pledge(id, MISSIONARY, 1000)),
      donations: [],
      missionary_tasks: [],
      posts: [],
    });

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: supabase,
      assignmentId: "assignment-1",
      profileId: PROFILE,
      tenantId: TENANT,
      loginEmail: null,
    });

    expect(snapshot.support.monthlyPartnerCount).toBe(1200);
    expect(snapshot.support.recurringMonthlyCents).toBe(1_200_000);
  });

  it("counts the newest pledge when primary-key order differs from creation order", async () => {
    const supabase = fakeDatabase({
      profiles: [{ id: PROFILE, tenant_id: TENANT, first_name: "Jordan" }],
      missionaries: [
        { id: MISSIONARY, profile_id: PROFILE, tenant_id: TENANT },
      ],
      donor_pledges: [
        {
          ...pledge("partner", MISSIONARY, 1000),
          id: "a-older",
          created_at: "2026-10-01T00:00:00.000Z",
        },
        {
          ...pledge("partner", MISSIONARY, 2000),
          id: "z-newer",
        },
      ],
    });

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: supabase,
      assignmentId: "assignment-1",
      profileId: PROFILE,
      tenantId: TENANT,
      loginEmail: null,
    });

    expect(snapshot.support.monthlyPartnerCount).toBe(1);
    expect(snapshot.support.recurringMonthlyCents).toBe(2000);
  });

  it("does not skip unread pledges when an earlier-page pledge is cancelled", async () => {
    const pledges = Array.from({ length: 1001 }, (_, index) =>
      pledge(`partner-${String(index).padStart(4, "0")}`, MISSIONARY, 1000),
    );

    let pageCount = 0;

    const supabase = fakeDatabase(
      {
        profiles: [{ id: PROFILE, tenant_id: TENANT, first_name: "Jordan" }],
        missionaries: [
          { id: MISSIONARY, profile_id: PROFILE, tenant_id: TENANT },
        ],
        donor_pledges: pledges,
      },
      (table, rows) => {
        if (table !== "donor_pledges" || pageCount++ !== 0) {
          return;
        }

        const firstRead = pledges.find((row) => row.id === defined(rows[0]).id);

        if (firstRead) {
          firstRead.status = "cancelled";
        }
      },
    );

    const snapshot = await getMissionaryPortalSnapshot({
      sessionClient: supabase,
      assignmentId: "assignment-1",
      profileId: PROFILE,
      tenantId: TENANT,
      loginEmail: null,
    });

    // Already-read rows reflect their read time; an unrelated unread pledge
    // must still be included after the active set shrinks between requests.
    expect(snapshot.support.monthlyPartnerCount).toBe(1001);
    expect(snapshot.support.recurringMonthlyCents).toBe(1_001_000);
  });
});
