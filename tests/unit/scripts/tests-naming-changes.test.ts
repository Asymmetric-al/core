import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  changedScriptNames,
  collectChangedFiles,
  findTests,
  inRootVitest,
  isOracleFile,
  MANIFEST_GUARDS,
  oracleCommand,
  readWorkspaces,
  ROOT_VITEST_INCLUDE,
  searchFor,
  BROWSER_SPEC_GUARDS,
  REPOSITORY_GUARDS,
  SOURCE_GUARDS,
  WEB_STUDIO_GUARDS,
  vitestCommand,
} from "../../../scripts/verify/tests-naming-changes.mjs";

const SCRIPT = path.resolve("scripts/verify/tests-naming-changes.mjs");

const TRACKED = [
  ".npmrc",
  ".node-version",
  "AGENTS.md",
  "README.md",
  "package.json",
  "bun.lock",
  "turbo.json",
  "apps/admin/AGENTS.md",
  "apps/admin/package.json",
  "apps/donor/package.json",
  "apps/admin/app/api/sign-in/route.ts",
  "apps/admin/app/api/sign-out/route.ts",
  "apps/donor/app/api/sign-in/route.ts",
  "packages/ui/src/index.ts",
  "packages/api/src/index.ts",
  "scripts/release/release-blockers.mjs",
  "scripts/release/production.mjs",
  "LICENSE",
  "docs/ci.md",
  ".github/workflows/ci.yml",
  "tests/e2e/helpers/demo-auth.ts",
];

const searchPatterns = z.array(
  z.union([
    z.instanceof(RegExp),
    z.object({
      source: z.string(),
      test: z.function({ input: [z.string()], output: z.boolean() }),
      toString: z.function({ input: [], output: z.string() }),
    }),
  ]),
);

type Local = { dir: string; pattern: RegExp };

const localsOf = (search: { locals?: Local[]; local?: Local | null }) =>
  search.locals ?? (search.local ? [search.local] : []);

const matches = (
  file: string,
  text: string,
  from = "tests/unit/x.test.ts",
  tracked: string[] = TRACKED,
  workspaces: unknown[] = [],
) => {
  const search = searchFor(file, tracked, undefined, workspaces);

  return (
    search.patterns.some((pattern: RegExp) => pattern.test(text)) ||
    localsOf(search).some(
      (local: Local) =>
        from.startsWith(`${local.dir}/`) && local.pattern.test(text),
    )
  );
};

