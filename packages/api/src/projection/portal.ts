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
    (typeof row.id === "string" && row.id.trim().length > 0
      ? row.id
      : assignment.assignmentId);

  const sourceRevision =
    typeof row.updated_at === "string" && row.updated_at.trim().length > 0
      ? row.updated_at
      : assignment.revision;

  const sanitizedRow: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(row)) {
    if (key === "legal_entity_id") {
      continue;
    }

    if (value !== undefined) {
      sanitizedRow[key] = value;
    }
  }

  sanitizedRow.id = rawId;
  sanitizedRow.tenant_id = assignment.tenantId;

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
        anonymous !== undefined
          ? {
              kind: "applicable",
              intent: anonymous ? "anonymous" : "named",
              audience: "identity_restricted",
              identityFields: [...(identityFields ?? [])],
              identityField: "id",
              identityRequired: false,
            }
          : NOT_APPLICABLE,
      flags: NOT_APPLICABLE,
      state: NOT_APPLICABLE,
      predicates: [],
    },
  });

  if (resolved.kind !== "allowed") {
    return {};
  }

  return resolved.projection as Partial<Row>;
}

export async function loadPortalFieldPolicy(
  sessionClient: RequestSessionClient,
  surface: Surface,
  recordType: string,
): Promise<FieldPolicySet> {
  return await loadFieldPolicies({ sessionClient, surface, recordType });
}
