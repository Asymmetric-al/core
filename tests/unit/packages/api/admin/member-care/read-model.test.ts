import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../../../packages/api/tests/fixtures/strict-table-client";
import type { Database, JsonObject, Tables } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  readMemberCareDashboardSnapshot,
  readMemberCareDirectorySnapshot,
  readMemberCarePersonDetail,
} from "../../../../../../packages/api/src/reads/member-care";

const TENANT_ID = "00000000-0000-0000-0000-000000000001";
const OTHER_TENANT_ID = "00000000-0000-0000-0000-000000000002";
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
  | "tenant_id"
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

function createFakeSession(cap?: number) {
  const rpcRows: QueryResult<DirectoryFixture> = { data: [], error: null };
  const lastContactsData: QueryResult<LastContacts> = { data: [], error: null };
  const activity: Activity[] = [];

  const goals: Pick<
    Tables<"member_care_goals">,
    "id" | "tenant_id" | "missionary_id" | "title" | "status" | "updated_at"
  >[] = [];

  const requirements: Pick<
    Tables<"member_care_requirements">,
    "id" | "tenant_id" | "missionary_id" | "activity_type" | "interval_days"
  >[] = [];

  const privateNotes: Pick<
    Tables<"member_care_private_notes">,
    | "id"
    | "tenant_id"
    | "missionary_id"
    | "author_user_id"
    | "content"
    | "created_at"
  >[] = [];

  const rows = {
    member_care_activities: activity,
    member_care_goals: goals,
    member_care_private_notes: privateNotes,
    member_care_requirements: requirements,
  };

  const tables = strictTableClient<JsonObject>(rows, { cap });
  const reads = new Map<string, URLSearchParams[]>();
  const rpc: unknown[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    try {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (url.origin !== FAKE_SUPABASE_URL) {
        throw new Error(`Unexpected care destination ${url.origin}`);
      }

      if (
        request.method === "POST" &&
        url.pathname === "/rest/v1/rpc/member_care_directory_rows"
      ) {
        rpc.push(await request.json());

        return Response.json(rpcRows.data);
      }

      const head = request.method === "HEAD";

      if (
        (!head && request.method !== "GET") ||
        !url.pathname.startsWith("/rest/v1/")
      ) {
        throw new Error(`Unexpected care request ${request.url}`);
      }

      const table = url.pathname.slice("/rest/v1/".length);
      const queries = reads.get(table) ?? [];
      queries.push(url.searchParams);
      reads.set(table, queries);

      if (table === "missionaries") {
        return Response.json(lastContactsData.data);
      }

      if (!Object.hasOwn(rows, table)) {
        throw new Error(`Unexpected care table ${table}`);
      }

      if (
        table === "member_care_activities" &&
        url.searchParams.get("or") ===
          "(title.is.null,title.neq.Care thread update)"
      ) {
        return Response.json([], { headers: { "Content-Range": "*/0" } });
      }

      const query = tables.from(table);

      for (const [key, value] of url.searchParams) {
        if (key === "select") {
          query.select(
            value,
            request.headers.get("prefer")?.includes("count=exact")
              ? { count: "exact", head }
              : undefined,
          );
        } else if (
          key === "order" &&
          value.split(",").every((column) => column.endsWith(".desc"))
        ) {
          for (const column of value.split(",")) {
            query.order(column.slice(0, -5), { ascending: false });
          }
        } else if (key === "limit" && /^\d+$/.test(value)) {
          query.limit(Number(value));
        } else if (value.startsWith("eq.")) {
          query.eq(key, value.slice(3));
        } else if (value.startsWith("neq.")) {
          query.neq(key, value.slice(4));
        } else {
          throw new Error(`Unexpected care filter ${key}=${value}`);
        }
      }

      const { data, count } = await query;
      const headers = { "Content-Range": `*/${count ?? "*"}` };

      return head
        ? new Response(null, { headers })
        : Response.json(data, { headers });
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
    goals,
    requirements,
    privateNotes,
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

    const post: Activity = {
      id: "post",
      tenant_id: TENANT_ID,
      missionary_id: MEMBER_ID,
      author_user_id: ACTOR_ID,
      author_name_snapshot: "Care Worker",
      type: "pastoral_note",
      title: "Care thread update",
      description: "Team note",
      occurred_at: "2026-04-11T10:00:00Z",
    };

    fake.activity.push(post, {
      ...post,
      id: "foreign-post",
      tenant_id: OTHER_TENANT_ID,
    });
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

  it("counts open goals outside the page and continues after the actual last row under a smaller server cap", async () => {
    const limited = createFakeSession(2);
    limited.rpcRows.data = fake.rpcRows.data;
    const time = "2026-04-12T10:00:00.123456+00:00";
    const member = { tenant_id: TENANT_ID, missionary_id: MEMBER_ID };

    const id = (n: number) =>
      `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

    for (let n = 1; n <= 1002; n++) {
      limited.goals.push({
        ...member,
        id: id(n),
        title: "Goal",
        status: ["active", "pending"][n - 1] ?? "completed",
        updated_at: time,
      });
      limited.privateNotes.push({
        ...member,
        id: id(n),
        author_user_id: ACTOR_ID,
        content: "Personal",
        created_at: time,
      });
    }

    const other = {
      ...member,
      id: id(2000),
      title: "Other",
      status: "active",
      updated_at: time,
    };

    limited.goals.push(
      { ...other, tenant_id: OTHER_TENANT_ID },
      { ...other, missionary_id: id(3000) },
    );
    limited.privateNotes.push({
      ...member,
      id: id(2001),
      author_user_id: id(4000),
      content: "Someone else's note",
      created_at: time,
    });

    const detail = await readMemberCarePersonDetail(
      limited.client,
      TENANT_ID,
      MEMBER_ID,
      ACTOR_ID,
    );

    expect(detail.openGoalCount).toBe(2);
    expect(detail.goals.map((goal) => goal.id)).toEqual([id(1002), id(1001)]);
    expect(detail.privateNotes.map((note) => note.id)).toEqual([
      id(1002),
      id(1001),
    ]);
    expect(detail.next.goals).toEqual({ before: time, id: id(1001) });
    expect(detail.next.privateNotes).toEqual({ before: time, id: id(1001) });
    expect(detail.next.requirements).toBeNull();
  });

  it("keeps profile activities and private notes scoped to the requested member and actor", async () => {
    const own = { tenant_id: TENANT_ID, missionary_id: MEMBER_ID };
    const foreign = { ...own, tenant_id: OTHER_TENANT_ID };

    const note = {
      ...own,
      author_user_id: ACTOR_ID,
      content: "Care plan",
      created_at: "2026-04-12T10:00:00Z",
    };

    fake.requirements.push(
      { ...own, id: "check-in", activity_type: "check_in", interval_days: 7 },
      {
        ...foreign,
        id: "foreign-check-in",
        activity_type: "check_in",
        interval_days: 14,
      },
    );
    fake.privateNotes.push(
      { ...note, id: "note" },
      { ...note, ...foreign, id: "foreign-note" },
      { ...note, id: "other-author", author_user_id: "other-worker" },
    );

    const detail = await readMemberCarePersonDetail(
      fake.client,
      TENANT_ID,
      MEMBER_ID,
      ACTOR_ID,
    );

    expect(detail.activities.map(({ id }) => id)).toEqual(["post"]);
    expect(detail.requirements.map(({ id }) => id)).toEqual(["check-in"]);
    expect(detail.privateNotes.map(({ id }) => id)).toEqual(["note"]);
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
