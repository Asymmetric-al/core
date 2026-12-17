import type { OperationContext } from "../../../shared/with-operation";
import { NextResponse } from "next/server";

import { resolveCrmReportAudience } from "./export-projection";
import { parseAdminCrmReportParams } from "./query";
import { buildAdminCrmReport } from "./service";
import { requireCrmAccess } from "../../../crm/auth/access";
import { toErrorResponse } from "../../../shared/http-errors";
import { withOperation } from "../../../shared/with-operation";

export async function readCrmReport(
  {
    auth,
    request,
    requestId,
    sessionClient,
  }: Pick<OperationContext, "auth" | "request" | "requestId" | "sessionClient">,
  buildReport = buildAdminCrmReport,
) {
  const actor = requireCrmAccess(auth, {
    action: "crm.report.read",
    resourceType: "report",
  });

  try {
    const report = await buildReport({
      params: parseAdminCrmReportParams(new URL(request.url).searchParams),
      sessionClient,
      tenantId: actor.tenantId,
      viewerAudience: resolveCrmReportAudience(auth.assignment),
    });

    return NextResponse.json({ ...report, requestId });
  } catch (error) {
    return toErrorResponse(error, "Failed to load CRM report.", requestId);
  }
}

export const GET = withOperation((context) => readCrmReport(context), {
  capability: "admin.reports.view",
});
