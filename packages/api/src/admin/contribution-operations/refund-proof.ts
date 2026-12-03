import { requireFreshProof } from "../../identity/require-fresh-proof";

import type { AuthenticatedContext } from "@asym/auth/context";

export function requireRefundProof(
  action: string,
  request: Request,
  auth: AuthenticatedContext,
) {
  return action === "refund" ? requireFreshProof(request, auth) : null;
}
