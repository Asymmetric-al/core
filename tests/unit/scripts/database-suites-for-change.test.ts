import { existsSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  MOST_CHANGED_SUITES,
  SCHEMA_WIDE_SUITES,
  needsDatabaseCheck,
  runSuites,
  suitesForChange,
} from "../../../scripts/verify/database-suites-for-change.mjs";
import {
  migrationJobs,
  stepTestPaths,
} from "../acceptance/shared/realstack-step";

const suite = (name: string) =>
  `tests/unit/acceptance/issue-1/${name}.realstack.acceptance.test.ts`;

describe("which pull requests get the early database check (AL-3450)", () => {
  it.each([
    "supabase/migrations/20270101000000_a.sql",
    "supabase/migrations/rollback_20270101000000_a.sql",
    "supabase/seed.sql",
    suite("a"),
    "tests/unit/cms/cms-database-roles.realstack.test.ts",
  ])("%s asks for it", (file) => {
    expect(needsDatabaseCheck(["docs/ci.md", file])).toBe(true);
  });

  it.each([
    "supabase/AGENTS.md",
    "docs/supabase/migrations/notes.md",
    "apps/admin/app/page.tsx",
    "tests/unit/acceptance/issue-1/plain.acceptance.test.ts",
  ])("%s does not", (file) => {
    expect(needsDatabaseCheck([file])).toBe(false);
  });

  it("asks for it when the change cannot be read", () => {
    expect(needsDatabaseCheck(null)).toBe(true);
  });
});

describe("which suites the early database check runs (AL-3450)", () => {
  const exists = () => true;

  it("runs the suites the change edits, then every schema-wide suite", () => {
    expect(
      suitesForChange([suite("b"), "supabase/seed.sql", suite("a")], exists),
    ).toEqual({
      changed: [suite("a"), suite("b")],
      schemaWide: SCHEMA_WIDE_SUITES,
      leftToQueue: 0,
    });
  });

  it("runs an edited schema-wide suite once and leaves out a deleted suite", () => {
    const [edited] = SCHEMA_WIDE_SUITES;

    expect(
      suitesForChange(
        [String(edited), suite("deleted")],
        (file) => file !== suite("deleted"),
      ).changed,
    ).toEqual([]);
  });

  it("leaves the edited suites to the merge queue when there are too many for a short check", () => {
    const many = Array.from({ length: MOST_CHANGED_SUITES + 1 }, (_, index) =>
      suite(`many-${index}`),
    );

    expect(suitesForChange(many, exists)).toEqual({
      changed: [],
      schemaWide: SCHEMA_WIDE_SUITES,
      leftToQueue: many.length,
    });
    expect(suitesForChange(many.slice(1), exists).changed).toHaveLength(
      MOST_CHANGED_SUITES,
    );
  });

  it("names only suites that exist and that a database job in the merge queue runs too", () => {
    const queued = new Set(
      migrationJobs().flatMap((job) =>
        (job.steps ?? []).flatMap(stepTestPaths),
      ),
    );

    expect(SCHEMA_WIDE_SUITES.length).toBeGreaterThan(0);
    expect(
      SCHEMA_WIDE_SUITES.filter(
        (file: string) => !existsSync(file) || !queued.has(file),
      ),
    ).toEqual([]);
  });
});

describe("how the early database check runs them (AL-3450)", () => {
  const plan = { changed: [suite("a")], schemaWide: [suite("wide")] };

  const runWith = (statuses: readonly (number | null)[]) => {
    const calls: string[][] = [];

    const status = runSuites(plan, "/repo", (args: string[]) => {
      calls.push(args);

      return statuses[calls.length - 1] ?? null;
    });

    return { status, calls };
  };

  it("runs one file at a time, the schema-wide suites last so they see what the others left behind", () => {
    const { status, calls } = runWith([0, 0]);

    expect(status).toBe(0);
    expect(calls.map((args) => args.slice(1))).toEqual([
      ["run", "--no-file-parallelism", suite("a")],
      ["run", "--no-file-parallelism", suite("wide")],
    ]);
  });

  it.each([[[1, 0]], [[0, 1]], [[null, 0]]])(
    "runs both groups and fails when they end with %j",
    (statuses) => {
      const { status, calls } = runWith(statuses);

      expect(status).toBe(1);
      expect(calls).toHaveLength(2);
    },
  );

  it("does not start Vitest without a file, which would run the whole suite", () => {
    const calls: string[][] = [];

    runSuites(
      { changed: [], schemaWide: [suite("wide")] },
      "/repo",
      (args: string[]) => {
        calls.push(args);

        return 0;
      },
    );

    expect(calls).toHaveLength(1);
  });
});
