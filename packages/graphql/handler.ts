import {
  DONATION_WITH_PARTIES_SELECT,
  giftWorker,
  SUPPORTER_DONATION_SELECT,
} from "@asym/api/donations/select";
import { isAnonymousToRecipient } from "@asym/api/missionary-portal/redaction";
import { CACHE_TAGS, revalidateTags } from "@asym/api/shared/cache-tags";
import { loadOpenAttributionHeldDonationIds } from "@asym/api/shared/line-based-gifts";
import { findOwnDonor, type OwnDonorLookup } from "@asym/api/shared/queries";
import { createRequestSessionClient } from "@asym/api/shared/request-session-client";
import {
  getAuthContext,
  hasContextRoleClass,
  requestScopeOf,
  requireAuth,
  requireCapability,
  requireRoleClass,
  type AuthContext,
  type AuthenticatedContext,
} from "@asym/auth/context";
import { visitorAddress } from "@asym/auth/visitor-address";
import { custodyImagePath } from "@asym/database/media-address";
import { getAdminClient } from "@asym/database/supabase/admin";
import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import {
  fetchUserPostInteractions,
  toUserPostInteractionSets,
} from "@asym/database/supabase/post-interactions";
import { createGraphQLError, createSchema, createYoga } from "graphql-yoga";

import {
  addGraphQLMinistryUpdateComment,
  applyGraphQLMinistryUpdateReaction,
} from "./ministry-update-engagement";

import type { SupabaseClient } from "@supabase/supabase-js";

interface GraphQLContext {
  auth: AuthContext;
  request: Request;
  supabaseAdmin: SupabaseClient;
}

function revalidatePostTags(postId: string) {
  revalidateTags([CACHE_TAGS.post(postId)]);
}

const POST_MISSIONARY_SELECT =
  "id, missionary:missionaries!missionary_id(id, worker_public_profile, mission_field, funding_goal, current_funding, created_at, updated_at, worker_public_name)";

const POST_COLUMNS =
  "id, tenant_id, content, media, like_count, prayer_count, comment_count, created_at, updated_at, worker_withheld";

async function postsReadByCaller(
  ctx: GraphQLContext,
  auth: AuthenticatedContext,
) {
  return createRequestSessionClient(ctx.request, requestScopeOf(auth));
}

async function requireReadablePost(
  ctx: GraphQLContext,
  auth: AuthenticatedContext,
  postId: string,
) {
  const session = await postsReadByCaller(ctx, auth);
  const { data, error } = await session
    .from("posts")
    .select("id")
    .eq("id", postId)
    .eq("tenant_id", auth.tenantId)
    .maybeSingle();
  if (error || !data)
    throw createGraphQLError("Post not found", {
      extensions: { code: "POST_NOT_FOUND" },
    });
}

async function withPostMissionaries(
  supabaseAdmin: SupabaseClient,
  posts: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  if (posts.length === 0) return [];
  const { data, error } = await supabaseAdmin
    .from("posts")
    .select(POST_MISSIONARY_SELECT)
    .in(
      "id",
      posts.map((post) => post.id as string),
    );
  if (error) throw new Error(error.message);
  const missionaries = new Map(
    ((data ?? []) as { id: string; missionary?: unknown }[]).map((row) => [
      row.id,
      row.missionary ?? null,
    ]),
  );
  return posts.map((post) => ({
    ...post,
    missionary:
      post.worker_withheld === true
        ? null
        : (missionaries.get(post.id as string) ?? null),
  }));
}

/**
 * Workers a signed-in member may see by GraphQL: publishable ones only
 * (audit 2 H-1). public.worker_is_publishable(missionaries) holds the rule
 * (not do-not-publish, security level standard or sensitive) in SQL, so no
 * source outside Mission Control reads parties. The select names no tenant or
 * profile column.
 */
const PUBLISHABLE_WORKER_SELECT =
  "id, worker_public_profile, mission_field, funding_goal, current_funding, created_at, updated_at, worker_public_name";

function publishableWorkers(
  supabaseAdmin: SupabaseClient,
  auth: AuthenticatedContext,
) {
  return supabaseAdmin
    .from("missionaries")
    .select(PUBLISHABLE_WORKER_SELECT)
    .eq("tenant_id", auth.tenantId)
    .eq("worker_is_publishable", true);
}

function yogaRpc(supabaseAdmin: SupabaseClient) {
  // Generated Supabase RPC overloads are not assignable to the structural
  // command client; narrow the wrap here instead of leaking `any` into adapters.
  return async (fn: string, rpcArgs: Record<string, unknown>) => {
    const response = await supabaseAdmin.rpc(fn as never, rpcArgs as never);
    return { data: response.data, error: response.error };
  };
}

