import { hasContextRoleClass } from "@asym/auth/context";
import type { AuthenticatedContext } from "@asym/auth/context";
import { custodyImagePath } from "@asym/database/media-address";
import { rpcArgs, toJsonObject } from "@asym/database/types";
import type { Json } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { checkProfileImageUrl } from "./image-url";
import { findFullProfileById } from "./queries";
import {
  PROFILE_RESTRICTED,
  PROFILE_REVISION_PENDING_OTHER_AUTHOR,
  readOwnProfileRevision,
  submitProfileChanges,
} from "./revisions";
import type { ProfileRevision } from "./revisions";
import { commandClient } from "../posts/command-client";
import { loadPortalFieldPolicy, projectPortalRow } from "../projection/portal";
import {
  ApiHttpError,
  ensureJsonBody,
  toApiHttpError,
} from "../shared/http-errors";
import { missionaryScope } from "../shared/missionary-authority";
import { findWorkspaceRecord } from "../shared/queries";
import { withOperation } from "../shared/with-operation";

import type { RequestSessionClient } from "../shared/request-session-client";

const PROFILE_PROJECTED_FIELDS = [
  "email",
  "first_name",
  "last_name",
  "avatar_url",
] as const;

const MISSIONARY_PROJECTED_FIELDS = [
  "phone",
  "location",
  "tagline",
  "bio",
  "cover_url",
  "social_links",
] as const;

type DonorAvatarStateClient = {
  rpc(fn: "donor_own_avatar_state"): PromiseLike<{
    data:
      | { state?: string | null; asset_id?: string | null }[]
      | { state?: string | null; asset_id?: string | null }
      | null;
    error: { code?: string; hint?: string | null; message: string } | null;
  }>;
};

async function resolveDonorOwnAvatarState(
  sessionClient: RequestSessionClient,
  profileAvatarUrl: string | null | undefined,
): Promise<{ cleared: boolean; url: string | null }> {
  const { data, error } = await (
    sessionClient as unknown as DonorAvatarStateClient
  ).rpc("donor_own_avatar_state");

  if (error) {
    if (error.code === "21000" || error.hint === "multiple_donor_records") {
      return {
        cleared: false,
        url:
          profileAvatarUrl && !custodyImagePath(profileAvatarUrl)
            ? profileAvatarUrl
            : null,
      };
    }

    throw toApiHttpError(error, "Unable to load donor avatar.");
  }

  const row = Array.isArray(data) ? (data[0] ?? null) : data;

  if (row?.state === "current" && typeof row.asset_id === "string") {
    return { cleared: false, url: `/api/media/${row.asset_id}` };
  }

  if (row?.state === "cleared") {
    return { cleared: true, url: null };
  }

  return {
    cleared: false,
    url:
      profileAvatarUrl && !custodyImagePath(profileAvatarUrl)
        ? profileAvatarUrl
        : null,
  };
}

async function resolveDonorOwnAvatarUrl(
  sessionClient: RequestSessionClient,
  profileAvatarUrl: string | null | undefined,
): Promise<string | null> {
  const state = await resolveDonorOwnAvatarState(
    sessionClient,
    profileAvatarUrl,
  );

  return state.url;
}

const profilePatchSchema = z
  .object({
    firstName: z.string().trim().max(120).optional(),
    lastName: z.string().trim().max(120).optional(),
    displayName: z.string().trim().max(240).optional(),
    bio: z.string().trim().max(5000).nullable().optional(),
    tagline: z.string().trim().max(280).nullable().optional(),
    missionField: z.string().trim().max(240).nullable().optional(),
    location: z.string().trim().max(240).nullable().optional(),
    phone: z.string().trim().max(80).nullable().optional(),
    avatarUrl: z.string().min(1).max(2048).nullable().optional(),
    coverUrl: z.string().url().nullable().optional(),
    socialLinks: z.record(z.string(), z.unknown()).optional(),
    submitPublicProfile: z.boolean().optional(),
  })
  .strict();

