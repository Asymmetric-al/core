import { describe, expect, it } from "vitest";

import { CHUNK_JOBS } from "../../../../packages/api/src/workflows/chunk-jobs";
import { read } from "../issue-2545/harness";
import {
  DOMAIN,
  importsOf,
  phase30Files,
  repositorySources,
} from "../shared/phase-30-sources";
import { expectRealstackStep } from "../shared/realstack-step";
import {
  IN_CUSTODY,
  STAYS_WITH_THE_IMPORT,
  WITHOUT_A_SOURCE,
} from "./artifact-tables";

const NAME = "20270357365580_al2555_retention_sweep.sql";
const HOLDS = "20270357365581_al2555_legal_hold.sql";
const OPERATIONS = `${DOMAIN}retention-operations.ts`;
const SCRIPT = "scripts/platform/imports-switches.ts";
const FOLDER = "tests/unit/acceptance/issue-2555";

const sources = repositorySources();
const sql = read(`supabase/migrations/${NAME}`);
const rollback = read(`supabase/migrations/rollback_${NAME}`);

const holds = read(`supabase/migrations/${HOLDS}`);

const statementsOf = (text: string) =>
  text.replaceAll(/\$\$.*?\$\$/gs, "").replaceAll(/^\s*--.*$/gm, "");

const DELETION_OUTSIDE_THE_GUARD = new Map([
  [
    "practice-copies",
    "S09 (#2590) deletes Practice copies in the Practice environment only.",
  ],
  [
    "remembered-mappings",
    "E06 (#2565) deletes a Remembered mapping, which has no Retention class.",
  ],
]);

const naming = (files: ReadonlyMap<string, string>, pattern: RegExp) =>
  [...files]
    .flatMap(([file, text]) => (pattern.test(text) ? [file] : []))
    .sort();

const deletesPastTheGuard = (files: ReadonlyMap<string, string>) =>
  [...phase30Files(files).modules].filter(
    (file) =>
      !DELETION_OUTSIDE_THE_GUARD.has(
        file.slice(DOMAIN.length).replace(/\.ts$/, ""),
      ) && /\.(?:delete|remove)\(\s*\)|\.storage\b/.test(files.get(file) ?? ""),
  );

const topLevel = statementsOf(sql);