const typeDefs = /* GraphQL */ `
  scalar DateTime

  enum UserRole {
    donor
    missionary
    admin
    staff
    super_admin
  }

  enum DonationStatus {
    pending
    processing
    completed
    failed
    refunded
  }

  """
  tenantId and role are the caller's own assignment on me and myProfile and
  null on every other profile (audit 2 L-4): a profile's own columns are no
  authority since AL-2675.
  """
  type Profile {
    id: ID!
    tenantId: ID
    userId: ID!
    role: UserRole
    firstName: String!
    lastName: String!
    email: String!
    avatarUrl: String
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  type WorkerProfile {
    id: ID!
    avatarUrl: String
  }

  """
  A publishable worker only: do-not-publish, restricted and high-risk workers
  are never returned (audit 2 H-1). tenantId and profile are always null.
  """
  type Missionary {
    id: ID!
    tenantId: ID
    publicName: String
    profile: WorkerProfile
    bio: String
    missionField: String
    fundingGoal: Int!
    currentFunding: Int!
    posts: [Post!]!
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  type Donor {
    id: ID!
    tenantId: ID!
    profile: Profile!
    donations: [Donation!]!
    totalGiven: Int!
  }

  type Donation {
    id: ID!
    tenantId: ID!
    donor: Profile
    missionary: Missionary!
    amount: Int!
    currency: String!
    status: DonationStatus!
    createdAt: DateTime!
  }

  type MediaItem {
    url: String!
    type: String!
    width: Int
    height: Int
  }

  type Post {
    id: ID!
    tenantId: ID!
    missionary: Missionary
    content: String!
    media: [MediaItem!]!
    likeCount: Int!
    prayerCount: Int!
    commentCount: Int!
    userLiked: Boolean!
    userPrayed: Boolean!
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  type Comment {
    id: ID!
    postId: ID!
    author: Profile!
    content: String!
    createdAt: DateTime!
  }

  type AuditLog {
    id: ID!
    tenantId: ID!
    userId: ID!
    action: String!
    resourceType: String!
    resourceId: ID
    details: String
    createdAt: DateTime!
  }

  type Query {
    me: Profile
    myProfile: Profile
    missionaries(limit: Int, offset: Int): [Missionary!]!
    missionary(id: ID!): Missionary
    posts(limit: Int, offset: Int): [Post!]!
    post(id: ID!): Post
    myDonations(limit: Int, offset: Int): [Donation!]!
    mySupporters(limit: Int, offset: Int): [Donation!]!
    auditLogs(limit: Int, offset: Int): [AuditLog!]!
  }

  input UpdateProfileInput {
    firstName: String
    lastName: String
    avatarUrl: String
  }

  input UpdateMissionaryInput {
    bio: String
    missionField: String
    fundingGoal: Int
  }

  """
  There is no role mutation (AL-2675, WP2c). A member's class never changes:
  the command lane's public.change_membership_role changes only a staff row's
  sub-role and tenant-administrator flag, a membership of another class is
  given by an invitation, and public.revoke_membership ends a membership
  (plan 5.4).
  """
  type Mutation {
    updateMyProfile(input: UpdateProfileInput!): Profile!
    deletePost(id: ID!): Boolean!
    likePost(postId: ID!): Boolean!
    unlikePost(postId: ID!): Boolean!
    prayForPost(postId: ID!): Boolean!
    unprayForPost(postId: ID!): Boolean!
    addComment(postId: ID!, content: String!): Comment!
    updateMissionaryProfile(input: UpdateMissionaryInput!): Missionary!
  }
`;

async function resolveGraphQLDonorAvatarState(
  supabaseAdmin: GraphQLContext["supabaseAdmin"],
  auth: AuthenticatedContext,
  profileAvatarUrl: unknown,
): Promise<{ cleared: boolean; url: string | null }> {
  const { data, error } = await supabaseAdmin
    .from("donor_avatar_uploads")
    .select("asset_id")
    .eq("tenant_id", auth.tenantId)
    .eq("user_id", auth.userId)
    .eq("is_current", true)
    .range(0, 0);
  if (error) {
    throw new Error(error.message);
  }
  const row = Array.isArray(data) ? (data[0] ?? null) : data;
  const assetId =
    row && typeof row === "object" && "asset_id" in row ? row.asset_id : null;
  if (typeof assetId === "string") {
    return { cleared: false, url: `/api/media/${assetId}` };
  }
  const { data: clearData, error: clearError } = await supabaseAdmin
    .from("donor_avatar_clears")
    .select("cleared_at")
    .eq("tenant_id", auth.tenantId)
    .eq("user_id", auth.userId)
    .range(0, 0);
  if (clearError) {
    throw new Error(clearError.message);
  }
  const clearRow = Array.isArray(clearData)
    ? (clearData[0] ?? null)
    : clearData;
  if (clearRow) {
    return { cleared: true, url: null };
  }
  return {
    cleared: false,
    url:
      typeof profileAvatarUrl === "string" &&
      !custodyImagePath(profileAvatarUrl)
        ? profileAvatarUrl
        : null,
  };
}

async function resolveGraphQLDonorAvatarUrl(
  supabaseAdmin: GraphQLContext["supabaseAdmin"],
  auth: AuthenticatedContext,
  profileAvatarUrl: unknown,
): Promise<string | null> {
  const state = await resolveGraphQLDonorAvatarState(
    supabaseAdmin,
    auth,
    profileAvatarUrl,
  );
  return state.url;
}

