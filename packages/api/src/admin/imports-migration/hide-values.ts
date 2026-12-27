import { createHash } from "node:crypto";

import type { AccessSubject } from "./data-tools-access";

export const HIDE_VALUES_COOKIE = "asym_data_tools_hide_values";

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
