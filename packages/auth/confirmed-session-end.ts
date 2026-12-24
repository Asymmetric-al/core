import type {
  SessionCookiePolicy,
  SessionCookieWrite,
} from "@asym/database/session-cookie";
import { sessionEndCookies } from "@asym/database/session-end";
import type { SessionEndReason } from "@asym/database/session-end";

import { sessionIsGone } from "./provider-answer";

const SIGN_OUT_PATH = "/api/auth/signout";

export interface ConfirmedSessionEnd {
  readonly reason: SessionEndReason;
  readonly marker: readonly SessionCookieWrite[];
}

export async function confirmedSessionEnd(
  cause: unknown,
  {
    pathname,
    policy,
    carried,
  }: {
    pathname: string;
    policy: SessionCookiePolicy;
    carried: readonly { name: string; value: string }[];
  },
): Promise<ConfirmedSessionEnd | null> {
  if (!sessionIsGone(cause)) {
    return null;
  }

  const reason = pathname === SIGN_OUT_PATH ? "signed_out" : "expired";
  const marker = await sessionEndCookies(policy, reason, carried);

  return marker.length > 0 ? { reason, marker } : null;
}
