import { isObjectValue } from "../../../../../packages/auth/guards";
import { readFileSync } from "node:fs";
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

import { membershipsForRole } from "../../../../fixtures/auth-memberships";

import type * as AuthContext from "@asym/auth/context";
import type { ProfileRevision } from "../../../../../packages/api/src/profile/revisions";
import type { Json } from "@asym/database/types";

type MissionaryPatch = {
  phone?: string | null;
  location?: string | null;
  mission_field?: string | null;
  social_links?: object;
};

type ProfileCommand = {
  p_profile_patch?: {
    first_name?: string | null;
    last_name?: string | null;
  };
  p_missionary_patch?: MissionaryPatch;
};

let revision: ProfileRevision | null = null;
let missionaryPatches: MissionaryPatch[] = [];

interface ProfileState {
  auth: AuthContext.AuthContext | null;
  profileSelects: string[];
  missionarySelects: string[];
  profileRow: Record<string, Json>;
  missionaryRow: Record<string, Json> | null;
}

const state = vi.hoisted(() => {
  const data: ProfileState = {
    auth: null,
    profileSelects: [],
    missionarySelects: [],
    profileRow: {},
    missionaryRow: null,
  };

  return {
    ...data,
    sessionRpc: vi.fn<
      (
        name: string,
        args?: ProfileCommand,
      ) => Promise<{
        data: null;
        error: { code: string; message: string; hint?: string } | null;
      }>
    >(),
  };
});

function profileFieldPoliciesQuery() {
  const filters: Record<string, string> = {};

  const byRecord = new Map<string, readonly string[]>([
    ["profiles", ["email", "first_name", "last_name", "avatar_url"]],
    [
      "missionaries",
      ["phone", "location", "tagline", "bio", "cover_url", "social_links"],
    ],
  ]);

  const chain = {
    select: () => chain,
    eq: (col: string, val: string) => {
      filters[col] = val;

      return chain;
    },
    is: async () => ({
      data: (byRecord.get(filters.record_type ?? "") ?? []).map(
        (field_key) => ({
          record_type: filters.record_type ?? "",
          field_key,
          surface: filters.surface ?? "",
          tenant_id: null,
          visible: true,
          editable: true,
          exportable: false,
          sensitivity_category: "contact",
        }),
      ),
      error: null,
    }),
  };

  return chain;
}

function actorRole() {
  if (!state.auth?.role) {
    throw new Error("Missing profile actor");
  }

  return state.auth.role;
}

