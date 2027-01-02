import { describe, expect, it } from "vitest";

import { EXPIRED_ROW_WORDS } from "../../../../packages/api/src/admin/imports-migration/import-words";
import { CHUNK_JOBS } from "../../../../packages/api/src/workflows/chunk-jobs";
import { read } from "../issue-2545/harness";
import {
  DOMAIN,
  phase30Files,
  repositorySources,
} from "../shared/phase-30-sources";
import { discoverProgramSuites } from "../../../../scripts/github/run-realstack-shard.mjs";

const NAME = "20270357366751_al2579_held_expiry.sql";
const REVIEW = "20270357366753_al2579_held_review.sql";
const OPERATION = "packages/api/src/workflows/held-row-expiry.ts";

const sources = repositorySources();
const sql = read(`supabase/migrations/${NAME}`);
const reviewSql = read(`supabase/migrations/${REVIEW}`);

const naming = (pattern: RegExp) =>
  [...sources]
    .flatMap(([file, text]) => (pattern.test(text) ? [file] : []))
    .sort();

describe("#2579 leaving out held rows", () => {
  it("is not run by any job, scan or route yet", () => {
    expect(naming(/expire_held_import_rows/)).toEqual([
      OPERATION,
      "packages/api/src/workflows/ledger-client.ts",
    ]);
    expect(naming(/expireHeldRows|held-row-expiry/)).toEqual([OPERATION]);
    expect(CHUNK_JOBS.map(({ subjectType }) => subjectType)).toEqual([
      "import_file",
      "import_plan",
      "import",
      "import_review",
      "import_reversal",
      "import_reversal_notice",
      "import_sweep",
      "import_legal_hold",
      "support_route_resume",
    ]);
  });

  it("deletes nothing and reads no setting of the sweep", () => {
    const operation =
      /CREATE FUNCTION tenant_guard\.expire_held_import_rows[\s\S]*?\n\$function\$;/.exec(
        sql,
      )?.[0] ?? "";

    expect(operation).toContain("SET state = 'expired'");
    expect(operation).not.toMatch(/\bdelete\b|\btruncate\b|sweep/i);
  });

  it("compares a moment with the end of a review in one place", () => {
    expect(
      sql.match(/[<>]=?\s*tenant_guard\.import_review_ends_at/g),
    ).toHaveLength(1);

    const deadline =
      /CREATE FUNCTION tenant_guard\.import_review_ends_at[\s\S]*?\n\$function\$;/.exec(
        sql,
      )?.[0] ?? "";

    expect(deadline.match(/private\.imports_deletion_date/g)).toHaveLength(1);
    expect(deadline).toContain("private.imports_deletion_date('import_file'");
    expect(deadline).toContain(
      "coalesce(p_import.first_finished_at, p_import.finished_at)",
    );
  });

  it("asks that one place whether somebody may still review a row", () => {
    const [list, command] = [
      "read_held_import_rows",
      "leave_out_held_import_row",
    ].map(
      (name) =>
        new RegExp(
          String.raw`CREATE FUNCTION tenant_guard\.${name}[\s\S]*?\n\$function\$;`,
        ).exec(reviewSql)?.[0] ?? "",
    );

    expect(reviewSql).not.toMatch(
      /[<>]=?\s*tenant_guard\.import_review_ends_at/,
    );

    for (const operation of [list, command]) {
      expect(
        operation?.match(
          /tenant_guard\.import_review_ended\(v_import, pg_catalog\.clock_timestamp\(\)\)/g,
        ),
      ).toHaveLength(1);
      expect(operation).not.toMatch(/\bdelete\b|\btruncate\b/i);
    }
  });

  it("leaves who may see a match to the server, and calls the database from one file", () => {
    expect(reviewSql).not.toMatch(/clearance|protect|\balias/i);
    expect(naming(/leave_out_held_import_row|read_held_import_rows/)).toEqual([
      "packages/api/src/identity/tenant-guard.ts",
    ]);
  });

  it("has its words in one place, and names no reason for a hold", () => {
    expect(
      [...phase30Files(sources).modules].filter((file) =>
        (sources.get(file) ?? "").includes("not reviewed in time"),
      ),
    ).toEqual([`${DOMAIN}import-words.ts`]);
    expect(EXPIRED_ROW_WORDS).toBe("Left out: not reviewed in time");
  });

  it("runs the held row database suites in the integration job", () => {
    expect(discoverProgramSuites()).toEqual(
      expect.arrayContaining([
        "tests/unit/acceptance/issue-2579/bring-in.realstack.acceptance.test.ts",
        "tests/unit/acceptance/issue-2579/expiry.realstack.acceptance.test.ts",
        "tests/unit/acceptance/issue-2579/review.realstack.acceptance.test.ts",
      ]),
    );
  });
});
