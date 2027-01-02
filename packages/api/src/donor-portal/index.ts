import { getAuthContext, requireRoleClass } from "@asym/auth/context";
import { isE2EAuthBypassEnabled } from "@asym/auth/e2e-auth";
import { custodyImagePath } from "@asym/database/media-address";
import { toJsonObject } from "@asym/database/types";
import type { JsonObject } from "@asym/database/types";
import { NextResponse } from "next/server";

import { getDemoDonorPortalSnapshot } from "./demo-snapshot";
import type { DonorPortalSnapshot } from "./model";
import {
  getDonorPortalSnapshot,
  readCurrentDonorAvatarState,
  resolveDonorPortalContext,
} from "./service";
import { donorPortalPatchSchema } from "./settings-patch";
import { readOrganizationGivingHost } from "../cms/organization-host";
import { commandClient } from "../posts/command-client";
import {
  ApiHttpError,
  ensureJsonBody,
  logApiError,
  toErrorResponse,
} from "../shared/http-errors";
import type { OperationContext } from "../shared/with-operation";
import { withOperation } from "../shared/with-operation";

import type { NextRequest } from "next/server";

const DONOR_PORTAL_UPDATE_ERROR = "Unable to update donor profile.";

const DONOR_PORTAL_REFRESH_ERROR =
  "Your changes were saved. Reload to see your latest giving history.";

const AVATAR_CHOICE_ERROR = "Choose a profile photo from your uploads.";

const NO_EMAIL_ADDRESS_ERROR =
  "We can’t find one email address for your giving record, so this choice can’t be saved.";

const PROFILE_NOT_FOUND_ERROR =
  "Your account profile was not found. Nothing was saved.";

function isExplicitlyTrue(value: boolean | null | undefined): boolean {
  return value === true;
}

type PatchDonorAvatarState = {
  state: "custody" | "cleared" | "none";
  url: string | null;
};

async function resolvePatchDonorAvatarState(
  sessionClient: Parameters<typeof readCurrentDonorAvatarState>[0],
  input: { tenantId: string; donorId: string; loginId: string | null },
): Promise<PatchDonorAvatarState> {
  if (!input.loginId) {
    return { state: "none", url: null };
  }

  return await readCurrentDonorAvatarState(sessionClient, {
    tenantId: input.tenantId,
    donorId: input.donorId,
    loginId: input.loginId,
  });
}

function portalForClient(
  request: Request,
  portal: DonorPortalSnapshot,
  organizationWebsiteHost?: string | null,
) {
  const acceptsPledgeMethods =
    request.headers.get("x-asym-pledge-methods") === "1";

  return {
    ...portal,
    organizationWebsiteHost,
    paymentMethods: acceptsPledgeMethods
      ? portal.paymentMethods
      : portal.paymentMethods.filter((method) => method.source !== "pledge"),
  };
}

const getDonorPortal = withOperation(
  async ({ sessionClient, auth, request }) => {
    const ctx = auth;

    const [portal, organizationWebsiteHost] = await Promise.all([
      getDonorPortalSnapshot({
        sessionClient,
        profileId: ctx.profileId,
        tenantId: ctx.tenantId,
        loginEmail: ctx.email,
        assignment: ctx.assignment,
      }),
      readOrganizationGivingHost(request, ctx),
    ]);

    return NextResponse.json({
      portal: portalForClient(request, portal, organizationWebsiteHost),
    });
  },
  { roleClasses: ["donor"] },
);

export function createDonorPortalGetHandler(
  build?: Parameters<typeof getDemoDonorPortalSnapshot>[1],
) {
  return async function GET(request: NextRequest): Promise<NextResponse> {
    if (isE2EAuthBypassEnabled()) {
      try {
        const authContext = await getAuthContext(request);

        if (
          authContext.isAuthenticated &&
          authContext.userId !== null &&
          authContext.userId.startsWith("e2e-") &&
          authContext.tenantId
        ) {
          requireRoleClass(authContext, ["donor"]);

          return NextResponse.json({
            portal: portalForClient(
              request,
              getDemoDonorPortalSnapshot(authContext.tenantId, build),
            ),
          });
        }
      } catch (error) {
        return toErrorResponse(error);
      }
    }

    return await getDonorPortal(request);
  };
}

export const GET = createDonorPortalGetHandler();