describe("#2555 one Retention sweep", () => {
  it("has one job, asked for by the one recovery scan", () => {
    expect(
      CHUNK_JOBS.filter(({ subjectType }) => /sweep|purge/.test(subjectType)),
    ).toHaveLength(1);
    expect(
      naming(sources, /["'`]request_import_sweeps["'`]/).filter(
        (file) => !file.startsWith("packages/database/types/"),
      ),
    ).toEqual(["packages/api/src/workflows/sweep-requests.ts"]);
    expect(naming(sources, /\brequestImportSweeps\b/)).toEqual([
      "packages/api/src/workflows/functions/dispatch-recovery-scan.ts",
      "packages/api/src/workflows/sweep-requests.ts",
    ]);
  });

  it("asks for a deletion in one module only", () => {
    expect(
      naming(sources, /["'`]delete_import_sweep_artifact["'`]/).filter(
        (file) => !file.startsWith("packages/database/types/"),
      ),
    ).toEqual([`${DOMAIN}retention-sweep-records.ts`]);
    expect(deletesPastTheGuard(sources)).toEqual([]);
  });

  it.each([
    "await client.from(table).delete().eq(column, id);",
    "await client.storage.from(bucket).remove([path]);",
  ])("would find a second way to delete: %s", (text) => {
    const file = `${DOMAIN}clean-up.ts`;
    const practice = `${DOMAIN}practice-copies.ts`;

    expect(
      deletesPastTheGuard(
        new Map([
          [file, text],
          [practice, text],
        ]),
      ),
    ).toEqual([file]);
  });

  it("knows the days of a class only in the database", () => {
    const files = [...phase30Files(sources).modules].filter((file) =>
      file.startsWith(`${DOMAIN}retention-`),
    );

    expect(files).toHaveLength(4);

    for (const file of files) {
      expect(sources.get(file)).not.toMatch(
        /\b(?:14|24|30|90)\b|days?:|getTime|Date\.now|new Date/,
      );
    }
  });

  it("documents why each table or deletion path is exempt from the sweep", () => {
    const exceptions = [
      ...IN_CUSTODY,
      ...WITHOUT_A_SOURCE,
      ...STAYS_WITH_THE_IMPORT,
      ...DELETION_OUTSIDE_THE_GUARD,
    ];

    expect(exceptions.filter(([, reason]) => reason.trim() === "")).toEqual([]);
  });
});

describe("#2555 the pause and the modes", () => {
  it("are changed by one module, which only the operations script uses", () => {
    const callers = naming(sources, /["'`]change_imports_sweep["'`]/).filter(
      (file) => !file.startsWith("packages/database/types/"),
    );

    expect(callers).toEqual([OPERATIONS]);
    expect(
      [...sources].flatMap(([file, text]) =>
        file !== SCRIPT &&
        importsOf(text).some((name) => name.endsWith("retention-operations"))
          ? [file]
          : [],
      ),
    ).toEqual([]);
    expect(read(SCRIPT)).toContain("retention-operations");
  });

  it("ship with nothing set to deleting", () => {
    expect(topLevel.match(/INSERT INTO [\w.]+/g)).toEqual([
      "INSERT INTO public.field_policies",
    ]);
    expect(topLevel).not.toMatch(
      /^\s*(?:PERFORM|CALL|DO|SELECT (?!'imports_migration_sweep_'))\b/m,
    );

    for (const file of ["supabase/seed.sql", "supabase/config.toml"]) {
      expect(read(file)).not.toMatch(/imports_migration_sweep|imports_sweep/);
    }
  });
});

describe("#2555 migration and CI", () => {
  it("leaves its jobs out of the Workflows page, and changes nothing else there", () => {
    const summaries = (text: string) =>
      /CREATE OR REPLACE FUNCTION public\.admin_workflow_run_summaries\(\)[\s\S]*?\n\$\$;/.exec(
        text,
      )?.[0];

    const before = summaries(
      read(
        "supabase/migrations/20270357364100_al2671_finished_workflow_runs.sql",
      ),
    );

    const left =
      "\n         AND r.subject_type NOT IN ('import_sweep', 'import_legal_hold')";

    expect(before).toBeDefined();
    expect(summaries(rollback)).toBe(before);
    expect(sql).toContain(left);
    expect(summaries(sql)?.replace(left, "")).toBe(before);
  });

  it("names its rollback, which drops every table and function it creates", () => {
    expect(sql).toContain(`rollback_${NAME}`);

    const tables = [...topLevel.matchAll(/CREATE TABLE (public\.\w+)/g)];
    const functions = [...topLevel.matchAll(/CREATE FUNCTION ([\w.]+)/g)];

    expect(tables).toHaveLength(4);
    expect(functions).toHaveLength(25);

    for (const [, table = ""] of tables) {
      expect(rollback).toContain(`DROP TABLE ${table};`);
    }

    for (const [, name = ""] of functions) {
      expect(rollback).toContain(`DROP FUNCTION ${name}(`);
    }
  });

  it("names the rollback of the Legal hold, which drops what it creates and restores what it replaces", () => {
    const back = read(`supabase/migrations/rollback_${HOLDS}`);
    const statements = statementsOf(holds);
    const tables = [...statements.matchAll(/CREATE TABLE (public\.\w+)/g)];
    const created = [...statements.matchAll(/CREATE FUNCTION ([\w.]+)/g)];

    const replaced = [
      ...statements.matchAll(/CREATE OR REPLACE (?:FUNCTION|VIEW) ([\w.]+)/g),
    ];

    expect(holds).toContain(`rollback_${HOLDS}`);
    expect(tables).toHaveLength(3);
    expect(created).toHaveLength(20);
    expect(replaced.map(([, name = ""]) => name).toSorted()).toEqual([
      "public.claim_import_purge",
      "tenant_guard.claim_import_purge",
      "tenant_guard.delete_import_sweep_artifact",
      "tenant_guard.purge_import_chunk",
      "tenant_guard.report_import_sweep_page",
      "tenant_guard.sweep_answers",
    ]);

    for (const [, table = ""] of tables) {
      expect(back).toContain(`DROP TABLE ${table};`);
    }

    for (const [, name = ""] of created) {
      expect(back).toContain(`DROP FUNCTION ${name}(`);
    }

    for (const [, name = ""] of replaced) {
      expect(statementsOf(back)).toMatch(
        new RegExp(`CREATE OR REPLACE (?:FUNCTION|VIEW) ${name}\\b`),
      );
    }
  });

  it("decides nothing by the review date of a hold, and changes no hold", () => {
    expect(holds.match(/\w*\.?\w*review_on\s*[<>=]+/g)).toEqual([
      "p_review_on <=",
    ]);
    expect(holds).not.toMatch(
      /\b(?:UPDATE|DELETE FROM) public\.imports_migration_(?:legal|storage)_hold/,
    );
    expect(statementsOf(holds).match(/INSERT INTO [\w.]+/g)).toEqual([
      "INSERT INTO public.field_policies",
    ]);
  });

  it("runs the real-database suites in the integration job", () => {
    expect.hasAssertions();
    expectRealstackStep(
      "Verify tenant isolation (real stack)",
      ["sweep", "dates", "guard", "races", "runs", "legal-hold"].map(
        (name) => `${FOLDER}/${name}.realstack.acceptance.test.ts`,
      ),
    );
  });
});
