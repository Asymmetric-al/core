import { accessTokenOfCookies } from "@asym/database/session-cookie";
import type {
  SessionCookiePolicy,
  SessionCookieWrite,
} from "@asym/database/session-cookie";
import { sessionEndCookies } from "@asym/database/session-end";
import type { SessionEndReason } from "@asym/database/session-end";

import { sessionIsGone } from "./provider-answer";
import { hasNeverBeenStaff } from "./staff-bearer-session";

const SIGN_OUT_PATH = "/api/auth/signout";

type Cookies = readonly { name: string; value: string }[];

export interface ConfirmedSessionEnd {
  readonly reason: SessionEndReason;
  readonly marker: readonly SessionCookieWrite[];
}

async function mayKeepTypedWork(
  policy: SessionCookiePolicy,
  carried: Cookies,
): Promise<boolean> {
  const token = accessTokenOfCookies(policy, carried);

  return token !== null && (await hasNeverBeenStaff(token));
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
    carried: Cookies;
  },
): Promise<ConfirmedSessionEnd | null> {
  if (!sessionIsGone(cause)) {
    return null;
  }

  const reason = pathname === SIGN_OUT_PATH ? "signed_out" : "expired";

  if (reason === "expired" && !(await mayKeepTypedWork(policy, carried))) {
    return null;
  }

  const marker = await sessionEndCookies(policy, reason, carried);

  return marker.length > 0 ? { reason, marker } : null;
}
