import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  MOST_CHANGED_SUITES,
  SCHEMA_WIDE_SUITES,
  SLOW_SUITES,
  needsDatabaseCheck,
  readChange,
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
    "apps/admin/src/migrations/20270101_000000_a.ts",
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

  it("checks every tenant table for a migration that edits no test (AL-2275)", () => {
    const plan = suitesForChange(["supabase/migrations/20270101000000_a.sql"]);

    expect(plan.schemaWide).toContain(
      "tests/unit/acceptance/database-guards/tenant-table-sweep.realstack.acceptance.test.ts",
    );
  });

  it("runs the suites the change edits, then every schema-wide suite", () => {
    expect(
      suitesForChange([suite("b"), "supabase/seed.sql", suite("a")], exists),
    ).toEqual({
      changed: [suite("a"), suite("b")],
      schemaWide: SCHEMA_WIDE_SUITES,
      leftToQueue: 0,
    });
  });

  it("reads a change between two commits, and says when it cannot", () => {
    expect(readChange("HEAD", "HEAD", process.cwd())).toEqual([]);
    expect(readChange("no-such-ref", "HEAD", process.cwd())).toBeNull();
  });

  it("runs every schema-wide suite when the change cannot be read", () => {
    expect(suitesForChange(null, exists)).toEqual({
      changed: [],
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

  it.each(SLOW_SUITES)(
    "leaves an edited %s to the merge queue, which runs it",
    (slow) => {
      expect(suitesForChange([slow, suite("a")], exists)).toEqual({
        changed: [suite("a")],
        schemaWide: SCHEMA_WIDE_SUITES,
        leftToQueue: 1,
      });
      expect(needsDatabaseCheck([slow])).toBe(true);
    },
  );

  it("lists the suites that failed in the merge queue on 24 December 2026 for a migration that did not edit them", () => {
    expect(SCHEMA_WIDE_SUITES).toEqual(
      expect.arrayContaining([
        "tests/unit/acceptance/issue-2678/wp5-expand-drop-readiness.realstack.acceptance.test.ts",
        "tests/unit/acceptance/issue-2681/wp8a-part1.realstack.acceptance.test.ts",
      ]),
    );
  });

  it("lists the suites that failed in the merge queue on 26 December 2026 for a migration that did not edit them", () => {
    expect(SCHEMA_WIDE_SUITES).toEqual(
      expect.arrayContaining([
        "tests/unit/acceptance/issue-2685/al695-signup-terms.realstack.acceptance.test.ts",
        "tests/unit/acceptance/issue-694/do-not-publish-targets.realstack.acceptance.test.ts",
      ]),
    );
  });

  it("lists the suite that failed in the merge queue on 29 December 2026 for a migration that did not edit it", () => {
    expect(SCHEMA_WIDE_SUITES).toContain(
      "tests/unit/acceptance/issue-3702/missionary-gifts-digests.realstack.acceptance.test.ts",
    );
  });

  it("names only suites that exist and that a database job in the merge queue runs too", () => {
    const queued = new Set(
      migrationJobs().flatMap((job) =>
        (job.steps ?? []).flatMap(stepTestPaths),
      ),
    );

    expect(SCHEMA_WIDE_SUITES.length).toBeGreaterThan(0);
    expect(SLOW_SUITES.length).toBeGreaterThan(0);
    expect(
      [...SCHEMA_WIDE_SUITES, ...SLOW_SUITES].filter(
        (file: string) => !existsSync(file) || !queued.has(file),
      ),
    ).toEqual([]);
    expect(
      SLOW_SUITES.filter((file: string) => SCHEMA_WIDE_SUITES.includes(file)),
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

  it("refuses to start without every database address, since a suite without its own skips itself and passes", () => {
    const addresses = [
      "DATABASE_URL",
      "RELEASE_IT_ADMIN_DATABASE_URL",
      "TENANT_GUARD_IT_ADMIN_DATABASE_URL",
    ];

    for (const missing of addresses) {
      const set = addresses.filter((name) => name !== missing);

      const run = spawnSync(
        process.execPath,
        ["scripts/verify/database-suites-for-change.mjs", "--base", "HEAD"],
        {
          encoding: "utf-8",
          env: {
            PATH: process.env.PATH ?? "",
            ...Object.fromEntries(set.map((name) => [name, "unused"])),
          },
        },
      );

      expect(run.status).toBe(2);
      expect(run.stderr).toContain(missing);
      expect(set.filter((name) => run.stderr.includes(` ${name}`))).toEqual([]);
    }
  });

  it("refuses a database that is not marked as disposable, since the suites change data outside their own fixtures", () => {
    const address = "postgresql://nobody@127.0.0.1:1/shared";

    const run = spawnSync(
      process.execPath,
      ["scripts/verify/database-suites-for-change.mjs", "--base", "HEAD"],
      {
        encoding: "utf-8",
        timeout: 20_000,
        env: {
          PATH: process.env.PATH ?? "",
          DATABASE_URL: address,
          RELEASE_IT_ADMIN_DATABASE_URL: address,
          TENANT_GUARD_IT_ADMIN_DATABASE_URL: address,
        },
      },
    );

    expect(run.status).toBe(2);
    expect(run.stderr).toContain("refusing to run database suites on");
    expect(run.stdout).toBe("");
  });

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
