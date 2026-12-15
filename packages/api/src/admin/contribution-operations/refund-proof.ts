import { requireFreshProof } from "../../identity/require-fresh-proof";
import type { RequestSessionClient } from "../../shared/request-session-client";

import type { AuthenticatedContext } from "@asym/auth/context";

export function requireRefundProof(
  action: string,
  request: Request,
  auth: AuthenticatedContext,
  sessionClient?: RequestSessionClient,
) {
  return action === "refund"
    ? requireFreshProof(request, auth, sessionClient)
    : null;
}
