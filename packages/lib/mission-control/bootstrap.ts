import type { GrantedDestination } from "@asym/config/granted-destination";

import type { Role, Tenant, User } from "./types";

export interface MCBootstrapState {
  user: User | null;
  tenant: Tenant | null;
  role: Role;
  capabilities: readonly string[];
  granted?: readonly GrantedDestination[];
  canManageMembers?: boolean;
  currentMembershipId?: string | null;
}

interface CreateMCBootstrapStateInput {
  avatarUrl?: string | null;
  capabilities?: readonly string[] | null;
  granted?: readonly GrantedDestination[];
  canManageMembers?: boolean;
  currentMembershipId?: string | null;
  email?: string | null;
  signInEmail?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  role?: string | null;
  tenant?: Tenant | null;
  tenantId?: string | null;
  userId?: string | null;
}

const ADMIN_ROLES = new Set(["admin", "super_admin"]);

/** Maps a primary role name (`AuthContext.role`) to the Mission Control role. */
export function mapRoleToMCRole(role: string | null | undefined): Role {
  return ADMIN_ROLES.has(role ?? "") ? "admin" : "staff";
}

export function toDisplayName(
  firstName: string | null | undefined,
  lastName: string | null | undefined,
) {
  return `${firstName ?? ""} ${lastName ?? ""}`.trim();
}

export function createMCBootstrapState(
  input: CreateMCBootstrapStateInput,
): MCBootstrapState {
  const role = mapRoleToMCRole(input.role);

  const tenant =
    input.tenant ??
    (input.tenantId
      ? {
          // Known id, unknown name: never invent an organization.
          id: input.tenantId,
          name: "",
          slug: "",
        }
      : null);

  return {
    role,
    capabilities: input.capabilities ? [...input.capabilities] : [],
    granted: input.granted ?? [],
    canManageMembers: input.canManageMembers ?? role === "admin",
    currentMembershipId: input.currentMembershipId ?? null,
    tenant,
    user:
      input.userId && input.tenantId
        ? {
            id: input.userId,
            email: input.email ?? "",
            signInEmail: input.signInEmail ?? "",
            name: toDisplayName(input.firstName, input.lastName),
            role,
            tenantId: input.tenantId,
            avatarUrl: input.avatarUrl ?? undefined,
          }
        : null,
  };
}
