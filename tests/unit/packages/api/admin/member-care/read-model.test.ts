import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { JsonObject } from "@asym/database/types";
import { afterEach, describe, expect, it } from "vitest";

import {
  readMemberCareDashboardSnapshot,
  readMemberCareDirectorySnapshot,
  readMemberCarePersonDetail,
  readMemberCareProfile,
} from "../../../../../../packages/api/src/reads/member-care";

const MEMBER_ID = "33333333-3333-4333-8333-333333333333";
const SECOND_ID = "44444444-4444-4444-8444-444444444444";
const ACTOR_ID = "11111111-1111-4111-8111-111111111111";
const TIME = "2026-04-12T10:00:00.123456+00:00";

const rejected: unknown[] = [];

afterEach(() => {
  if (rejected.length > 0) {
    throw new AggregateError(rejected.splice(0), "Unexpected offline request");
  }
});

function sessionAnswering(
  name: string,
  answer: JsonObject | { code: string; message: string },
  status = 200,
) {
  const calls: unknown[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    try {
      const request = new Request(input, init);

      if (
        request.method !== "POST" ||
        request.url !== `${FAKE_SUPABASE_URL}/rest/v1/rpc/${name}`
      ) {
        throw new Error(`Unexpected care request ${request.url}`);
      }

      calls.push(await request.json());

      return Response.json(answer, { status });
    } catch (error) {
      rejected.push(error);
      throw error;
    }
  });

  return { client, calls };
}

const person = {
  id: MEMBER_ID,
  location: null,
  timezone: "UTC",
  health_status: "healthy",
  last_check_in: null,
  manual_attention: false,
  region: "Africa",
  mission_field: null,
  health_signals: {
    emotional: null,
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
};

const activity = {
  id: "post",
  missionary_id: MEMBER_ID,
  author_user_id: ACTOR_ID,
  author_name_snapshot: "Care Worker",
  type: "pastoral_note",
  title: "Care thread update",
  description: "Praying with the family",
  occurred_at: TIME,
};

const goal = {
  id: "goal",
  missionary_id: MEMBER_ID,
  title: "Rest",
  status: "active",
  target_date: null,
};

const requirement = {
  id: "schedule",
  missionary_id: SECOND_ID,
  activity_type: "check_in",
  interval_days: 7,
  notes: null,
};

const overview = {
  people: [person, { ...person, id: SECOND_ID, display_name: "Ada Birch" }],
  goals: [goal, { ...goal, id: "done", title: "Done", status: "completed" }],
  requirements: [requirement],
  activities: null,
  last_contacts: null,
};

const empty = { rows: [], has_more: false };

const sections = {
  activities: empty,
  thread: { rows: [activity], has_more: false },
  privateNotes: {
    rows: [
      {
        id: "note",
        missionary_id: MEMBER_ID,
        author_user_id: ACTOR_ID,
        author_name_snapshot: null,
        content: "Personal",
        created_at: TIME,
      },
    ],
    has_more: true,
  },
  goals: { rows: [{ ...goal, updated_at: TIME }], has_more: true },
  requirements: empty,
};

describe("Member Care read truth", () => {
  it("takes the directory from one recorded read, with its total and each worker's own gaps", async () => {
    const { client, calls } = sessionAnswering(
      "read_member_care_overview",
      overview,
    );

    const result = await readMemberCareDirectorySnapshot(client);

    expect(calls).toEqual([{ p_dashboard: false }]);
    expect(result.total).toBe(290);
    expect(
      result.personnel.map(({ name, careGaps }) => [name, careGaps]),
    ).toEqual([
      ["Name not set", ["Rest"]],
      ["Ada Birch", ["Check-in every 7 days"]],
    ]);
  });

  it("answers an empty directory with a total of 0", async () => {
    const { client } = sessionAnswering("read_member_care_overview", {
      ...overview,
      people: [],
    });

    await expect(readMemberCareDirectorySnapshot(client)).resolves.toEqual({
      personnel: [],
      total: 0,
    });
  });

  it("takes the dashboard from one recorded read and invents no contact, identity or wellbeing value", async () => {
    const { client, calls } = sessionAnswering("read_member_care_overview", {
      ...overview,
      activities: [activity],
      last_contacts: {
        [MEMBER_ID]: { video_call: TIME, pastoral_note: TIME },
        [SECOND_ID]: {},
      },
    });

    const result = await readMemberCareDashboardSnapshot(client);

    expect(calls).toEqual([{ p_dashboard: true }]);
    expect(result.lastContacts).toEqual({
      [MEMBER_ID]: { "Video Call": TIME, "Pastoral Note": TIME },
      [SECOND_ID]: {},
    });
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
    expect(result.activities).toMatchObject([{ kind: "thread", id: "post" }]);
    expect(result.goals).toHaveLength(2);
    expect(result.requirements).toHaveLength(1);
    expect(result.personnelTotal).toBe(290);
  });

  it("takes a whole profile from one recorded read and continues after the last row of a longer section", async () => {
    const { client, calls } = sessionAnswering("read_member_care_profile", {
      person,
      open_goals: 2,
      sections,
    });

    const detail = await readMemberCarePersonDetail(client, MEMBER_ID);

    expect(calls).toEqual([{ p_personnel_id: MEMBER_ID }]);
    expect(detail).toMatchObject({
      personnel: { id: MEMBER_ID, careGaps: ["Rest"] },
      activities: [{ id: "post", kind: "thread" }],
      privateNotes: [{ id: "note", authorName: "Unknown" }],
      openGoalCount: 2,
      next: {
        activities: null,
        thread: null,
        privateNotes: { before: TIME, id: "note" },
        goals: { before: TIME, id: "goal" },
        requirements: null,
      },
    });
  });

  it("does not take an answer that leaves the asked section out for an empty page", async () => {
    const { client } = sessionAnswering("read_member_care_profile", {
      sections: { thread: empty },
    });

    await expect(
      readMemberCareProfile(client, MEMBER_ID, {
        section: "goals",
        before: TIME,
        id: SECOND_ID,
      }),
    ).rejects.toThrow("Failed to read member care history.");
  });

  it("keeps the refusal of the database, so that no read falls back to the tables", async () => {
    const refusal = { code: "42501", message: "refused" };

    for (const read of [
      readMemberCareDirectorySnapshot,
      readMemberCareDashboardSnapshot,
    ]) {
      const { client } = sessionAnswering(
        "read_member_care_overview",
        refusal,
        403,
      );

      await expect(read(client)).rejects.toMatchObject({ code: "42501" });
    }

    const { client } = sessionAnswering(
      "read_member_care_profile",
      refusal,
      403,
    );

    await expect(
      readMemberCarePersonDetail(client, MEMBER_ID),
    ).rejects.toMatchObject({ code: "42501" });
  });
});
