import { z } from "zod";

import { sessionSignalOfCookies } from "./session-cookie";
import type { SessionCookiePolicy, SessionCookieWrite } from "./session-cookie";

const LIFETIME_SECONDS = 24 * 60 * 60;

const sessionEndReason = z.enum(["expired", "signed_out"]);

const sessionEnd = z
  .string()
  .regex(/^[a-z_]+\.[\w-]+\.\d+$/)
  .transform((value) => value.split("."))
  .pipe(z.tuple([sessionEndReason, z.string(), z.coerce.number<string>()]))
  .transform(([reason, signal, at]) => ({ reason, signal, at }));

export type SessionEndReason = z.output<typeof sessionEndReason>;

export type SessionEnd = Readonly<z.output<typeof sessionEnd>>;

const SUFFIX = { expired: "end", signed_out: "out" } as const;

const nameOf = (policy: SessionCookiePolicy, reason: SessionEndReason) =>
  `${policy.signalName}-${SUFFIX[reason]}`;

export const signInPathAfter = (reason: SessionEndReason) =>
  `/login?reason=${reason}`;

export function sessionEndReasonOf(
  value: string | readonly string[] | null | undefined,
): SessionEndReason | null {
  const [first] = [value].flat();
  const reason = sessionEndReason.safeParse(first);

  return reason.success ? reason.data : null;
}

function markerOf(
  policy: SessionCookiePolicy,
  reason: SessionEndReason,
  cookies: readonly { name: string; value: string }[],
): SessionEnd | null {
  const name = nameOf(policy, reason);
  const marker = cookies.find((cookie) => cookie.name === name);
  const end = sessionEnd.safeParse(marker?.value);

  return end.success ? end.data : null;
}

export function readSessionEnd(
  policy: SessionCookiePolicy,
  cookies: readonly { name: string; value: string }[],
): SessionEnd | null {
  const expired = markerOf(policy, "expired", cookies);
  const signedOut = markerOf(policy, "signed_out", cookies);

  if (!expired || !signedOut) {
    return expired ?? signedOut;
  }

  return expired.signal !== signedOut.signal && expired.at > signedOut.at
    ? expired
    : signedOut;
}

export async function sessionEndCookies(
  policy: SessionCookiePolicy,
  reason: SessionEndReason,
  cookies: readonly { name: string; value: string }[],
): Promise<SessionCookieWrite[]> {
  const signal =
    (await sessionSignalOfCookies(policy, cookies)) ??
    (reason === "signed_out"
      ? markerOf(policy, "expired", cookies)?.signal
      : undefined);

  if (signal === undefined) {
    return [];
  }

  return [
    {
      name: nameOf(policy, reason),
      value: `${reason}.${signal}.${Date.now()}`,
      options: {
        path: "/",
        sameSite: "lax",
        httpOnly: false,
        secure: policy.secure,
        maxAge: LIFETIME_SECONDS,
      },
    },
  ];
}
