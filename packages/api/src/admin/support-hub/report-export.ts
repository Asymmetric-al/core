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
} from "./report-series";
import type {
  SupportReportExportParams,
  SupportReportGroupBy,
  SupportReportScopeKind,
  SupportReportSlice,
} from "./report-series";
import { loadFieldPolicies } from "../../field-policies/reader";
import { ApiHttpError, reportOperationFailure } from "../../shared/http-errors";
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

function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone || timeZone.length > 100) {
    return false;
  }

  try {
    new Intl.DateTimeFormat("en-US", { timeZone });

    return true;
  } catch {
    return false;
  }
}

type ParseExportParamsResult =
  | { ok: true; params: SupportReportExportParams }
  | { ok: false; status: 400 | 422; error: string };

function parseExportParams(
  searchParams: URLSearchParams,
): ParseExportParamsResult {
  const sliceRaw = searchParams.get("slice") ?? "volume";

  if (!VALID_SLICES.has(sliceRaw)) {
    return { ok: false, status: 422, error: "Invalid export parameters." };
  }

  const formatRaw = searchParams.get("format") ?? "csv";

  if (formatRaw !== "csv" && formatRaw !== "json") {
    return { ok: false, status: 422, error: "Invalid export parameters." };
  }

  const now = new Date();
  const defaultFrom = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const fromRaw = searchParams.get("from") ?? defaultFrom.toISOString();
  const toRaw = searchParams.get("to") ?? now.toISOString();

  if (
    Number.isNaN(new Date(fromRaw).getTime()) ||
    Number.isNaN(new Date(toRaw).getTime())
  ) {
    return { ok: false, status: 422, error: "Invalid export parameters." };
  }

  const groupByRaw = searchParams.get("groupBy") ?? "day";

  if (!VALID_GROUP_BY.has(groupByRaw)) {
    return { ok: false, status: 422, error: "Invalid export parameters." };
  }

  const scopeKindRaw = searchParams.get("scopeKind") ?? "all";

  if (!VALID_SCOPE_KINDS.has(scopeKindRaw)) {
    return { ok: false, status: 422, error: "Invalid export parameters." };
  }

  const tzParam = searchParams.get("tz");
  const tz = tzParam === null ? "UTC" : tzParam.trim();

  if (!isValidTimeZone(tz)) {
    return { ok: false, status: 400, error: "Invalid timezone." };
  }

  const columnsRaw = searchParams.get("columns");

  const columns = columnsRaw
    ? columnsRaw
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean)
    : null;

  return {
    ok: true,
    params: {
      slice: sliceRaw as SupportReportSlice,
      format: formatRaw,
      from: fromRaw,
      to: toRaw,
      groupBy: groupByRaw as SupportReportGroupBy,
      scopeKind: scopeKindRaw as SupportReportScopeKind,
      scopeId: searchParams.get("scopeId") || null,
      businessHoursOnly: searchParams.get("businessHoursOnly") === "true",
      tz,
      columns,
    },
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

    const parsed = parseExportParams(new URL(request.url).searchParams);

    if (!parsed.ok) {
      return NextResponse.json(
        { error: parsed.error },
        { status: parsed.status },
      );
    }

    const { params } = parsed;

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

      await audit.logExport(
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
      if (error instanceof ApiHttpError) {
        return NextResponse.json(
          { error: error.message, requestId },
          { status: error.status },
        );
      }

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
