import { isObjectValue, isText, isTruthValue } from "../guards";
import { STAFF_SUBROLES } from "../staff-subroles";

import type {
  ActiveAssignment,
  AssignmentDenyReason,
  AssignmentReader,
  AssignmentRow,
  HumanPrincipal,
  ResolveAssignmentInput,
  ResolveAssignmentResult,
  RoleClass,
  SessionIdentity,
} from "./types";
import type { MembershipRole, StaffSubrole } from "@asym/database/types";

const CANONICAL_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const STAFF_ROLE_REQUIRED: Readonly<Record<MembershipRole, boolean>> = {
  donor: false,
  missionary: false,
  staff: true,
};

function isCanonicalUuid<T>(value: T): value is T & string {
  return isText(value) && CANONICAL_UUID.test(value);
}

function isMembershipRole<T>(value: T): value is T & MembershipRole {
  return isText(value) && Object.hasOwn(STAFF_ROLE_REQUIRED, value);
}

function isStaffSubrole<T>(value: T): value is T & StaffSubrole {
  return isText(value) && STAFF_SUBROLES.some((listed) => listed === value);
}

function isRowList(rows: readonly AssignmentRow[]): boolean {
  return Array.isArray(rows);
}

function toActiveAssignment(
  raw: AssignmentRow,
  userId: string,
): ActiveAssignment | null {
  if (!isObjectValue(raw)) {
    return null;
  }

  const {
    id,
    user_id: rowUserId,
    tenant_id: tenantId,
    role: membershipRole,
    staff_role: staffValue,
    is_tenant_admin: isTenantAdmin,
    updated_at: revision,
  } = raw;

  if (!isCanonicalUuid(id) || !isCanonicalUuid(tenantId)) {
    return null;
  }

  if (rowUserId !== userId) {
    return null;
  }

  if (!isMembershipRole(membershipRole)) {
    return null;
  }

  if (staffValue !== null && !isStaffSubrole(staffValue)) {
    return null;
  }

  const staffRole = staffValue;

  if (STAFF_ROLE_REQUIRED[membershipRole] !== (staffRole !== null)) {
    return null;
  }

  if (!isTruthValue(isTenantAdmin)) {
    return null;
  }

  if (isTenantAdmin && staffRole === null) {
    return null;
  }

  if (!isText(revision) || revision.length === 0) {
    return null;
  }

  return Object.freeze({
    assignmentId: id,
    userId,
    tenantId,
    revision,
    membershipRole,
    staffRole,
    isTenantAdmin,
  });
}

function toActiveAssignments(
  rows: readonly AssignmentRow[],
  userId: string,
): ActiveAssignment[] | null {
  if (!isRowList(rows)) {
    return null;
  }

  const parsed: ActiveAssignment[] = [];

  for (const raw of rows) {
    const assignment = toActiveAssignment(raw, userId);

    if (!assignment) {
      return null;
    }

    if (parsed.some((p) => p.assignmentId === assignment.assignmentId)) {
      return null;
    }

    parsed.push(assignment);
  }

  return parsed;
}

function deny(reason: AssignmentDenyReason): ResolveAssignmentResult {
  return { ok: false, reason };
}

export type ReadAssignmentsResult =
  | { readonly ok: true; readonly assignments: readonly ActiveAssignment[] }
  | { readonly ok: false; readonly reason: "reader_error" };

export async function readActiveAssignments(
  userId: string,
  reader: AssignmentReader,
): Promise<ReadAssignmentsResult> {
  if (!isCanonicalUuid(userId)) {
    return { ok: false, reason: "reader_error" };
  }

  let rows: readonly AssignmentRow[];

  try {
    rows = await reader.listActiveAssignments();
  } catch {
    return { ok: false, reason: "reader_error" };
  }

  const assignments = toActiveAssignments(rows, userId);

  return assignments
    ? { ok: true, assignments }
    : { ok: false, reason: "reader_error" };
}

