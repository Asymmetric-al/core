import type { AccessSubject } from "@asym/api/admin/imports-migration/data-tools-access";
import { readServerSessionSignal } from "@asym/auth/tenant-server";
import { withAppBasePath } from "@asym/database/document-reload";
import { sessionCookiePolicyForHeaders } from "@asym/database/session-cookie";
import { createHash } from "node:crypto";
import { cookies, headers } from "next/headers";

const COOKIE = "asym_data_tools_hide_values";
const NO_SIGNAL = "none";

const digest = (value: string) =>
  createHash("sha256").update(value).digest("base64url");

export const hiddenFor = (
  { personId }: Pick<AccessSubject, "personId">,
  sessionSignal: string | null | undefined,
): string =>
  `${digest(personId)}.${sessionSignal ? digest(sessionSignal) : NO_SIGNAL}`;

export function hidesValues(
  saved: string | undefined,
  subject: Pick<AccessSubject, "personId">,
  sessionSignal: string | null | undefined,
): boolean {
  const [person, session] = saved?.split(".") ?? [];
  const [ownPerson, ownSession] = hiddenFor(subject, sessionSignal).split(".");

  return (
    person === ownPerson &&
    (ownSession === NO_SIGNAL ||
      session === NO_SIGNAL ||
      session === ownSession)
  );
}

export const hidingCookie = (
  subject: Pick<AccessSubject, "personId">,
  sessionSignal: string | null | undefined,
  requestHeaders: Pick<Headers, "get">,
) => ({
  name: COOKIE,
  value: hiddenFor(subject, sessionSignal),
  httpOnly: true,
  sameSite: "lax" as const,
  secure: sessionCookiePolicyForHeaders(requestHeaders)?.secure ?? true,
  path: withAppBasePath("/"),
});

export async function readHideValues(subject: AccessSubject): Promise<boolean> {
  return hidesValues(
    (await cookies()).get(COOKIE)?.value,
    subject,
    await readServerSessionSignal(),
  );
}

export async function saveHideValues(
  subject: AccessSubject,
  hide: boolean,
): Promise<void> {
  const jar = await cookies();

  if (!hide) {
    jar.delete({ name: COOKIE, path: withAppBasePath("/") });

    return;
  }

  jar.set(
    hidingCookie(subject, await readServerSessionSignal(), await headers()),
  );
}
