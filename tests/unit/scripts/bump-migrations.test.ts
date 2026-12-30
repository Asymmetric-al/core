import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  bumpMigrations,
  computeBumpPlan,
  replaceVersionsSinglePass,
} from "../../../scripts/db/bump-migrations.mjs";

const tempRepos: string[] = [];

function runGit(root: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Bump Test",
      "-c",
      "user.email=bump@example.org",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.autocrlf=false",
      ...args,
    ],
    { cwd: root, encoding: "utf-8" },
  );
}

function write(root: string, file: string, text: string) {
  const full = path.join(root, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text, "utf-8");
}

function makeRepo(baseFiles: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), "bump-migrations-"));
  tempRepos.push(root);
  runGit(root, "init", "--quiet", "--initial-branch=develop");

  for (const [file, text] of Object.entries(baseFiles)) {
    write(root, file, text);
  }

  runGit(root, "add", "--all");
  runGit(root, "commit", "--quiet", "--message=base");

  return root;
}

afterEach(() => {
  for (const root of tempRepos.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("computeBumpPlan and replaceVersionsSinglePass", () => {
  it("computes consecutive numbers above base and --after floors", () => {
    const plan = computeBumpPlan({
      baseFiles: [
        "supabase/migrations/20270357366678_base.sql",
        "supabase/migrations/rollback_20270357366678_base.sql",
      ],
      branchFiles: [
        "supabase/migrations/20270357366677_first.sql",
        "supabase/migrations/rollback_20270357366677_first.sql",
        "supabase/migrations/20270357366678_second.sql",
      ],
      after: "20270357366680",
    });

    expect(plan.floor).toBe("20270357366680");
    expect(plan.entries).toEqual([
      {
        oldVersion: "20270357366677",
        newVersion: "20270357366681",
        slug: "first",
        slugScoped: false,
        from: "supabase/migrations/20270357366677_first.sql",
        to: "supabase/migrations/20270357366681_first.sql",
        rollbackFrom: "supabase/migrations/rollback_20270357366677_first.sql",
        rollbackTo: "supabase/migrations/rollback_20270357366681_first.sql",
      },
      {
        oldVersion: "20270357366678",
        newVersion: "20270357366682",
        slug: "second",
        slugScoped: true,
        from: "supabase/migrations/20270357366678_second.sql",
        to: "supabase/migrations/20270357366682_second.sql",
        rollbackFrom: null,
        rollbackTo: null,
      },
    ]);
  });

  it("returns no renames when branch migrations are already strictly above floor", () => {
    const plan = computeBumpPlan({
      baseFiles: ["supabase/migrations/20270357366678_base.sql"],
      branchFiles: [
        "supabase/migrations/20270357366679_first.sql",
        "supabase/migrations/20270357366680_second.sql",
      ],
    });

    expect(plan.entries).toEqual([]);
  });

  it("rejects non-14-digit --after values", () => {
    expect(() =>
      computeBumpPlan({
        baseFiles: [],
        branchFiles: [],
        after: "123",
      }),
    ).toThrow(/expected 14 digits/);
  });

  it("replaces overlapping version chains in a single pass without touching colliding base slugs", () => {
    const entries = [
      {
        oldVersion: "20270357366605",
        newVersion: "20270357366606",
        slug: "a",
        slugScoped: true,
      },
      {
        oldVersion: "20270357366606",
        newVersion: "20270357366607",
        slug: "b",
        slugScoped: false,
      },
    ];

    expect(
      replaceVersionsSinglePass(
        "base=20270357366605_existing.sql prefix=20270357366605_a_extra.sql rprefix=rollback_20270357366605_a_extra.sql first=20270357366605_a.sql rfirst=rollback_20270357366605_a.sql second=20270357366606_b.sql",
        entries,
      ),
    ).toBe(
      "base=20270357366605_existing.sql prefix=20270357366605_a_extra.sql rprefix=rollback_20270357366605_a_extra.sql first=20270357366606_a.sql rfirst=rollback_20270357366606_a.sql second=20270357366607_b.sql",
    );
  });

  it("preserves slug-specific references when two branch migrations share a timestamp", () => {
    const plan = computeBumpPlan({
      baseFiles: ["supabase/migrations/20270357366600_base.sql"],
      branchFiles: [
        "supabase/migrations/20270357366601_first.sql",
        "supabase/migrations/rollback_20270357366601_first.sql",
        "supabase/migrations/20270357366601_second.sql",
        "supabase/migrations/rollback_20270357366601_second.sql",
      ],
    });

    expect(
      plan.entries.map(({ slug, newVersion, slugScoped }) => ({
        slug,
        newVersion,
        slugScoped,
      })),
    ).toEqual([
      { slug: "first", newVersion: "20270357366601", slugScoped: true },
      { slug: "second", newVersion: "20270357366602", slugScoped: true },
    ]);

    expect(
      replaceVersionsSinglePass(
        "a=20270357366601_first.sql ra=rollback_20270357366601_first.sql b=20270357366601_second.sql rb=rollback_20270357366601_second.sql",
        plan.entries,
      ),
    ).toBe(
      "a=20270357366601_first.sql ra=rollback_20270357366601_first.sql b=20270357366602_second.sql rb=rollback_20270357366602_second.sql",
    );
  });

  it("ignores migration files that already exist in base (e.g. after a squash merge)", () => {
    const root = makeRepo({
      "supabase/migrations/20270357366600_base.sql": "SELECT 1;\n",
    });

    runGit(root, "switch", "--quiet", "--create", "feature");
    write(
      root,
      "supabase/migrations/20270357366601_squashed.sql",
      "SELECT 2;\n",
    );
    runGit(root, "add", "--all");
    runGit(root, "commit", "--quiet", "--message=feature-commit");

    runGit(root, "switch", "--quiet", "develop");
    write(
      root,
      "supabase/migrations/20270357366601_squashed.sql",
      "SELECT 2;\n",
    );
    runGit(root, "add", "--all");
    runGit(root, "commit", "--quiet", "--message=squash-merge-on-develop");

    runGit(root, "switch", "--quiet", "feature");

    const result = bumpMigrations({ root, base: "develop", log: () => {} });

    expect(result.entries).toEqual([]);
    expect(
      existsSync(
        path.join(root, "supabase/migrations/20270357366601_squashed.sql"),
      ),
    ).toBe(true);
  });
});

describe("bumpMigrations", () => {
  it("renames overlapping forward and rollback files and updates references in branch files", () => {
    const root = makeRepo({
      "supabase/migrations/20270357366605_existing.sql": "SELECT 1;\n",
      "docs/history.md": "Unchanged doc mentioning 20270357366605.\n",
    });

    runGit(root, "switch", "--quiet", "--create", "feature");
    write(
      root,
      "supabase/migrations/20270357366604_first.sql",
      "-- rollback_20270357366604_first.sql\nSELECT 1;\n",
    );
    write(
      root,
      "supabase/migrations/rollback_20270357366604_first.sql",
      "-- reverts 20270357366604\nSELECT 1;\n",
    );
    write(
      root,
      "supabase/migrations/20270357366605_second.sql",
      "-- follows 20270357366604\nSELECT 2;\n",
    );
    write(
      root,
      "tests/feature.test.ts",
      'export const files = ["20270357366605_existing.sql", "20270357366604_first.sql", "20270357366605_second.sql"];\n',
    );
    runGit(root, "add", "--all");
    runGit(root, "commit", "--quiet", "--message=feature");

    const dry = bumpMigrations({
      root,
      base: "develop",
      dryRun: true,
      log: () => {},
    });

    expect(dry.entries.map((entry) => entry.newVersion)).toEqual([
      "20270357366606",
      "20270357366607",
    ]);
    expect(
      existsSync(
        path.join(root, "supabase/migrations/20270357366604_first.sql"),
      ),
    ).toBe(true);

    const applied = bumpMigrations({
      root,
      base: "develop",
      log: () => {},
    });

    expect(
      existsSync(
        path.join(root, "supabase/migrations/20270357366606_first.sql"),
      ),
    ).toBe(true);
    expect(
      existsSync(
        path.join(
          root,
          "supabase/migrations/rollback_20270357366606_first.sql",
        ),
      ),
    ).toBe(true);
    expect(
      existsSync(
        path.join(root, "supabase/migrations/20270357366607_second.sql"),
      ),
    ).toBe(true);
    expect(
      readFileSync(
        path.join(root, "supabase/migrations/20270357366607_second.sql"),
        "utf-8",
      ),
    ).toContain("follows 20270357366606");
    expect(
      readFileSync(path.join(root, "tests/feature.test.ts"), "utf-8"),
    ).toBe(
      'export const files = ["20270357366605_existing.sql", "20270357366606_first.sql", "20270357366607_second.sql"];\n',
    );
    expect(readFileSync(path.join(root, "docs/history.md"), "utf-8")).toBe(
      "Unchanged doc mentioning 20270357366605.\n",
    );
    expect(applied.updatedFiles).toContain("tests/feature.test.ts");
  });

  it("refuses to overwrite an existing unrelated destination file and leaves sources intact", () => {
    const root = makeRepo({
      "supabase/migrations/20270357366678_base.sql": "SELECT 1;\n",
      "supabase/migrations/rollback_20270357366679_demo.sql":
        "-- pre-existing rollback\nSELECT 99;\n",
    });

    runGit(root, "switch", "--quiet", "--create", "feature");
    write(root, "supabase/migrations/20270357366677_demo.sql", "SELECT 77;\n");
    write(
      root,
      "supabase/migrations/rollback_20270357366677_demo.sql",
      "-- branch rollback\nSELECT 77;\n",
    );
    runGit(root, "add", "--all");
    runGit(root, "commit", "--quiet", "--message=feature");

    expect(() =>
      bumpMigrations({ root, base: "develop", dryRun: true, log: () => {} }),
    ).toThrow(/overwrite existing file/i);

    expect(() =>
      bumpMigrations({ root, base: "develop", log: () => {} }),
    ).toThrow(/overwrite existing file/i);

    expect(
      readFileSync(
        path.join(root, "supabase/migrations/rollback_20270357366679_demo.sql"),
        "utf-8",
      ),
    ).toBe("-- pre-existing rollback\nSELECT 99;\n");
    expect(
      existsSync(
        path.join(root, "supabase/migrations/20270357366677_demo.sql"),
      ),
    ).toBe(true);
    expect(
      existsSync(
        path.join(root, "supabase/migrations/rollback_20270357366677_demo.sql"),
      ),
    ).toBe(true);
  });
});