describe("the search for the tests that name a changed file (AL-2671, D1)", () => {
  it.each(TRACKED)(
    "never searches for an empty pattern, nor matches a test that names nothing: %s",
    (file) => {
      const search = searchFor(file, TRACKED);

      const all = [
        ...searchPatterns.parse(search.patterns),
        ...localsOf(search).map((local: Local) => local.pattern),
      ];

      for (const pattern of all) {
        expect(pattern.test(""), String(pattern)).toBe(false);
        expect(
          pattern.test('import { describe, expect, it } from "vitest";\n'),
          String(pattern),
        ).toBe(false);
      }
    },
  );

  it("searches a root dot-file by its whole name", () => {
    expect(searchFor(".npmrc", TRACKED).patterns).toHaveLength(1);
    expect(matches(".npmrc", 'readFileSync(".npmrc", "utf8")')).toBe(true);
    expect(matches(".npmrc", 'join(root, "./.npmrc")')).toBe(true);
    expect(matches(".npmrc", 'readFileSync("apps/admin/.env")')).toBe(false);
    expect(matches(".node-version", "reads `.node-version` first")).toBe(true);
    expect(matches(".node-version", "the node version")).toBe(false);
  });

  it("searches a nested package.json by its own path, never by the word package, and names the manifest guards", () => {
    const search = searchFor("apps/admin/package.json", TRACKED);
    expect(search.guards).toEqual(MANIFEST_GUARDS);
    expect(
      matches("apps/admin/package.json", '"apps/admin/package.json"'),
    ).toBe(true);
    expect(
      matches("apps/admin/package.json", 'join(APP, "admin/package.json")'),
    ).toBe(true);

    for (const other of [
      '"apps/donor/package.json"',
      'readFileSync("package.json")',
      'from "../../package"',
      "the package manager",
      '"superadmin/package.json"',
    ]) {
      expect(matches("apps/admin/package.json", other), other).toBe(false);
    }
  });

  it.each(["package.json", "bun.lock", "turbo.json"])(
    "does not search a root manifest by its name, and names its guards: %s",
    (file) => {
      const search = searchFor(file, TRACKED);
      expect(search.patterns).toEqual([]);
      expect(localsOf(search)).toEqual([]);
      expect(search.guards).toEqual(MANIFEST_GUARDS);
      expect(search.note).toMatch(/root manifest/);
    },
  );

  it("names guard tests that exist", () => {
    expect(MANIFEST_GUARDS).toEqual([
      "tests/unit/scripts/bun-lock-drift.test.ts",
      "tests/unit/scripts/ci-build-policy.test.ts",
      "tests/unit/scripts/vercel-ignore-build.test.ts",
    ]);

    for (const guard of MANIFEST_GUARDS) {
      expect(existsSync(guard), guard).toBe(true);
    }
  });

  it("selects guards without reading test bodies when there is no name to search", () => {
    const reads: string[] = [];

    const found = findTests({
      changed: ["bun.lock", "LICENSE"],
      tracked: TRACKED,
      testFiles: [...MANIFEST_GUARDS, "tests/unit/other.test.ts"],
      workspaces: [],
      read: (file: string) => {
        reads.push(file);

        return "";
      },
    });

    expect(found.files).toEqual([...MANIFEST_GUARDS].sort());
    expect(reads).toEqual([]);
  });

  it("adds the tests that scan all app and package source when a source file changes, and only then", () => {
    const tests = {
      ...Object.fromEntries(SOURCE_GUARDS.map((guard) => [guard, "scan();"])),
      "tests/unit/other.test.ts": "nothing",
    };

    const search = (changed: string[], testFiles = Object.keys(tests)) =>
      findTests({
        changed,
        tracked: [...TRACKED, ...Object.keys(tests)],
        testFiles,
        read: (file: string) => new Map(Object.entries(tests)).get(file),
      });

    for (const file of [
      "apps/admin/app/new-screen.tsx",
      "packages/ui/src/index.ts",
      "apps/admin/app/api/sign-in/route.ts",
    ]) {
      expect(search([file]).files, file).toEqual([...SOURCE_GUARDS].sort());
    }

    for (const file of [
      "docs/ci.md",
      "apps/admin/AGENTS.md",
      "apps/admin/tests/a-screen.test.tsx",
    ]) {
      expect(search([file]).files, file).toEqual([]);
    }

    expect(
      search(["packages/ui/src/index.ts"], ["tests/unit/other.test.ts"]).files,
    ).toEqual([]);
  });

  it("adds the tests that scan every browser spec when a file under tests/e2e changes, and only then", () => {
    const testFiles = [...BROWSER_SPEC_GUARDS, ...SOURCE_GUARDS];

    const search = (changed: string[]) =>
      findTests({
        changed,
        tracked: TRACKED,
        testFiles,
        read: () => "scan();",
      });

    for (const file of [
      "tests/e2e/a-new-journey.spec.ts",
      "tests/e2e/helpers/a-new-helper.ts",
    ]) {
      expect(search([file]).files, file).toEqual([...BROWSER_SPEC_GUARDS]);
    }

    for (const file of ["docs/ci.md", "tests/e2e/README.md"]) {
      expect(search([file]).files, file).toEqual([]);
    }
  });

  it("adds the tests that scan scripts, tests and workflows beside app and package source when a file in one of those folders changes, and only then", () => {
    const testFiles = [
      ...REPOSITORY_GUARDS,
      ...BROWSER_SPEC_GUARDS,
      ...SOURCE_GUARDS,
    ];

    const search = (changed: string[]) =>
      findTests({
        changed,
        tracked: TRACKED,
        testFiles,
        read: () => "scan();",
      });

    for (const file of [
      "tests/unit/acceptance/issue-1/a-new-suite.realstack.acceptance.test.ts",
      "tests/unit/acceptance/issue-1/a-harness.ts",
      "scripts/sql/a-new-bootstrap.sql",
      ".github/workflows/a-new-workflow.yml",
    ]) {
      expect(search([file]).files, file).toEqual([...REPOSITORY_GUARDS]);
    }

    for (const file of [
      "packages/api/src/a-new-module.ts",
      "apps/admin/app/a-new-screen.tsx",
    ]) {
      expect(search([file]).files, file).toEqual(
        [...REPOSITORY_GUARDS, ...SOURCE_GUARDS].sort(),
      );
    }

    const principalCheck =
      "tests/unit/acceptance/issue-2258/rpc-contract.acceptance.test.ts";

    expect(search(["scripts/release/a-new-script.mjs"]).files).toEqual(
      [...REPOSITORY_GUARDS, principalCheck].sort(),
    );

    for (const file of [
      "tooling/new-check.ts",
      "tooling/new-check.tsx",
      "tooling/new-check.mts",
      "next.config.js",
    ]) {
      expect(search([file]).files, file).toEqual([principalCheck]);
    }

    expect(search(["scripts/release/helper.test.ts"]).files).toEqual([
      ...REPOSITORY_GUARDS,
    ]);

    expect(search(["tests/e2e/a-new-journey.spec.ts"]).files).toEqual(
      [...REPOSITORY_GUARDS, ...BROWSER_SPEC_GUARDS].sort(),
    );

    for (const file of [
      "docs/ci.md",
      "supabase/migrations/20270101000000_a_new_table.sql",
      "openspec/project.md",
      "tooling/quality/supabase-client-inventory.json",
    ]) {
      expect(search([file]).files, file).toEqual([]);
    }
  });

  it("adds the check of Payload's generated files when a file they are made from changes, and only then (AL-1343)", () => {
    const search = (changed: string[]) =>
      z
        .array(z.string())
        .parse(
          findTests({
            changed,
            tracked: TRACKED,
            testFiles: [...WEB_STUDIO_GUARDS, ...SOURCE_GUARDS],
            read: () => "generate();",
          }).files,
        )
        .filter((file) => WEB_STUDIO_GUARDS.includes(file));

    for (const file of [
      "apps/admin/payload.config.ts",
      "apps/admin/package.json",
      "apps/admin/tsconfig.json",
      "bun.lock",
      "packages/lib/cms/public-menu.ts",
      "scripts/cms/generate-importmap.mjs",
      "scripts/cms/lib/paths.mjs",
      "scripts/cms/lib/payload-runtime.mjs",
      "scripts/lib/format-source.mts",
      "scripts/lib/format-options.mts",
      "tooling/typescript-config/base.json",
      "tooling/typescript-config/nextjs.json",
      "apps/admin/app/(payload)/web-studio/importMap.js",
      "apps/admin/src/cms/collections/a-new-collection.ts",
      "apps/admin/src/cms-ui/web-studio/a-new-view.tsx",
      "apps/admin/src/migrations/20270101_000000_a_new_table.ts",
      "apps/admin/src/migrations/20270101_000000_a_new_table.json",
    ]) {
      expect(search([file]), file).toEqual(WEB_STUDIO_GUARDS);
    }

    for (const file of [
      "apps/admin/app/(mission-control)/a-new-screen.tsx",
      "apps/admin/src/cms-notes.md",
      "apps/admin/src/cms-ui/web-studio/README.md",
      "apps/admin/src/cms-ui/web-studio/shell/studio-stock-views.css",
      "apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/grid-bulk-actions.module.css",
      "apps/admin/src/cms/README.md",
      "apps/admin/src/migrations/README.md",
      "apps/admin/src/cms/collections/a-new-collection.test.ts",
      "apps/donor/package.json",
      "apps/donor/tsconfig.json",
      "packages/api/src/cms/public/a-new-reader.ts",
      "scripts/cms/README.md",
      "scripts/dev/a-new-script.mjs",
    ]) {
      expect(search([file]), file).toEqual([]);
    }
  });

  it("lists the tests that failed in the merge queue on 24 and 25 December 2026 for a change they do not name (AL-3450)", () => {
    expect(SOURCE_GUARDS).toEqual(
      expect.arrayContaining([
        "tests/unit/acceptance/issue-2303/frozen-tables.acceptance.test.ts",
        "tests/unit/acceptance/issue-2676/money-embeds.realstack.acceptance.test.ts",
        "tests/unit/eve-app-entry-points.test.ts",
        "tests/unit/packages/api/shared/error-response-hygiene.test.ts",
      ]),
    );
    expect(BROWSER_SPEC_GUARDS).toEqual([
      "tests/unit/e2e/e2e-flake-guards.test.ts",
    ]);
  });

  it("lists the tests that failed in the merge queue on 26 December 2026 for a change they do not name (AL-3450)", () => {
    expect(SOURCE_GUARDS).toEqual(
      expect.arrayContaining([
        "tests/unit/acceptance/issue-2258/rpc-contract.acceptance.test.ts",
      ]),
    );
    expect(REPOSITORY_GUARDS).toEqual([
      "tests/unit/scripts/release/hosted-default-privileges.test.ts",
    ]);
  });

  it("names source guards that exist and that the root Vitest configuration runs", () => {
    expect(SOURCE_GUARDS.length).toBeGreaterThan(0);

    for (const guard of [
      ...SOURCE_GUARDS,
      ...BROWSER_SPEC_GUARDS,
      ...REPOSITORY_GUARDS,
      ...WEB_STUDIO_GUARDS,
    ]) {
      expect(existsSync(guard), guard).toBe(true);
      expect(inRootVitest(guard), guard).toBe(true);
    }
  });

  it("searches a file with a common name by as much of its path as tells it apart, and by its bare name only beside it", () => {
    const file = "apps/admin/app/api/sign-in/route.ts";

    for (const named of [
      'import { POST } from "../../../apps/admin/app/api/sign-in/route";',
      '"apps/admin/app/api/sign-in/route.ts"',
      'await import("@/admin/app/api/sign-in/route.js")',
    ]) {
      expect(matches(file, named), named).toBe(true);
    }

    for (const other of [
      '"apps/donor/app/api/sign-in/route.ts"',
      '"apps/admin/app/api/sign-out/route.ts"',
      'import { POST } from "./route";',
      'from "next/router"',
      '"apps/admin/app/api/sign-in/route.test.ts"',
      '"apps/admin/app/api/sign-in/routes"',
    ]) {
      expect(matches(file, other), other).toBe(false);
    }

    const beside = "apps/admin/app/api/sign-in/route.test.ts";
    expect(matches(file, 'import { POST } from "./route";', beside)).toBe(true);
    expect(
      matches(
        file,
        'import { POST } from "../route";',
        "apps/admin/app/api/sign-in/__tests__/post.test.ts",
      ),
    ).toBe(true);
    expect(matches(file, 'from "./router";', beside)).toBe(false);
    expect(
      matches(
        "packages/ui/src/index.ts",
        'from "../../packages/api/src/index"',
      ),
    ).toBe(false);
    expect(
      matches("packages/ui/src/index.ts", 'from "../../packages/ui/src/index"'),
    ).toBe(true);
  });

  it("finds a relative import from a folder above a file whose name and folder others share", () => {
    const file = "packages/auth/principal/types.ts";

    const tracked = [
      ...TRACKED,
      file,
      "packages/api/src/principal/types.ts",
      "packages/ui/types.ts",
    ];

    const finds = (body: string, test: string) =>
      findTests({
        changed: [file],
        tracked: [...tracked, test],
        testFiles: [test],
        read: (name: string) => (name === test ? body : null),
      }).files.includes(test);

    const above = "packages/auth/context.test.ts";
    expect(finds('from "./principal/types";', above)).toBe(true);
    expect(finds('from "./types";', above)).toBe(false);
    expect(finds('from "../api/src/principal/types";', above)).toBe(false);
    expect(
      finds('from "../principal/types";', "packages/auth/tests/a.test.ts"),
    ).toBe(true);
    expect(
      finds('from "./principal/types";', "packages/api/src/context.test.ts"),
    ).toBe(false);
  });

  it("searches a file with a name of its own by that name, with or without the extension", () => {
    const file = "scripts/release/release-blockers.mjs";
    expect(localsOf(searchFor(file, TRACKED))).toEqual([]);

    for (const named of [
      'from "../../../scripts/release/release-blockers.mjs"',
      'from "./release-blockers"',
      'join(ROOT, "scripts", "release", "release-blockers.mjs")',
      "see scripts/release/release-blockers.",
    ]) {
      expect(matches(file, named), named).toBe(true);
    }

    for (const other of [
      '"release-blockers.test.ts"',
      '"release-blockers-old.mjs"',
      '"pre-release-blockers.mjs"',
      "release blockers",
    ]) {
      expect(matches(file, other), other).toBe(false);
    }
  });

  it("never searches a name that is one plain word by the word alone", () => {
    const file = "scripts/release/production.mjs";

    for (const named of [
      'from "../../../scripts/release/production.mjs"',
      'from "../release/production"',
      'spawnSync("node", ["production.mjs"])',
      'join(RELEASE, "production.js")',
    ]) {
      expect(matches(file, named), named).toBe(true);
    }

    for (const other of [
      "a push to production",
      '"refs/heads/production"',
      'branch === "production"',
      '"docs/ops/production-release.md"',
      '"production.md"',
      'from "./production"',
    ]) {
      expect(matches(file, other), other).toBe(false);
    }

    expect(
      matches(
        file,
        'from "./production"',
        "scripts/release/production.test.ts",
      ),
    ).toBe(true);
    const license = searchFor("LICENSE", TRACKED);
    expect(license.patterns).toEqual([]);
    expect(license.note).toMatch(/one plain word/);
  });

  it("searches a root file whose name others share only where the root file is meant", () => {
    for (const named of [
      'readFileSync("AGENTS.md")',
      `\`\${root}/AGENTS.md\``,
      'resolve("../../AGENTS.md")',
    ]) {
      expect(matches("AGENTS.md", named), named).toBe(true);
    }

    expect(matches("AGENTS.md", '"apps/admin/AGENTS.md"')).toBe(false);
    expect(matches("apps/admin/AGENTS.md", '"apps/admin/AGENTS.md"')).toBe(
      true,
    );
    expect(matches("apps/admin/AGENTS.md", 'readFileSync("AGENTS.md")')).toBe(
      false,
    );
  });

  it("searches a document by its name with the extension, not by a word", () => {
    expect(matches("docs/ci.md", 'readFileSync("docs/ci.md")')).toBe(true);
    expect(matches("docs/ci.md", 'join(root, "docs", "ci.md")')).toBe(true);

    for (const other of [
      '".github/workflows/ci.yml"',
      '"docs/ci-notes.md"',
      '"tests/unit/scripts/ci-build-policy.test.ts"',
      "the ci gate",
    ]) {
      expect(matches("docs/ci.md", other), other).toBe(false);
    }
  });

  it("finds the scripts a change of the root package.json touched, and searches each by its own name", () => {
    const base = JSON.stringify({
      scripts: { check: "a", "verify:old": "b", lint: "c", "test:unit": "d" },
    });

    const head = JSON.stringify({
      scripts: {
        check: "changed",
        "verify:new": "b",
        lint: "c",
        "test:unit": "d",
      },
    });

    expect(changedScriptNames(base, head)).toEqual([
      "check",
      "verify:new",
      "verify:old",
    ]);
    expect(changedScriptNames(undefined, head)).toEqual([]);
    expect(changedScriptNames("not json", head)).toEqual([]);

    const tests = {
      "tests/unit/a.test.ts": 'run("bun run verify:new")',
      "tests/unit/b.test.ts": 'expect(scripts["verify:new"]).toBeDefined()',
      "tests/unit/c.test.ts": 'run("bun run verify:new:fast")',
      "tests/unit/d.test.ts": 'run("bun run check")',
      "tests/unit/e.test.ts": "check the result; bun run check:types",
    };

    const contents = new Map(Object.entries(tests));

    const found = findTests({
      changed: ["package.json"],
      tracked: [...TRACKED, ...Object.keys(tests)],
      testFiles: Object.keys(tests),
      read: (file: string) => contents.get(file),
      changedScripts: ["check", "verify:new"],
    });

    expect(found.files).toEqual(
      [
        ...MANIFEST_GUARDS,
        "tests/unit/a.test.ts",
        "tests/unit/b.test.ts",
        "tests/unit/d.test.ts",
      ].sort(),
    );
  });

  it("finds a changed root script that a test reads as a property of the manifest's scripts, by a dot or by brackets", () => {
    const tests = {
      "tests/unit/dot.test.ts": "expect(manifest.scripts.check).toBe(gate);",
      "tests/unit/optional.test.ts":
        "expect(pkg.scripts?.check).toBeDefined();",
      "tests/unit/double.test.ts": 'expect(scripts["check"]).toBe(gate);',
      "tests/unit/single.test.ts": "expect(root.scripts['check']).toBe(gate);",
      "tests/unit/command.test.ts": 'run("bun run check");',
      "tests/unit/prose.test.ts":
        "check the scripts, then the check of the scripts. check",
      "tests/unit/longer.test.ts":
        'scripts.checkAll; scripts.check_all; scripts["check:types"]; scripts.check:types; bun run check:types',
      "tests/unit/another-object.test.ts":
        'subscripts.check; subscripts["check"]; results.check',
    };

    const contents = new Map(Object.entries(tests));

    const found = findTests({
      changed: ["package.json"],
      tracked: [...TRACKED, ...Object.keys(tests)],
      testFiles: Object.keys(tests),
      read: (file: string) => contents.get(file),
      changedScripts: ["check"],
    });

    expect(found.files).toEqual(
      [
        ...MANIFEST_GUARDS,
        "tests/unit/command.test.ts",
        "tests/unit/dot.test.ts",
        "tests/unit/double.test.ts",
        "tests/unit/optional.test.ts",
        "tests/unit/single.test.ts",
      ].sort(),
    );
  });

  it("prints the changed test files themselves, each namer once, sorted, and counts per changed file", () => {
    const tests = {
      "tests/unit/scripts/release-blockers.test.ts":
        'import "../../../scripts/release/release-blockers.mjs";',
      "tests/unit/docs/ci.test.ts": 'readFileSync("docs/ci.md")',
      "tests/unit/both.test.ts":
        'read("docs/ci.md"); import "./release-blockers";',
      "tests/unit/neither.test.ts": 'import { it } from "vitest";',
      "tests/e2e/sign-in.spec.ts": 'import "./helpers/demo-auth";',
      "tests/unit/changed.test.ts": "it.todo('x')",
    };

    const contents = new Map(Object.entries(tests));

    const found = findTests({
      changed: [
        "scripts/release/release-blockers.mjs",
        "docs/ci.md",
        "tests/e2e/helpers/demo-auth.ts",
        "tests/unit/changed.test.ts",
        "tests/unit/deleted.test.ts",
      ],
      tracked: [...TRACKED, ...Object.keys(tests)],
      testFiles: Object.keys(tests),
      read: (file: string) => contents.get(file),
      changedScripts: [],
    });

    expect(found.files).toEqual([
      "tests/e2e/sign-in.spec.ts",
      "tests/unit/both.test.ts",
      "tests/unit/changed.test.ts",
      "tests/unit/docs/ci.test.ts",
      "tests/unit/scripts/release-blockers.test.ts",
    ]);
    expect(found.counts).toEqual([
      ["docs/ci.md", 2],
      ["scripts/release/release-blockers.mjs", 2],
      ["tests/e2e/helpers/demo-auth.ts", 1],
      ["tests/unit/changed.test.ts", 1],
      ["tests/unit/deleted.test.ts", 0],
    ]);
  });

  it("takes the changed files from the commits, the uncommitted edits and the untracked files, each list as records that end in a NUL", () => {
    const calls: string[][] = [];

    const git = (args: string[]) => {
      calls.push(args);

      if (args.includes("origin/develop...HEAD")) {
        return "committed.ts\0both.ts\0";
      }

      if (args.includes("--others")) {
        return "un tracked.ts\0";
      }

      return "edited\nfile.ts\0both.ts\0";
    };

    expect(collectChangedFiles({ base: "origin/develop", git })).toEqual([
      "both.ts",
      "committed.ts",
      "edited\nfile.ts",
      "un tracked.ts",
    ]);
    expect(calls).toEqual([
      ["diff", "--name-only", "--no-renames", "-z", "origin/develop...HEAD"],
      ["diff", "--name-only", "--no-renames", "-z", "HEAD"],
      ["ls-files", "--others", "--exclude-standard", "-z"],
    ]);
  });

  it("runs only the files the root Vitest configuration includes, and nothing at all for an empty list", () => {
    const config = readFileSync("vitest.config.mts", "utf-8");

    const include = config.slice(
      config.indexOf("include: ["),
      config.indexOf("]", config.indexOf("include: [")),
    );

    expect(include.match(/"[^"]+"/g)).toEqual(
      ROOT_VITEST_INCLUDE.map((glob: string) => `"${glob}"`),
    );
    expect(inRootVitest("tests/unit/scripts/a.test.ts")).toBe(true);
    expect(inRootVitest("tests/unit/a.test.tsx")).toBe(true);
    expect(inRootVitest("packages/auth/src/a.test.ts")).toBe(true);
    expect(inRootVitest("tests/e2e/a.spec.ts")).toBe(false);
    expect(inRootVitest("packages/ui/src/a.test.tsx")).toBe(false);
    expect(inRootVitest("tests/unit/a.test.mjs")).toBe(false);
    expect(vitestCommand([], "/repo")).toBeNull();
    expect(vitestCommand(["tests/e2e/a.spec.ts"], "/repo")).toBeNull();
    expect(
      vitestCommand(["tests/e2e/a.spec.ts", "tests/unit/a b.test.ts"], "/repo"),
    ).toEqual({
      command: process.execPath,
      args: [
        path.join("/repo", "node_modules", "vitest", "vitest.mjs"),
        "run",
        "tests/unit/a b.test.ts",
      ],
      shell: false,
    });
  });

  it("runs an oracle file by the oracle command of its workspace, never by the root Vitest configuration", () => {
    const money = "packages/api/tests/oracles/money-units.oracle.ts";
    expect(isOracleFile(money)).toBe(true);
    expect(isOracleFile("packages/api/tests/oracles/deep/a.oracle.ts")).toBe(
      true,
    );
    expect(
      isOracleFile("packages/api/tests/oracles/money-units.oracle.md"),
    ).toBe(false);
    expect(isOracleFile("packages/api/tests/unit/a.oracle.ts")).toBe(false);
    expect(isOracleFile("tests/unit/acceptance/issue-2206/oracle.ts")).toBe(
      false,
    );
    expect(isOracleFile("tests/oracles/a.oracle.ts")).toBe(false);
    expect(inRootVitest(money)).toBe(false);
    expect(inRootVitest("packages/auth/tests/oracles/a.oracle.ts")).toBe(false);
    expect(oracleCommand([], "/repo")).toBeNull();
    expect(oracleCommand(["tests/unit/a.test.ts"], "/repo")).toBeNull();
    expect(
      oracleCommand(
        [
          "packages/auth/tests/oracles/b.oracle.ts",
          money,
          "packages/api/tests/oracles/c.oracle.ts",
          "tests/unit/a.test.ts",
        ],
        "/repo",
      ),
    ).toEqual({
      command: process.execPath,
      args: [
        path.join("/repo", "scripts", "oracles", "run.mjs"),
        "packages/api",
        "packages/auth",
      ],
      shell: false,
    });
  });

  it("finds the oracle file that owns a changed file, by the path in its owns list", () => {
    const oracle = "packages/api/tests/oracles/money-units.oracle.ts";
    const feeOracle = "packages/api/tests/oracles/gift-fee-quote.oracle.ts";

    const tracked = [
      "packages/api/src/money/index.ts",
      "packages/api/src/donate/fee-policy.ts",
      "packages/api/src/donations/index.ts",
      oracle,
      feeOracle,
    ];

    const bodies = new Map(
      Object.entries({
        [oracle]:
          'import { parseMoneyToMinorUnits } from "../../src/money";\nconst owns = ["src/money/index.ts#parseMoneyToMinorUnits"];\n',
        [feeOracle]:
          'import { quoteGiftProcessingFee } from "../../src/donate/fee-policy";\nconst owns = ["src/donate/fee-policy.ts#quoteGiftProcessingFee"];\n',
      }),
    );

    const found = (changed: string) =>
      z.array(z.string()).parse(
        findTests({
          changed: [changed],
          tracked,
          testFiles: [oracle, feeOracle],
          read: (file: string) => bodies.get(file),
        }).files,
      );

    expect(found("packages/api/src/money/index.ts")).toEqual([oracle]);
    expect(found("packages/api/src/donate/fee-policy.ts")).toEqual([feeOracle]);
    expect(found("packages/api/src/donations/index.ts")).toEqual([]);
    expect(found(oracle)).toEqual([oracle]);
  });
});

