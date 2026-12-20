import { resolveProjection } from "./resolver";
import { loadFieldPolicies } from "../field-policies/reader";
import type { FieldPolicySet } from "../field-policies/reader";

import type { Surface } from "../field-policies/taxonomy";
import type { RequestSessionClient } from "../shared/request-session-client";
import type { AuthenticatedContext } from "@asym/auth/context";

const NOT_APPLICABLE = { kind: "not_applicable" } as const;

export type PortalAssignment = NonNullable<AuthenticatedContext["assignment"]>;

export interface ProjectPortalRowInput<
  Row extends Readonly<Record<string, unknown>>,
> {
  surface: Surface;
  recordType: string;
  purpose: string;
  policies: FieldPolicySet;
  assignment: PortalAssignment;
  readableFields: readonly string[];
  row: Row;
  recordId?: string;
  anonymous?: boolean;
  identityFields?: readonly string[];
}

function isNonEmptyReference(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function projectPortalRow<Row extends Readonly<Record<string, unknown>>>(
  input: ProjectPortalRowInput<Row>,
): Partial<Row> {
  const {
    surface,
    recordType,
    purpose,
    policies,
    assignment,
    readableFields,
    row,
    anonymous,
    identityFields,
  } = input;

  const rawId =
    input.recordId ??
    (isNonEmptyReference(row.id) ? row.id : assignment.assignmentId);

  const sourceRevision = isNonEmptyReference(row.updated_at)
    ? row.updated_at
    : assignment.revision;

  const sanitizedRow: Partial<Row> = {};

  for (const key in row) {
    if (!Object.hasOwn(row, key) || key === "legal_entity_id") {
      continue;
    }

    if (row[key] !== undefined) {
      sanitizedRow[key] = row[key];
    }
  }

  Object.defineProperty(sanitizedRow, "id", {
    value: rawId,
    enumerable: true,
    configurable: true,
    writable: true,
  });

  Object.defineProperty(sanitizedRow, "tenant_id", {
    value: assignment.tenantId,
    enumerable: true,
    configurable: true,
    writable: true,
  });

  const current = {
    contextRevision: assignment.revision,
    sourceRevision,
  };

  const binding = {
    ...current,
    contextRef: assignment.assignmentId,
    principalId: assignment.userId,
    tenantId: assignment.tenantId,
    purpose,
    surface,
    recordType,
    recordId: rawId,
    sourceRef: `${assignment.tenantId}:${recordType}:${rawId}`,
    operation: "read",
  } as const;

  const ceiling = {
    contextRef: assignment.assignmentId,
    contextRevision: assignment.revision,
    purpose,
    operation: "read",
    readableFields: [...readableFields],
    exportableFields: [],
  } as const;

  const resolved = resolveProjection({
    surface,
    recordType,
    policies,
    row: sanitizedRow,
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
      legalEntity: NOT_APPLICABLE,
      ownership: NOT_APPLICABLE,
      relationship: NOT_APPLICABLE,
      anonymity:
        anonymous === undefined
          ? NOT_APPLICABLE
          : {
              kind: "applicable",
              intent: anonymous ? "anonymous" : "named",
              audience: "identity_restricted",
              identityFields: [...(identityFields ?? [])],
              identityField: "id",
              identityRequired: false,
            },
      flags: NOT_APPLICABLE,
      state: NOT_APPLICABLE,
      predicates: [],
    },
  });

  if (resolved.kind !== "allowed") {
    return {};
  }

  return resolved.projection;
}

export async function loadPortalFieldPolicy(
  sessionClient: RequestSessionClient,
  surface: Surface,
  recordType: string,
): Promise<FieldPolicySet> {
  return await loadFieldPolicies({ sessionClient, surface, recordType });
}
