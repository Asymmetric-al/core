import { isTenantAdministrator } from "@asym/auth/context";

import type { AuthContext } from "@asym/auth/context";

/** ADR-0241: a tenant administrator the database confirms as an aal2 platform operator. */
export function canAccessEveOperationsWorkspace(
  auth: AuthContext,
  verifiedOperator: boolean,
): boolean {
  return verifiedOperator && isTenantAdministrator(auth);
}
