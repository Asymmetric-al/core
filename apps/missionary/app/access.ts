import type { UserRole } from "@asym/database/types";

/**
 * The missionary workspace acts on the missionary row (plan 5.1): the proxy
 * and the layout resolve the person's one live missionary membership, so only
 * the missionary role can pass. Staff work in Mission Control.
 */
export const MISSIONARY_ALLOWED_ROLES = [
  "missionary",
] as const satisfies readonly UserRole[];
