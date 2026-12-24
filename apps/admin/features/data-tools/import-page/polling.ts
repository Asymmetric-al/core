import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";

import { refusalOf } from "./import-api";

const RETRIES = 2;

const POLL_MS: Partial<Record<ImportAnswer["status"]["code"], number>> = {
  checking_file: 5000,
  importing: 2000,
};

export const askAgain = (count: number, error: Error) =>
  refusalOf(error) === undefined && count < RETRIES;

export const pollEvery = (view: ImportAnswer | undefined): number | false =>
  view === undefined ? false : (POLL_MS[view.status.code] ?? false);
