import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { membershipsForRole } from "../../../../fixtures/auth-memberships";

import type * as AuthContext from "@asym/auth/context";
import type { ProfileRevision } from "../../../../../packages/api/src/profile/revisions";

const TENANT_ID = "aaaaaaaa-0000-4000-8000-00000000000a";
const USER_ID = "cccccccc-0000-4000-8000-00000000000c";
const PROFILE_ID = "10000000-0000-4000-8000-000000000001";
const MISSIONARY_ID = "20000000-0000-4000-8000-000000000001";
const ASSIGNMENT_ID = "40000000-0000-4000-8000-000000000001";
const PHOTO_ID = "60000000-0000-4000-8000-000000000001";
const NEW_PHOTO_ID = "60000000-0000-4000-8000-000000000002";

const state = vi.hoisted(() => ({
  auth: {} as Record<string, unknown>,
  revisions: [] as ProfileRevision[],
  policyMode: "review" as "review" | "automatic",
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  rpcError: null as { code?: string; message?: string; hint?: string } | null,
  profileRow: {} as Record<string, unknown>,
  missionaryRow: {} as Record<string, unknown>,
  missionaryPatches: [] as Record<string, unknown>[],
  profileUpdates: [] as Record<string, unknown>[],
}));

vi.mock("@asym/auth/context", async (importOriginal) => ({
  ...(await importOriginal<typeof AuthContext>()),
  getAuthContext: async () => state.auth,
}));

function fieldPoliciesQuery() {
  const filters: Record<string, string> = {};

  const byRecord: Record<string, readonly string[]> = {
    profiles: ["email", "first_name", "last_name", "avatar_url"],
    missionaries: [
      "phone",
      "location",
      "tagline",
      "bio",
      "cover_url",
      "social_links",
    ],
  };

  const chain = {
    select: () => chain,
    eq: (col: string, val: string) => {
      filters[col] = val;

      return chain;
    },
    is: async () => ({
      data: (byRecord[filters.record_type ?? ""] ?? []).map((field_key) => ({
        record_type: filters.record_type ?? "",
        field_key,
        surface: filters.surface ?? "",
        tenant_id: null,
        visible: true,
        editable: true,
        exportable: false,
        sensitivity_category: "contact",
      })),
      error: null,
    }),
  };

  return chain;
}

vi.mock(
  "../../../../../packages/api/src/shared/request-session-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../../../packages/api/src/shared/request-session-client")
    >()),
    createRequestSessionClient: async () => ({
      from: (table: string) => {
        if (table === "field_policies") {
          return fieldPoliciesQuery();
        }

        if (table === "profiles") {
          return {
            select: () => ({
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
            }),
          };
        }

        if (table !== "ministry_profile_revisions") {
          throw new Error(`Unexpected session table: ${table}`);
        }

        const query = {
          select: () => query,
          eq: () => query,
          order: () => query,
          limit: () => query,
          maybeSingle: async () => ({
            data: state.revisions.at(-1) ?? null,
            error: null,
          }),
        };

        return query;
      },
      rpc: (fn: string, args: Record<string, unknown> = {}) => {
        if (fn === "missionary_own_workspace_record") {
          return {
            select: () => ({
              maybeSingle: async () => ({
                data: { ...state.missionaryRow },
                error: null,
              }),
            }),
          };
        }

        if (fn === "update_own_profile") {
          const profilePatch = (args.p_profile_patch ?? {}) as Record<
            string,
            unknown
          >;

          const missionaryPatch = (args.p_missionary_patch ?? {}) as Record<
            string,
            unknown
          >;

          if (Object.keys(profilePatch).length > 0) {
            state.profileUpdates.push(profilePatch);
            Object.assign(state.profileRow, profilePatch);
          }

          if (Object.keys(missionaryPatch).length > 0) {
            state.missionaryPatches.push(missionaryPatch);
            Object.assign(state.missionaryRow, missionaryPatch);
          }

          return Promise.resolve({
            data: {
              profile: { ...state.profileRow },
              missionary: { ...state.missionaryRow },
            },
            error: null,
          });
        }

        state.rpcCalls.push({ fn, args });

        if (state.rpcError) {
          return Promise.resolve({ data: null, error: state.rpcError });
        }

        if (fn === "submit_profile_revision") {
          const nextId = `70000000-0000-4000-8000-00000000000${state.revisions.length + 1}`;

          const next: ProfileRevision = {
            id: nextId,
            story: (args.p_story as string | null) ?? null,
            tagline: (args.p_tagline as string | null) ?? null,
            display_name: (args.p_display_name as string | null) ?? null,
            photo_asset_id: (args.p_photo_asset_id as string | null) ?? null,
            review_state:
              state.policyMode === "automatic" ? "approved" : "submitted",
          };

          state.revisions.push(next);

          return Promise.resolve({ data: nextId, error: null });
        }

        throw new Error(`Unexpected session RPC: ${fn}`);
      },
    }),
  }),
);

