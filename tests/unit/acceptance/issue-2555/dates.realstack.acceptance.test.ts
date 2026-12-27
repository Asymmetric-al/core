import type { JsonObject } from "@asym/database/types";
import * as pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { codeOf } from "../issue-2557/real-world";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

const GO_LIVE = "2027-03-01T00:00:00Z";
const CLOSED = "2027-06-01T00:00:00Z";

describe.skipIf(!ADMIN_URL)("#2555 the date rules", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(async () => {
    await db.end();
  });

  const dateOf = async (name: string, clocks: JsonObject) => {
    const { rows } = await db.query(
      "select private.imports_deletion_date($1, $2) as due",
      [name, clocks],
    );

    return (
      z
        .object({ due: z.date().nullable() })
        .parse(rows[0])
        .due?.toISOString() ?? null
    );
  };

  it.each([
    [
      "the final export, 90 days after the Switch closed",
      "final_export",
      { go_live_at: GO_LIVE, switch_closed_at: CLOSED },
      "2027-08-30T00:00:00.000Z",
    ],
    [
      "the final export of a Switch that is still open",
      "final_export",
      { go_live_at: GO_LIVE },
      "2029-03-01T00:00:00.000Z",
    ],
    [
      "the final export of a Switch that closed late",
      "final_export",
      { go_live_at: GO_LIVE, switch_closed_at: "2029-02-01T00:00:00Z" },
      "2029-03-01T00:00:00.000Z",
    ],
    [
      "a superseded export",
      "superseded_export",
      { superseded_at: GO_LIVE },
      "2027-03-31T00:00:00.000Z",
    ],
    [
      "a signed-off export",
      "superseded_export",
      { signed_off_at: GO_LIVE },
      "2027-03-31T00:00:00.000Z",
    ],
    [
      "an export that was superseded and signed off, from the later one",
      "superseded_export",
      { superseded_at: GO_LIVE, signed_off_at: CLOSED },
      "2027-07-01T00:00:00.000Z",
    ],
    [
      "staging after the commit",
      "run_staging",
      { committed_at: GO_LIVE, final_run: false },
      "2027-03-31T00:00:00.000Z",
    ],
    [
      "staging after the discard",
      "run_staging",
      { discarded_at: GO_LIVE, final_run: false },
      "2027-03-31T00:00:00.000Z",
    ],
    [
      "the staging of the final run, after go-live",
      "run_staging",
      {
        committed_at: "2027-01-01T00:00:00Z",
        go_live_at: GO_LIVE,
        final_run: true,
      },
      "2027-03-31T00:00:00.000Z",
    ],
    [
      "an unfinished upload",
      "unfinished_upload",
      { started_at: GO_LIVE },
      "2027-03-02T00:00:00.000Z",
    ],
    [
      "a draft",
      "import_draft",
      { changed_at: GO_LIVE },
      "2027-03-15T00:00:00.000Z",
    ],
    [
      "the file of an import",
      "import_file",
      { committed_at: GO_LIVE },
      "2027-03-31T00:00:00.000Z",
    ],
    [
      "prior values, when the window ends",
      "reversal_prior_values",
      { reversal_window_ends_at: CLOSED, reversal_running: false },
      "2027-06-01T00:00:00.000Z",
    ],
    [
      "plan-edit values, when the window ends",
      "plan_edit_cell_values",
      { reversal_window_ends_at: CLOSED },
      "2027-06-01T00:00:00.000Z",
    ],
    [
      "staging of a ministry that closed, before its own date",
      "run_staging",
      {
        committed_at: CLOSED,
        final_run: false,
        tenant_closed_at: "2027-05-20T00:00:00Z",
      },
      "2027-06-19T00:00:00.000Z",
    ],
    [
      "the final export of a ministry that closed, although no clock started",
      "final_export",
      { tenant_closed_at: GO_LIVE },
      "2027-03-31T00:00:00.000Z",
    ],
    [
      "an export of a ministry that closed after the date had come",
      "superseded_export",
      { superseded_at: GO_LIVE, tenant_closed_at: CLOSED },
      "2027-03-31T00:00:00.000Z",
    ],
  ])("give %s its date", async (_case, name, clocks, due) => {
    await expect(dateOf(name, clocks)).resolves.toBe(due);
  });

  it.each([
    ["final_export", { switch_closed_at: CLOSED }],
    ["superseded_export", {}],
    ["run_staging", { final_run: false }],
    ["run_staging", { committed_at: GO_LIVE }],
    ["run_staging", { committed_at: GO_LIVE, final_run: true }],
    ["unfinished_upload", {}],
    ["import_draft", {}],
    ["import_file", {}],
    ["reversal_prior_values", { reversal_window_ends_at: CLOSED }],
    [
      "reversal_prior_values",
      { reversal_window_ends_at: CLOSED, reversal_running: true },
    ],
    ["plan_edit_cell_values", {}],
    [
      "run_evidence",
      {
        committed_at: GO_LIVE,
        go_live_at: GO_LIVE,
        tenant_closed_at: GO_LIVE,
      },
    ],
  ])("give %s no date from %j", async (name, clocks) => {
    await expect(dateOf(name, clocks)).resolves.toBeNull();
  });

  it("do not depend on the time zone of the session", async () => {
    await db.query("set timezone = 'Asia/Bangkok'");

    try {
      await expect(
        dateOf("final_export", {
          go_live_at: "2027-02-28",
          switch_closed_at: "2029-06-01",
        }),
      ).resolves.toBe("2029-02-28T00:00:00.000Z");
    } finally {
      await db.query("reset timezone");
    }
  });

  it("refuse a clock they do not know", async () => {
    await expect(
      dateOf("import_draft", { chnaged_at: GO_LIVE }).catch(codeOf),
    ).resolves.toBe("22023");
  });
});
