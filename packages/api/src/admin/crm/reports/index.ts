import { NextResponse } from "next/server";

import { resolveCrmReportAudience } from "./export-projection";
import { parseAdminCrmReportParams } from "./query";
import { buildAdminCrmReport } from "./service";
import { requireCrmAccess } from "../../../crm/auth/access";
import { toErrorResponse } from "../../../shared/http-errors";
import { withOperation } from "../../../shared/with-operation";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const actor = requireCrmAccess(auth, {
      action: "crm.report.read",
      resourceType: "report",
    });

    try {
      const report = await buildAdminCrmReport({
        params: parseAdminCrmReportParams(new URL(request.url).searchParams),
        sessionClient,
        tenantId: actor.tenantId,
        viewerAudience: resolveCrmReportAudience(auth.assignment),
      });

      return NextResponse.json({ ...report, requestId });
    } catch (error) {
      return toErrorResponse(error, "Failed to load CRM report.", requestId);
    }
  },
  {
    capability: "admin.reports.view",
  },
);
