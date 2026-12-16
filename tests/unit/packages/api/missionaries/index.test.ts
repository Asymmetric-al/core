import {
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { membershipsForRole } from "../../../../fixtures/auth-memberships";

import type * as AuthContext from "@asym/auth/context";
import type { Json } from "@asym/database/types";

const state = vi.hoisted(() => ({
  auth: null as AuthContext.AuthContext | null,
  rpcCalls: [] as { fn: string; args: unknown }[],
  rows: [] as Record<string, Json>[],
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthContext>()),
  getAuthContext: async () => state.auth,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const TENANT_ID = "aaaaaaaa-0000-4000-8000-00000000000a";
const USER_ID = "cccccccc-0000-4000-8000-00000000000c";
const PROFILE_ID = "10000000-0000-4000-8000-000000000001";
const ASSIGNMENT_ID = "40000000-0000-4000-8000-000000000001";

describe("GET /api/missionaries care-excluding projection (W4b-R11)", () => {
  beforeEach(() => {
    state.rpcCalls = [];

    const request: typeof fetch = async (input, init) => {
      const url = postgrestRequestUrl(input);
      const headers = new Headers(init?.headers);

      if (
        url.origin !== "http://127.0.0.1:54321" ||
        init?.method !== "POST" ||
        headers.get("authorization") !== "Bearer test-token"
      ) {
        throw new Error("Unexpected missionary directory request");
      }

      state.rpcCalls.push({
        fn: url.pathname.replace("/rest/v1/rpc/", ""),
        args: await parsePostgrestJsonBody(init, z.json()),
      });

      return Response.json(state.rows);
    };

    vi.stubGlobal("fetch", request);

    const memberships = membershipsForRole("missionary", TENANT_ID);
    const membership = memberships[0];
    assert.isDefined(membership);
    state.auth = {
      isAuthenticated: true,
      email: "m@example.test",
      memberships,
      assignment: {
        assignmentId: ASSIGNMENT_ID,
        userId: USER_ID,
        tenantId: TENANT_ID,
        membershipRole: membership.role,
        staffRole: membership.staffRole,
        isTenantAdmin: membership.isTenantAdmin === true,
        revision: "2026-11-24T00:00:00Z",
      },
      userId: USER_ID,
      tenantId: TENANT_ID,
      profileId: PROFILE_ID,
      role: "missionary",
    };
    state.rows = [
      {
        id: "20000000-0000-4000-8000-000000000001",
        linked_user_id: PROFILE_ID,
        display_name: "Peer Worker",
        tenant_id: TENANT_ID,
        profile_id: PROFILE_ID,
        bio: "Public bio",
        mission_field: "Southeast Asia",
        tagline: "Serving locally",
        cover_url: "https://example.test/cover.webp",
        health_status: "at_risk",
        last_check_in: "2026-11-20T00:00:00Z",
        manual_attention: true,
        health_signals: { crisis: true },
        region: "APAC",
        timezone: "Asia/Bangkok",
        phone: "+15550001111",
        location: "Chiang Mai",
        social_links: { facebook: "https://fb.me/peer" },
        funding_goal: 5000,
        current_funding: 4200,
        birth_date: "1990-01-01",
        profile: {
          id: PROFILE_ID,
          email: "peer@example.test",
          first_name: "Peer",
          last_name: "Worker",
          avatar_url: "https://example.test/avatar.webp",
          role: "missionary",
          tenant_id: TENANT_ID,
          user_id: USER_ID,
        },
      },
    ];
  });

  it("reads missionary_tenant_directory and serializes exact keys with no care or extra fields", async () => {
    const { GET } =
      await import("../../../../../packages/api/src/missionaries/index");

    const response = await GET(
      new NextRequest("http://localhost/api/missionaries?limit=10&offset=0", {
        headers: { authorization: "Bearer test-token" },
      }),
    );

    expect(response.status).toBe(200);
    expect(state.rpcCalls).toEqual([
      {
        fn: "missionary_tenant_directory",
        args: { p_limit: 10, p_offset: 0 },
      },
    ]);

    const body = z
      .object({
        missionaries: z.array(z.looseObject({ profile: z.looseObject({}) })),
      })
      .parse(await response.json());

    expect(body.missionaries).toEqual([
      {
        id: "20000000-0000-4000-8000-000000000001",
        profile: { id: PROFILE_ID },
      },
    ]);
    const missionary = body.missionaries[0];
    assert.isDefined(missionary);
    expect(Object.keys(missionary).sort()).toEqual(["id", "profile"]);
    const missionary1 = body.missionaries[0];
    assert.isDefined(missionary1);
    expect(Object.keys(missionary1.profile).sort()).toEqual(["id"]);
  });
});