const transportErrors: unknown[] = [];

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const token = request.headers.get("authorization");

        const auth = state.auth;
        const assignment = auth?.assignment;

        if (
          !assignment ||
          url.origin !== "http://127.0.0.1:54321" ||
          token !== "Bearer test-token"
        ) {
          throw new Error("Unexpected caller or missing assignment");
        }

        if (request.method === "GET" && url.pathname === "/auth/v1/user") {
          return Response.json({ id: auth.userId, email: auth.email });
        }

        if (
          request.method === "GET" &&
          url.pathname === "/rest/v1/profiles" &&
          url.searchParams.get("user_id") === `eq.${auth.userId}` &&
          url.searchParams.get("select") === "id"
        ) {
          return Response.json({ id: auth.profileId });
        }

        if (
          request.method === "POST" &&
          url.pathname === "/rest/v1/rpc/current_user_assignments"
        ) {
          return Response.json([
            {
              id: assignment.assignmentId,
              user_id: assignment.userId,
              tenant_id: assignment.tenantId,
              role: assignment.membershipRole,
              staff_role: assignment.staffRole,
              is_tenant_admin: assignment.isTenantAdmin,
              updated_at: assignment.revision,
            },
          ]);
        }

        throw new Error(
          `Unexpected profile request: ${request.method} ${url.pathname}`,
        );
      } catch (error) {
        transportErrors.push(error);
        throw error;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (transportErrors.length > 0) {
    throw new AggregateError(
      transportErrors.splice(0),
      "Unexpected profile transport",
    );
  }
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The care exclusion contract checks the exact profile and missionary select strings before PostgREST removes whitespace.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    from: (table: string) => {
      if (table === "field_policies") {
        return profileFieldPoliciesQuery();
      }

      if (table === "ministry_profile_revisions") {
        const query = {
          select: () => query,
          eq: () => query,
          order: () => query,
          limit: () => query,
          maybeSingle: async () => ({ data: revision, error: null }),
        };

        return query;
      }

      if (table !== "profiles") {
        throw new Error(`Unexpected table: ${table}`);
      }

      return {
        select: (columns: string) => {
          state.profileSelects.push(columns);

          return {
            eq: () => ({
              single: async () => ({
                data: { ...state.profileRow },
                error: null,
              }),
              maybeSingle: async () => ({
                data: { ...state.profileRow },
                error: null,
              }),
            }),
          };
        },
      };
    },
    rpc: (name: string, args?: ProfileCommand) => {
      if (name === "missionary_own_workspace_record") {
        return {
          select: (columns: string) => {
            state.missionarySelects.push(columns);

            return {
              maybeSingle: async () => ({
                data: state.missionaryRow ? { ...state.missionaryRow } : null,
                error: null,
              }),
            };
          },
        };
      }

      if (name === "donor_own_avatar_state") {
        return Promise.resolve({
          data: [{ state: "none", asset_id: null }],
          error: null,
        });
      }

      if (name === "submit_profile_revision") {
        revision = {
          id: "revision",
          review_state: "submitted",
          display_name: "Field worker",
          story: "Updated bio",
          tagline: null,
          photo_asset_id: null,
        };

        return Promise.resolve({ data: revision.id, error: null });
      }

      if (name === "update_own_profile") {
        const profilePatch = args?.p_profile_patch ?? {};

        const missionaryPatch = args?.p_missionary_patch ?? {};

        if (Object.keys(profilePatch).length > 0) {
          Object.assign(state.profileRow, profilePatch);
        }

        if (Object.keys(missionaryPatch).length > 0) {
          missionaryPatches.push(missionaryPatch);

          if (state.missionaryRow) {
            Object.assign(state.missionaryRow, missionaryPatch);
          }
        }

        return Promise.resolve({
          data: {
            profile: { ...state.profileRow, email: state.auth?.email ?? null },
            missionary: state.missionaryRow ? { ...state.missionaryRow } : null,
          },
          error: null,
        });
      }

      return state.sessionRpc(name, args);
    },
  }),
}));

const TENANT_ID = "aaaaaaaa-0000-4000-8000-00000000000a";
const USER_ID = "cccccccc-0000-4000-8000-00000000000c";
const PROFILE_ID = "10000000-0000-4000-8000-000000000001";
const MISSIONARY_ID = "20000000-0000-4000-8000-000000000001";
const ASSIGNMENT_ID = "40000000-0000-4000-8000-000000000001";

function setActor(role: "missionary" | "donor") {
  const memberships = membershipsForRole(role, TENANT_ID);
  const membership = memberships[0];
  assert.isDefined(membership);
  state.auth = {
    isAuthenticated: true,
    email: "worker@example.test",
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
    role,
  };
}

