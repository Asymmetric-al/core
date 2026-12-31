import { reportAccessDiagnostic } from "./access-diagnostics";
import { isDonorAccountZoneSet } from "./donor-account-zone";
import {
  readActiveAssignments,
  resolveActiveAssignment,
} from "./principal/assignment";
import {
  createRpcAssignmentReader,
  createRpcSuspendedDonorAssignmentReader,
  withReadErrorCause,
} from "./principal/reader";

import type { SupabaseUserRoleReader } from "./middleware";
import type {
  AssignmentRpcClient,
  SuspendedDonorAssignmentRpcClient,
} from "./principal/reader";
import type { RoleSnapshot } from "./permissions";
import type { RoleClass } from "./principal/types";

type OperatorReader = {
  readonly rpc: (
    fn: "caller_is_platform_operator",
  ) => PromiseLike<{ data: unknown; error: unknown }>;
};

type ClaimReader = AssignmentRpcClient &
  OperatorReader & {
    readonly rpc: {
      (
        fn: "caller_has_donor_history",
      ): PromiseLike<{ data: unknown; error: unknown }>;
      (
        fn: "caller_has_donor_history_at",
        args: { p_tenant_id: string },
      ): PromiseLike<{ data: unknown; error: unknown }>;
    };
  };

export async function isNonOperator(client: OperatorReader): Promise<boolean> {
  try {
    const { data, error } = await client.rpc("caller_is_platform_operator");
    const failed = Boolean(error);

    return !failed && data === false;
  } catch {
    return false;
  }
}

export async function isListedOperator(
  client: OperatorReader,
): Promise<boolean> {
  try {
    const { data, error } = await client.rpc("caller_is_platform_operator");
    const failed = Boolean(error);

    return !failed && data === true;
  } catch {
    return false;
  }
}

export async function canClaimWithoutAssignment(
  client: ClaimReader,
  tenantId?: string | null,
): Promise<boolean> {
  if (!tenantId && isDonorAccountZoneSet()) {
    return false;
  }

  if (!(await isNonOperator(client))) {
    return false;
  }

  try {
    const { data, error } = await (tenantId
      ? client.rpc("caller_has_donor_history_at", { p_tenant_id: tenantId })
      : client.rpc("caller_has_donor_history"));

    const failed = Boolean(error);

    return !failed && data === false;
  } catch {
    return false;
  }
}

export async function isUnassignedGiver(
  client: ClaimReader,
  tenantId?: string | null,
): Promise<boolean> {
  try {
    const rows =
      await createRpcAssignmentReader(client).listActiveAssignments();

    const isAssigned = tenantId
      ? rows.some((row) => row.role === "donor" && row.tenant_id === tenantId)
      : rows.length > 0;

    return !isAssigned && (await canClaimWithoutAssignment(client, tenantId));
  } catch {
    return false;
  }
}

export async function readDonorAccountTenants(
  userId: string,
  supabase: SupabaseUserRoleReader,
) {
  const [active, suspended] = await Promise.all([
    readActiveAssignments(userId, createRpcAssignmentReader(supabase)),
    readActiveAssignments(
      userId,
      createRpcSuspendedDonorAssignmentReader(supabase),
    ),
  ]);

  if (!active.ok || !suspended.ok) {
    return null;
  }

  const tenants = new Set(
    [...active.assignments, ...suspended.assignments].flatMap((row) =>
      row.membershipRole === "donor" ? [row.tenantId] : [],
    ),
  );

  return {
    tenants,
    hasOtherRole: active.assignments.some(
      (row) => row.membershipRole !== "donor",
    ),
  };
}

export async function isSuspendedTenantDonor(
  client: SuspendedDonorAssignmentRpcClient,
  tenantId?: string | null,
): Promise<boolean> {
  try {
    const rows =
      await createRpcSuspendedDonorAssignmentReader(
        client,
      ).listActiveAssignments();

    return tenantId
      ? rows.some((row) => row.tenant_id === tenantId)
      : rows.length === 1;
  } catch {
    return false;
  }
}

interface RoleRequest {
  userId: string;
  roleClass: RoleClass | null;
  nameTenantId?: string;
}

export async function resolveUserRoleFromAssignments({
  userId,
  supabase,
  roleClass,
  nameTenantId,
}: RoleRequest & {
  supabase: AssignmentRpcClient;
}): Promise<RoleSnapshot | null> {
  if (!roleClass) {
    reportAccessDiagnostic("no_role_class");

    return null;
  }

  try {
    const { reader, readError } = withReadErrorCause(
      createRpcAssignmentReader(supabase),
    );

    const result = await resolveActiveAssignment(
      nameTenantId
        ? { userId, roleClass, expectedTenantId: nameTenantId, nameTenantId }
        : { userId, roleClass },
      reader,
    );

    if (!result.ok) {
      if (result.reason === "reader_error") {
        reportAccessDiagnostic("membership_query_failed", readError());
      } else {
        reportAccessDiagnostic("no_assignment");
      }

      return null;
    }

    const { assignment } = result;

    return {
      memberships: [
        {
          tenantId: assignment.tenantId,
          role: assignment.membershipRole,
          staffRole: assignment.staffRole,
          isActive: true,
          isTenantAdmin: assignment.isTenantAdmin,
        },
      ],
    };
  } catch (error) {
    reportAccessDiagnostic("resolver_exception", error);

    return null;
  }
}

export const resolveUserRoleFromDatabase: (
  input: RoleRequest & { supabase: SupabaseUserRoleReader },
) => Promise<RoleSnapshot | null> = resolveUserRoleFromAssignments;
