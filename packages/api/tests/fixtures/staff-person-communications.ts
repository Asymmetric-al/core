import type { JsonObject } from "@asym/database/types";

import type { PortalAssignment } from "../../src/projection/portal";

const SHOWN_FIELDS = [
  "kind",
  "channel",
  "occurred_at",
  "outcome",
  "stop_reason",
  "complained",
];

export function communicationPolicyRows(): JsonObject[] {
  return ["id", "tenant_id", ...SHOWN_FIELDS].map((field) => ({
    record_type: "communication_timeline_staff",
    field_key: field,
    surface: "mission_control",
    tenant_id: null,
    visible: SHOWN_FIELDS.includes(field),
    editable: false,
    exportable: false,
    sensitivity_category:
      field === "occurred_at" || field === "outcome" ? "care" : "internal",
  }));
}

export function staffAssignment(tenantId: string): PortalAssignment {
  return {
    assignmentId: "assignment-1",
    userId: "staff-1",
    tenantId,
    revision: "2026-12-01T00:00:00.000Z",
    membershipRole: "staff",
    staffRole: "development",
    isTenantAdmin: false,
  };
}
