import { resolveAssignmentCapabilities } from "../../packages/auth/capabilities";
import { derivePrimaryRole } from "../../packages/auth/permissions";
import { mapRoleToMCRole } from "../../packages/lib/mission-control/bootstrap";

import type { StaffSubrole } from "@asym/database/types";

const TENANT = "11111111-1111-4111-8111-111111111111";
const ASSIGNMENT = "66666666-6666-4666-8666-666666666666";

function staffPersona(staffRole: StaffSubrole, isTenantAdmin = false) {
  return {
    staffRole,
    isTenantAdmin,
    tenantId: TENANT,
    assignmentId: ASSIGNMENT,
    role: mapRoleToMCRole(
      derivePrimaryRole({
        memberships: [
          {
            tenantId: TENANT,
            role: "staff",
            staffRole,
            isActive: true,
            isTenantAdmin,
          },
        ],
      }),
    ),
    capabilities: resolveAssignmentCapabilities({
      assignmentId: ASSIGNMENT,
      tenantId: TENANT,
      membershipRole: "staff",
      staffRole,
      isTenantAdmin,
    }),
  };
}

export const STAFF_PERSONAS = {
  finance: staffPersona("finance"),
  mobilizer: staffPersona("mobilizer"),
  development: staffPersona("development"),
  hr: staffPersona("hr"),
  member_care: staffPersona("member_care"),
  tenant_admin: staffPersona("finance", true),
  member_care_tenant_admin: staffPersona("member_care", true),
};

export type StaffPersonaName = keyof typeof STAFF_PERSONAS;

export type StaffPersona = (typeof STAFF_PERSONAS)[StaffPersonaName];
