import { createClient } from "@asym/database/supabase/server";
import type { ServerSupabaseClient } from "@asym/database/supabase/server";
import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";

import { readActiveAssignments } from "./principal/assignment";
import {
  createRpcAssignmentReader,
  createRpcSuspendedDonorAssignmentReader,
} from "./principal/reader";
import type { ActiveAssignment, RoleClass } from "./principal/types";
import {
  accountTenantIdOf,
  isNameTenantRefused,
  nameTenantIdOf,
} from "./request-headers";
import {
  readServerAccountTenantState,
  readServerNameTenantState,
} from "./tenant-server";

const TENANT_NOT_ACTIVE = "tenant_guard: tenant is not active";

async function isMemberOfInactiveTenant(
  client: ServerSupabaseClient,
  tenantId: string,
): Promise<boolean> {
  const { error } = await client.rpc("resolve_command_assignment", {
    p_tenant_id: tenantId,
  });

  return error?.code === "42501" && error.message === TENANT_NOT_ACTIVE;
}

async function isInSuspendedOrganization(
  client: ServerSupabaseClient,
  roleClass: Exclude<RoleClass, "donor">,
): Promise<boolean> {
  const { data, error } = await client.rpc(
    "current_user_in_suspended_organization",
    { p_role: roleClass },
  );

  return error === null && data;
}

async function readSuspendedMember(roleClass: RoleClass): Promise<boolean> {
  await connection();
  const name = await readServerNameTenantState();

  const account = await readServerAccountTenantState();

  if (isNameTenantRefused(name) || account.kind === "invalid") {
    return false;
  }

  const client = await createClient(null);
  const { data, error } = await client.auth.getUser();

  if (error) {
    return false;
  }

  const userId = data.user.id;
  const nameTenantId = nameTenantIdOf(name);

  const ownTenantId = nameTenantId ?? accountTenantIdOf(account);

  const isInName = ({ tenantId }: ActiveAssignment) =>
    ownTenantId === null || tenantId === ownTenantId;

  const active = await readActiveAssignments(
    userId,
    createRpcAssignmentReader(client),
  );

  if (
    !active.ok ||
    active.assignments.some(
      (row) => row.membershipRole === roleClass && isInName(row),
    )
  ) {
    return false;
  }

  if (roleClass === "donor") {
    const suspended = await readActiveAssignments(
      userId,
      createRpcSuspendedDonorAssignmentReader(client),
    );

    return suspended.ok && suspended.assignments.some(isInName);
  }

  return nameTenantId === null
    ? await isInSuspendedOrganization(client, roleClass)
    : await isMemberOfInactiveTenant(client, nameTenantId);
}

export async function isSuspendedMember(
  roleClass: RoleClass,
): Promise<boolean> {
  try {
    return await readSuspendedMember(roleClass);
  } catch (error) {
    unstable_rethrow(error);

    return false;
  }
}
