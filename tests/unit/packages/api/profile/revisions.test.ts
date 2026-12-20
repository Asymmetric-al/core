import { z } from "zod";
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
import type { Json } from "@asym/database/types";
import type { ProfileRevision } from "../../../../../packages/api/src/profile/revisions";
import { GET, PATCH } from "../../../../../packages/api/src/profile";
import { submitProfileChanges } from "../../../../../packages/api/src/profile/revisions";

const TENANT_ID = "aaaaaaaa-0000-4000-8000-00000000000a";
const USER_ID = "cccccccc-0000-4000-8000-00000000000c";
const PROFILE_ID = "10000000-0000-4000-8000-000000000001";
const MISSIONARY_ID = "20000000-0000-4000-8000-000000000001";
const ASSIGNMENT_ID = "40000000-0000-4000-8000-000000000001";
const PHOTO_ID = "60000000-0000-4000-8000-000000000001";
const NEW_PHOTO_ID = "60000000-0000-4000-8000-000000000002";

type ProfileCommand = {
  p_tenant_id?: string;
  p_profile_patch?: { first_name?: string | null; last_name?: string | null };
  p_missionary_patch?: {
    phone?: string | null;
    location?: string | null;
    mission_field?: string | null;
    social_links?: object;
  };
  p_story?: string | null;
  p_tagline?: string | null;
  p_display_name?: string | null;
  p_photo_asset_id?: string | null;
};

type ProfileFixture = {
  auth: AuthContext.AuthenticatedContext | null;
  revisions: ProfileRevision[];
  policyMode: "review" | "automatic";
  rpcCalls: { fn: string; args: ProfileCommand }[];
  rpcError: { code?: string; message?: string; hint?: string } | null;
  profileRow: Record<string, Json>;
  missionaryRow: Record<string, Json>;
  missionaryPatches: NonNullable<ProfileCommand["p_missionary_patch"]>[];
  profileUpdates: Record<string, Json>[];
};

const state: ProfileFixture = {
  auth: null,
  revisions: [],
  policyMode: "review",
  rpcCalls: [],
  rpcError: null,
  profileRow: {},
  missionaryRow: {},
  missionaryPatches: [],
  profileUpdates: [],
};

function fieldPolicies(url: URL) {
  const byRecord = new Map<string, readonly string[]>([
    ["profiles", ["email", "first_name", "last_name", "avatar_url"]],
    [
      "missionaries",
      ["phone", "location", "tagline", "bio", "cover_url", "social_links"],
    ],
  ]);

  const record = url.searchParams.get("record_type");
  const surface = url.searchParams.get("surface");

  if (
    !record?.startsWith("eq.") ||
    !surface?.startsWith("eq.") ||
    url.searchParams.get("tenant_id") !== "is.null"
  ) {
    throw new Error("Unexpected field policy query");
  }

  const fields = byRecord.get(record.slice(3));

  if (!fields) {
    throw new Error("Unexpected profile record type");
  }

  return Response.json(
    fields.map((field_key) => ({
      record_type: record.slice(3),
      field_key,
      surface: surface.slice(3),
      tenant_id: null,
      visible: true,
      editable: true,
      exportable: false,
      sensitivity_category: "contact",
    })),
  );
}

const transportErrors: unknown[] = [];