import { GET, PATCH } from "../../../../../packages/api/src/profile";
import { submitProfileChanges } from "../../../../../packages/api/src/profile/revisions";

function missionaryAuth() {
  const memberships = membershipsForRole("missionary", TENANT_ID);
  const membership = memberships[0]!;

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
  };
}

function patchRequest(body: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/profile", {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer test-token",
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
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
      expect(state.revisions[0]!.review_state).toBe("withdrawn");
      expect(state.missionaryPatches).toEqual([
        {
          phone: "+15559990000",
          location: "Chiang Mai",
          social_links: {},
        },
      ]);

      const body = (await response.json()) as {
        profile: {
          public_revision: { id: string; state: string };
          missionary: { phone: string };
        };
      };

      expect(body.profile.public_revision).toEqual({
        id: withdrawnRevision.id,
        state: "withdrawn",
      });
      expect(body.profile.missionary.phone).toBe("+15559990000");
    },
  );

  it("submitProfileChanges submits when a public field changes after withdrawal or when explicitly asked to submit", async () => {
    state.revisions = [{ ...withdrawnRevision }];
    const auth = missionaryAuth();

    const unchanged = await submitProfileChanges(
      patchRequest({}),
      auth as never,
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
      auth as never,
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
      auth as never,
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
        headers: { authorization: "Bearer test-token" },
      }),
    );

    expect(loaded.status).toBe(200);

    const loadedBody = (await loaded.json()) as {
      profile: {
        public_revision: unknown;
        missionary: { bio: string | null; tagline: string | null };
      };
    };

    expect(loadedBody.profile.public_revision).toBeNull();
    expect(loadedBody.profile.missionary.bio).toBe(storedStory);
    expect(loadedBody.profile.missionary.tagline).toBe("Existing tagline");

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
        headers: { authorization: "Bearer test-token" },
      }),
    );

    expect(loaded.status).toBe(200);

    const loadedBody = (await loaded.json()) as {
      profile: {
        public_revision: { id: string; state: string } | null;
        avatar_url: string | null;
        missionary: { bio: string | null; tagline: string | null };
      };
    };

    expect(loadedBody.profile.public_revision).toEqual({
      id: "50000000-0000-4000-8000-000000000099",
      state: "withdrawn",
    });
    expect(loadedBody.profile.avatar_url).toBeNull();
    expect(loadedBody.profile.missionary.bio).toBe(
      "New story before restriction",
    );
    expect(loadedBody.profile.missionary.tagline).toBe("New tagline");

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

    const mixedBody = (await mixed.json()) as {
      profile: { missionary: { phone: string } };
      public_profile_notice?: string;
      code?: string;
    };

    expect(mixedBody.profile.missionary.phone).toBe("+15559990000");
    expect(mixedBody.code).toBe("PROFILE_RESTRICTED");
    expect(mixedBody.public_profile_notice).toMatch(/public profile/i);
    expect(mixedBody.public_profile_notice).toMatch(/restriction/i);

    const publicOnly = await PATCH(
      patchRequest({ bio: "Only public change while restricted" }),
    );

    expect(publicOnly.status).toBe(409);

    const publicOnlyBody = (await publicOnly.json()) as {
      error: string;
      code?: string;
    };

    expect(publicOnlyBody.code).toBe("PROFILE_RESTRICTED");
    expect(publicOnlyBody.error).toMatch(/public profile/i);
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

    const mixedBody = (await mixed.json()) as {
      profile: { missionary: { phone: string } };
      public_profile_notice?: string;
      code?: string;
    };

    expect(mixedBody.profile.missionary.phone).toBe("+15558887777");
    expect(mixedBody.code).toBe("PROFILE_REVISION_PENDING_OTHER_AUTHOR");
    expect(mixedBody.public_profile_notice).toMatch(/personal details/i);
    expect(mixedBody.public_profile_notice).toMatch(/another sign-in/i);

    const publicOnly = await PATCH(
      patchRequest({ bio: "Second login public-only change" }),
    );

    expect(publicOnly.status).toBe(409);

    const publicOnlyBody = (await publicOnly.json()) as {
      error: string;
      code?: string;
    };

    expect(publicOnlyBody.code).toBe("PROFILE_REVISION_PENDING_OTHER_AUTHOR");
    expect(publicOnlyBody.error).toMatch(/another sign-in/i);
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
