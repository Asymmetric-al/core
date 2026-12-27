import type { AccessSubject } from "@asym/api/admin/imports-migration/data-tools-access";
import {
  HIDE_VALUES_COOKIE,
  hiddenFor,
  hidesValues,
} from "@asym/api/admin/imports-migration/hide-values";
import { readServerSessionSignal } from "@asym/auth/tenant-server";
import { withAppBasePath } from "@asym/database/document-reload";
import { sessionCookiePolicyForHeaders } from "@asym/database/session-cookie";
import { cookies, headers } from "next/headers";

export const hidingCookie = (
  subject: Pick<AccessSubject, "personId">,
  sessionSignal: string | null | undefined,
  requestHeaders: Pick<Headers, "get">,
) => ({
  name: HIDE_VALUES_COOKIE,
  value: hiddenFor(subject, sessionSignal),
  httpOnly: true,
  sameSite: "lax" as const,
  secure: sessionCookiePolicyForHeaders(requestHeaders)?.secure ?? true,
  path: withAppBasePath("/"),
});

export async function readHideValues(subject: AccessSubject): Promise<boolean> {
  return hidesValues(
    (await cookies()).get(HIDE_VALUES_COOKIE)?.value,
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
    jar.delete({ name: HIDE_VALUES_COOKIE, path: withAppBasePath("/") });

    return;
  }

  jar.set(
    hidingCookie(subject, await readServerSessionSignal(), await headers()),
  );
}