const resolvers = {
  Query: {
    me: async (_: unknown, __: unknown, ctx: GraphQLContext) => {
      if (!ctx.auth.isAuthenticated) return null;
      const auth = ctx.auth as AuthenticatedContext;
      const { data } = await ctx.supabaseAdmin
        .from("profiles")
        .select("*")
        .eq("id", auth.profileId)
        .single();
      if (!data) return null;
      const resolved = hasContextRoleClass(auth, "donor")
        ? {
            ...data,
            avatar_url: await resolveGraphQLDonorAvatarUrl(
              ctx.supabaseAdmin,
              auth,
              data.avatar_url,
            ),
          }
        : data;
      return mapProfile(resolved, auth);
    },

    myProfile: async (_: unknown, __: unknown, ctx: GraphQLContext) => {
      requireAuth(ctx.auth);
      const auth = ctx.auth as AuthenticatedContext;
      // The caller's own profile; the tenant is the resolved assignment's
      // (AL-2675, NR-68).
      const { data } = await ctx.supabaseAdmin
        .from("profiles")
        .select("*")
        .eq("id", auth.profileId)
        .single();
      if (!data) return null;
      const resolved = hasContextRoleClass(auth, "donor")
        ? {
            ...data,
            avatar_url: await resolveGraphQLDonorAvatarUrl(
              ctx.supabaseAdmin,
              auth,
              data.avatar_url,
            ),
          }
        : data;
      return mapProfile(resolved, auth);
    },

    missionaries: async (
      _: unknown,
      args: { limit?: number; offset?: number },
      ctx: GraphQLContext,
    ) => {
      requireAuth(ctx.auth);
      const auth = ctx.auth as AuthenticatedContext;
      const limit = args.limit || 20;
      const offset = args.offset || 0;

      const { data } = await publishableWorkers(ctx.supabaseAdmin, auth)
        .order("id", { ascending: true })
        .range(offset, offset + limit - 1);

      return (data || []).map(mapMissionary);
    },

    missionary: async (
      _: unknown,
      args: { id: string },
      ctx: GraphQLContext,
    ) => {
      requireAuth(ctx.auth);
      const auth = ctx.auth as AuthenticatedContext;

      const { data } = await publishableWorkers(ctx.supabaseAdmin, auth)
        .eq("id", args.id)
        .single();

      return data ? mapMissionary(data) : null;
    },

    posts: async (
      _: unknown,
      args: { limit?: number; offset?: number },
      ctx: GraphQLContext,
    ) => {
      requireAuth(ctx.auth);
      const auth = ctx.auth as AuthenticatedContext;
      const limit = args.limit || 20;
      const offset = args.offset || 0;

      const session = await postsReadByCaller(ctx, auth);
      const { data: rows, error } = await session
        .from("posts")
        .select(POST_COLUMNS)
        .eq("tenant_id", auth.tenantId)
        .order("created_at", { ascending: false })
        .range(offset, offset + limit - 1);
      if (error) throw new Error(error.message);
      const posts = await withPostMissionaries(
        ctx.supabaseAdmin,
        (rows ?? []) as Record<string, unknown>[],
      );

      const postIds = posts.map((p) => p.id as string);
      const interactionRows = await fetchUserPostInteractions(
        session,
        auth.userId,
        postIds,
      );
      const { likedPostIds, prayedPostIds } =
        toUserPostInteractionSets(interactionRows);

      return posts.map((post) => ({
        ...mapPost(post),
        userLiked: likedPostIds.has(post.id as string),
        userPrayed: prayedPostIds.has(post.id as string),
      }));
    },

    post: async (_: unknown, args: { id: string }, ctx: GraphQLContext) => {
      requireAuth(ctx.auth);
      const auth = ctx.auth as AuthenticatedContext;

      const session = await postsReadByCaller(ctx, auth);
      const { data: row } = await session
        .from("posts")
        .select(POST_COLUMNS)
        .eq("id", args.id)
        .eq("tenant_id", auth.tenantId)
        .maybeSingle();

      if (!row) return null;
      const [post] = await withPostMissionaries(ctx.supabaseAdmin, [
        row as Record<string, unknown>,
      ]);
      if (!post) return null;

      const interactionRows = await fetchUserPostInteractions(
        session,
        auth.userId,
        [args.id],
      );
      const { likedPostIds, prayedPostIds } =
        toUserPostInteractionSets(interactionRows);

      return {
        ...mapPost(post),
        userLiked: likedPostIds.has(args.id),
        userPrayed: prayedPostIds.has(args.id),
      };
    },

    myDonations: async (
      _: unknown,
      args: { limit?: number; offset?: number },
      ctx: GraphQLContext,
    ) => {
      requireRoleClass(ctx.auth, ["donor", "staff"]);
      const auth = ctx.auth as AuthenticatedContext;
      const limit = args.limit || 20;
      const offset = args.offset || 0;

      let lookup: OwnDonorLookup<{ id: string }>;
      try {
        lookup = await findOwnDonor(ctx.supabaseAdmin, {
          userId: auth.userId,
          tenantId: auth.tenantId,
        });
      } catch (donorError) {
        throw donationsQueryFailed("Donor lookup", donorError);
      }
      if (lookup.status === "multiple") {
        throw createGraphQLError("Multiple donor records for this account", {
          extensions: { code: "MULTIPLE_DONORS" },
        });
      }
      if (lookup.status === "none") return [];
      const donor = lookup.donor;

      const { data, error } = await ctx.supabaseAdmin
        .from("donations")
        .select(DONATION_WITH_PARTIES_SELECT)
        .eq("donor_id", donor.id)
        .eq("tenant_id", auth.tenantId)
        .order("created_at", { ascending: false })
        .range(offset, offset + limit - 1);
      if (error) throw donationsQueryFailed("Donations query", error);

      const lineBasedIds = data
        .filter(
          (row) =>
            (row as { intake_format?: string | null }).intake_format ===
            "line_based",
        )
        .map((row) => String((row as { id: unknown }).id));
      const heldIds = await loadOpenAttributionHeldDonationIds(
        ctx.supabaseAdmin,
        auth.tenantId,
        lineBasedIds,
      );

      const visibleRows = data.filter(
        (row) => !heldIds.has(String((row as { id: unknown }).id)),
      ) as unknown as Record<string, unknown>[];
      const hydrated = await hydrateDonationParties(
        ctx.supabaseAdmin,
        auth.tenantId,
        visibleRows,
        "donor",
      );

      return hydrated.map(mapDonation);
    },

    mySupporters: async (
      _: unknown,
      args: { limit?: number; offset?: number },
      ctx: GraphQLContext,
    ) => {
      requireRoleClass(ctx.auth, ["missionary", "staff"]);
      const auth = ctx.auth as AuthenticatedContext;
      const limit = args.limit || 20;
      const offset = args.offset || 0;

      // More than one missionary row for this profile is an error, not a guess.
      const { data: missionary, error: missionaryError } =
        await ctx.supabaseAdmin
          .from("missionaries")
          .select("id")
          .eq("profile_id", auth.profileId)
          .eq("tenant_id", auth.tenantId)
          .maybeSingle();
      if (missionaryError) {
        throw donationsQueryFailed("Missionary lookup", missionaryError);
      }
      if (!missionary) return [];

      const { data, error } = await ctx.supabaseAdmin
        .from("donations")
        .select(SUPPORTER_DONATION_SELECT)
        .eq("missionary_id", missionary.id)
        .eq("tenant_id", auth.tenantId)
        .order("created_at", { ascending: false })
        .range(offset, offset + limit - 1);
      if (error) throw donationsQueryFailed("Donations query", error);

      const hydrated = await hydrateDonationParties(
        ctx.supabaseAdmin,
        auth.tenantId,
        data as unknown as Record<string, unknown>[],
        "supporter",
      );

      return hydrated.map(mapSupporterDonation);
    },

    auditLogs: async (
      _: unknown,
      args: { limit?: number; offset?: number },
      ctx: GraphQLContext,
    ) => {
      requireCapability(ctx.auth, "admin.dashboard.access");
      const auth = ctx.auth as AuthenticatedContext;
      const limit = args.limit || 50;
      const offset = args.offset || 0;

      const { data } = await ctx.supabaseAdmin
        .from("audit_logs")
        .select("*")
        .eq("tenant_id", auth.tenantId)
        .order("created_at", { ascending: false })
        .range(offset, offset + limit - 1);

      return (data || []).map(mapAuditLog);
    },
  },

  Mutation: {
    updateMyProfile: async (
      _: unknown,
      args: {
        input: { firstName?: string; lastName?: string; avatarUrl?: string };
      },
      ctx: GraphQLContext,
    ) => {
      requireAuth(ctx.auth);
      const auth = ctx.auth as AuthenticatedContext;
      if (
        args.input.avatarUrl !== undefined &&
        hasContextRoleClass(auth, "missionary")
      ) {
        throw createGraphQLError(
          "Submit public profile photo changes for review",
          { extensions: { code: "PROFILE_REVIEW_REQUIRED" } },
        );
      }

      const updates: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };
      if (args.input.firstName) updates.first_name = args.input.firstName;
      if (args.input.lastName) updates.last_name = args.input.lastName;

      if (args.input.avatarUrl !== undefined) {
        const isDonor = hasContextRoleClass(auth, "donor");
        const storedRow =
          typeof args.input.avatarUrl === "string"
            ? await ctx.supabaseAdmin
                .from("profiles")
                .select("avatar_url")
                .eq("id", auth.profileId)
                .maybeSingle()
            : null;
        if (storedRow?.error) {
          throw new Error(storedRow.error.message);
        }
        const storedAvatar =
          (storedRow?.data as { avatar_url?: string | null } | null)
            ?.avatar_url ?? null;

        if (isDonor) {
          const currentDonorAvatarState =
            typeof args.input.avatarUrl === "string"
              ? await resolveGraphQLDonorAvatarState(
                  ctx.supabaseAdmin,
                  auth,
                  storedAvatar,
                )
              : null;
          let assetIdToSet: string | null | undefined;
          if (args.input.avatarUrl === null || args.input.avatarUrl === "") {
            assetIdToSet = null;
          } else {
            const unchanged = currentDonorAvatarState?.cleared
              ? false
              : args.input.avatarUrl === storedAvatar ||
                args.input.avatarUrl === currentDonorAvatarState?.url;
            if (!unchanged) {
              const canonical = custodyImagePath(args.input.avatarUrl);
              if (!canonical || args.input.avatarUrl.includes("?")) {
                throw createGraphQLError(
                  "Choose a profile photo from your uploads.",
                  { extensions: { code: "BAD_USER_INPUT" } },
                );
              }
              assetIdToSet = canonical.slice("/api/media/".length);
            }
          }
          if (assetIdToSet !== undefined) {
            const sessionClient = await createRequestSessionClient(
              ctx.request,
              requestScopeOf(auth),
            );
            const { error: avatarError } = await sessionClient.rpc(
              "set_donor_avatar",
              {
                p_tenant_id: auth.tenantId,
                p_asset_id: assetIdToSet,
              },
            );
            if (avatarError) {
              throw createGraphQLError(
                "Choose a profile photo from your uploads.",
                { extensions: { code: "BAD_USER_INPUT" } },
              );
            }
          }
        } else {
          const nextUrl = args.input.avatarUrl || null;
          if (nextUrl === null) {
            updates.avatar_url = null;
          } else if (nextUrl !== storedAvatar) {
            const configured = getSupabasePublicConfig().url;
            let allowed = false;
            if (configured && !/[?#\\]/.test(nextUrl)) {
              try {
                const origin = new URL(configured).origin;
                const parsed = new URL(nextUrl);
                const prefix = "/storage/v1/object/public/profiles/";
                if (
                  parsed.href === nextUrl &&
                  parsed.origin === origin &&
                  !parsed.username &&
                  !parsed.password &&
                  parsed.pathname.startsWith(prefix)
                ) {
                  const [purpose, tSeg, uSeg, ...rest] = parsed.pathname
                    .slice(prefix.length)
                    .split("/");
                  allowed =
                    purpose === "avatars" &&
                    tSeg === auth.tenantId &&
                    uSeg === auth.userId &&
                    rest.length > 0 &&
                    rest.every((seg) => {
                      if (!seg || /%(2f|5c)/i.test(seg)) return false;
                      try {
                        const d = decodeURIComponent(seg);
                        return d !== "." && d !== "..";
                      } catch {
                        return false;
                      }
                    });
                }
              } catch {
                allowed = false;
              }
            }
            if (!allowed) {
              throw createGraphQLError(
                "Choose a profile photo from your uploads.",
                { extensions: { code: "BAD_USER_INPUT" } },
              );
            }
            updates.avatar_url = nextUrl;
          }
        }
      }

      const { error: rpcError } = await ctx.supabaseAdmin.rpc(
        "atomic_update_profile_with_audit",
        {
          p_profile_id: auth.profileId,
          p_tenant_id: auth.tenantId,
          p_actor_user_id: auth.userId,
          p_updates: updates,
          p_ip_address: visitorAddress(ctx.request),
          p_user_agent: ctx.request.headers.get("user-agent"),
        },
      );
      if (rpcError) {
        if (rpcError.code === "P0002") throw new Error("Profile not found");
        throw new Error(rpcError.message);
      }

      // The caller's own profile (AL-2675, NR-68).
      const { data, error } = await ctx.supabaseAdmin
        .from("profiles")
        .select()
        .eq("id", auth.profileId)
        .single();
      if (error || !data)
        throw new Error(error?.message ?? "Profile not found");

      const resolved = hasContextRoleClass(auth, "donor")
        ? {
            ...data,
            avatar_url: await resolveGraphQLDonorAvatarUrl(
              ctx.supabaseAdmin,
              auth,
              data.avatar_url,
            ),
          }
        : data;
      return mapProfile(resolved, auth);
    },

    deletePost: async (
      _: unknown,
      args: { id: string },
      ctx: GraphQLContext,
    ) => {
      requireRoleClass(ctx.auth, ["staff"]);
      const auth = ctx.auth as AuthenticatedContext;

      const { error } = await ctx.supabaseAdmin.rpc(
        "atomic_delete_post_with_audit",
        {
          p_post_id: args.id,
          p_tenant_id: auth.tenantId,
          p_actor_user_id: auth.userId,
          p_audit_action: "post_deleted",
          p_details: {},
          p_ip_address: visitorAddress(ctx.request),
          p_user_agent: ctx.request.headers.get("user-agent"),
        },
      );
      if (error) throw new Error(error.message);

      revalidatePostTags(args.id);
      return true;
    },

    likePost: async (
      _: unknown,
      args: { postId: string },
      ctx: GraphQLContext,
    ) => {
      requireAuth(ctx.auth);
      const auth = ctx.auth as AuthenticatedContext;
      await requireReadablePost(ctx, auth, args.postId);

      return applyGraphQLMinistryUpdateReaction({
        rpc: yogaRpc(ctx.supabaseAdmin),
        kind: "like",
        postId: args.postId,
        userId: auth.userId,
        tenantId: auth.tenantId,
      });
    },

    unlikePost: async (
      _: unknown,
      args: { postId: string },
      ctx: GraphQLContext,
    ) => {
      requireAuth(ctx.auth);
      const auth = ctx.auth as AuthenticatedContext;
      await requireReadablePost(ctx, auth, args.postId);

      return applyGraphQLMinistryUpdateReaction({
        rpc: yogaRpc(ctx.supabaseAdmin),
        kind: "unlike",
        postId: args.postId,
        userId: auth.userId,
        tenantId: auth.tenantId,
      });
    },

    prayForPost: async (
      _: unknown,
      args: { postId: string },
      ctx: GraphQLContext,
    ) => {
      requireAuth(ctx.auth);
      const auth = ctx.auth as AuthenticatedContext;
      await requireReadablePost(ctx, auth, args.postId);

      return applyGraphQLMinistryUpdateReaction({
        rpc: yogaRpc(ctx.supabaseAdmin),
        kind: "pray",
        postId: args.postId,
        userId: auth.userId,
        tenantId: auth.tenantId,
      });
    },

    unprayForPost: async (
      _: unknown,
      args: { postId: string },
      ctx: GraphQLContext,
    ) => {
      requireAuth(ctx.auth);
      const auth = ctx.auth as AuthenticatedContext;
      await requireReadablePost(ctx, auth, args.postId);

      return applyGraphQLMinistryUpdateReaction({
        rpc: yogaRpc(ctx.supabaseAdmin),
        kind: "unpray",
        postId: args.postId,
        userId: auth.userId,
        tenantId: auth.tenantId,
      });
    },

    addComment: async (
      _: unknown,
      args: { postId: string; content: string },
      ctx: GraphQLContext,
    ) => {
      requireAuth(ctx.auth);
      const auth = ctx.auth as AuthenticatedContext;
      await requireReadablePost(ctx, auth, args.postId);

      const commentId = await addGraphQLMinistryUpdateComment({
        rpc: yogaRpc(ctx.supabaseAdmin),
        postId: args.postId,
        userId: auth.userId,
        tenantId: auth.tenantId,
        content: args.content,
      });

      const { data: comment, error } = await ctx.supabaseAdmin
        .from("post_comments")
        .select("id, post_id, user_id, content, created_at")
        .eq("id", commentId)
        .single();

      if (error || !comment)
        throw new Error(error?.message ?? "Comment not found");

      const { data: author, error: authorError } = await ctx.supabaseAdmin
        .from("profiles")
        .select("*")
        .eq("id", auth.profileId)
        .single();

      if (authorError || !author)
        throw createGraphQLError("Comment author not found", {
          extensions: { code: "COMMENT_AUTHOR_NOT_FOUND" },
        });

      revalidatePostTags(args.postId);
      return mapComment(comment, author, auth);
    },

    updateMissionaryProfile: async (
      _: unknown,
      args: {
        input: { bio?: string; missionField?: string; fundingGoal?: number };
      },
      ctx: GraphQLContext,
    ) => {
      requireRoleClass(ctx.auth, ["missionary"]);
      const auth = ctx.auth as AuthenticatedContext;
      if (args.input.bio !== undefined) {
        throw createGraphQLError("Submit public profile changes for review", {
          extensions: { code: "PROFILE_REVIEW_REQUIRED" },
        });
      }

      const updates: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };
      if (args.input.missionField !== undefined)
        updates.mission_field = args.input.missionField;
      if (args.input.fundingGoal !== undefined)
        updates.funding_goal = args.input.fundingGoal;

      const { error: rpcError } = await ctx.supabaseAdmin.rpc(
        "atomic_update_missionary_with_audit",
        {
          p_profile_id: auth.profileId,
          p_tenant_id: auth.tenantId,
          p_actor_user_id: auth.userId,
          p_updates: updates,
          p_ip_address: visitorAddress(ctx.request),
          p_user_agent: ctx.request.headers.get("user-agent"),
        },
      );
      if (rpcError) {
        if (rpcError.code === "P0002") throw new Error("Missionary not found");
        throw new Error(rpcError.message);
      }

      const { data, error } = await ctx.supabaseAdmin
        .from("missionaries")
        .select(
          "id, worker_public_profile, mission_field, funding_goal, current_funding, created_at, updated_at, worker_public_name",
        )
        .eq("profile_id", auth.profileId)
        .eq("tenant_id", auth.tenantId)
        .single();
      if (error || !data)
        throw new Error(error?.message ?? "Missionary not found");

      return mapMissionary(data);
    },
  },
};

