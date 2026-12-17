import { createFakeSupabaseClient } from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { Database, Tables } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  readMemberCareDashboardSnapshot,
  readMemberCareDirectorySnapshot,
  readMemberCarePersonDetail,
} from "../../../../../../packages/api/src/reads/member-care";

const TENANT_ID = "00000000-0000-0000-0000-000000000001";
const MEMBER_ID = "33333333-3333-4333-8333-333333333333";
const ACTOR_ID = "11111111-1111-4111-8111-111111111111";

type DirectoryRow =
  Database["public"]["Functions"]["member_care_directory_rows"]["Returns"][number];

type DirectoryFixture = Pick<
  DirectoryRow,
  "id" | "total_count" | "region" | "health_signals"
> & {
  [
    Field in Exclude<
      keyof DirectoryRow,
      "id" | "total_count" | "region" | "health_signals"
    >
  ]: DirectoryRow[Field] | null;
};

type LastContacts = {
  id: string;
  video_call?: { occurred_at: string }[];
  pastoral_note?: { occurred_at: string }[];
};

type Activity = Pick<
  Tables<"member_care_activities">,
  | "id"
  | "missionary_id"
  | "author_user_id"
  | "author_name_snapshot"
  | "type"
  | "title"
  | "description"
  | "occurred_at"
>;

type QueryResult<Row> = { data: Row[]; error: null };

const rejected: unknown[] = [];

afterEach(() => {
  if (rejected.length > 0) {
    throw new AggregateError(rejected.splice(0), "Unexpected offline request");
  }
});

function createFakeSession() {
  const rpcRows: QueryResult<DirectoryFixture> = { data: [], error: null };
  const lastContactsData: QueryResult<LastContacts> = { data: [], error: null };
  const activity: QueryResult<Activity> = { data: [], error: null };
  const reads = new Map<string, URLSearchParams[]>();
  const rpc: unknown[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    try {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (
        request.method === "POST" &&
        url.pathname === "/rest/v1/rpc/member_care_directory_rows"
      ) {
        rpc.push(await request.json());

        return Response.json(rpcRows.data);
      }

      if (request.method !== "GET" || !url.pathname.startsWith("/rest/v1/")) {
        throw new Error(`Unexpected care request ${request.url}`);
      }

      const table = url.pathname.slice("/rest/v1/".length);
      const queries = reads.get(table) ?? [];
      queries.push(url.searchParams);
      reads.set(table, queries);

      switch (table) {
        case "missionaries": {
          return Response.json(lastContactsData.data);
        }

        case "member_care_activities": {
          return Response.json(activity.data);
        }

        case "member_care_private_notes":
        case "member_care_goals":
        case "member_care_requirements": {
          return Response.json([]);
        }

        default: {
          throw new Error(`Unexpected care table ${table}`);
        }
      }
    } catch (error) {
      rejected.push(error);
      throw error;
    }
  });

  return {
    client,
    reads,
    rpcRows,
    lastContactsData,
    activity,
    rpc,
  };
}

