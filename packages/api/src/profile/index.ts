import {
  getAuthContext,
  hasContextRoleClass,
  requireAuth,
  type AuthenticatedContext,
} from "@asym/auth/context";
import { custodyImagePath } from "@asym/database/media-address";
import { getAdminClient } from "@asym/database/supabase/admin";
import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { checkProfileImageUrl } from "./image-url";
import { findFullProfileById } from "./queries";
import {
  PROFILE_RESTRICTED,
  PROFILE_REVISION_PENDING_OTHER_AUTHOR,
  readOwnProfileRevision,
  submitProfileChanges,
  type ProfileRevision,
} from "./revisions";
import {
  ApiHttpError,
  ensureJsonBody,
  toErrorResponse,
  toApiHttpError,
} from "../shared/http-errors";
import { missionaryScope, workspaceArgs } from "../shared/missionary-authority";
import { findWorkspaceRecord } from "../shared/queries";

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
  if (input.displayName?.trim()) return input.displayName.trim();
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

export async function GET(request: NextRequest) {
  try {
    const { client: supabaseAdmin, error: adminError } = getAdminClient();
    if (!supabaseAdmin) {
      return NextResponse.json({ error: adminError }, { status: 503 });
    }

    const auth = await getAuthContext(request);
    requireAuth(auth);
    const ctx = auth as AuthenticatedContext;
    const scope = hasContextRoleClass(ctx, "missionary")
      ? missionaryScope(ctx)
      : null;

    const { data: profile, error: profileError } = await findFullProfileById(
      supabaseAdmin,
      ctx.profileId,
    );

    if (profileError) throw toApiHttpError(profileError, profileError.message);

    let missionaryRow: OwnMissionaryRow | null = null;

    if (scope) {
      const { data: missionary, error } = await findWorkspaceRecord(
        supabaseAdmin,
        scope,
      );
      if (error) throw toApiHttpError(error, error.message);

      if (missionary) {
        missionaryRow = missionary;
      }
    }

    return NextResponse.json(
      {
        profile: serializeProfileResponse(
          profile,
          missionaryRow,
          missionaryRow
            ? await readOwnProfileRevision(request, ctx, missionaryRow.id)
            : null,
        ),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    return toErrorResponse(e);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const { client: supabaseAdmin, error: adminError } = getAdminClient();
    if (!supabaseAdmin) {
      return NextResponse.json({ error: adminError }, { status: 503 });
    }

    const auth = await getAuthContext(request);
    requireAuth(auth);
    const ctx = auth as AuthenticatedContext;
    const scope = hasContextRoleClass(ctx, "missionary")
      ? missionaryScope(ctx)
      : null;
    const patch = profilePatchSchema.parse(await ensureJsonBody(request));
    let missionaryRow: OwnMissionaryRow | null = null;
    if (scope) {
      const { data, error } = await findWorkspaceRecord(supabaseAdmin, scope);
      if (error) throw toApiHttpError(error, error.message);
      missionaryRow = data;
    }
    if (
      scope &&
      (patch.coverUrl != null ||
        (typeof patch.avatarUrl === "string" &&
          (!custodyImagePath(patch.avatarUrl) ||
            patch.avatarUrl.includes("?"))))
    ) {
      throw new ApiHttpError(400, "Choose a profile photo from your uploads.");
    }
    const storedAvatar =
      !scope && typeof patch.avatarUrl === "string"
        ? await supabaseAdmin
            .from("profiles")
            .select("avatar_url")
            .eq("id", ctx.profileId)
            .maybeSingle()
        : null;
    if (storedAvatar?.error)
      throw toApiHttpError(storedAvatar.error, storedAvatar.error.message);
    // #2406: validated before any write; unchanged stored values are skipped.
    // The avatar lookup is the caller's profile id. A tenant filter misses a
    // tenantless super_admin, whose auth tenant is the demo fallback.
    const owner = { tenantId: ctx.tenantId, userId: ctx.userId };
    const writeAvatar =
      !scope &&
      checkProfileImageUrl(patch.avatarUrl, {
        ...owner,
        purpose: "avatars",
        stored: [storedAvatar?.data?.avatar_url],
      });
    const writeCover =
      !scope &&
      checkProfileImageUrl(patch.coverUrl, {
        ...owner,
        purpose: "covers",
        stored: [missionaryRow?.cover_url],
      });
    const now = new Date().toISOString();
    const profileUpdate: Record<string, unknown> = {};
    const missionaryUpdate: Record<string, unknown> = {};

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
      if (scope) missionaryUpdate.phone = patch.phone || null;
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

    if (!scope && patch.bio !== undefined)
      missionaryUpdate.bio = patch.bio || null;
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
      missionaryUpdate.social_links = patch.socialLinks;
    }

    if (scope && !missionaryRow)
      throw new ApiHttpError(409, "The worker record is not set up.");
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
          revision = await readOwnProfileRevision(
            request,
            ctx,
            missionaryRow.id,
          );
        } else {
          throw error;
        }
      }
    }
    if (Object.keys(missionaryUpdate).length > 0) {
      if (!scope)
        throw new ApiHttpError(
          403,
          "Missionary profile fields require missionary access",
        );
      const { data, error } = await supabaseAdmin
        .rpc("missionary_workspace_record_write", {
          ...workspaceArgs(scope),
          p_patch: missionaryUpdate,
        })
        .select("id, bio, tagline, location, phone, cover_url, social_links")
        .maybeSingle();
      if (error) throw toApiHttpError(error, error.message);
      missionaryRow = data ?? missionaryRow;
    }

    if (Object.keys(profileUpdate).length > 0) {
      const { error } = await supabaseAdmin
        .from("profiles")
        .update({ ...profileUpdate, updated_at: now })
        // The caller's own profile; the tenant is the resolved assignment's.
        // A profile's tenant column is no authority (AL-2675, NR-68).
        .eq("id", ctx.profileId);

      if (error) throw toApiHttpError(error, error.message);
    }

    const { data: profile, error: profileError } = await supabaseAdmin
      .from("profiles")
      .select("id, email, first_name, last_name, avatar_url")
      .eq("id", ctx.profileId)
      .single();

    if (profileError) throw toApiHttpError(profileError, profileError.message);

    return NextResponse.json(
      {
        profile: serializeProfileResponse(profile, missionaryRow, revision),
        ...(publicBlockedCode && publicProfileNotice
          ? {
              code: publicBlockedCode,
              public_profile_notice: publicProfileNotice,
            }
          : {}),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    return toErrorResponse(e);
  }
}
