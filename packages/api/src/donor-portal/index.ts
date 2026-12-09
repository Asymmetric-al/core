import {
  getAuthContext,
  requireRoleClass,
  type AuthenticatedContext,
} from "@asym/auth/context";
import { isE2EAuthBypassEnabled } from "@asym/auth/e2e-auth";
import { custodyImagePath } from "@asym/database/media-address";
import { NextResponse } from "next/server";

import { getDemoDonorPortalSnapshot } from "./demo-snapshot";
import {
  getDonorPortalSnapshot,
  readCurrentDonorAvatarState,
  readCurrentDonorAvatarUrl,
  resolveDonorPortalContext,
} from "./service";
import { donorPortalPatchSchema, personalNameParts } from "./settings-patch";
import { readOrganizationGivingHost } from "../cms/public/site";
import { commandClient } from "../posts/command-client";
import {
  ApiHttpError,
  ensureJsonBody,
  toErrorResponse,
} from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

import type { NextRequest } from "next/server";

const DONOR_PORTAL_UPDATE_ERROR = "Unable to update donor profile.";
const DONOR_PORTAL_REFRESH_ERROR =
  "Your changes were saved. Reload to see your latest giving history.";

const AVATAR_CHOICE_ERROR = "Choose a profile photo from your uploads.";

function fullNameFromPatch(
  input: { firstName?: string; lastName?: string; displayName?: string },
  current: { first_name?: string | null; last_name?: string | null },
) {
  if (input.displayName?.trim()) return input.displayName.trim();
  if (input.firstName === undefined && input.lastName === undefined) {
    return undefined;
  }
  const parts = [
    input.firstName ?? current.first_name,
    input.lastName ?? current.last_name,
  ]
    .filter((part): part is string => Boolean(part?.trim()))
    .map((part) => part.trim());
  return parts.length > 0 ? parts.join(" ") : null;
}

const getDonorPortal = withOperation(
  async ({ sessionClient, auth, request }) => {
    const ctx = auth as AuthenticatedContext;
    const [portal, organizationWebsiteHost] = await Promise.all([
      getDonorPortalSnapshot({
        sessionClient,
        profileId: ctx.profileId,
        tenantId: ctx.tenantId,
        assignment: ctx.assignment,
      }),
      readOrganizationGivingHost(request, ctx),
    ]);

    return NextResponse.json({
      portal: { ...portal, organizationWebsiteHost },
    });
  },
  { roleClasses: ["donor"] },
);

export async function GET(request: NextRequest): Promise<NextResponse> {
  if (isE2EAuthBypassEnabled()) {
    try {
      const authContext = await getAuthContext(request);
      if (
        authContext.isAuthenticated &&
        typeof authContext.userId === "string" &&
        authContext.userId.startsWith("e2e-") &&
        authContext.tenantId
      ) {
        requireRoleClass(authContext, ["donor"]);
        return NextResponse.json({
          portal: getDemoDonorPortalSnapshot(authContext.tenantId),
        });
      }
    } catch (error) {
      return toErrorResponse(error);
    }
  }
  return getDonorPortal(request);
}