describe("Member Care read truth", () => {
  let fake: ReturnType<typeof createFakeSession>;

  beforeEach(() => {
    fake = createFakeSession();
    fake.rpcRows.data = [
      {
        id: MEMBER_ID,
        location: null,
        timezone: "UTC",
        health_status: "healthy",
        last_check_in: null,
        manual_attention: false,
        region: "Africa",
        mission_field: null,
        health_signals: {
          emotional: Number.NaN,
          spiritual: 120,
          physical: -10,
          financial: 0,
        },
        birth_date: null,
        first_name: null,
        last_name: null,
        full_name: null,
        display_name: null,
        avatar_url: null,
        total_count: 290,
      },
    ];
    fake.lastContactsData.data = [
      {
        id: MEMBER_ID,
        video_call: [{ occurred_at: "2026-02-01T12:00:00Z" }],
        pastoral_note: [{ occurred_at: "2026-01-10T12:00:00Z" }],
      },
    ];
    fake.activity.data = [
      {
        id: "post",
        missionary_id: MEMBER_ID,
        author_user_id: ACTOR_ID,
        author_name_snapshot: "Care Worker",
        type: "pastoral_note",
        title: "Care thread update",
        description: "Team note",
        occurred_at: "2026-04-11T10:00:00Z",
      },
    ];
  });

  it("reads each member's latest contacts independently of the feed with tenant-scoped embeds", async () => {
    const result = await readMemberCareDashboardSnapshot(
      fake.client,
      TENANT_ID,
    );

    expect(result.lastContacts).toEqual({
      [MEMBER_ID]: {
        "Video Call": "2026-02-01T12:00:00Z",
        "Pastoral Note": "2026-01-10T12:00:00Z",
      },
    });

    const contacts = fake.reads.get("missionaries");
    expect(contacts).toHaveLength(1);
    const query = contacts?.[0];

    for (const type of [
      "video_call",
      "in_person_visit",
      "check_in",
      "pastoral_note",
      "care_plan_update",
      "crisis_intervention",
      "birthday",
      "prayer_request",
    ]) {
      expect(query?.get(`${type}.tenant_id`)).toBe(`eq.${TENANT_ID}`);
      expect(query?.get(`${type}.type`)).toBe(`eq.${type}`);
      expect(query?.get(`${type}.order`)).toBe("occurred_at.desc");
      expect(query?.get(`${type}.limit`)).toBe("1");
    }

    expect(query?.get("pastoral_note.or")).toBe(
      "(title.is.null,title.neq.Care thread update)",
    );
    expect(query?.getAll("limit")).toEqual(["250"]);
    expect(fake.rpc).toContainEqual({
      p_tenant_id: TENANT_ID,
      p_personnel_id: null,
      p_limit: 250,
    });
  });

  it("answers a second caller in the same organization from that caller's own session in one process", async () => {
    const care = await readMemberCareDashboardSnapshot(fake.client, TENANT_ID);
    expect(care.personnel.map((person) => person.id)).toEqual([MEMBER_ID]);
    expect(care.activities).toHaveLength(1);

    const finance = createFakeSession();
    finance.lastContactsData.data = [{ id: MEMBER_ID }];

    const second = await readMemberCareDashboardSnapshot(
      finance.client,
      TENANT_ID,
    );

    expect(finance.rpc).toHaveLength(1);
    expect(second).toEqual({
      lastContacts: { [MEMBER_ID]: {} },
      personnelTotal: 0,
      personnel: [],
      activities: [],
      goals: [],
      requirements: [],
    });
  });

  it("exposes the full total separately from the capped directory and returns 0 when empty", async () => {
    const result = await readMemberCareDirectorySnapshot(
      fake.client,
      TENANT_ID,
    );

    expect(result.personnel).toHaveLength(1);
    expect(result.total).toBe(290);

    fake.rpcRows.data = [];
    const empty = await readMemberCareDirectorySnapshot(fake.client, TENANT_ID);
    expect(empty.personnel).toEqual([]);
    expect(empty.total).toBe(0);
  });

  it("does not invent contact, identity or wellbeing values", async () => {
    const result = await readMemberCareDashboardSnapshot(
      fake.client,
      TENANT_ID,
    );

    expect(result.personnel[0]).toMatchObject({
      name: "Name not set",
      nameMissing: true,
      initials: "",
      lastCheckIn: null,
      healthSignals: {
        emotional: null,
        spiritual: 100,
        physical: 0,
        financial: 0,
      },
    });
    expect(result.activities[0]).toMatchObject({ kind: "thread" });
    expect(result.personnelTotal).toBe(290);
  });

  it("keeps profile activities and private notes scoped to the requested member and actor", async () => {
    await readMemberCarePersonDetail(
      fake.client,
      TENANT_ID,
      MEMBER_ID,
      ACTOR_ID,
    );
    expect(fake.rpc).toContainEqual({
      p_tenant_id: TENANT_ID,
      p_personnel_id: MEMBER_ID,
      p_limit: 1,
    });
    expect(
      fake.reads.get("member_care_activities")?.[0]?.get("missionary_id"),
    ).toBe(`eq.${MEMBER_ID}`);
    expect(
      fake.reads.get("member_care_private_notes")?.[0]?.get("author_user_id"),
    ).toBe(`eq.${ACTOR_ID}`);
  });
});
