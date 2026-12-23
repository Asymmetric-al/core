import { z } from "zod";

import { sessionSignalOfCookies } from "./session-cookie";
import type { SessionCookiePolicy, SessionCookieWrite } from "./session-cookie";

const LIFETIME_SECONDS = 24 * 60 * 60;

const sessionEndReason = z.enum(["expired", "signed_out"]);

const sessionEnd = z
  .string()
  .regex(/^[a-z_]+\.[\w-]+$/)
  .transform((value) => value.split("."))
  .pipe(z.tuple([sessionEndReason, z.string()]))
  .transform(([reason, signal]) => ({ reason, signal }));

export type SessionEndReason = z.output<typeof sessionEndReason>;

export type SessionEnd = Readonly<z.output<typeof sessionEnd>>;

const nameOf = (policy: SessionCookiePolicy) => `${policy.signalName}-end`;

export function sessionEndReasonOf(
  value: string | readonly string[] | null | undefined,
): SessionEndReason | null {
  const [first] = [value].flat();
  const reason = sessionEndReason.safeParse(first);

  return reason.success ? reason.data : null;
}

export function readSessionEnd(
  policy: SessionCookiePolicy,
  cookies: readonly { name: string; value: string }[],
): SessionEnd | null {
  const name = nameOf(policy);
  const marker = cookies.find((cookie) => cookie.name === name);
  const end = sessionEnd.safeParse(marker?.value);

  return end.success ? end.data : null;
}

export async function sessionEndCookies(
  policy: SessionCookiePolicy,
  reason: SessionEndReason,
  cookies: readonly { name: string; value: string }[],
): Promise<SessionCookieWrite[]> {
  const signal = await sessionSignalOfCookies(policy, cookies);

  return signal === null
    ? []
    : [
        {
          name: nameOf(policy),
          value: `${reason}.${signal}`,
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
