import { NextRequest } from "next/server";
import { afterEach, expect, test, vi } from "vitest";

import { GET } from "../../../../../../packages/api/src/admin/member-care/directory";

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

afterEach(() => {
  vi.unstubAllGlobals();
});

test("preserves the directory array contract and exposes total and cap headers", async () => {
  const id = "33333333-3333-4333-8333-333333333333";
  vi.stubGlobal(
    "fetch",
    callerFetch(caller, async (url) => {
      if (url.pathname === "/rest/v1/rpc/member_care_directory_rows") {
        return Response.json([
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
        ]);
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