export function donorPortalProfileWriter({
  refresh = getDonorPortalSnapshot,
  readHost = readOrganizationGivingHost,
} = {}) {
  return async ({
    sessionClient,
    auth,
    request,
  }: Pick<OperationContext, "auth" | "request" | "sessionClient">) => {
    const ctx = auth;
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
        const avatarState = await resolvePatchDonorAvatarState(sessionClient, {
          tenantId: ctx.tenantId,
          donorId: donor.id,
          loginId,
        });

        const isCustodyPatch = Boolean(custodyImagePath(patch.avatarUrl));
        let unchanged = false;

        if (avatarState.state !== "cleared") {
          unchanged = isCustodyPatch
            ? patch.avatarUrl === avatarState.url
            : patch.avatarUrl === avatarState.url ||
              patch.avatarUrl === profile.avatar_url ||
              patch.avatarUrl === donor.avatar_url;
        }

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

        logApiError("donor_portal.avatar_admit", admitError);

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
        logApiError("donor_portal.avatar_ready", readyError);

        return NextResponse.json(
          { error: DONOR_PORTAL_UPDATE_ERROR },
          { status: 500 },
        );
      }

      if (!isExplicitlyTrue(ready)) {
        throw new ApiHttpError(400, AVATAR_CHOICE_ERROR);
      }
    }

    const profileUpdate: JsonObject = {};
    const donorUpdate: JsonObject = {};

    if (patch.firstName !== undefined) {
      profileUpdate.first_name = patch.firstName || null;
    }

    if (patch.lastName !== undefined) {
      profileUpdate.last_name = patch.lastName || null;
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

    if (patch.newsOptOut !== undefined) {
      donorUpdate.news_opt_out = patch.newsOptOut;
    }

    if (patch.givingPreferences !== undefined) {
      donorUpdate.giving_preferences = patch.givingPreferences;
    }

    if (avatarAssetToSet !== undefined) {
      donorUpdate.avatar_asset_id = avatarAssetToSet;
    }

    if (
      Object.keys(profileUpdate).length > 0 ||
      Object.keys(donorUpdate).length > 0
    ) {
      const { error } = await rpcClient.rpc("update_donor_portal_profile", {
        p_tenant_id: ctx.tenantId,
        p_profile_patch: toJsonObject(profileUpdate),
        p_donor_patch: toJsonObject(donorUpdate),
      });

      if (error) {
        if (error.code === "42501") {
          throw new ApiHttpError(403, "Forbidden");
        }

        if (error.code === "22023" && error.hint === "no_email_address") {
          throw new ApiHttpError(
            400,
            NO_EMAIL_ADDRESS_ERROR,
            undefined,
            "no_email_address",
          );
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

        if (error.code === "P0002" && error.hint === "profile_not_found") {
          throw new ApiHttpError(
            404,
            PROFILE_NOT_FOUND_ERROR,
            undefined,
            "profile_not_found",
          );
        }

        if (error.code === "P0002") {
          throw new ApiHttpError(404, "Donor profile not found");
        }

        logApiError("donor_portal.profile_update", error);

        return NextResponse.json(
          { error: DONOR_PORTAL_UPDATE_ERROR },
          { status: 500 },
        );
      }
    }

    try {
      const [portal, organizationWebsiteHost] = await Promise.all([
        refresh({
          sessionClient,
          profileId: ctx.profileId,
          tenantId: ctx.tenantId,
          loginEmail: ctx.email,
          assignment: ctx.assignment,
        }),
        readHost(request, ctx),
      ]);

      return NextResponse.json({
        portal: portalForClient(request, portal, organizationWebsiteHost),
        saved: true,
      });
    } catch (error) {
      logApiError("donor_portal.refresh_after_save", error);

      return NextResponse.json({
        portal: null,
        saved: true,
        refreshError: DONOR_PORTAL_REFRESH_ERROR,
      });
    }
  };
}

export function createDonorPortalPatchHandler(
  options?: Parameters<typeof donorPortalProfileWriter>[0],
) {
  return withOperation(donorPortalProfileWriter(options), {
    roleClasses: ["donor"],
  });
}

export const PATCH = createDonorPortalPatchHandler();

export {
  getDonorRecurring,
  changeRecurringAmount,
  cancelRecurring,
  skipRecurringGift,
  changeRecurringDestination,
  previewRecurringDestination,
  setRecurringLastDate,
  previewRecurringLastDate,
  endRecurringLine,
  previewRecurringLineEnd,
  changeRecurringNextDate,
  previewRecurringNextDate,
  listRecurringDestinations,
  pauseRecurringGift,
  previewRecurringPause,
  resumeRecurringGift,
  previewRecurringResume,
  setupRecurringCard,
  confirmRecurringCard,
  getSuspendedDonorRecurring,
  cancelSuspendedDonorRecurring,
} from "./recurring-routes";

export { requestMonthlyGiftProof } from "./recurring-proof";
