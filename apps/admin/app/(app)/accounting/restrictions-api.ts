import {
  ENTRY_BLOCKED,
  entryPostedSchema,
  entryPreviewAnswerSchema,
} from "@asym/api/admin/accounting/entries-answer";
import {
  donorRestrictionsAnswerSchema,
  releaseEvidenceAnswerSchema,
  reviewSavedSchema,
} from "@asym/api/admin/accounting/restrictions-answer";
import type {
  AskedRelease,
  AskedReview,
  EvidenceLine,
} from "@asym/api/admin/accounting/restrictions-answer";
import { ownApiFetch } from "@asym/database/own-api";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";

import type { EntriesScope } from "./accounting-api";

import { readRoute, writeRoute } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/restrictions";

export const RESTRICTIONS_QUERY_KEY = [
  ...ACCOUNTING_QUERY_KEY,
  "restrictions",
] as const;

const send = (path: string, body: EntriesScope & { commandId?: string }) =>
  ownApiFetch(`${ROUTE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export async function loadRestrictions(
  { legalEntityId }: EntriesScope,
  fundId: string | null,
  { skip = 0, setAsideSkip = 0 }: { skip?: number; setAsideSkip?: number },
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ legalEntityId, skip: String(skip) });
  const unread = "Your donors’ restrictions couldn’t be read.";

  if (fundId !== null) {
    query.set("fundId", fundId);
  }

  if (setAsideSkip > 0) {
    query.set("setAsideSkip", String(setAsideSkip));
  }

  const answer = await readRoute(
    () => ownApiFetch(`${ROUTE}?${query}`, { signal }),
    donorRestrictionsAnswerSchema,
    { refused: unread, unread },
  );

  if (answer.state === "blocked") {
    throw new Error(unread);
  }

  return answer.restrictions;
}

export async function loadEvidence(
  { legalEntityId }: EntriesScope,
  fundId: string,
  after: Pick<EvidenceLine, "entryId" | "ordinal"> | null,
  signal?: AbortSignal,
) {
  const query = new URLSearchParams({ legalEntityId, fundId });
  const unread = "The expenses of this fund couldn’t be read.";

  if (after !== null) {
    query.set("afterEntryId", after.entryId);
    query.set("afterOrdinal", String(after.ordinal));
  }

  const answer = await readRoute(
    () => ownApiFetch(`${ROUTE}/evidence?${query}`, { signal }),
    releaseEvidenceAnswerSchema,
    { refused: unread, unread },
  );

  if (answer.state === "blocked") {
    throw new Error(unread);
  }

  return answer.evidence;
}

export interface ReleaseToCheck extends EntriesScope {
  release: AskedRelease;
}

export interface ReleaseToPost extends ReleaseToCheck {
  previewSha256: string;
}

export async function checkRelease(body: ReleaseToCheck) {
  const failed = "This release couldn’t be checked. Try again.";

  const answer = await writeRoute(
    () => send("/releases/preview", body),
    entryPreviewAnswerSchema,
    { refused: failed, unknown: failed },
  );

  if (answer.state === "blocked") {
    throw new Error(ENTRY_BLOCKED[answer.reason]);
  }

  return answer.preview;
}

export const postRelease = (body: ReleaseToPost, commandId: string) =>
  writeRoute(
    () => send("/releases", { ...body, commandId }),
    entryPostedSchema,
    {
      refused: "Your release wasn’t posted.",
      unknown:
        "We couldn’t tell whether the release was posted. Post it again as it is: it won’t be posted twice. Before you change it, look for it under Entries.",
    },
  );

export interface ReviewToSave extends EntriesScope {
  review: AskedReview;
}

export async function saveReview(body: ReviewToSave, commandId: string) {
  await writeRoute(
    () => send("/reviews", { ...body, commandId }),
    reviewSavedSchema,
    {
      refused: "This wasn’t saved.",
      unknown:
        "We couldn’t tell whether this was saved. You can try again: it won’t be saved twice.",
    },
  );
}
