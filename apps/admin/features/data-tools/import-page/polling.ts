import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";

import { isOutage, refusalOf } from "./import-api";

const RETRIES = 2;

const POLL_MS: Partial<Record<ImportAnswer["status"]["code"], number>> = {
  checking_file: 5000,
  waiting_to_start: 5000,
  importing: 2000,
  stopping: 2000,
};

const NO_LONGER_SHOWN: ReadonlySet<string | undefined> = new Set([
  "access_refused",
  "import_not_found",
  "sign_in_needed",
]);

export const isWithdrawn = (error: Error | null) =>
  NO_LONGER_SHOWN.has(refusalOf(error)?.code);

export const isSignedOut = (error: Error | null) =>
  refusalOf(error)?.code === "sign_in_needed";

export const canAskAgain = (error: Error | null) =>
  error === null || isOutage(error);

export const askAgain = (count: number, error: Error) =>
  refusalOf(error) === undefined && count < RETRIES;

export const askForImportAgain = (count: number, error: Error) =>
  askAgain(count, error) ||
  (refusalOf(error)?.code === "unexpected_failure" && count < RETRIES);

export const pollEvery = (
  view: ImportAnswer | undefined,
  error: Error | null,
): number | false => {
  if (view === undefined || !canAskAgain(error)) {
    return false;
  }

  return view.ownReviews?.some(({ state }) => state === "open")
    ? 2000
    : (POLL_MS[view.status.code] ?? false);
};

export const readOnReturn = (
  view: ImportAnswer | undefined,
  error: Error | null,
): "always" | false => (pollEvery(view, error) === false ? false : "always");
