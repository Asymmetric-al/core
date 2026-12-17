import { STAFF_SUBROLES } from "../../../../../packages/auth/staff-subroles";
import type {
  ActiveAssignment,
  AssignmentReader,
  AssignmentRow,
} from "../../../../../packages/auth/principal/types";

/** Fixed ids so failures read clearly. */
export const id = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

export const TA = id(0xa);
export const TB = id(0xb);
export const TC = id(0xc);
export const U1 = id(0x1);
export const U2 = id(0x2);

let next = 0x1_00;

export function row(
  tenant: string,
  role: ActiveAssignment["membershipRole"],
  staff: string | null = null,
  user = U1,
  isTenantAdmin = false,
): AssignmentRow & { role: ActiveAssignment["membershipRole"] } {
  next += 1;

  return {
    id: id(next),
    user_id: user,
    tenant_id: tenant,
    role,
    staff_role: staff,
    is_tenant_admin: isTenantAdmin,
    updated_at: `2026-10-26T15:00:00.${String(next).padStart(6, "0")}+00:00`,
  };
}

export function asAssignment(r: AssignmentRow): ActiveAssignment {
  const membershipRole = r.role;

  if (
    membershipRole !== "donor" &&
    membershipRole !== "staff" &&
    membershipRole !== "missionary"
  ) {
    throw new Error("Unknown fixture membership role");
  }

  const staffRole =
    r.staff_role === null
      ? null
      : STAFF_SUBROLES.find((role) => role === r.staff_role);

  if (staffRole === undefined) {
    throw new Error("Unknown fixture staff role");
  }

  return {
    assignmentId: r.id,
    userId: r.user_id,
    tenantId: r.tenant_id,
    revision: r.updated_at,
    membershipRole,
    staffRole,
    isTenantAdmin: r.is_tenant_admin,
  };
}

/** DI reader returning `pages[i]` on call i (the last page repeats); counts calls. */
type CountingReader = AssignmentReader & { calls: number };

export function fakeReader(
  ...pages: (readonly AssignmentRow[])[]
): CountingReader {
  const reader: CountingReader = {
    calls: 0,
    async listActiveAssignments(): Promise<readonly AssignmentRow[]> {
      const page = pages[Math.min(reader.calls, pages.length - 1)] ?? [];
      reader.calls += 1;

      return page;
    },
  };

  return reader;
}

export function failingReader(
  error: unknown = new Error("rpc down"),
): CountingReader {
  const reader: CountingReader = {
    calls: 0,
    async listActiveAssignments(): Promise<AssignmentRow[]> {
      reader.calls += 1;
      throw error;
    },
  };

  return reader;
}
