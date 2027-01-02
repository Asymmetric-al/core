import { entryPostedSchema } from "@asym/api/admin/accounting/entries-answer";
import {
  NAMED_BLOCKED,
  namedChoicesAnswerSchema,
  namedPreviewAnswerSchema,
} from "@asym/api/admin/accounting/named-entries-answer";
import type { AskedNamedEntry } from "@asym/api/admin/accounting/named-entries-answer";
import { ownApiFetch } from "@asym/database/own-api";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";

import type { EntriesScope } from "./accounting-api";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/named-entries";

export const NAMED_QUERY_KEY = [
  ...ACCOUNTING_QUERY_KEY,
  "named-entries",
] as const;

const send = (path: string, body: EntriesScope & { commandId?: string }) =>
  ownApiFetch(`${ROUTE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export interface NamedToCheck extends EntriesScope {
  act: AskedNamedEntry;
}

export interface NamedToPost extends NamedToCheck {
  previewSha256: string;
}

export async function loadNamedChoices(
  scope: EntriesScope,
  asked: { entryId: string } | { afterGiftId: string } | null,
  signal?: AbortSignal,
) {
  const failed = "What still waits for these gifts couldn’t be read.";

  const answer = await readRoute(
    () =>
      ownApiFetch(`${ROUTE}?${new URLSearchParams({ ...scope, ...asked })}`, {
        signal,
      }),
    namedChoicesAnswerSchema,
    { refused: failed, unread: failed },
  );

  if (answer.state === "blocked") {
    throw new Error(NAMED_BLOCKED[answer.reason]);
  }

  return answer.choices;
}

export async function checkNamedEntry(body: NamedToCheck) {
  const failed = "This entry couldn’t be checked. Try again.";

  const answer = await writeRoute(
    () => send("/preview", body),
    namedPreviewAnswerSchema,
    { refused: failed, unknown: failed },
  );

  if (answer.state === "blocked") {
    throw new Error(NAMED_BLOCKED[answer.reason]);
  }

  return answer.preview;
}

export const postNamedEntry = (body: NamedToPost, commandId: string) =>
  writeRoute(() => send("", { ...body, commandId }), entryPostedSchema, {
    refused: "Your entry wasn’t posted.",
    unknown:
      "We couldn’t tell whether the entry was posted. Post it again as it is: it won’t be posted twice. Before you change it, look for it under Entries.",
  });