export function selectAssignment(
  assignments: readonly ActiveAssignment[],
  input: Omit<ResolveAssignmentInput, "userId">,
): ResolveAssignmentResult {
  const { roleClass, proposedAssignmentId, expectedTenantId, nameTenantId } =
    input;

  if (!isMembershipRole(roleClass)) {
    return deny("no_assignment");
  }

  if (roleClass === "donor") {
    if (nameTenantId !== undefined) {
      if (!isCanonicalUuid(nameTenantId)) {
        return deny("no_assignment");
      }

      if (expectedTenantId !== nameTenantId) {
        return deny("tenant_mismatch");
      }

      if (
        assignments.filter(
          (a) => a.membershipRole === "donor" && a.tenantId === nameTenantId,
        ).length > 1
      ) {
        return deny("ambiguous");
      }
    } else if (
      assignments.filter((a) => a.membershipRole === "donor").length > 1
    ) {
      return deny("ambiguous");
    }
  }

  if (proposedAssignmentId !== undefined) {
    if (!isCanonicalUuid(proposedAssignmentId)) {
      return deny("not_owned_or_inactive");
    }

    const proposed = assignments.find(
      (a) => a.assignmentId === proposedAssignmentId,
    );

    if (!proposed) {
      return deny("not_owned_or_inactive");
    }

    if (proposed.membershipRole !== roleClass) {
      return deny("role_class_mismatch");
    }

    if (
      expectedTenantId !== undefined &&
      proposed.tenantId !== expectedTenantId
    ) {
      return deny("tenant_mismatch");
    }

    return { ok: true, assignment: proposed, selection: "proposed" };
  }

  const candidates = assignments.filter(
    (a) =>
      a.membershipRole === roleClass &&
      (expectedTenantId === undefined || a.tenantId === expectedTenantId),
  );

  const [sole, ...others] = candidates;

  if (sole === undefined) {
    return deny("no_assignment");
  }

  if (others.length > 0) {
    return deny("ambiguous");
  }

  return { ok: true, assignment: sole, selection: "sole" };
}

export type DonorAssignmentsResult =
  | { readonly ok: true; readonly assignments: readonly ActiveAssignment[] }
  | { readonly ok: false; readonly reason: "no_assignment" | "ambiguous" };

export function donorAssignmentPerOrganization(
  assignments: readonly ActiveAssignment[],
): DonorAssignmentsResult {
  const donors = assignments.filter((a) => a.membershipRole === "donor");

  if (donors.length === 0) {
    return { ok: false, reason: "no_assignment" };
  }

  return new Set(donors.map((a) => a.tenantId)).size === donors.length
    ? { ok: true, assignments: donors }
    : { ok: false, reason: "ambiguous" };
}

export async function resolveActiveAssignment(
  input: ResolveAssignmentInput,
  reader: AssignmentReader,
): Promise<ResolveAssignmentResult> {
  const { userId, roleClass, proposedAssignmentId } = input;

  if (!isCanonicalUuid(userId)) {
    return deny("reader_error");
  }

  if (!isMembershipRole(roleClass)) {
    return deny("no_assignment");
  }

  if (
    proposedAssignmentId !== undefined &&
    !isCanonicalUuid(proposedAssignmentId)
  ) {
    return deny("not_owned_or_inactive");
  }

  const read = await readActiveAssignments(userId, reader);

  if (!read.ok) {
    return deny(read.reason);
  }

  return selectAssignment(read.assignments, input);
}

export class PrincipalDeniedError extends Error {
  readonly reason: AssignmentDenyReason;

  constructor(reason: AssignmentDenyReason) {
    super(`active assignment denied: ${reason}`);
    this.name = "PrincipalDeniedError";
    this.reason = reason;
  }
}

export async function resolveActivePrincipal(
  session: SessionIdentity,
  roleClass: RoleClass,
  proposedAssignmentId: string | undefined,
  reader: AssignmentReader,
): Promise<HumanPrincipal> {
  const result = await resolveActiveAssignment(
    proposedAssignmentId === undefined
      ? { userId: session.userId, roleClass }
      : { userId: session.userId, roleClass, proposedAssignmentId },
    reader,
  );

  if (!result.ok) {
    throw new PrincipalDeniedError(result.reason);
  }

  return Object.freeze({
    kind: "human",
    userId: result.assignment.userId,
    activeAssignment: result.assignment,
  });
}
