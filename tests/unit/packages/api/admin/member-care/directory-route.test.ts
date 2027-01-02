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
      if (url.pathname === "/rest/v1/rpc/read_member_care_overview") {
        return Response.json({
          people: directory,
          goals: [],
          requirements: [],
          activities: null,
          last_contacts: null,
        });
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

test.each(["activities", "thread", "goals", "requirements", "privateNotes"])(
  "continues %s alone, in one recorded read from the caller's page mark",
  async (section) => {
    const reads: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      callerFetch(caller, async (url, request) => {
        reads.push([url.pathname, await request.json()]);

        return Response.json({
          sections: { [section]: { rows: [], has_more: false } },
        });
      }),
    );

    const response = await nextPage(section);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    expect(reads).toEqual([
      [
        "/rest/v1/rpc/read_member_care_profile",
        {
          p_personnel_id: id,
          p_section: section,
          p_before: before,
          p_before_id: rowId,
        },
      ],
    ]);
  },
);

test("rejects malformed history cursors and answers 404 when the profile is absent", async () => {
  const reads: string[] = [];
  vi.stubGlobal(
    "fetch",
    callerFetch(caller, async (url) => {
      reads.push(url.pathname);

      return Response.json(
        { code: "P0002", message: "Not found" },
        { status: 400 },
      );
    }),
  );

  expect((await nextPage("privateNotes", "invalid")).status).toBe(400);
  expect((await nextPage("unknown")).status).toBe(400);
  expect((await nextPage("privateNotes")).status).toBe(404);
  expect(reads).toEqual(["/rest/v1/rpc/read_member_care_profile"]);
});