const BARRELS = [
  "packages/api/src/admin/crm/notes/index.ts",
  "packages/api/src/admin/crm/notes/helpers.ts",
  "packages/api/src/admin/crm/relationships/index.ts",
  "packages/api/src/donations/index.ts",
  "packages/api/src/donations/embed.ts",
  "packages/api/src/donor-portal/index.ts",
  "packages/api/src/money/index.ts",
  "packages/api/src/posts/post.ts",
  "packages/api/src/admin/users.ts",
  "packages/api/src/operator/users.ts",
  "packages/api/package.json",
  "apps/admin/components/notes.tsx",
  "apps/donor/components/donations.tsx",
  "packages/lib/utils.ts",
  "packages/lib/package.json",
  "packages/ui/lib/utils.ts",
  "packages/ui/index.ts",
  "packages/ui/components/shadcn/button.tsx",
  "packages/ui/package.json",
];

const WORKSPACES = [
  {
    dir: "packages/api",
    name: "@asym/api",
    exports: {
      "./money": "./src/money/index.ts",
      "./posts/post": "./src/posts/post.ts",
    },
  },
  {
    dir: "packages/lib",
    name: "@asym/lib",
    exports: { "./utils": "./utils.ts" },
  },
  {
    dir: "packages/ui",
    name: "@asym/ui",
    exports: {
      ".": "./index.ts",
      "./components/shadcn/*": {
        types: "./components/shadcn/*.tsx",
        default: "./components/shadcn/*.tsx",
      },
    },
  },
];