export const PATCH = withOperation(
  async ({ sessionClient, auth, request }) => {
    const ctx = auth as AuthenticatedContext;
    const patch = donorPortalPatchSchema.parse(await ensureJsonBody(request));
    const { profile, donor, loginId } = await resolveDonorPortalContext(
      sessionClient,
      ctx.profileId,
      ctx.tenantId,
    );
    let avatarAssetToSet: string | null | undefined;
    if (patch.avatarUrl !== undefined) {
      if (patch.avatarUrl === null) {
        avatarAssetToSet = null;
      } else {
        const avatarState =
          typeof readCurrentDonorAvatarState === "function" && loginId
            ? await readCurrentDonorAvatarState(sessionClient, {
                tenantId: ctx.tenantId,
                donorId: donor.id,
                loginId,
              })
            : typeof readCurrentDonorAvatarUrl === "function" && loginId
              ? {
                  state: "none" as const,
                  url: await readCurrentDonorAvatarUrl(sessionClient, {
                    tenantId: ctx.tenantId,
                    donorId: donor.id,
                    loginId,
                  }),
                }
              : { state: "none" as const, url: null };
        const isCustodyPatch = Boolean(custodyImagePath(patch.avatarUrl));
        const unchanged =
          avatarState.state === "cleared"
            ? false
            : isCustodyPatch
              ? patch.avatarUrl === avatarState.url
              : patch.avatarUrl === avatarState.url ||
                patch.avatarUrl === profile.avatar_url ||
                patch.avatarUrl === donor.avatar_url;
        if (!unchanged) {
          const canonical = custodyImagePath(patch.avatarUrl);
          if (!canonical || patch.avatarUrl.includes("?")) {
            throw new ApiHttpError(400, AVATAR_CHOICE_ERROR);
          }
          avatarAssetToSet = canonical.slice("/api/media/".length);
        }
      }
    }

    const rpcClient = commandClient(sessionClient);
    if (avatarAssetToSet !== undefined && avatarAssetToSet !== null) {
      const { error: admitError } = await rpcClient.rpc(
        "admit_donor_avatar_finalize",
        {
          p_tenant_id: ctx.tenantId,
          p_asset_id: avatarAssetToSet,
        },
      );
      if (admitError) {
        if (admitError.code === "42501" || admitError.code === "22023") {
          throw new ApiHttpError(400, AVATAR_CHOICE_ERROR);
        }
        console.error("[donor-portal] Avatar check failed", admitError);
        return NextResponse.json(
          { error: DONOR_PORTAL_UPDATE_ERROR },
          { status: 500 },
        );
      }
      const { data: ready, error: readyError } = await rpcClient.rpc(
        "resolve_signed_in_media_access",
        {
          p_asset_id: avatarAssetToSet,
        },
      );
      if (readyError) {
        console.error(
          "[donor-portal] Avatar readiness check failed",
          readyError,
        );
        return NextResponse.json(
          { error: DONOR_PORTAL_UPDATE_ERROR },
          { status: 500 },
        );
      }
      if (ready !== true) {
        throw new ApiHttpError(400, AVATAR_CHOICE_ERROR);
      }
    }

    const profileUpdate: Record<string, unknown> = {};
    const donorUpdate: Record<string, unknown> = {};

    const storedName = personalNameParts({
      firstName: profile.first_name,
      lastName: profile.last_name,
      fullName: profile.full_name,
    });
    if (patch.firstName !== undefined) {
      profileUpdate.first_name = patch.firstName || null;
    } else if (storedName.fromFullName && patch.lastName !== undefined) {
      profileUpdate.first_name = storedName.firstName || null;
    }
    if (patch.lastName !== undefined) {
      profileUpdate.last_name = patch.lastName || null;
    } else if (storedName.fromFullName && patch.firstName !== undefined) {
      profileUpdate.last_name = storedName.lastName || null;
    }
    if (patch.displayName !== undefined) {
      profileUpdate.display_name = patch.displayName || null;
      donorUpdate.name = patch.displayName || null;
    }
    if (patch.phone !== undefined) {
      profileUpdate.phone = patch.phone || null;
      donorUpdate.phone = patch.phone || null;
    }
    if (patch.preferredContact !== undefined) {
      donorUpdate.preferred_contact = patch.preferredContact;
    }
    if (patch.receiptEmailFrequency !== undefined) {
      donorUpdate.receipt_email_frequency = patch.receiptEmailFrequency;
    }
    if (patch.defaultUpdateFrequency !== undefined) {
      donorUpdate.default_update_frequency =
        patch.defaultUpdateFrequency || null;
    }
    if (patch.preferredLanguage !== undefined) {
      donorUpdate.preferred_language = patch.preferredLanguage;
    }
    if (patch.doNotContact !== undefined) {
      donorUpdate.do_not_contact = patch.doNotContact;
    }
    if (patch.doNotEmail !== undefined) {
      donorUpdate.do_not_email = patch.doNotEmail;
    }
    if (patch.givingPreferences !== undefined) {
      donorUpdate.giving_preferences = patch.givingPreferences;
    }
    if (avatarAssetToSet !== undefined) {
      donorUpdate.avatar_asset_id = avatarAssetToSet;
    }

    const fullName = fullNameFromPatch(patch, {
      first_name: storedName.firstName,
      last_name: storedName.lastName,
    });
    if (fullName !== undefined) {
      profileUpdate.full_name = fullName;
    }

    if (
      Object.keys(profileUpdate).length > 0 ||
      Object.keys(donorUpdate).length > 0
    ) {
      const { error } = await rpcClient.rpc("update_donor_portal_profile", {
        p_tenant_id: ctx.tenantId,
        p_profile_patch: profileUpdate,
        p_donor_patch: donorUpdate,
      });

      if (error) {
        if (error.code === "42501") {
          throw new ApiHttpError(403, "Forbidden");
        }
        if (error.code === "22023") {
          throw new ApiHttpError(
            400,
            error.hint === "invalid_avatar_asset"
              ? AVATAR_CHOICE_ERROR
              : "Please check your profile details.",
          );
        }
        if (error.code === "21000") {
          throw new ApiHttpError(
            409,
            "Multiple donor records for this account",
          );
        }
        if (error.code === "P0002") {
          throw new ApiHttpError(404, "Donor profile not found");
        }
        console.error("[donor-portal] Profile update failed", error);
        return NextResponse.json(
          { error: DONOR_PORTAL_UPDATE_ERROR },
          { status: 500 },
        );
      }
    }

    try {
      const [portal, organizationWebsiteHost] = await Promise.all([
        getDonorPortalSnapshot({
          sessionClient,
          profileId: ctx.profileId,
          tenantId: ctx.tenantId,
          assignment: ctx.assignment,
        }),
        readOrganizationGivingHost(request, ctx),
      ]);

      return NextResponse.json({
        portal: { ...portal, organizationWebsiteHost },
        saved: true,
      });
    } catch (error) {
      console.error("[donor-portal] Refresh after save failed", error);
      return NextResponse.json({
        portal: null,
        saved: true,
        refreshError: DONOR_PORTAL_REFRESH_ERROR,
      });
    }
  },
  { roleClasses: ["donor"] },
);
