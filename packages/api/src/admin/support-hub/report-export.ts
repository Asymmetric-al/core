import { requestScopeOf } from "@asym/auth/context";
import { isSameOriginDownload } from "@asym/auth/request-headers";
import { NextResponse } from "next/server";

import {
  serializeSupportReportExport,
  supportExportAuditDetails,
  supportReportRecordType,
} from "./report-export-projection";
import {
  buildServerSupportReportSeries,
  SUPPORT_REPORT_SLICES,
  type SupportReportExportParams,
  type SupportReportGroupBy,
  type SupportReportScopeKind,
  type SupportReportSlice,
} from "./report-series";
import { loadFieldPolicies } from "../../field-policies/reader";
import { reportOperationFailure } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const VALID_SLICES = new Set<string>(SUPPORT_REPORT_SLICES);
const VALID_GROUP_BY = new Set<string>(["day", "week", "month"]);
const VALID_SCOPE_KINDS = new Set<string>([
  "all",
  "inbox",
  "agent",
  "team",
  "label",
]);

function parseExportParams(
  searchParams: URLSearchParams,
): SupportReportExportParams | null {
  const sliceRaw = searchParams.get("slice") ?? "volume";
  if (!VALID_SLICES.has(sliceRaw)) return null;

  const formatRaw = searchParams.get("format") ?? "csv";
  if (formatRaw !== "csv" && formatRaw !== "json") return null;

  const now = new Date();
  const defaultFrom = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const fromRaw = searchParams.get("from") ?? defaultFrom.toISOString();
  const toRaw = searchParams.get("to") ?? now.toISOString();
  if (
    Number.isNaN(new Date(fromRaw).getTime()) ||
    Number.isNaN(new Date(toRaw).getTime())
  ) {
    return null;
  }

  const groupByRaw = searchParams.get("groupBy") ?? "day";
  if (!VALID_GROUP_BY.has(groupByRaw)) return null;

  const scopeKindRaw = searchParams.get("scopeKind") ?? "all";
  if (!VALID_SCOPE_KINDS.has(scopeKindRaw)) return null;

  const columnsRaw = searchParams.get("columns");
  const columns = columnsRaw
    ? columnsRaw
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean)
    : null;

  return {
    slice: sliceRaw as SupportReportSlice,
    format: formatRaw,
    from: fromRaw,
    to: toRaw,
    groupBy: groupByRaw as SupportReportGroupBy,
    scopeKind: scopeKindRaw as SupportReportScopeKind,
    scopeId: searchParams.get("scopeId") || null,
    businessHoursOnly: searchParams.get("businessHoursOnly") === "true",
    columns,
  };
}

export const GET = withOperation(
  async ({ audit, auth, request, requestId, sessionClient }) => {
    if (!isSameOriginDownload(request)) {
      return NextResponse.json(
        { error: "Same-origin download required" },
        { status: 403 },
      );
    }

    const scope = requestScopeOf(auth);
    const assignment = auth.assignment;
    if (
      !scope ||
      !assignment ||
      assignment.membershipRole !== "staff" ||
      assignment.userId !== auth.userId ||
      scope.tenantId !== auth.tenantId
    ) {
      return NextResponse.json(
        { error: "Tenant or assignment mismatch" },
        { status: 403 },
      );
    }

    const params = parseExportParams(new URL(request.url).searchParams);
    if (!params) {
      return NextResponse.json(
        { error: "Invalid export parameters." },
        { status: 422 },
      );
    }

    try {
      const policies = await loadFieldPolicies({
        sessionClient,
        surface: "mission_control",
        recordType: supportReportRecordType,
      });
      const report = await buildServerSupportReportSeries(
        sessionClient,
        auth.tenantId,
        params,
      );
      const exported = serializeSupportReportExport(
        report,
        assignment,
        policies,
        params.format,
        params.columns,
      );
      await audit.logRequired(
        "support_report_exported",
        "support_report",
        params.slice,
        supportExportAuditDetails(params, exported),
      );

      const extension = params.format === "json" ? "json" : "csv";
      const contentType =
        params.format === "json"
          ? "application/json; charset=utf-8"
          : "text/csv; charset=utf-8";
      const filename = `support-${params.slice}-${report.generatedAt.slice(0, 10)}.${extension}`;

      return new NextResponse(exported.body, {
        headers: {
          "Cache-Control": "private, no-store",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Content-Security-Policy": "sandbox",
          "Content-Type": contentType,
          "X-Content-Type-Options": "nosniff",
          "X-Request-Id": requestId,
        },
      });
    } catch (error) {
      await reportOperationFailure(
        "support.report.export",
        error,
        requestId,
        500,
      );
      return NextResponse.json(
        { error: "Failed to export support report.", requestId },
        { status: 500 },
      );
    }
  },
  {
    freshProof: true,
    capability: "admin.dashboard.access",
  },
);
