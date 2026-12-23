import { getAuthContext, requestScopeOf } from "@asym/auth/context";
import { isSameOriginDownload } from "@asym/auth/request-headers";
import { NextResponse } from "next/server";

import {
  crmExportAuditDetails,
  reportRecordType,
  serializeAdminCrmReportCsv,
} from "./export-projection";
import { parseAdminCrmReportParams } from "./query";
import { buildAdminCrmExportGroups } from "./service";
import { requireCrmAccess } from "../../../crm/auth/access";
import { loadFieldPolicies } from "../../../field-policies/reader";
import {
  ApiHttpError,
  reportOperationFailure,
  toErrorResponse,
} from "../../../shared/http-errors";
import { withOperation } from "../../../shared/with-operation";

const CSV_CHUNK_BYTES = 64 * 1024;

function csvStream(csv: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(csv);
  let sent = 0;

  return new ReadableStream({
    pull(controller) {
      controller.enqueue(bytes.subarray(sent, sent + CSV_CHUNK_BYTES));
      sent += CSV_CHUNK_BYTES;

      if (sent >= bytes.byteLength) {
        controller.close();
      }
    },
  });
}

export function createAdminCrmReportExportHandler(deps?: {
  serialize?: typeof serializeAdminCrmReportCsv;
  readGroups?: typeof buildAdminCrmExportGroups;
  readPolicy?: typeof loadFieldPolicies;
  readAuth?: typeof getAuthContext;
}) {
  const readPolicy = deps?.readPolicy ?? loadFieldPolicies;
  const readGroups = deps?.readGroups ?? buildAdminCrmExportGroups;
  const serialize = deps?.serialize ?? serializeAdminCrmReportCsv;

  return withOperation(
    async ({ audit, auth, request, requestId, sessionClient }) => {
      if (!isSameOriginDownload(request)) {
        return NextResponse.json(
          { error: "Same-origin download required" },
          { status: 403 },
        );
      }

      const actor = requireCrmAccess(auth, {
        action: "crm.report.export",
        resourceType: "report",
      });

      const query = new URL(request.url).searchParams;
      const scope = requestScopeOf(auth);
      const assignment = auth.assignment;

      if (
        !scope ||
        !assignment ||
        assignment.membershipRole !== "staff" ||
        assignment.userId !== actor.userId ||
        scope.tenantId !== actor.tenantId
      ) {
        return NextResponse.json(
          { error: "Tenant or assignment mismatch" },
          { status: 403 },
        );
      }

      const { filters, slice } = parseAdminCrmReportParams(query);

      if (slice === "sync-failures") {
        return NextResponse.json(
          { error: "Sync failures have no classified export reference." },
          { status: 422 },
        );
      }

      try {
        const policies = await readPolicy({
          sessionClient,
          surface: "mission_control",
          recordType: reportRecordType,
        });

        const report = await readGroups({
          params: { filters, slice },
          sessionClient,
          tenantId: actor.tenantId,
        });

        const exportedAt = new Date().toISOString();
        const exported = serialize(report, assignment, policies);
        await audit.logExport(
          "crm_export_created",
          "crm_report",
          slice,
          crmExportAuditDetails(filters, exported),
        );

        return new NextResponse(csvStream(exported.csv), {
          headers: {
            "Cache-Control": "private, no-store",
            "Content-Disposition": `attachment; filename="crm-${slice}-${exportedAt.slice(0, 10)}.csv"`,
            "Content-Type": "text/csv; charset=utf-8",
            "X-Content-Type-Options": "nosniff",
            "X-Request-Id": requestId,
          },
        });
      } catch (error) {
        if (error instanceof ApiHttpError && error.status === 422) {
          return toErrorResponse(error, undefined, requestId);
        }

        await reportOperationFailure(
          "crm.report.export",
          error,
          requestId,
          500,
        );

        return NextResponse.json(
          { error: "Failed to export CRM report.", requestId },
          { status: 500 },
        );
      }
    },
    {
      freshProof: true,
      capability: "admin.reports.view",
    },
    { readAuth: deps?.readAuth ?? getAuthContext },
  );
}

export const GET = createAdminCrmReportExportHandler();
