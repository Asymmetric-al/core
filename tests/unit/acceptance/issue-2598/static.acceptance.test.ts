import { describe, expect, it } from "vitest";

import { DOMAIN, repositorySources } from "../shared/phase-30-sources";

const GUARD = "packages/api/src/identity/tenant-guard.ts";
const JOB_RECORDS = `${DOMAIN}reversal-job-records.ts`;
const NOTICE_RECORDS = `${DOMAIN}reversal-notice-records.ts`;
const PAGE = "apps/admin/app/api/admin/data-tools/imports/[importId]/reversal/";

const sources = repositorySources();

const reading = (pattern: RegExp) =>
  [...sources]
    .flatMap(([file, text]) => (pattern.test(text) ? [file] : []))
    .toSorted();

describe("#2598 confirming and running an Import reversal", () => {
  it("has a route for each of its four buttons, and none to do one again", () => {
    expect(
      [...sources.keys()].filter((file) => file.startsWith(PAGE)).toSorted(),
    ).toEqual(
      [
        "confirm/route.ts",
        "items/route.ts",
        "prepare/route.ts",
        "resume/route.ts",
        "route.ts",
        "stop/route.ts",
      ].map((file) => `${PAGE}${file}`),
    );
  });

  it.each([
    ["confirm_import_reversal", GUARD],
    ["stop_import_reversal", GUARD],
    ["resume_import_reversal", GUARD],
    ["read_import_reversals", GUARD],
    ["read_reversal_items", GUARD],
    ["start_waiting_reversal", JOB_RECORDS],
    ["apply_reversal_chunk", JOB_RECORDS],
    ["interrupt_reversal", JOB_RECORDS],
    ["give_up_reversal", JOB_RECORDS],
    ["read_reversal_notice", NOTICE_RECORDS],
    ["ack_reversal_notice", NOTICE_RECORDS],
  ])("asks the database for %s in one place", (name, place) => {
    expect(reading(new RegExp(`"${name}"`))).toEqual([place]);
  });

  it("opens the job's records in its two jobs only", () => {
    expect(reading(/\bopenReversalJob\b/)).toEqual([
      `${DOMAIN}reversal-job-records.ts`,
      `${DOMAIN}reversal-job.ts`,
    ]);
    expect(reading(/\bopenReversalNotice\b/)).toEqual([
      `${DOMAIN}reversal-notice-job.ts`,
      `${DOMAIN}reversal-notice-records.ts`,
    ]);
  });

  it("knows one way to send its notice, and nothing else that sends", () => {
    expect(reading(/\bLIVE_IMPORT_NOTICES\b/)).toEqual([
      `${DOMAIN}import-notices.ts`,
      `${DOMAIN}reversal-notice-job.ts`,
    ]);

    const senders = [...sources].flatMap(([file, text]) =>
      file.startsWith(`${DOMAIN}reversal-`) &&
      /from "[^"]*(?:email|resend|notification|messaging|automation)[^"]*"/.test(
        text,
      )
        ? [file]
        : [],
    );

    expect(senders).toEqual([]);
  });

  it("never asks about the switch of the import's own kind", () => {
    const asking = [...sources].flatMap(([file, text]) =>
      file.startsWith(`${DOMAIN}reversal-`) && /\bcheckTarget\b/.test(text)
        ? [file]
        : [],
    );

    expect(asking).toEqual([]);
  });
});
