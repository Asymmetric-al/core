import { execFileSync, spawnSync } from "node:child_process";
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

import { afterAll, describe, expect, it } from "vitest";

import {
  changedScriptNames,
  collectChangedFiles,
  findTests,
  inRootVitest,
  MANIFEST_GUARDS,
  ROOT_VITEST_INCLUDE,
  searchFor,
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

const matches = (file: string, text: string, from = "tests/unit/x.test.ts") => {
  const search = searchFor(file, TRACKED);
  return (
    search.patterns.some((pattern: RegExp) => pattern.test(text)) ||
    (search.local !== null &&
      from.startsWith(`${search.local.dir}/`) &&
      search.local.pattern.test(text))
  );
};

describe("the search for the tests that name a changed file (AL-2671, D1)", () => {
  it.each(TRACKED)(
    "never searches for an empty pattern, nor matches a test that names nothing: %s",
    (file) => {
      const search = searchFor(file, TRACKED);
      const all = [
        ...search.patterns,
        ...(search.local ? [search.local.pattern] : []),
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
      expect(search.local).toBeNull();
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

  it("searches a file with a name of its own by that name, with or without the extension", () => {
    const file = "scripts/release/release-blockers.mjs";
    expect(searchFor(file, TRACKED).local).toBeNull();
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
      "`${root}/AGENTS.md`",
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
    const found = findTests({
      changed: ["package.json"],
      tracked: [...TRACKED, ...Object.keys(tests)],
      testFiles: Object.keys(tests),
      read: (file: string) => tests[file as keyof typeof tests],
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
      read: (file: string) => tests[file as keyof typeof tests],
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

  it("takes the changed files from the commits, the uncommitted edits and the untracked files", () => {
    const calls: string[][] = [];
    const git = (args: string[]) => {
      calls.push(args);
      if (args.includes("origin/develop...HEAD"))
        return "committed.ts\nboth.ts\n";
      if (args.includes("--others")) return "untracked.ts\n";
      return "edited.ts\nboth.ts\n";
    };
    expect(collectChangedFiles({ base: "origin/develop", git })).toEqual([
      "both.ts",
      "committed.ts",
      "edited.ts",
      "untracked.ts",
    ]);
    expect(calls).toEqual([
      ["diff", "--name-only", "--no-renames", "origin/develop...HEAD"],
      ["diff", "--name-only", "--no-renames", "HEAD"],
      ["ls-files", "--others", "--exclude-standard"],
    ]);
  });

  it("runs only the files the root Vitest configuration includes, and nothing at all for an empty list", () => {
    const config = readFileSync("vitest.config.mts", "utf8");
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
    expect(vitestCommand([])).toBeNull();
    expect(vitestCommand(["tests/e2e/a.spec.ts"])).toBeNull();
    expect(
      vitestCommand(["tests/e2e/a.spec.ts", "tests/unit/a.test.ts"]),
    ).toEqual(["bunx", ["vitest", "run", "tests/unit/a.test.ts"]]);
  });
});

describe("the search, run in a repository (AL-2671, D1)", () => {
  const sandboxes: string[] = [];
  afterAll(() => {
    for (const dir of sandboxes) rmSync(dir, { recursive: true, force: true });
  });

  const repository = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tests-naming-"));
    sandboxes.push(dir);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, encoding: "utf8" });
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
    for (const guard of MANIFEST_GUARDS) write(guard, "export {};\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("update-ref", "refs/remotes/origin/develop", "HEAD");
    return { dir, git, write };
  };

  const search = (dir: string, ...args: string[]) =>
    spawnSync("node", [SCRIPT, ...args], { cwd: dir, encoding: "utf8" });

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

  it("with --run starts nothing when no test names a change", () => {
    const { dir } = repository();
    const result = search(dir, "--run");
    expect(result.status).toBe(0);
    expect(result.stderr).toMatch(/nothing to run/);
  });
});