describe("GET and PATCH /api/profile care-excluding projection (W4b-R11)", () => {
  beforeEach(() => {
    revision = null;
    state.profileSelects = [];
    state.missionarySelects = [];
    missionaryPatches = [];
    setActor("missionary");
    state.profileRow = {
      id: PROFILE_ID,
      user_id: USER_ID,
      tenant_id: TENANT_ID,
      role: "missionary",
      email: "worker.before@example.test",
      first_name: "Ada",
      last_name: "Lovelace",
      full_name: "Ada Lovelace",
      display_name: "Ada L.",
      phone: "+15559990000",
      avatar_url: "https://example.test/avatar.webp",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-02T00:00:00Z",
    };
    state.missionaryRow = {
      id: MISSIONARY_ID,
      tenant_id: TENANT_ID,
      profile_id: PROFILE_ID,
      phone: "+15551112222",
      location: "Chiang Mai",
      tagline: "Community education",
      bio: "Serving families in northern Thailand.",
      cover_url: "https://example.test/cover.webp",
      social_links: {
        facebook: "https://facebook.com/ada",
        instagram: "https://instagram.com/ada",
        twitter: "https://twitter.com/ada",
        youtube: "https://youtube.com/@ada",
        website: "https://ada.example.test",
        internal_token: "must-not-leak",
      },
      mission_field: "Southeast Asia",
      funding_goal: 5000,
      current_funding: 4200,
      birth_date: "1990-01-01",
      health_status: "at_risk",
      last_check_in: "2026-11-20T00:00:00Z",
      manual_attention: true,
      health_signals: { burn_out: true },
      region: "APAC",
      timezone: "Asia/Bangkok",
    };
  });

  it("GET returns exact profile and missionary key sets with sanitized 5-key social_links and zero care fields", async () => {
    const { GET } =
      await import("../../../../../packages/api/src/profile/index");

    const response = await GET(
      new NextRequest("http://localhost/api/profile", {
        headers: {
          authorization: "Bearer test-token",
          "x-asym-role-class": actorRole(),
        },
      }),
    );

    expect(response.status).toBe(200);
    expect(state.profileSelects).toEqual([
      "id, first_name, last_name, avatar_url",
    ]);
    expect(state.missionarySelects).toEqual([
      "id, bio, tagline, location, phone, cover_url, social_links",
    ]);

    const body: unknown = await response.json();
    assert(isObjectValue(body));
    assert("profile" in body);
    assert(isObjectValue(body.profile));

    expect(Object.keys(body.profile).sort()).toEqual([
      "avatar_url",
      "display_name",
      "email",
      "first_name",
      "last_name",
      "missionary",
      "public_revision",
    ]);
    assert("missionary" in body.profile);
    const { missionary } = body.profile;
    assert(isObjectValue(missionary));
    expect(Object.keys(missionary).sort()).toEqual([
      "bio",
      "cover_url",
      "id",
      "location",
      "phone",
      "social_links",
      "tagline",
    ]);
    expect(missionary).toHaveProperty("social_links", {
      facebook: "https://facebook.com/ada",
      instagram: "https://instagram.com/ada",
      twitter: "https://twitter.com/ada",
      youtube: "https://youtube.com/@ada",
      website: "https://ada.example.test",
    });
    expect(body.profile).toEqual({
      first_name: "Ada",
      last_name: "Lovelace",
      email: "worker@example.test",
      avatar_url: null,
      display_name: null,
      public_revision: null,
      missionary: {
        id: MISSIONARY_ID,
        phone: "+15551112222",
        location: "Chiang Mai",
        tagline: "Community education",
        bio: "Serving families in northern Thailand.",
        cover_url: null,
        social_links: {
          facebook: "https://facebook.com/ada",
          instagram: "https://instagram.com/ada",
          twitter: "https://twitter.com/ada",
          youtube: "https://youtube.com/@ada",
          website: "https://ada.example.test",
        },
      },
    });
  });

  it("GET omits missionary property for non-missionary caller and returns exact profile keys", async () => {
    setActor("donor");

    const { GET } =
      await import("../../../../../packages/api/src/profile/index");

    const response = await GET(
      new NextRequest("http://localhost/api/profile", {
        headers: {
          authorization: "Bearer test-token",
          "x-asym-role-class": actorRole(),
        },
      }),
    );

    expect(response.status).toBe(200);

    const body: unknown = await response.json();
    assert(isObjectValue(body));
    assert("profile" in body);
    assert(isObjectValue(body.profile));

    expect(Object.keys(body.profile).sort()).toEqual([
      "avatar_url",
      "email",
      "first_name",
      "last_name",
    ]);
    expect(body.profile).not.toHaveProperty("missionary");
  });

  it("PATCH writes the missionary fields a worker may save and serializes exact permitted key sets", async () => {
    const { PATCH } =
      await import("../../../../../packages/api/src/profile/index");

    const response = await PATCH(
      new NextRequest("http://localhost/api/profile", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-token",
          "x-asym-role-class": actorRole(),
        },
        body: JSON.stringify({
          bio: "Updated bio",
          location: "Central Asia",
          socialLinks: {
            website: "https://updated.example.test",
            disallowed: "secret",
          },
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(missionaryPatches).toEqual([
      {
        location: "Central Asia",
        social_links: {
          website: "https://updated.example.test",
          disallowed: "secret",
        },
      },
    ]);
    expect(state.missionaryRow?.location).toBe("Central Asia");
    expect(state.missionarySelects).toEqual([
      "id, bio, tagline, location, phone, cover_url, social_links",
    ]);

    const body: unknown = await response.json();
    assert(isObjectValue(body));
    assert("profile" in body);
    assert(isObjectValue(body.profile));

    expect(Object.keys(body.profile).sort()).toEqual([
      "avatar_url",
      "display_name",
      "email",
      "first_name",
      "last_name",
      "missionary",
      "public_revision",
    ]);
    assert("missionary" in body.profile);
    const { missionary } = body.profile;
    assert(isObjectValue(missionary));
    expect(Object.keys(missionary).sort()).toEqual([
      "bio",
      "cover_url",
      "id",
      "location",
      "phone",
      "social_links",
      "tagline",
    ]);
    expect(missionary).toHaveProperty("bio", "Updated bio");
    expect(missionary).toHaveProperty("social_links", {
      facebook: null,
      instagram: null,
      twitter: null,
      youtube: null,
      website: "https://updated.example.test",
    });
    expect(body.profile).toHaveProperty("email", "worker@example.test");
    expect(missionary).not.toHaveProperty("mission_field");
    expect(missionary).not.toHaveProperty("health_status");
    expect(missionary).not.toHaveProperty("last_check_in");
    expect(missionary).not.toHaveProperty("manual_attention");
    expect(missionary).not.toHaveProperty("health_signals");
  });

  it("PATCH that saves only the public profile answers with the login's current address, not the stored copy", async () => {
    const { PATCH } =
      await import("../../../../../packages/api/src/profile/index");

    const response = await PATCH(
      new NextRequest("http://localhost/api/profile", {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer test-token",
          "x-asym-role-class": actorRole(),
        },
        body: JSON.stringify({ submitPublicProfile: true }),
      }),
    );

    expect(response.status).toBe(200);
    expect(missionaryPatches).toEqual([]);
    await expect(response.json()).resolves.toHaveProperty(
      "profile.email",
      "worker@example.test",
    );
  });

  it.each(["missionary", "donor"] as const)(
    "PATCH refuses missionField from a %s and saves nothing (AL-3632: the field policy lets no portal edit it)",
    async (role) => {
      setActor(role);

      const { PATCH } =
        await import("../../../../../packages/api/src/profile/index");

      const response = await PATCH(
        new NextRequest("http://localhost/api/profile", {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer test-token",
            "x-asym-role-class": actorRole(),
          },
          body: JSON.stringify({
            firstName: "Changed",
            missionField: "Central Asia",
          }),
        }),
      );

      expect(response.status).toBe(400);
      expect(missionaryPatches).toEqual([]);
      expect(state.missionaryRow?.mission_field).toBe("Southeast Asia");
      expect(state.profileRow.first_name).toBe("Ada");
    },
  );

  it("GET withholds a withdrawn revision photo address so the profile editor does not request an unreadable asset", async () => {
    revision = {
      id: "50000000-0000-4000-8000-000000000001",
      review_state: "withdrawn",
      display_name: "Field worker",
      story: "Withdrawn bio",
      tagline: "Serving locally",
      photo_asset_id: "60000000-0000-4000-8000-000000000001",
    };

    const { GET } =
      await import("../../../../../packages/api/src/profile/index");

    const response = await GET(
      new NextRequest("http://localhost/api/profile", {
        headers: {
          authorization: "Bearer test-token",
          "x-asym-role-class": actorRole(),
        },
      }),
    );

    expect(response.status).toBe(200);

    const body: unknown = await response.json();

    expect(body).toHaveProperty("profile.avatar_url", null);
    expect(body).toHaveProperty("profile.public_revision", {
      id: "50000000-0000-4000-8000-000000000001",
      state: "withdrawn",
    });
  });
});

describe("POST /api/profile/withdraw (WP7 2b)", () => {
  const REVISION_ID = "50000000-0000-4000-8000-000000000001";

  beforeEach(() => {
    setActor("missionary");
    state.sessionRpc.mockReset();
    state.sessionRpc.mockResolvedValue({ data: null, error: null });
  });

  const withdrawRequest = (body: unknown) =>
    new NextRequest("http://localhost/api/profile/withdraw", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer test-token",
        "x-asym-role-class": actorRole(),
        "sec-fetch-site": "same-origin",
      },
      body: JSON.stringify(body),
    });

  it("withdraws the missionary's own revision on their session token and mounts the thin missionary route", async () => {
    const routeSource = readFileSync(
      "apps/missionary/app/api/profile/withdraw/route.ts",
      "utf-8",
    );

    expect(routeSource).toContain("@asym/api/profile/withdraw");

    const { POST } =
      await import("../../../../../packages/api/src/profile/withdraw");

    const response = await POST(withdrawRequest({ revisionId: REVISION_ID }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ success: true });
    expect(state.sessionRpc).toHaveBeenCalledWith(
      "withdraw_own_profile_revision",
      { p_tenant_id: TENANT_ID, p_revision_id: REVISION_ID },
    );
  });

  it("refuses non-missionary callers with 403 and invalid revision ids with 400", async () => {
    const { POST } =
      await import("../../../../../packages/api/src/profile/withdraw");

    setActor("donor");
    expect(
      (await POST(withdrawRequest({ revisionId: REVISION_ID }))).status,
    ).toBe(403);
    expect(state.sessionRpc).not.toHaveBeenCalled();

    setActor("missionary");
    expect(
      (await POST(withdrawRequest({ revisionId: "not-a-uuid" }))).status,
    ).toBe(400);
    expect(state.sessionRpc).not.toHaveBeenCalled();
  });

  it("maps unplaced, unauthorized and stale withdrawal database errors to 409, 404 and 409", async () => {
    const { POST } =
      await import("../../../../../packages/api/src/profile/withdraw");

    state.sessionRpc.mockResolvedValueOnce({
      data: null,
      error: {
        code: "42501",
        hint: "worker_record_not_set_up",
        message: "Not set up",
      },
    });
    const notSetUp = await POST(withdrawRequest({ revisionId: REVISION_ID }));
    expect(notSetUp.status).toBe(409);
    await expect(notSetUp.json()).resolves.toMatchObject({
      code: "WORKER_RECORD_NOT_SET_UP",
    });

    state.sessionRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "Revision unavailable" },
    });
    expect(
      (await POST(withdrawRequest({ revisionId: REVISION_ID }))).status,
    ).toBe(404);

    state.sessionRpc.mockResolvedValueOnce({
      data: null,
      error: { code: "22023", message: "Revision no longer current" },
    });
    expect(
      (await POST(withdrawRequest({ revisionId: REVISION_ID }))).status,
    ).toBe(409);
  });

  it("R10: answers 503 UNCONFIRMED when withdrawal outcome is unknown and 500 only when rollback is proved", async () => {
    const { POST } =
      await import("../../../../../packages/api/src/profile/withdraw");

    for (const code of ["", "08006", "57P01", "PGRST001", "XX000"]) {
      state.sessionRpc.mockResolvedValueOnce({
        data: null,
        error: { code, message: "connection lost" },
      });
      const lost = await POST(withdrawRequest({ revisionId: REVISION_ID }));
      expect(lost.status, code || "empty").toBe(503);
      await expect(lost.json(), code || "empty").resolves.toMatchObject({
        code: "UNCONFIRMED",
      });
    }

    for (const code of ["57014", "40001", "40P01", "55P03"]) {
      state.sessionRpc.mockResolvedValueOnce({
        data: null,
        error: { code, message: "rolled back" },
      });
      const failed = await POST(withdrawRequest({ revisionId: REVISION_ID }));
      expect(failed.status, code).toBe(500);

      const unchangedError: unknown =
        expect.stringMatching(/Nothing was changed/i);

      await expect(failed.json(), code).resolves.toMatchObject({
        error: unchangedError,
      });
    }
  });
});