const names = (file: string, text: string, from = "tests/unit/x.test.ts") =>
  matches(file, text, from, BARRELS, WORKSPACES);

describe("the search finds a barrel file by its folder (AL-2671, fix round 2, S1)", () => {
  it("finds the tests that import the folder of an index file, as the two CRM acceptance suites do", () => {
    const file = "packages/api/src/admin/crm/notes/index.ts";

    for (const named of [
      '} from "../../../../packages/api/src/admin/crm/notes";',
      'import { GET as notes } from "../../../../packages/api/src/admin/crm/notes";',
      'await import("../../../../packages/api/src/admin/crm/notes/index")',
    ]) {
      expect(names(file, named), named).toBe(true);
    }

    for (const other of [
      'from "../../../../packages/api/src/admin/crm/notes/helpers"',
      'from "../../../../packages/api/src/admin/crm/relationships"',
      'from "../../../../packages/api/src/admin/crm/notes-list"',
      'from "../../../apps/admin/components/notes"',
      "the crm notes of a person",
      'shellState.pathname = "/crm/notes";',
      'const path = "/api/admin/crm/notes";',
    ]) {
      expect(names(file, other), other).toBe(false);
    }
  });

  it("finds them for donations and the donor portal too, and not the tests of a file inside the folder", () => {
    expect(
      names(
        "packages/api/src/donations/index.ts",
        'import { GET } from "../../../packages/api/src/donations";',
      ),
    ).toBe(true);
    expect(
      names(
        "packages/api/src/donor-portal/index.ts",
        ': await import("../../../../packages/api/src/donor-portal");',
      ),
    ).toBe(true);

    for (const other of [
      'from "../../../packages/api/src/donations/embed"',
      'from "../../../apps/donor/components/donations"',
      "the donations of a donor",
    ]) {
      expect(names("packages/api/src/donations/index.ts", other), other).toBe(
        false,
      );
    }
  });

  it("finds a test beside the folder that imports it by its bare name", () => {
    const file = "packages/api/src/admin/crm/notes/index.ts";
    const beside = "packages/api/src/admin/crm/crm.test.ts";
    expect(names(file, 'from "./notes";', beside)).toBe(true);
    expect(names(file, 'from "./notes";')).toBe(false);
    expect(names(file, 'from "./notes/helpers";', beside)).toBe(false);
  });

  it("prints both CRM suites for the index file, end to end", () => {
    const tests = {
      "tests/unit/acceptance/issue-2677/crm-reads.postgrest.acceptance.test.ts":
        'import {\n  GET as notes,\n} from "../../../../packages/api/src/admin/crm/notes";\n',
      "tests/unit/acceptance/issue-2678/crm-pages.postgrest.acceptance.test.ts":
        'import { GET as notes } from "../../../../packages/api/src/admin/crm/notes";\n',
      "tests/unit/other.test.ts":
        'import { x } from "../../packages/api/src/admin/crm/relationships";\n',
    };

    const contents = new Map(Object.entries(tests));

    const found = findTests({
      changed: ["packages/api/src/admin/crm/notes/index.ts"],
      tracked: [...BARRELS, ...Object.keys(tests)],
      testFiles: Object.keys(tests),
      read: (file: string) => contents.get(file),
      workspaces: WORKSPACES,
    });

    expect(found.files).toEqual([
      "tests/unit/acceptance/issue-2677/crm-reads.postgrest.acceptance.test.ts",
      "tests/unit/acceptance/issue-2678/crm-pages.postgrest.acceptance.test.ts",
    ]);
  });
});