function fullNameFromProfilePatch(input: z.infer<typeof profilePatchSchema>) {
  if (input.displayName?.trim()) {
    return input.displayName.trim();
  }

  const parts = [input.firstName, input.lastName]
    .filter((part): part is string => Boolean(part?.trim()))
    .map((part) => part.trim());

  return parts.length > 0 ? parts.join(" ") : undefined;
}

type OwnSocialLinks = {
  facebook: string | null;
  instagram: string | null;
  twitter: string | null;
  youtube: string | null;
  website: string | null;
};

type OwnMissionaryRow = {
  id: string;
  phone: string | null;
  location: string | null;
  tagline: string | null;
  bio: string | null;
  cover_url: string | null;
  social_links: unknown;
};

type OwnProfileRow = {
  id?: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  avatar_url: string | null;
};

function serializeSocialLinks(raw: unknown): OwnSocialLinks | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }

  const record = raw as Record<string, unknown>;

  return {
    facebook: typeof record.facebook === "string" ? record.facebook : null,
    instagram: typeof record.instagram === "string" ? record.instagram : null,
    twitter: typeof record.twitter === "string" ? record.twitter : null,
    youtube: typeof record.youtube === "string" ? record.youtube : null,
    website: typeof record.website === "string" ? record.website : null,
  };
}

function serializeProfileResponse(
  profile: OwnProfileRow,
  missionary: OwnMissionaryRow | null,
  revision: ProfileRevision | null = null,
) {
  const base = {
    first_name: profile.first_name ?? null,
    last_name: profile.last_name ?? null,
    email: profile.email ?? null,
    avatar_url: profile.avatar_url ?? null,
  };

  if (!missionary) {
    return base;
  }

  return {
    ...base,
    avatar_url:
      revision?.photo_asset_id && revision.review_state !== "withdrawn"
        ? `/api/media/${revision.photo_asset_id}`
        : null,
    display_name: revision?.display_name ?? null,
    public_revision: revision
      ? { id: revision.id, state: revision.review_state }
      : null,
    missionary: {
      id: missionary.id,
      phone: missionary.phone ?? null,
      location: missionary.location ?? null,
      tagline: revision
        ? (revision.tagline ?? null)
        : (missionary.tagline ?? null),
      bio: revision ? (revision.story ?? null) : (missionary.bio ?? null),
      cover_url: null,
      social_links: serializeSocialLinks(missionary.social_links),
    },
  };
}

async function projectOwnProfileResponse(input: {
  sessionClient: RequestSessionClient;
  ctx: AuthenticatedContext;
  surface: "missionary" | "donor" | "mission_control";
  profile: OwnProfileRow;
  missionary: OwnMissionaryRow | null;
}): Promise<{ profile: OwnProfileRow; missionary: OwnMissionaryRow | null }> {
  const assignment = input.ctx.assignment;

  if (!assignment) {
    return { profile: input.profile, missionary: input.missionary };
  }

  const [profilePolicies, missionaryPolicies] = await Promise.all([
    loadPortalFieldPolicy(input.sessionClient, input.surface, "profiles"),
    input.missionary
      ? loadPortalFieldPolicy(
          input.sessionClient,
          input.surface,
          "missionaries",
        )
      : Promise.resolve(null),
  ]);

  const projectedProfile = projectPortalRow({
    surface: input.surface,
    recordType: "profiles",
    purpose: "profile.self.read",
    policies: profilePolicies,
    assignment,
    readableFields: PROFILE_PROJECTED_FIELDS,
    recordId: input.profile.id ?? input.ctx.profileId,
    row: input.profile as unknown as Record<string, unknown>,
  });

  const nextProfile: OwnProfileRow = {
    id: input.profile.id,
    first_name:
      (projectedProfile.first_name as string | null | undefined) ?? null,
    last_name:
      (projectedProfile.last_name as string | null | undefined) ?? null,
    email: (projectedProfile.email as string | null | undefined) ?? null,
    avatar_url:
      (projectedProfile.avatar_url as string | null | undefined) ?? null,
  };

  if (!input.missionary || !missionaryPolicies) {
    return { profile: nextProfile, missionary: input.missionary };
  }

  const projectedMissionary = projectPortalRow({
    surface: input.surface,
    recordType: "missionaries",
    purpose: "profile.self.read",
    policies: missionaryPolicies,
    assignment,
    readableFields: MISSIONARY_PROJECTED_FIELDS,
    recordId: input.missionary.id,
    row: input.missionary as unknown as Record<string, unknown>,
  });

  return {
    profile: nextProfile,
    missionary: {
      id: input.missionary.id,
      phone: (projectedMissionary.phone as string | null | undefined) ?? null,
      location:
        (projectedMissionary.location as string | null | undefined) ?? null,
      tagline:
        (projectedMissionary.tagline as string | null | undefined) ?? null,
      bio: (projectedMissionary.bio as string | null | undefined) ?? null,
      cover_url:
        (projectedMissionary.cover_url as string | null | undefined) ?? null,
      social_links: projectedMissionary.social_links ?? null,
    },
  };
}

