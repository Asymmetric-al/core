import { NextResponse } from "next/server";

import { getAdminCrmDonorDetail } from "./service";
import { requireCrmAccess } from "../../../crm/auth/access";
import { ApiHttpError, toErrorResponse } from "../../../shared/http-errors";
import { requireRouteUuid } from "../../../shared/route-uuid";
import { withOperation } from "../../../shared/with-operation";
import { resolveContributionCapabilities } from "../../contribution-operations/permissions";

function getRecordIdFromPath(request: Request) {
  const pathname = new URL(request.url).pathname;
  const segments = pathname.split("/").filter(Boolean);
  const recordsIndex = segments.indexOf("records");
  const recordId = recordsIndex === -1 ? null : segments[recordsIndex + 1];

  if (!recordId) {
    throw new ApiHttpError(400, "Missing CRM record id.");
  }

  return requireRouteUuid(recordId);
}

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const actor = requireCrmAccess(auth, {
      action: "crm.record.read",
      resourceType: "record",
    });

    try {
      if (!auth.assignment) {
        throw new ApiHttpError(403, "Tenant or assignment mismatch");
      }

      const response = await getAdminCrmDonorDetail({
        assignment: auth.assignment,
        crmWritesEnabled: true,
        donorId: getRecordIdFromPath(request),
        isTenantAdministrator: actor.isTenantAdministrator,
        sessionClient,
        tenantId: actor.tenantId,
        viewerCapabilities: resolveContributionCapabilities(auth),
      });

      const { donor } = response;

      return NextResponse.json({
        ...response,
        donor: {
          ...donor,
          organization: donor.primaryOrganization,
          type:
            donor.kind === "org"
              ? (donor.orgType ?? "organization")
              : (donor.kind ?? "kind not known"),
        },
        requestId,
      });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to load CRM donor detail.",
        requestId,
      );
    }
  },
  {
    capability: "admin.crm.manage",
  },
);
