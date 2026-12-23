import type { AccessSubject } from "@asym/api/admin/imports-migration/data-tools-access";
import { readServerSessionSignal } from "@asym/auth/tenant-server";
import { withAppBasePath } from "@asym/database/document-reload";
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
  const path = withAppBasePath("/");

  if (!hide) {
    jar.delete({ name: COOKIE, path });

    return;
  }

  jar.set({
    name: COOKIE,
    value: hiddenFor(subject, await readServerSessionSignal()),
    httpOnly: true,
    sameSite: "lax",
    secure: (await headers()).get("x-forwarded-proto") === "https",
    path,
  });
}
