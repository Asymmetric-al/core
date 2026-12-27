import { NextRequest } from "next/server";
import { afterEach, expect, test, vi } from "vitest";

import { GET } from "../../../../../../packages/api/src/admin/member-care/directory";

import { GET as getDetail } from "../../../../../../packages/api/src/admin/member-care/directory-detail";
import { callerFetch, callerHeaders } from "../organization-funds-fixture";

const caller = {
  userId: "11111111-1111-4111-8111-111111111111",
  email: "care@example.test",
  tenantId: "00000000-0000-0000-0000-000000000001",
  profileId: "11111111-1111-4111-8111-111111111111",
  assignmentId: "22222222-2222-4222-8222-222222222222",
  role: "staff",
  staffRole: "member_care",
  isTenantAdmin: false,
  revision: "2026-11-24T00:00:00Z",
} satisfies import("../organization-funds-fixture").Caller;

const id = "33333333-3333-4333-8333-333333333333";

const directory = [
  {
    id,
    location: null,
    timezone: null,
    health_status: null,
    last_check_in: null,
    manual_attention: null,
    region: "Africa",
    mission_field: null,
    health_signals: null,
    birth_date: null,
    first_name: null,
    last_name: null,
    full_name: null,
    display_name: "Member",
    avatar_url: null,
    total_count: 290,
  },
];

afterEach(() => {
  vi.unstubAllGlobals();
});

test("preserves the directory array contract and exposes total and cap headers", async () => {
  vi.stubGlobal(
    "fetch",
    callerFetch(caller, async (url) => {
      if (url.pathname === "/rest/v1/rpc/member_care_directory_rows") {
        return Response.json(directory);
      }

      if (
        [
          "/rest/v1/member_care_goals",
          "/rest/v1/member_care_requirements",
        ].includes(url.pathname)
      ) {
        return Response.json([]);
      }

      throw new Error(`Unexpected query ${url.pathname}`);
    }),
  );

  const response = await GET(
    new NextRequest("https://example.test/api/admin/member-care/directory", {
      headers: callerHeaders(caller),
    }),
  );

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual([
    {
      id,
      name: "Member",
      nameMissing: false,
      initials: "M",
      location: "Location not set",
      timezone: "UTC",
      status: "Healthy",
      lastCheckIn: null,
      role: "Missionary",
      region: "Africa",
      healthSignals: {
        emotional: null,
        spiritual: null,
        physical: null,
        financial: null,
      },
      careGaps: [],
      manualAttention: false,
    },
  ]);
  expect(response.headers.get("X-Total-Count")).toBe("290");
  expect(response.headers.get("X-Directory-Limit")).toBe("250");
});

const before = "2026-05-02T14:00:00.123456+00:00";
const rowId = "55555555-5555-4555-8555-555555555555";

function nextPage(section: string, time = before) {
  const params = new URLSearchParams({ section, before: time, id: rowId });

  return getDetail(
    new NextRequest(
      `https://example.test/api/admin/member-care/directory/${id}?${params}`,
      {
        headers: callerHeaders(caller),
      },
    ),
    { params: Promise.resolve({ id }) },
  );
}

test.each([
  ["activities", "member_care_activities", "occurred_at"],
  ["thread", "member_care_activities", "occurred_at"],
  ["goals", "member_care_goals", "updated_at"],
  ["requirements", "member_care_requirements", "updated_at"],
  ["privateNotes", "member_care_private_notes", "created_at"],
])(
  "continues %s alone within the caller's scope, including ties",
  async (section, table, column) => {
    const reads: URL[] = [];
    vi.stubGlobal(
      "fetch",
      callerFetch(caller, async (url) => {
        if (url.pathname === "/rest/v1/rpc/member_care_directory_rows") {
          return Response.json(directory);
        }

        reads.push(url);

        return Response.json([], { headers: { "Content-Range": "*/0" } });
      }),
    );

    const response = await nextPage(section);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    expect(reads).toHaveLength(1);
    const query = reads[0]?.searchParams;
    expect(reads[0]?.pathname).toBe(`/rest/v1/${table}`);
    expect(query?.get("tenant_id")).toBe(`eq.${caller.tenantId}`);
    expect(query?.get("missionary_id")).toBe(`eq.${id}`);
    expect(query?.get("order")).toBe(`${column}.desc,id.desc`);
    expect(query?.getAll("or")).toContain(
      `(${column}.lt.${before},and(${column}.eq.${before},id.lt.${rowId}))`,
    );

    expect(query?.get("author_user_id")).toBe(
      section === "privateNotes" ? `eq.${caller.userId}` : null,
    );
    expect(query?.get("title")).toBe(
      section === "thread" ? "eq.Care thread update" : null,
    );
    expect(
      query
        ?.getAll("or")
        .includes("(title.is.null,title.neq.Care thread update)"),
    ).toBe(section === "activities");
  },
);

test("rejects malformed history cursors and withholds pages when the profile is absent", async () => {
  const reads: string[] = [];
  vi.stubGlobal(
    "fetch",
    callerFetch(caller, async (url) => {
      reads.push(url.pathname);

      return Response.json([]);
    }),
  );

  expect((await nextPage("privateNotes", "invalid")).status).toBe(400);
  expect((await nextPage("unknown")).status).toBe(400);
  expect((await nextPage("privateNotes")).status).toBe(404);
  expect(reads).toEqual(["/rest/v1/rpc/member_care_directory_rows"]);
});
