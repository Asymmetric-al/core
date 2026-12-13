import { membershipHasCapability } from "@asym/auth/context";
import { CSV_RECORD_SEPARATOR, CSV_UTF8_BOM, csvSafeCell } from "@asym/lib/csv";

import { reportGroupRevision } from "./report-revision";
import { resolveProjection } from "../../../projection";
import { admits } from "../../../projection/policy";

import type { buildAdminCrmExportGroups } from "./service";
import type { FieldPolicySet } from "../../../field-policies/reader";
import type { AuthenticatedContext } from "@asym/auth/context";

export const reportRecordType = "crm_report_groups";
const surface = "mission_control";
const purpose = "crm.report.export";
const operation = "bulk_export";
const notApplicable = { kind: "not_applicable" } as const;

const allowedMeasures = [
  "label",
  "net_amount_cents",
  "gift_count",
  "donor_count",
  "last_gift_at",
  "report_complete",
  "report_gift_limit",
];

export type CrmReportAudience = "finance" | "identity_restricted";

export function resolveCrmReportAudience(
  assignment: AuthenticatedContext["assignment"] | null | undefined,
): CrmReportAudience {
  if (!assignment) {
    return "identity_restricted";
  }

  return assignment.staffRole === "finance" ||
    membershipHasCapability(
      {
        tenantId: assignment.tenantId,
        role: assignment.membershipRole,
        staffRole: assignment.staffRole,
        isTenantAdmin: assignment.isTenantAdmin,
        isActive: true,
      },
      "contributions.manage_settings",
    )
    ? "finance"
    : "identity_restricted";
}

export function serializeAdminCrmReportCsv(
  report: Awaited<ReturnType<typeof buildAdminCrmExportGroups>>,
  assignment: NonNullable<AuthenticatedContext["assignment"]>,
  policies: FieldPolicySet,
) {
  const context = {
    contextRef: assignment.assignmentId,
    contextRevision: assignment.revision,
    purpose,
    operation,
    surface,
    recordType: reportRecordType,
  } as const;

  const ceiling = {
    ...context,
    readableFields: allowedMeasures,
    exportableFields: allowedMeasures,
  };

  const keys = allowedMeasures.filter(
    (key) =>
      policies.surface === surface &&
      policies.recordType === reportRecordType &&
      admits(policies, key, { binding: context, ceiling }),
  );

  if (!keys.length) {
    throw new Error("Missing exportable report policy");
  }

  const audience = resolveCrmReportAudience(assignment);
  // The audit row is readable by every staff member of the tenant, so a donor
  // who explicitly chose anonymity is audited only as a count, whoever
  // exports: a group ID resolves to the donor (fix check G2, re-check H1).
  // Finance still sees the name in the file; other audiences get the row
  // unlabeled.
  const groupIds: string[] = [];
  let anonymousGroups = 0;
  const records: Record<string, unknown>[] = [];

  for (const {
    row,
    groupId,
    tenant_id,
    completeness,
    anonymous,
    revision,
  } of report.rows) {
    const current = {
      contextRevision: assignment.revision,
      sourceRevision: reportGroupRevision({
        tenantId: tenant_id,
        slice: report.slice,
        groupId,
        row,
        completeness,
        anonymous,
      }),
    };

    const binding = {
      ...current,
      sourceRevision: revision,
      contextRef: assignment.assignmentId,
      principalId: assignment.userId,
      tenantId: assignment.tenantId,
      purpose,
      surface,
      recordType: reportRecordType,
      recordId: groupId,
      sourceRef: `${tenant_id}:${groupId}`,
      operation,
    } as const;

    const resolved = resolveProjection({
      surface,
      recordType: reportRecordType,
      policies,
      row: {
        id: `${report.slice}:${row.id}`,
        tenant_id,
        label: row.label,
        net_amount_cents: row.amountCents,
        gift_count: row.giftCount,
        donor_count: row.donorCount,
        last_gift_at: row.lastGiftAt,
        report_complete: completeness.complete,
        report_gift_limit: completeness.donationLimit,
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
        anonymity:
          report.slice !== "donors"
            ? notApplicable
            : {
                kind: "applicable",
                intent: anonymous ? "anonymous" : "named",
                audience,
                identityFields: ["id", "label"],
                identityField: "id",
                identityRequired: true,
              },
        flags: notApplicable,
        state: notApplicable,
        predicates: [],
      },
    });

    // Policy subtracts fields inside an allowed projection. A refusal here
    // is a group that fails its binding (its revision, tenant or group), so
    // the export fails rather than answer with an incomplete file (fix
    // check G3).
    if (resolved.kind !== "allowed") {
      throw new Error("A report group failed its binding");
    }

    if (
      report.search &&
      !resolved.projection.label
        ?.toLowerCase()
        .includes(report.search.toLowerCase())
    ) {
      continue;
    }

    const cells = Object.entries(resolved.projection).filter(
      ([, value]) =>
        value === null ||
        ["string", "number", "boolean"].includes(typeof value),
    );

    if (!cells.length) {
      continue;
    }

    records.push(Object.fromEntries(cells));

    if (report.slice === "donors" && anonymous) {
      anonymousGroups += 1;
    } else {
      groupIds.push(groupId);
    }
  }

  const lines = [
    keys,
    ...records.map((record) => keys.map((key) => record[key])),
  ];

  return {
    csv:
      CSV_UTF8_BOM +
      lines
        .map((line) => line.map(csvSafeCell).join(","))
        .join(CSV_RECORD_SEPARATOR),
    groupIds,
    anonymousGroups,
    rowCount: records.length,
  };
}

/**
 * The details of an export's audit row. Every staff member of the tenant may
 * read them (the select policy on `audit_logs`), so they hold filter names,
 * never values, and no reference to a donor who chose anonymity.
 */
export function crmExportAuditDetails(
  filters: object,
  exported: Pick<
    ReturnType<typeof serializeAdminCrmReportCsv>,
    "groupIds" | "anonymousGroups" | "rowCount"
  >,
) {
  return {
    filters: Object.entries(filters)
      .filter(([, value]) => value !== null)
      .map(([key]) => key),
    groupIds: exported.groupIds,
    ...(exported.anonymousGroups
      ? { anonymousGroups: exported.anonymousGroups }
      : {}),
    rowCount: exported.rowCount,
  };
}