/**
 * A profile. Given a scope (the caller's own profile, or a member found by
 * membership), the tenant and role are that membership's. The profile's own
 * columns are no authority since AL-2675, so without a scope a nested
 * display profile carries neither (audit 2 L-4).
 */
export function mapProfile(
  data: Record<string, unknown> | null,
  scope?: { tenantId: string | null; role: string | null },
) {
  if (!data) return null;
  return {
    id: data.id,
    ...(scope ? { tenantId: scope.tenantId, role: scope.role } : {}),
    userId: data.user_id,
    firstName: data.first_name,
    lastName: data.last_name,
    email: data.email,
    avatarUrl: data.avatar_url,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
  };
}

/**
 * A worker. Neither the tenant nor the internal profile id leaves the server
 * (audit 2 H-1, L-7): tenantId is always null, and profile carries only the
 * reviewed public photo, keyed by the worker's own id, or is null.
 */
function mapMissionary(data: Record<string, unknown>) {
  const reviewed = giftWorker({ ...data, profile: { id: data.id } });
  return {
    id: data.id,
    tenantId: null,
    publicName: data.worker_public_name ?? null,
    profile: reviewed.profile?.avatar_url
      ? { id: data.id, avatarUrl: reviewed.profile.avatar_url }
      : null,
    bio: reviewed.bio,
    missionField: data.mission_field,
    fundingGoal: data.funding_goal,
    currentFunding: data.current_funding,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
    posts: [],
  };
}

