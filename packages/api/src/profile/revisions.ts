import { requestScopeOf } from "@asym/auth/context";
import type { AuthenticatedContext } from "@asym/auth/context";
import { custodyImagePath } from "@asym/database/media-address";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { commandClient } from "../posts/command-client";
import { ApiHttpError, toApiHttpError } from "../shared/http-errors";
import { createRequestSessionClient } from "../shared/request-session-client";

export const PROFILE_RESTRICTED = "PROFILE_RESTRICTED";

export const PROFILE_RESTRICTED_MESSAGE =
  "Your public profile can’t be changed while a publication restriction is in place.";

export const PROFILE_REVISION_PENDING_OTHER_AUTHOR =
  "PROFILE_REVISION_PENDING_OTHER_AUTHOR";

export const PROFILE_REVISION_PENDING_OTHER_AUTHOR_MESSAGE =
  "Your public profile can’t be changed while another sign-in’s revision is waiting for review.";

const profileRevisionSchema = z.object({
  id: z.string(),
  story: z.string().nullable(),
  tagline: z.string().nullable(),
  display_name: z.string().nullable(),
  photo_asset_id: z.string().nullable(),
  review_state: z.enum(["submitted", "approved", "rejected", "withdrawn"]),
});

export type ProfileRevision = z.infer<typeof profileRevisionSchema>;

function resolveAvatarAssetId(
  avatarUrl: string | null | undefined,
  previousPhoto: string | null,
): string | null | undefined {
  if (avatarUrl === undefined) {
    return previousPhoto;
  }

  if (avatarUrl === null) {
    return null;
  }

  return custodyImagePath(avatarUrl)?.split("/").pop();
}

type PublicPatch = {
  bio?: string | null;
  tagline?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
  submitPublicProfile?: boolean;
};

export async function readOwnProfileRevision(
  request: Request,
  auth: AuthenticatedContext,
  ministryId: string,
) {
  const session = await createRequestSessionClient(
    request,
    requestScopeOf(auth),
  );

  const { data, error } = await session
    .from("ministry_profile_revisions")
    .select("id, story, tagline, display_name, photo_asset_id, review_state")
    .eq("tenant_id", auth.tenantId)
    .eq("ministry_assignment_id", ministryId)
    .order("submitted_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw toApiHttpError(error, "Couldn’t load this profile revision.");
  }

  if (!data) {
    return null;
  }

  return profileRevisionSchema.parse(data);
}

type FallbackPublicBaseline = {
  story?: string | null;
  tagline?: string | null;
};

export async function submitProfileChanges(
  request: Request,
  auth: AuthenticatedContext,
  ministryId: string,
  patch: PublicPatch,
  fallback?: FallbackPublicBaseline,
) {
  const previous = await readOwnProfileRevision(request, auth, ministryId);

  const previousPhoto =
    previous?.review_state === "withdrawn"
      ? null
      : (previous?.photo_asset_id ?? null);

  const baselineStory =
    (previous ? previous.story : fallback?.story)?.trim() || null;

  const baselineTagline =
    (previous ? previous.tagline : fallback?.tagline)?.trim() || null;

  const baselineName = previous?.display_name?.trim() || null;

  const assetId = resolveAvatarAssetId(patch.avatarUrl, previousPhoto);

  if (assetId === undefined || assetId?.includes("?")) {
    throw new ApiHttpError(400, "Choose a profile photo from your uploads.");
  }

  const story =
    patch.bio === undefined ? baselineStory : patch.bio?.trim() || null;

  const tagline =
    patch.tagline === undefined
      ? baselineTagline
      : patch.tagline?.trim() || null;

  const name =
    patch.displayName === undefined
      ? baselineName
      : patch.displayName?.trim() || null;

  const hasPublicPatch =
    patch.bio !== undefined ||
    patch.tagline !== undefined ||
    patch.displayName !== undefined ||
    patch.avatarUrl !== undefined;

  const publicChanged =
    story !== baselineStory ||
    tagline !== baselineTagline ||
    name !== baselineName ||
    assetId !== previousPhoto;

  if (!patch.submitPublicProfile && (!hasPublicPatch || !publicChanged)) {
    return previous;
  }

  const session = await createRequestSessionClient(
    request,
    requestScopeOf(auth),
  );

  const { data, error } = await commandClient(session).rpc(
    "submit_profile_revision",
    rpcArgs("submit_profile_revision", {
      p_tenant_id: auth.tenantId,
      p_story: story,
      p_tagline: tagline,
      p_display_name: name,
      p_photo_asset_id: assetId,
    }),
  );

  if (error) {
    if (error.code === "22023") {
      throw new ApiHttpError(
        400,
        error.message || "Check your profile details and try again.",
      );
    }

    if (
      error.code === "42501" &&
      (error.hint === "profile_restricted" ||
        error.message === "This public profile is restricted")
    ) {
      throw new ApiHttpError(
        409,
        PROFILE_RESTRICTED_MESSAGE,
        undefined,
        PROFILE_RESTRICTED,
      );
    }

    if (
      error.code === "42501" &&
      (error.hint === "profile_revision_pending_other_author" ||
        error.message ===
          "Another sign-in has a profile revision waiting for review")
    ) {
      throw new ApiHttpError(
        409,
        PROFILE_REVISION_PENDING_OTHER_AUTHOR_MESSAGE,
        undefined,
        PROFILE_REVISION_PENDING_OTHER_AUTHOR,
      );
    }

    throw toApiHttpError(error, "Couldn’t submit this profile for review.");
  }

  const parsedRevisionId = z.string().safeParse(data);

  if (!parsedRevisionId.success) {
    throw new ApiHttpError(
      503,
      "Reload your profile to check whether the revision was saved.",
    );
  }

  const revision = await readOwnProfileRevision(request, auth, ministryId);

  if (revision?.id !== parsedRevisionId.data) {
    throw new ApiHttpError(
      409,
      "The public profile changed. Reload it to see the current revision.",
    );
  }

  return revision;
}