describe("the search finds a workspace file by its package's alias (AL-2671, fix round 2, S2)", () => {
  it("finds @asym/lib/utils for packages/lib/utils.ts although another utils shares its folder name, and keeps the two apart", () => {
    for (const named of [
      'import { formatCurrency, getInitials } from "@asym/lib/utils";',
      'vi.mock("@asym/lib/utils", () => ({}))',
      'from "../../packages/lib/utils"',
    ]) {
      expect(names("packages/lib/utils.ts", named), named).toBe(true);
    }

    for (const other of [
      'import { cn } from "@asym/ui/lib/utils";',
      'from "@asym/lib/utils-extra"',
      'from "@asym/lib/utils/deep"',
      'from "../../packages/ui/lib/utils"',
    ]) {
      expect(names("packages/lib/utils.ts", other), other).toBe(false);
    }

    expect(
      names(
        "packages/ui/lib/utils.ts",
        'import { cn } from "@asym/ui/lib/utils";',
      ),
    ).toBe(true);
    expect(names("packages/ui/lib/utils.ts", 'from "@asym/lib/utils"')).toBe(
      false,
    );
  });

  it("reads the alias from the package's own exports: another folder, a wildcard, the package itself", () => {
    expect(
      names("packages/api/src/money/index.ts", 'from "@asym/api/money"'),
    ).toBe(true);
    expect(
      names("packages/api/src/posts/post.ts", 'from "@asym/api/posts/post"'),
    ).toBe(true);
    expect(
      names("packages/api/src/posts/post.ts", 'from "@asym/api/posts/poster"'),
    ).toBe(false);
    expect(
      names(
        "packages/ui/components/shadcn/button.tsx",
        'from "@asym/ui/components/shadcn/button"',
      ),
    ).toBe(true);
    expect(names("packages/ui/index.ts", 'from "@asym/ui"')).toBe(true);
    expect(names("packages/ui/index.ts", 'from "@asym/ui/lib/utils"')).toBe(
      false,
    );
    expect(names("packages/ui/index.ts", 'from "@asym/ui-kit"')).toBe(false);
  });

  it("reads the workspaces from the manifests it is given, and skips what it cannot parse", () => {
    const files = new Map(
      Object.entries({
        "package.json": '{"name":"core"}',
        "packages/lib/package.json":
          '{"name":"@asym/lib","exports":{"./utils":"./utils.ts"}}',
        "apps/donor/package.json": '{"name":"@asym/donor"}',
        "packages/broken/package.json": "{ not json",
        "packages/nameless/package.json": "{}",
      }),
    );

    expect(
      readWorkspaces([...files.keys()], (file: string) => files.get(file)),
    ).toEqual([
      {
        dir: "apps/donor",
        name: "@asym/donor",
        exports: undefined,
      },
      {
        dir: "packages/lib",
        name: "@asym/lib",
        exports: { "./utils": "./utils.ts" },
      },
    ]);
  });

  it("prints the file's own unit test, end to end", () => {
    const tests = {
      "tests/unit/utils.test.ts":
        'import { formatCurrency, getInitials } from "@asym/lib/utils";\n',
      "tests/unit/apps/admin/app/crm-activity-timeline.test.tsx":
        'import { formatCurrency } from "@asym/lib/utils";\n',
      "tests/unit/ui.test.ts": 'import { cn } from "@asym/ui/lib/utils";\n',
    };

    const contents = new Map(Object.entries(tests));

    const found = findTests({
      changed: ["packages/lib/utils.ts"],
      tracked: [...BARRELS, ...Object.keys(tests)],
      testFiles: Object.keys(tests),
      read: (file: string) => contents.get(file),
      workspaces: WORKSPACES,
    });

    expect(found.files).toEqual([
      "tests/unit/apps/admin/app/crm-activity-timeline.test.tsx",
      "tests/unit/utils.test.ts",
    ]);
  });
});