function mapPost(data: Record<string, unknown>) {
  return {
    id: data.id,
    tenantId: data.tenant_id,
    missionary: data.missionary
      ? mapMissionary(data.missionary as Record<string, unknown>)
      : null,
    content: data.content,
    media: data.media || [],
    likeCount: data.like_count,
    prayerCount: data.prayer_count,
    commentCount: data.comment_count,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
  };
}

const HYDRATED_PROFILE_SELECT =
  "id, user_id, first_name, last_name, email, avatar_url, created_at, updated_at";

function unwrapRelation(value: unknown): Record<string, unknown> | null {
  const resolved = Array.isArray(value) ? value[0] : value;
  return resolved && typeof resolved === "object"
    ? (resolved as Record<string, unknown>)
    : null;
}

async function hydrateDonationParties(
  supabaseAdmin: SupabaseClient,
  tenantId: string,
  rows: Record<string, unknown>[],
  mode: "donor" | "supporter",
): Promise<Record<string, unknown>[]> {
  if (rows.length === 0) return rows;

  const donorIds = new Set<string>();
  const missionaryIds = new Set<string>();

  for (const row of rows) {
    const donor = unwrapRelation(row.donor);
    if (
      donor &&
      !Object.hasOwn(donor, "profile") &&
      typeof donor.id === "string" &&
      (mode === "donor" ||
        !isAnonymousToRecipient({
          givingPreferences: donor.giving_preferences,
          restrictedParty: donor.donor_is_restricted_party,
        }))
    ) {
      donorIds.add(donor.id);
    }

    const missionary = unwrapRelation(row.missionary);
    if (
      missionary &&
      !Object.hasOwn(missionary, "profile") &&
      typeof missionary.id === "string"
    ) {
      missionaryIds.add(missionary.id);
    }
  }

  if (donorIds.size === 0 && missionaryIds.size === 0) {
    return rows;
  }

  const [donorPartyRes, missionaryPartyRes] = await Promise.all([
    donorIds.size > 0
      ? supabaseAdmin
          .from("donors")
          .select("id, party_id")
          .eq("tenant_id", tenantId)
          .in("id", [...donorIds])
      : Promise.resolve({ data: [], error: null }),
    missionaryIds.size > 0
      ? supabaseAdmin
          .from("missionaries")
          .select("id, party_id")
          .eq("tenant_id", tenantId)
          .in("id", [...missionaryIds])
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (donorPartyRes.error) {
    throw donationsQueryFailed("Donor party hydration", donorPartyRes.error);
  }
  if (missionaryPartyRes.error) {
    throw donationsQueryFailed(
      "Missionary party hydration",
      missionaryPartyRes.error,
    );
  }

  const donorPartyById = new Map<string, string>();
  const missionaryPartyById = new Map<string, string>();
  const partyIds = new Set<string>();

  for (const row of (donorPartyRes.data ?? []) as Array<{
    id?: unknown;
    party_id?: unknown;
  }>) {
    if (typeof row.id === "string" && typeof row.party_id === "string") {
      donorPartyById.set(row.id, row.party_id);
      partyIds.add(row.party_id);
    }
  }
  for (const row of (missionaryPartyRes.data ?? []) as Array<{
    id?: unknown;
    party_id?: unknown;
  }>) {
    if (typeof row.id === "string" && typeof row.party_id === "string") {
      missionaryPartyById.set(row.id, row.party_id);
      partyIds.add(row.party_id);
    }
  }

  const userIdByParty = new Map<string, string>();
  if (partyIds.size > 0) {
    const linksRes = await supabaseAdmin
      .from("account_links")
      .select("party_id, user_id, created_at")
      .eq("tenant_id", tenantId)
      .in("party_id", [...partyIds])
      .order("created_at", { ascending: true })
      .order("user_id", { ascending: true });
    if (linksRes.error) {
      throw donationsQueryFailed("Account link hydration", linksRes.error);
    }
    for (const link of (linksRes.data ?? []) as Array<{
      party_id?: unknown;
      user_id?: unknown;
    }>) {
      if (
        typeof link.party_id === "string" &&
        typeof link.user_id === "string" &&
        !userIdByParty.has(link.party_id)
      ) {
        userIdByParty.set(link.party_id, link.user_id);
      }
    }
  }

  const profileByUserId = new Map<string, Record<string, unknown>>();
  const uniqueUserIds = [...new Set(userIdByParty.values())];
  if (uniqueUserIds.length > 0) {
    const [byUserIdRes, byIdRes] = await Promise.all([
      supabaseAdmin
        .from("profiles")
        .select(HYDRATED_PROFILE_SELECT)
        .in("user_id", uniqueUserIds),
      supabaseAdmin
        .from("profiles")
        .select(HYDRATED_PROFILE_SELECT)
        .in("id", uniqueUserIds),
    ]);
    if (byUserIdRes.error) {
      throw donationsQueryFailed("Profile hydration", byUserIdRes.error);
    }
    if (byIdRes.error) {
      throw donationsQueryFailed("Profile hydration", byIdRes.error);
    }
    for (const row of (byIdRes.data ?? []) as Record<string, unknown>[]) {
      if (typeof row.id === "string") {
        profileByUserId.set(row.id, row);
      }
    }
    for (const row of (byUserIdRes.data ?? []) as Record<string, unknown>[]) {
      if (typeof row.user_id === "string") {
        profileByUserId.set(row.user_id, row);
      }
    }
  }

  return rows.map((row) => {
    const donor = unwrapRelation(row.donor);
    const missionary = unwrapRelation(row.missionary);

    let nextDonor = row.donor;
    if (donor && !Object.hasOwn(donor, "profile")) {
      const donorId = typeof donor.id === "string" ? donor.id : null;
      const eligible = donorId !== null && donorIds.has(donorId);
      const partyId = eligible ? donorPartyById.get(donorId) : undefined;
      const userId = partyId ? userIdByParty.get(partyId) : undefined;
      const rawProfile = userId ? (profileByUserId.get(userId) ?? null) : null;
      const hydratedProfile =
        rawProfile && mode === "supporter"
          ? {
              ...rawProfile,
              avatar_url: custodyImagePath(rawProfile.avatar_url)
                ? null
                : rawProfile.avatar_url,
            }
          : rawProfile;
      nextDonor = {
        ...donor,
        profile: hydratedProfile,
      };
    }

    let nextMissionary = row.missionary;
    if (missionary && !Object.hasOwn(missionary, "profile")) {
      const missionaryId =
        typeof missionary.id === "string" ? missionary.id : null;
      const partyId = missionaryId
        ? missionaryPartyById.get(missionaryId)
        : undefined;
      const userId = partyId ? userIdByParty.get(partyId) : undefined;
      const rawProfile = userId ? (profileByUserId.get(userId) ?? null) : null;
      nextMissionary = {
        ...missionary,
        profile: rawProfile
          ? { id: rawProfile.id }
          : userId
            ? { id: userId }
            : null,
      };
    }

    return {
      ...row,
      donor: nextDonor,
      missionary: nextMissionary,
    };
  });
}

/** Logs the PostgREST error and returns a generic, unmasked GraphQL error. */
function donationsQueryFailed(step: string, error: unknown) {
  console.error(`[graphql] ${step} failed`, error);
  return createGraphQLError("Failed to load donations", {
    extensions: { code: "DONATIONS_QUERY_FAILED" },
  });
}

/** `donor` is the donor's profile, or null for a guest donor without one. */
function mapDonation(data: Record<string, unknown>) {
  const donor = data.donor as { profile?: Record<string, unknown> } | null;
  return {
    id: data.id,
    tenantId: data.tenant_id,
    donor: mapProfile(donor?.profile ?? null),
    missionary: data.missionary
      ? mapMissionary(data.missionary as Record<string, unknown>)
      : null,
    amount: data.amount,
    currency: data.currency,
    status: data.status,
    createdAt: data.created_at,
  };
}

function mapSupporterDonation(data: Record<string, unknown>) {
  const donor = ((Array.isArray(data.donor) ? data.donor[0] : data.donor) ??
    null) as {
    giving_preferences?: unknown;
    donor_is_restricted_party?: unknown;
    profile?: Record<string, unknown> | null;
  } | null;
  const hidden =
    !donor ||
    isAnonymousToRecipient({
      givingPreferences: donor.giving_preferences,
      restrictedParty: donor.donor_is_restricted_party,
    });
  return {
    ...mapDonation(data),
    donor: hidden ? null : mapProfile(donor.profile ?? null),
  };
}

function mapComment(
  data: Record<string, unknown>,
  author: Record<string, unknown>,
  scope: { tenantId: string | null; role: string | null },
) {
  return {
    id: data.id,
    postId: data.post_id,
    author: mapProfile(author, scope),
    content: data.content,
    createdAt: data.created_at,
  };
}

function mapAuditLog(data: Record<string, unknown>) {
  return {
    id: data.id,
    tenantId: data.tenant_id,
    userId: data.user_id,
    action: data.action,
    resourceType: data.resource_type,
    resourceId: data.resource_id,
    details: data.details ? JSON.stringify(data.details) : null,
    createdAt: data.created_at,
  };
}

export function createGraphQLHandler() {
  const yoga = createYoga<{ request: Request }>({
    schema: createSchema({ typeDefs, resolvers }),
    graphqlEndpoint: "/api/graphql",
    fetchAPI: { Response },
    context: async ({ request }) => {
      const auth = await getAuthContext(request);
      const { client: supabaseAdmin, error } = getAdminClient();
      if (!supabaseAdmin) {
        throw new Error(error);
      }
      return { auth, request, supabaseAdmin };
    },
  });

  function adminUnavailableResponse() {
    const { client, error } = getAdminClient();
    if (client) return null;
    return new Response(JSON.stringify({ error }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  }

  return {
    async GET(request: Request) {
      const unavailable = adminUnavailableResponse();
      if (unavailable) return unavailable;
      return yoga.handle(request, { request });
    },
    async POST(request: Request) {
      const unavailable = adminUnavailableResponse();
      if (unavailable) return unavailable;
      return yoga.handle(request, { request });
    },
    async OPTIONS(request: Request) {
      const unavailable = adminUnavailableResponse();
      if (unavailable) return unavailable;
      return yoga.handle(request, { request });
    },
  };
}