export const GET = withOperation(async ({ sessionClient, auth, request }) => {
  const ctx = auth as AuthenticatedContext;

  const scope = hasContextRoleClass(ctx, "missionary")
    ? missionaryScope(ctx)
    : null;

  const isDonor = !scope && hasContextRoleClass(ctx, "donor");
  const surface = scope ? "missionary" : isDonor ? "donor" : "mission_control";

  const { data: profile, error: profileError } = await findFullProfileById(
    sessionClient,
    ctx.profileId,
  );

  if (profileError) {
    throw toApiHttpError(profileError, "Unable to load profile.");
  }

  let missionaryRow: OwnMissionaryRow | null = null;

  if (scope) {
    const { data: missionary, error } =
      await findWorkspaceRecord(sessionClient);

    if (error) {
      throw toApiHttpError(error, "Unable to load missionary record.");
    }

    if (missionary) {
      missionaryRow = missionary;
    }
  }

  let profileResponseRow: OwnProfileRow = profile;

  if (isDonor) {
    const donorAvatarUrl = await resolveDonorOwnAvatarUrl(
      sessionClient,
      profile.avatar_url,
    );

    profileResponseRow = { ...profile, avatar_url: donorAvatarUrl };
  }

  const projected = await projectOwnProfileResponse({
    sessionClient,
    ctx,
    surface,
    profile: profileResponseRow,
    missionary: missionaryRow,
  });

  return NextResponse.json(
    {
      profile: serializeProfileResponse(
        projected.profile,
        projected.missionary,
        projected.missionary
          ? await readOwnProfileRevision(request, ctx, projected.missionary.id)
          : null,
      ),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
});

export const PATCH = withOperation(async ({ sessionClient, auth, request }) => {
  const ctx = auth as AuthenticatedContext;

  const scope = hasContextRoleClass(ctx, "missionary")
    ? missionaryScope(ctx)
    : null;

  const isDonor = !scope && hasContextRoleClass(ctx, "donor");
  const surface = scope ? "missionary" : isDonor ? "donor" : "mission_control";

  const patch = profilePatchSchema.parse(await ensureJsonBody(request));
  let missionaryRow: OwnMissionaryRow | null = null;

  if (scope) {
    const { data, error } = await findWorkspaceRecord(sessionClient);

    if (error) {
      throw toApiHttpError(error, "Unable to load missionary record.");
    }

    missionaryRow = data;
  }

  if (
    scope &&
    (patch.coverUrl != null ||
      (typeof patch.avatarUrl === "string" &&
        (!custodyImagePath(patch.avatarUrl) || patch.avatarUrl.includes("?"))))
  ) {
    throw new ApiHttpError(400, "Choose a profile photo from your uploads.");
  }

  if (isDonor && patch.coverUrl != null) {
    throw new ApiHttpError(
      400,
      "Cover photos are not supported for donor accounts.",
    );
  }

  const storedAvatar =
    !scope && typeof patch.avatarUrl === "string"
      ? await sessionClient
          .from("profiles")
          .select("avatar_url")
          .eq("id", ctx.profileId)
          .maybeSingle()
      : null;

  if (storedAvatar?.error) {
    throw toApiHttpError(storedAvatar.error, "Unable to load profile photo.");
  }

  const currentDonorAvatarState =
    isDonor && typeof patch.avatarUrl === "string"
      ? await resolveDonorOwnAvatarState(
          sessionClient,
          storedAvatar?.data?.avatar_url,
        )
      : null;

  let donorAvatarAssetToSet: string | null | undefined;

  if (isDonor && patch.avatarUrl !== undefined) {
    if (patch.avatarUrl === null) {
      donorAvatarAssetToSet = null;
    } else {
      const unchanged = currentDonorAvatarState?.cleared
        ? false
        : patch.avatarUrl === storedAvatar?.data?.avatar_url ||
          patch.avatarUrl === currentDonorAvatarState?.url;

      if (!unchanged) {
        const canonical = custodyImagePath(patch.avatarUrl);

        if (!canonical || patch.avatarUrl.includes("?")) {
          throw new ApiHttpError(
            400,
            "Choose a profile photo from your uploads.",
          );
        }

        donorAvatarAssetToSet = canonical.slice("/api/media/".length);
      }
    }
  }

  const owner = { tenantId: ctx.tenantId, userId: ctx.userId };

  const writeAvatar =
    !scope &&
    !isDonor &&
    checkProfileImageUrl(patch.avatarUrl, {
      ...owner,
      purpose: "avatars",
      stored: [storedAvatar?.data?.avatar_url],
    });

  const writeCover =
    !scope &&
    !isDonor &&
    checkProfileImageUrl(patch.coverUrl, {
      ...owner,
      purpose: "covers",
      stored: [missionaryRow?.cover_url],
    });

  const profileUpdate: Record<string, Json> = {};
  const missionaryUpdate: Record<string, Json> = {};

  if (patch.firstName !== undefined) {
    profileUpdate.first_name = patch.firstName || null;
  }

  if (patch.lastName !== undefined) {
    profileUpdate.last_name = patch.lastName || null;
  }

  if (!scope && patch.displayName !== undefined) {
    profileUpdate.display_name = patch.displayName || null;
  }

  if (patch.phone !== undefined) {
    profileUpdate.phone = patch.phone || null;

    if (scope) {
      missionaryUpdate.phone = patch.phone || null;
    }
  }

  if (writeAvatar) {
    profileUpdate.avatar_url = patch.avatarUrl || null;
  }

  const fullName = fullNameFromProfilePatch(
    scope ? { firstName: patch.firstName, lastName: patch.lastName } : patch,
  );

  if (fullName !== undefined) {
    profileUpdate.full_name = fullName;
  }

  if (!scope && patch.bio !== undefined) {
    missionaryUpdate.bio = patch.bio || null;
  }

  if (!scope && patch.tagline !== undefined) {
    missionaryUpdate.tagline = patch.tagline || null;
  }

  if (patch.missionField !== undefined) {
    missionaryUpdate.mission_field = patch.missionField || null;
  }

  if (patch.location !== undefined) {
    missionaryUpdate.location = patch.location || null;
  }

  if (writeCover) {
    missionaryUpdate.cover_url = patch.coverUrl || null;
  }

  if (patch.socialLinks !== undefined) {
    missionaryUpdate.social_links = toJsonObject(patch.socialLinks);
  }

  if (Object.keys(missionaryUpdate).length > 0 && !scope) {
    throw new ApiHttpError(
      403,
      "Missionary profile fields require missionary access",
    );
  }

  if (scope && !missionaryRow) {
    throw new ApiHttpError(409, "The worker record is not set up.");
  }

  if (donorAvatarAssetToSet !== undefined) {
    const { error: avatarError } = await commandClient(sessionClient).rpc(
      "set_donor_avatar",
      rpcArgs("set_donor_avatar", {
        p_tenant_id: ctx.tenantId,
        p_asset_id: donorAvatarAssetToSet,
      }),
    );

    if (avatarError) {
      if (avatarError.code === "42501" || avatarError.code === "22023") {
        throw new ApiHttpError(
          400,
          "Choose a profile photo from your uploads.",
        );
      }

      throw toApiHttpError(avatarError, "Unable to update profile photo.");
    }
  }

  let revision: ProfileRevision | null = null;
  let publicBlockedCode: string | null = null;
  let publicProfileNotice: string | null = null;

  const hasPersonalWrites =
    Object.keys(missionaryUpdate).length > 0 ||
    Object.keys(profileUpdate).length > 0;

  if (missionaryRow) {
    try {
      revision = await submitProfileChanges(
        request,
        ctx,
        missionaryRow.id,
        patch,
        { story: missionaryRow.bio, tagline: missionaryRow.tagline },
      );
    } catch (error) {
      if (hasPersonalWrites && error instanceof ApiHttpError) {
        if (error.code === PROFILE_RESTRICTED) {
          publicBlockedCode = PROFILE_RESTRICTED;
          publicProfileNotice =
            "Your personal details were saved, but your public profile can’t be changed while a publication restriction is in place.";
        } else if (error.code === PROFILE_REVISION_PENDING_OTHER_AUTHOR) {
          publicBlockedCode = PROFILE_REVISION_PENDING_OTHER_AUTHOR;
          publicProfileNotice =
            "Your personal details were saved, but your public profile can’t be changed while another sign-in’s revision is waiting for review.";
        }
      }

      if (publicBlockedCode) {
        revision = await readOwnProfileRevision(request, ctx, missionaryRow.id);
      } else {
        throw error;
      }
    }
  }

  let updatedProfile: OwnProfileRow | null = null;

  if (hasPersonalWrites) {
    const { data: updateResult, error } = await commandClient(
      sessionClient,
    ).rpc("update_own_profile", {
      p_tenant_id: ctx.tenantId,
      p_profile_patch: profileUpdate,
      p_missionary_patch: missionaryUpdate,
    });

    if (error) {
      throw toApiHttpError(error, "Unable to update profile.");
    }

    const parsed = updateResult as {
      profile?: OwnProfileRow | null;
      missionary?: OwnMissionaryRow | null;
    } | null;

    if (parsed?.profile) {
      updatedProfile = parsed.profile;
    }

    if (parsed?.missionary) {
      missionaryRow = parsed.missionary;
    }
  }

  let profile: OwnProfileRow;

  if (updatedProfile) {
    profile = updatedProfile;
  } else {
    const { data: fetchedProfile, error: profileError } =
      await findFullProfileById(sessionClient, ctx.profileId);

    if (profileError) {
      throw toApiHttpError(profileError, "Unable to load profile.");
    }

    profile = fetchedProfile;
  }

  let responseProfile: OwnProfileRow = profile;

  if (isDonor) {
    const donorAvatarUrl = await resolveDonorOwnAvatarUrl(
      sessionClient,
      profile.avatar_url,
    );

    responseProfile = { ...profile, avatar_url: donorAvatarUrl };
  }

  const projected = await projectOwnProfileResponse({
    sessionClient,
    ctx,
    surface,
    profile: responseProfile,
    missionary: missionaryRow,
  });

  return NextResponse.json(
    {
      profile: serializeProfileResponse(
        projected.profile,
        projected.missionary,
        revision,
      ),
      ...(publicBlockedCode && publicProfileNotice
        ? {
            code: publicBlockedCode,
            public_profile_notice: publicProfileNotice,
          }
        : {}),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
});
