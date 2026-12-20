import { CSV_RECORD_SEPARATOR, CSV_UTF8_BOM, csvSafeCell } from "@asym/lib/csv";

import { resolveProjection } from "../../projection";
import { admits } from "../../projection/policy";

import type {
  ServerSupportReportSeries,
  SupportReportExportParams,
} from "./report-series";
import type { FieldPolicySet } from "../../field-policies/reader";
import type { AuthenticatedContext } from "@asym/auth/context";

export const supportReportRecordType = "support_hub_report_buckets";
const surface = "mission_control";
const purpose = "support.report.export";
const operation = "bulk_export";
const notApplicable = { kind: "not_applicable" } as const;
const allowedFields = ["key", "label", "value", "secondary"] as const;

type AllowedField = (typeof allowedFields)[number];

type ProjectedReportRow = Partial<Record<AllowedField, string | number | null>>;

interface SupportReportJsonEnvelope {
  slice: ServerSupportReportSeries["slice"];
  generatedAt: string;
  unit: ServerSupportReportSeries["unit"];
  total?: number;
  columns: AllowedField[];
  buckets: ProjectedReportRow[];
}

export interface SerializedSupportReportExport {
  body: string;
  columns: string[];
  rowCount: number;
}

export function serializeSupportReportExport(
  report: ServerSupportReportSeries,
  assignment: NonNullable<AuthenticatedContext["assignment"]>,
  policies: FieldPolicySet,
  format: "csv" | "json",
  requestedColumns: string[] | null,
): SerializedSupportReportExport {
  const context = {
    contextRef: assignment.assignmentId,
    contextRevision: assignment.revision,
    purpose,
    operation,
    surface,
    recordType: supportReportRecordType,
  } as const;

  const ceiling = {
    ...context,
    readableFields: [...allowedFields],
    exportableFields: [...allowedFields],
  };

  const admittedKeys = allowedFields.filter(
    (field) =>
      policies.surface === surface &&
      policies.recordType === supportReportRecordType &&
      admits(policies, field, { binding: context, ceiling }),
  );

  if (!admittedKeys.length) {
    throw new Error("Missing exportable support report policy");
  }

  const admittedSet = new Set<string>(admittedKeys);

  const selectedColumns = requestedColumns
    ? requestedColumns.filter((col): col is AllowedField =>
        admittedSet.has(col),
      )
    : [...admittedKeys];

  const columns: AllowedField[] =
    selectedColumns.length > 0 ? selectedColumns : [...admittedKeys];

  const records: ProjectedReportRow[] = [];

  for (const bucket of report.buckets) {
    const recordId = `${report.slice}:${bucket.key}`;

    const current = {
      contextRevision: assignment.revision,
      sourceRevision: bucket.revision,
    };

    const binding = {
      ...current,
      contextRef: assignment.assignmentId,
      principalId: assignment.userId,
      tenantId: assignment.tenantId,
      purpose,
      surface,
      recordType: supportReportRecordType,
      recordId,
      sourceRef: `${assignment.tenantId}:${recordId}`,
      operation,
    } as const;

    const resolved = resolveProjection({
      surface,
      recordType: supportReportRecordType,
      policies,
      row: {
        id: recordId,
        tenant_id: assignment.tenantId,
        key: bucket.key,
        label: bucket.label,
        value: bucket.value,
        secondary: bucket.secondary,
      },
      auth: {
        kind: "human",
        binding,
        current,
        assignment: {
          id: assignment.assignmentId,
          revision: assignment.revision,
          currentRevision: assignment.revision,
          principalId: assignment.userId,
          tenantId: assignment.tenantId,
        },
        ceiling,
        legalEntities: {
          revision: assignment.revision,
          currentRevision: assignment.revision,
          ids: [],
        },
      },
      scope: {
        binding,
        legalEntity: notApplicable,
        ownership: notApplicable,
        relationship: notApplicable,
        anonymity: notApplicable,
        flags: notApplicable,
        state: notApplicable,
        predicates: [],
      },
    });

    if (resolved.kind !== "allowed") {
      throw new Error("A support report bucket failed its binding");
    }

    const projected: ProjectedReportRow = {};

    for (const col of columns) {
      if (Object.hasOwn(resolved.projection, col)) {
        projected[col] = resolved.projection[col];
      }
    }

    records.push(projected);
  }

  if (format === "json") {
    const envelope: SupportReportJsonEnvelope = {
      slice: report.slice,
      generatedAt: report.generatedAt,
      unit: report.unit,
      columns,
      buckets: records,
    };

    if (admittedSet.has("value")) {
      envelope.total = report.total;
    }

    return {
      body: JSON.stringify(envelope, null, 2),
      columns,
      rowCount: records.length,
    };
  }

  const lines = [
    columns,
    ...records.map((record) => columns.map((col) => record[col] ?? "")),
  ];

  return {
    body:
      CSV_UTF8_BOM +
      lines
        .map((line) => line.map(csvSafeCell).join(","))
        .join(CSV_RECORD_SEPARATOR),
    columns,
    rowCount: records.length,
  };
}

export function supportExportAuditDetails(
  params: SupportReportExportParams,
  exported: SerializedSupportReportExport,
) {
  return {
    slice: params.slice,
    format: params.format,
    groupBy: params.groupBy,
    scopeKind: params.scopeKind,
    columns: exported.columns,
    rowCount: exported.rowCount,
  };
}