function installTransport() {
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

        if (
          request.headers.get("x-asym-tenant") !== TENANT_ID ||
          request.headers.get("x-asym-assignment") !== ASSIGNMENT_ID
        ) {
          throw new Error("Unexpected revision assignment");
        }

        if (
          request.method === "GET" &&
          url.pathname === "/rest/v1/field_policies"
        ) {
          return fieldPolicies(url);
        }

        if (
          request.method === "GET" &&
          url.pathname === "/rest/v1/profiles" &&
          url.searchParams.get("id") === `eq.${PROFILE_ID}`
        ) {
          return Response.json(
            request.headers.get("accept") ===
              "application/vnd.pgrst.object+json"
              ? state.profileRow
              : [state.profileRow],
          );
        }

        if (
          request.method === "GET" &&
          url.pathname === "/rest/v1/ministry_profile_revisions" &&
          url.searchParams.get("tenant_id") === `eq.${TENANT_ID}` &&
          url.searchParams.get("ministry_assignment_id") ===
            `eq.${MISSIONARY_ID}`
        ) {
          return Response.json(state.revisions.slice(-1));
        }

        if (
          request.method === "POST" &&
          url.pathname === "/rest/v1/rpc/missionary_own_workspace_record"
        ) {
          return Response.json([state.missionaryRow]);
        }

        if (
          request.method === "POST" &&
          url.pathname === "/rest/v1/rpc/update_own_profile"
        ) {
          const {
            p_profile_patch: profilePatch,
            p_missionary_patch: missionaryPatch,
          } = z
            .object({
              p_tenant_id: z.literal(TENANT_ID),
              p_profile_patch: z.record(z.string(), z.json()),
              p_missionary_patch: z.looseObject({
                phone: z.string().nullish(),
                location: z.string().nullish(),
                mission_field: z.string().nullish(),
                social_links: z.record(z.string(), z.json()).optional(),
              }),
            })
            .parse(await request.json());

          if (Object.keys(profilePatch).length > 0) {
            state.profileUpdates.push(profilePatch);
            Object.assign(state.profileRow, profilePatch);
          }

          if (Object.keys(missionaryPatch).length > 0) {
            state.missionaryPatches.push(missionaryPatch);
            Object.assign(state.missionaryRow, missionaryPatch);
          }

          return Response.json({
            profile: state.profileRow,
            missionary: state.missionaryRow,
          });
        }

        if (
          request.method === "POST" &&
          url.pathname === "/rest/v1/rpc/submit_profile_revision"
        ) {
          const args = z
            .looseObject({
              p_tenant_id: z.literal(TENANT_ID),
              p_story: z.string().nullable(),
              p_tagline: z.string().nullable(),
              p_display_name: z.string().nullable(),
              p_photo_asset_id: z.string().nullable(),
            })
            .parse(await request.json());

          state.rpcCalls.push({ fn: "submit_profile_revision", args });

          if (state.rpcError) {
            return Response.json(state.rpcError, { status: 400 });
          }

          const next: ProfileRevision = {
            id: `70000000-0000-4000-8000-00000000000${state.revisions.length + 1}`,
            story: args.p_story,
            tagline: args.p_tagline,
            display_name: args.p_display_name,
            photo_asset_id: args.p_photo_asset_id,
            review_state:
              state.policyMode === "automatic" ? "approved" : "submitted",
          };

          state.revisions.push(next);

          return Response.json(next.id);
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
}

function checkTransport() {
  vi.unstubAllGlobals();

  if (transportErrors.length > 0) {
    throw new AggregateError(
      transportErrors.splice(0),
      "Unexpected profile transport",
    );
  }
}

function missionaryAuth() {
  const memberships = membershipsForRole("missionary", TENANT_ID);
  const membership = memberships[0];
  assert.isDefined(membership);
  assert.isDefined(membership.isTenantAdmin);

  return {
    isAuthenticated: true,
    email: "worker@example.test",
    memberships,
    assignment: {
      assignmentId: ASSIGNMENT_ID,
      userId: USER_ID,
      tenantId: TENANT_ID,
      membershipRole: membership.role,
      staffRole: membership.staffRole,
      isTenantAdmin: membership.isTenantAdmin,
      revision: "2026-11-30T00:00:00Z",
    },
    userId: USER_ID,
    tenantId: TENANT_ID,
    profileId: PROFILE_ID,
    role: "missionary",
  } satisfies AuthContext.AuthenticatedContext;
}

interface RequestBody {
  [field: string]: Json | undefined;
}

function patchRequest(body: RequestBody) {
  return new NextRequest("http://localhost/api/profile", {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer test-token",
      "x-asym-role-class": "missionary",
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  installTransport();
  state.auth = missionaryAuth();
  state.revisions = [];
  state.policyMode = "review";
  state.rpcCalls = [];
  state.rpcError = null;
  state.missionaryPatches = [];
  state.profileUpdates = [];
  state.profileRow = {
    id: PROFILE_ID,
    email: "worker@example.test",
    first_name: "Ada",
    last_name: "Lovelace",
    avatar_url: null,
  };
  state.missionaryRow = {
    id: MISSIONARY_ID,
    phone: "+15551112222",
    location: "Chiang Mai",
    tagline: null,
    bio: null,
    cover_url: null,
    social_links: {},
  };
});

afterEach(checkTransport);

describe("submitProfileChanges and unmocked PATCH /api/profile (R1)", () => {
  const withdrawnRevision: ProfileRevision = {
    id: "50000000-0000-4000-8000-000000000001",
    story: "Approved then withdrawn story",
    tagline: "Serving locally",
    display_name: "Field Worker",
    photo_asset_id: PHOTO_ID,
    review_state: "withdrawn",
  };

  it.each([
    ["author's own withdrawal", "review"],
    ["author's own withdrawal", "automatic"],
    ["reviewer's withdrawal", "review"],
    ["reviewer's withdrawal", "automatic"],
  ] as const)(
    "after %s under %s policy, an unrelated phone save through PATCH /api/profile does not resubmit the withdrawn revision",
    async (_withdrawalKind, mode) => {
      state.policyMode = mode;
      state.revisions = [{ ...withdrawnRevision }];

      const response = await PATCH(
        patchRequest({
          displayName: "Field Worker",
          firstName: "Ada",
          lastName: "Lovelace",
          bio: "Approved then withdrawn story",
          tagline: "Serving locally",
          location: "Chiang Mai",
          phone: "+15559990000",
          avatarUrl: null,
          socialLinks: {},
        }),
      );

      expect(response.status).toBe(200);
      expect(state.rpcCalls).toEqual([]);
      expect(state.revisions).toHaveLength(1);
      const revision1 = state.revisions[0];
      assert.isDefined(revision1);
      expect(revision1.review_state).toBe("withdrawn");
      expect(state.missionaryPatches).toEqual([
        {
          phone: "+15559990000",
          location: "Chiang Mai",
          social_links: {},
        },
      ]);

      const body: unknown = await response.json();

      expect(body).toHaveProperty("profile.public_revision", {
        id: withdrawnRevision.id,
        state: "withdrawn",
      });
      expect(body).toHaveProperty("profile.missionary.phone", "+15559990000");
    },
  );

  it("submitProfileChanges submits when a public field changes after withdrawal or when explicitly asked to submit", async () => {
    state.revisions = [{ ...withdrawnRevision }];
    const auth = missionaryAuth();

    const unchanged = await submitProfileChanges(
      patchRequest({}),
      auth,
      MISSIONARY_ID,
      {
        bio: "Approved then withdrawn story",
        tagline: "Serving locally",
        displayName: "Field Worker",
        avatarUrl: null,
      },
    );

    expect(unchanged?.review_state).toBe("withdrawn");
    expect(state.rpcCalls).toEqual([]);

    const explicit = await submitProfileChanges(
      patchRequest({}),
      auth,
      MISSIONARY_ID,
      {
        bio: "Approved then withdrawn story",
        tagline: "Serving locally",
        displayName: "Field Worker",
        avatarUrl: null,
        submitPublicProfile: true,
      },
    );

    expect(state.rpcCalls).toHaveLength(1);
    expect(explicit?.review_state).toBe("submitted");

    state.revisions = [{ ...withdrawnRevision }];
    state.rpcCalls = [];

    const edited = await submitProfileChanges(
      patchRequest({}),
      auth,
      MISSIONARY_ID,
      {
        bio: "Revised story for review",
        tagline: "Serving locally",
        displayName: "Field Worker",
        avatarUrl: `/api/media/${NEW_PHOTO_ID}`,
      },
    );

    expect(state.rpcCalls).toHaveLength(1);
    expect(edited?.story).toBe("Revised story for review");
    expect(edited?.photo_asset_id).toBe(NEW_PHOTO_ID);
  });

  it("R6 & A3: shows stored pre-release story/tagline only when no revision exists, never submits it on a personal-fields save, and submits it when explicitly submitted or edited", async () => {
    const storedStory = Array.from({ length: 400 }, (_, i) => `word${i}`).join(
      " ",
    );

    state.missionaryRow.bio = storedStory;
    state.missionaryRow.tagline = "Existing tagline";

    const loaded = await GET(
      new NextRequest("http://localhost/api/profile", {
        headers: {
          authorization: "Bearer test-token",
          "x-asym-role-class": "missionary",
        },
      }),
    );

    expect(loaded.status).toBe(200);

    const loadedBody: unknown = await loaded.json();

    expect(loadedBody).toHaveProperty("profile.public_revision", null);
    expect(loadedBody).toHaveProperty("profile.missionary.bio", storedStory);
    expect(loadedBody).toHaveProperty(
      "profile.missionary.tagline",
      "Existing tagline",
    );

    const phoneOnly = await PATCH(
      patchRequest({
        displayName: "",
        firstName: "Ada",
        lastName: "Lovelace",
        bio: storedStory,
        tagline: "Existing tagline",
        location: "Chiang Mai",
        phone: "+15559990000",
        avatarUrl: null,
        socialLinks: {},
      }),
    );

    expect(phoneOnly.status).toBe(200);
    expect(state.rpcCalls).toEqual([]);
    expect(state.missionaryRow.phone).toBe("+15559990000");

    const explicitSubmit = await PATCH(
      patchRequest({
        displayName: "",
        firstName: "Ada",
        lastName: "Lovelace",
        bio: storedStory,
        tagline: "Existing tagline",
        location: "Chiang Mai",
        phone: "+15559990000",
        avatarUrl: null,
        socialLinks: {},
        submitPublicProfile: true,
      }),
    );

    expect(explicitSubmit.status).toBe(200);
    expect(state.rpcCalls).toHaveLength(1);
    expect(state.rpcCalls[0]).toEqual({
      fn: "submit_profile_revision",
      args: {
        p_tenant_id: TENANT_ID,
        p_story: storedStory,
        p_tagline: "Existing tagline",
        p_display_name: null,
        p_photo_asset_id: null,
      },
    });
  });

  it("A3: after a safety withdrawal, the author reads their own withdrawn revision rather than pre-release stored text and a phone-only save submits nothing", async () => {
    state.missionaryRow.bio = "Old pre-release story";
    state.missionaryRow.tagline = "Old pre-release tagline";
    state.revisions = [
      {
        id: "50000000-0000-4000-8000-000000000099",
        story: "New story before restriction",
        tagline: "New tagline",
        display_name: "Field Worker",
        photo_asset_id: PHOTO_ID,
        review_state: "withdrawn",
      },
    ];

    const loaded = await GET(
      new NextRequest("http://localhost/api/profile", {
        headers: {
          authorization: "Bearer test-token",
          "x-asym-role-class": "missionary",
        },
      }),
    );

    expect(loaded.status).toBe(200);

    const loadedBody: unknown = await loaded.json();

    expect(loadedBody).toHaveProperty("profile.public_revision", {
      id: "50000000-0000-4000-8000-000000000099",
      state: "withdrawn",
    });
    expect(loadedBody).toHaveProperty("profile.avatar_url", null);
    expect(loadedBody).toHaveProperty(
      "profile.missionary.bio",
      "New story before restriction",
    );
    expect(loadedBody).toHaveProperty(
      "profile.missionary.tagline",
      "New tagline",
    );

    const phoneOnly = await PATCH(
      patchRequest({
        displayName: "Field Worker",
        firstName: "Ada",
        lastName: "Lovelace",
        bio: "New story before restriction",
        tagline: "New tagline",
        location: "Chiang Mai",
        phone: "+15559990000",
        avatarUrl: null,
        socialLinks: {},
      }),
    );

    expect(phoneOnly.status).toBe(200);
    expect(state.rpcCalls).toEqual([]);
    expect(state.missionaryRow.phone).toBe("+15559990000");
  });

  it("R8: saves personal fields when a restricted missionary saves personal and public changes together and reports the restriction without 403", async () => {
    state.rpcError = {
      code: "42501",
      hint: "profile_restricted",
      message: "This public profile is restricted",
    };

    const mixed = await PATCH(
      patchRequest({
        displayName: "",
        firstName: "Ada",
        lastName: "Lovelace",
        bio: "Attempted story while restricted",
        tagline: "",
        location: "Chiang Mai",
        phone: "+15559990000",
        avatarUrl: null,
        socialLinks: {},
      }),
    );

    expect(mixed.status).toBe(200);
    expect(state.missionaryPatches).toEqual([
      {
        phone: "+15559990000",
        location: "Chiang Mai",
        social_links: {},
      },
    ]);

    const mixedBody: unknown = await mixed.json();

    expect(mixedBody).toHaveProperty(
      "profile.missionary.phone",
      "+15559990000",
    );
    expect(mixedBody).toHaveProperty("code", "PROFILE_RESTRICTED");
    expect(mixedBody).toHaveProperty(
      "public_profile_notice",
      expect.stringMatching(/public profile/i),
    );
    expect(mixedBody).toHaveProperty(
      "public_profile_notice",
      expect.stringMatching(/restriction/i),
    );

    const publicOnly = await PATCH(
      patchRequest({ bio: "Only public change while restricted" }),
    );

    expect(publicOnly.status).toBe(409);

    const publicOnlyBody: unknown = await publicOnly.json();

    expect(publicOnlyBody).toHaveProperty("code", "PROFILE_RESTRICTED");
    expect(publicOnlyBody).toHaveProperty(
      "error",
      expect.stringMatching(/public profile/i),
    );
  });

  it("A4: saves personal fields and reports why the public part was not changed when another sign-in has a waiting revision, never 403", async () => {
    state.rpcError = {
      code: "42501",
      hint: "profile_revision_pending_other_author",
      message: "Another sign-in has a profile revision waiting for review",
    };

    const mixed = await PATCH(
      patchRequest({
        displayName: "",
        firstName: "Ada",
        lastName: "Lovelace",
        bio: "Second login edited story",
        tagline: "",
        location: "Chiang Mai",
        phone: "+15558887777",
        avatarUrl: null,
        socialLinks: {},
      }),
    );

    expect(mixed.status).toBe(200);
    expect(state.missionaryPatches).toEqual([
      {
        phone: "+15558887777",
        location: "Chiang Mai",
        social_links: {},
      },
    ]);

    const mixedBody: unknown = await mixed.json();

    expect(mixedBody).toHaveProperty(
      "profile.missionary.phone",
      "+15558887777",
    );
    expect(mixedBody).toHaveProperty(
      "code",
      "PROFILE_REVISION_PENDING_OTHER_AUTHOR",
    );
    expect(mixedBody).toHaveProperty(
      "public_profile_notice",
      expect.stringMatching(/personal details/i),
    );
    expect(mixedBody).toHaveProperty(
      "public_profile_notice",
      expect.stringMatching(/another sign-in/i),
    );

    const publicOnly = await PATCH(
      patchRequest({ bio: "Second login public-only change" }),
    );

    expect(publicOnly.status).toBe(409);

    const publicOnlyBody: unknown = await publicOnly.json();

    expect(publicOnlyBody).toHaveProperty(
      "code",
      "PROFILE_REVISION_PENDING_OTHER_AUTHOR",
    );
    expect(publicOnlyBody).toHaveProperty(
      "error",
      expect.stringMatching(/another sign-in/i),
    );
  });

  it.each(["Profile text is too long", "Choose a ready photo you uploaded"])(
    "R9: maps database input refusal 22023 (%s) to HTTP 400 with the reason, never 500",
    async (reason) => {
      state.rpcError = { code: "22023", message: reason };

      const response = await PATCH(
        patchRequest({
          bio: "Candidate story",
          avatarUrl: `/api/media/${NEW_PHOTO_ID}`,
        }),
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ error: reason });
      expect(state.missionaryPatches).toEqual([]);
      expect(state.profileUpdates).toEqual([]);
    },
  );
});