describe("the search does not take a longer path for the file (AL-2671, fix round 2, S3)", () => {
  it("does not match a URL or a folder that goes on after the name", () => {
    const file = "packages/api/src/admin/users.ts";

    for (const other of [
      `fetch(\`\${url}/auth/v1/admin/users/\${id}\`)`,
      'fetch("/auth/v1/admin/users/42")',
      'created = await api("auth/v1/admin/users", body)',
      `await fetch(\`\${API}/auth/v1/admin/users\`, init)`,
      'request("http://localhost:3030/api/admin/users")',
      'page.goto("/admin/users")',
      'from "../../packages/api/src/admin/users/list"',
    ]) {
      expect(names(file, other), other).toBe(false);
    }

    for (const named of [
      'from "../../packages/api/src/admin/users"',
      'from "../../packages/api/src/admin/users.ts"',
      'join(API, "admin/users.ts")',
      'readFileSync("src/admin/users.ts")',
      `\`\${root}/packages/api/src/admin/users.ts\``,
      "see packages/api/src/admin/users.",
    ]) {
      expect(names(file, named), named).toBe(true);
    }
  });
});

describe("the search, run in a repository (AL-2671, D1)", () => {
  const sandboxes: string[] = [];

  afterAll(() => {
    for (const dir of sandboxes) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  const repository = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tests-naming-"));
    sandboxes.push(dir);

    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, encoding: "utf-8" });

    const write = (file: string, text: string) => {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    };

    git("init", "-q", "-b", "work");
    git("config", "user.email", "test@example.invalid");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    write(".npmrc", "a=1\n");
    write("package.json", '{"scripts":{"verify:thing":"a"}}\n');
    write("apps/admin/package.json", '{"name":"admin"}\n');
    write("src/committed.ts", "export const a = 1;\n");
    write("src/edited.ts", "export const b = 1;\n");
    write("tests/unit/committed.test.ts", 'import "../../src/committed";\n');
    write("tests/unit/edited.test.ts", 'import "../../src/edited";\n');
    write("tests/unit/npmrc.test.ts", 'read(".npmrc");\n');
    write("tests/unit/admin.test.ts", 'read("apps/admin/package.json");\n');
    write("tests/unit/script.test.ts", 'run("bun run verify:thing");\n');
    write("tests/unit/unrelated.test.ts", 'read("package.json"); read("x");\n');

    for (const guard of MANIFEST_GUARDS) {
      write(guard, "export {};\n");
    }

    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("update-ref", "refs/remotes/origin/develop", "HEAD");

    return { dir, git, write };
  };

  const search = (dir: string, ...args: string[]) =>
    spawnSync("node", [SCRIPT, ...args], { cwd: dir, encoding: "utf-8" });

  it.each(["--help", "-h"])(
    "prints help for %s without Git or a checkout",
    (flag) => {
      const dir = mkdtempSync(path.join(tmpdir(), "tests-naming-help-"));
      sandboxes.push(dir);

      const result = spawnSync(process.execPath, [SCRIPT, flag], {
        cwd: dir,
        encoding: "utf-8",
        env: { ...process.env, PATH: dir },
      });

      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain(
        "node scripts/verify/tests-naming-changes.mjs",
      );
      expect(result.stdout).toContain("--base <ref>");
      expect(result.stdout).toContain("--run");
      expect(result.stdout).toContain("-- <file>...");
      expect(result.stdout).toContain("origin/develop");
    },
  );

  it("still rejects unknown options with help and treats names after -- as files", () => {
    const { dir, write } = repository();
    write("--help", "");
    write("-h", "");
    write("tests/unit/long.test.ts", 'read("--help");\n');
    write("tests/unit/short.test.ts", 'read("-h");\n');

    const invalid = search(dir, "--help", "--typo");
    expect(invalid.status).toBe(2);
    expect(invalid.stdout).toBe("");
    expect(invalid.stderr).toContain("unknown argument --typo");

    const named = search(dir, "--", "--help", "-h", "src/edited.ts");
    expect(named.status).toBe(0);
    expect(named.stdout.trim().split("\n")).toEqual([
      "tests/unit/edited.test.ts",
      "tests/unit/long.test.ts",
      "tests/unit/short.test.ts",
    ]);
  });

  it("covers a committed change, an uncommitted edit and an untracked file, and prints nothing for a clean branch", () => {
    const { dir, git, write } = repository();
    const clean = search(dir);
    expect(clean.status).toBe(0);
    expect(clean.stdout).toBe("");

    write("src/committed.ts", "export const a = 2;\n");
    git("commit", "-q", "-am", "change");
    write("src/edited.ts", "export const b = 2;\n");
    write("src/untracked.ts", "export const c = 1;\n");
    write("tests/unit/untracked.test.ts", 'import "../../src/untracked";\n');

    const result = search(dir);
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual([
      "tests/unit/committed.test.ts",
      "tests/unit/edited.test.ts",
      "tests/unit/untracked.test.ts",
    ]);
  });

  it("handles a dot-file, a nested package.json and a script of the root package.json without printing the suite", () => {
    const { dir, write } = repository();
    write(".npmrc", "a=2\n");
    write("apps/admin/package.json", '{"name":"admin","private":true}\n');
    write("package.json", '{"scripts":{"verify:thing":"b"}}\n');

    const result = search(dir);
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual(
      [
        ...MANIFEST_GUARDS,
        "tests/unit/admin.test.ts",
        "tests/unit/npmrc.test.ts",
        "tests/unit/script.test.ts",
      ].sort(),
    );
    expect(result.stderr).toMatch(/root manifest/);
  });

  it("takes the files to search for after --, and refuses a base it cannot read", () => {
    const { dir } = repository();
    const named = search(dir, "--", "src/edited.ts");
    expect(named.stdout.trim()).toBe("tests/unit/edited.test.ts");
    const missing = search(dir, "--base", "origin/nowhere");
    expect(missing.status).not.toBe(0);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toMatch(/origin\/nowhere/);
  });

  it("refuses a base it cannot read when the root package.json is among the files, and still searches other files without one", () => {
    const { dir } = repository();

    const manifest = search(
      dir,
      "--base",
      "origin/nowhere",
      "--",
      "package.json",
    );

    expect(manifest.status).not.toBe(0);
    expect(manifest.stdout).toBe("");
    expect(manifest.stderr).toMatch(/cannot read origin\/nowhere/);
    expect(manifest.stderr).not.toMatch(/searched by its name/);

    const other = search(
      dir,
      "--base",
      "origin/nowhere",
      "--",
      "src/edited.ts",
    );

    expect(other.status).toBe(0);
    expect(other.stdout.trim()).toBe("tests/unit/edited.test.ts");
  });

  it("refuses an explicit root manifest when a readable base has no common ancestor", () => {
    const { dir, git } = repository();
    const tree = git("rev-parse", "HEAD^{tree}").trim();
    const unrelated = git("commit-tree", tree, "-m", "unrelated root").trim();
    const result = search(dir, "--base", unrelated, "--", "package.json");
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("common ancestor");
  });

  it("reads a name with a space or a letter outside ASCII as it is, so the changed test is not left out", () => {
    const { dir, git, write } = repository();
    const committed = "tests/unit/café menu.test.ts";
    const untracked = "tests/unit/naïve.test.ts";
    write(committed, 'import "../../src/edited";\n');
    git("add", "-A");
    git("commit", "-q", "-m", "a test with a space and an accent in its name");
    write("src/edited.ts", "export const b = 2;\n");
    write(untracked, "export {};\n");

    const result = search(dir);
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split("\n")).toEqual([
      committed,
      "tests/unit/edited.test.ts",
      untracked,
    ]);
  });

  it("with --run starts nothing when no test names a change", () => {
    const { dir } = repository();
    const result = search(dir, "--run");
    expect(result.status).toBe(0);
    expect(result.stderr).toMatch(/nothing to run/);
  });

  it("with --run starts the runner without a shell, so a path with a space reaches it as one argument", () => {
    const { dir, write } = repository();
    write(".git/info/exclude", "node_modules\n");
    write(
      "node_modules/vitest/vitest.mjs",
      [
        'import { writeFileSync } from "node:fs";',
        'import path from "node:path";',
        "writeFileSync(",
        '  "node_modules/runner.json",',
        "  JSON.stringify({",
        "    args: process.argv.slice(2),",
        "    firstOnPath: (process.env.PATH ?? process.env.Path).split(path.delimiter)[0],",
        "  }),",
        ");",
        "process.exit(7);",
        "",
      ].join("\n"),
    );
    write("node_modules/.bin/vitest", "#!/bin/sh\nexit 9\n");
    chmodSync(path.join(dir, "node_modules/.bin/vitest"), 0o755);
    write("tests/unit/with space.test.ts", 'import "../../src/edited";\n');

    const result = search(dir, "--run");
    expect(result.status).toBe(7);
    expect(
      JSON.parse(
        readFileSync(path.join(dir, "node_modules/runner.json"), "utf-8"),
      ),
    ).toEqual({
      args: ["run", "tests/unit/with space.test.ts"],
      firstOnPath: path.join(realpathSync(dir), "node_modules", ".bin"),
    });
  });

  const withOracle = () => {
    const sandbox = repository();
    const oracle = "packages/api/tests/oracles/money-units.oracle.ts";
    sandbox.write("packages/api/src/money/index.ts", "export const a = 1;\n");
    sandbox.write(
      oracle,
      'import "../../src/money";\nexport const owns = ["src/money/index.ts#a"];\n',
    );
    sandbox.write(".git/info/exclude", "node_modules\n");
    sandbox.git("add", "-A");
    sandbox.git("commit", "-q", "-m", "an oracle");
    sandbox.git("update-ref", "refs/remotes/origin/develop", "HEAD");
    sandbox.write("packages/api/src/money/index.ts", "export const a = 2;\n");

    const recorder = (name: string, status: number) =>
      [
        'import { writeFileSync } from "node:fs";',
        `writeFileSync("node_modules/${name}.json", JSON.stringify(process.argv.slice(2)));`,
        `process.exit(${status});`,
        "",
      ].join("\n");

    const ran = (name: string) => {
      const file = path.join(sandbox.dir, "node_modules", `${name}.json`);

      return existsSync(file)
        ? z.array(z.string()).parse(JSON.parse(readFileSync(file, "utf-8")))
        : null;
    };

    return { ...sandbox, oracle, recorder, ran };
  };

  it("prints the oracle file that owns a changed file, with the command that runs it", () => {
    const { dir, oracle } = withOracle();
    const result = search(dir);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(oracle);
    expect(result.stderr).toContain(
      "oracle files run with: bun run test:oracles packages/api",
    );
  });

  it("with --run runs the oracle file by the oracle command, and does not list it as left to another runner", () => {
    const { dir, write, recorder, ran } = withOracle();
    write("node_modules/vitest/vitest.mjs", recorder("vitest", 0));
    write("scripts/oracles/run.mjs", recorder("oracles", 5));
    const result = search(dir, "--run");
    expect(result.status).toBe(5);
    expect(ran("oracles")).toEqual(["packages/api"]);
    expect(ran("vitest")).toBeNull();
    expect(result.stderr).not.toMatch(/not run here/);
    expect(result.stderr).not.toMatch(/nothing to run/);
  });

  it("with --run runs both runners when both have files, and fails when either fails", () => {
    const { dir, write, recorder, ran } = withOracle();
    write(
      "tests/unit/money.test.ts",
      'import "../../packages/api/src/money";\n',
    );
    write("node_modules/vitest/vitest.mjs", recorder("vitest", 3));
    write("scripts/oracles/run.mjs", recorder("oracles", 0));
    const result = search(dir, "--run");
    expect(result.status).toBe(3);
    expect(ran("vitest")).toEqual(["run", "tests/unit/money.test.ts"]);
    expect(ran("oracles")).toEqual(["packages/api"]);
  });
});
