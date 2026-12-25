import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  manualTestsFile,
  testRunnerProblems,
} from "../../../scripts/verify/test-runners.mts";
import {
  listProgramInputs,
  noProgramRules,
  root,
} from "../../../scripts/verify/typescript-programs.mts";

const tracked = listProgramInputs().filter(
  (file) => !noProgramRules.some(({ prefix }) => file.startsWith(prefix)),
);

const readTracked = (file: string) =>
  readFileSync(path.join(root, file), "utf-8");

const reported = (problems: readonly string[]) =>
  problems.map((problem) => problem.slice(0, problem.indexOf(":")));

function problemsOf(tree: Record<string, string>) {
  const files = {
    "package.json": JSON.stringify({ scripts: {} }),
    [manualTestsFile]: "{}",
    ...tree,
  };

  return testRunnerProblems(
    Object.keys(files),
    (file) => new Map(Object.entries(files)).get(file) ?? "",
  );
}

const workflow = (run: string, gate = "") =>
  `jobs:\n  browser:\n${gate}    steps:\n      - run: ${run}\n`;

const SPEC = "tests/e2e/checkout.spec.ts";
const UNRUN = `${SPEC}: no CI job runs this test. Move a unit test to a folder that vitest.config.mts collects, such as tests/unit. Name any other test in full in the command, script or Playwright config its CI step uses, or list it with a reason in ${manualTestsFile}`;
const PARTLY_RUN = `${SPEC}: CI runs only some of these tests, because of the tags its steps ask for or leave out. Change the tags, or list the file in ${manualTestsFile} and say how to run them`;

describe("every test file runs in CI or is a listed manual tool (AL-3537)", () => {
  it("holds for this repository", () => {
    expect(testRunnerProblems(tracked, readTracked)).toEqual([]);
  });

  it.each([
    "tests/e2e/stray.spec.ts",
    "tests/e2e/development-smoke/stray.spec.ts",
    "tests/e2e/stray.smoke.spec.ts",
    "packages/ui/stray.test.tsx",
    "tests/integration/stray.test.ts",
    "packages/api/stray.oracle.ts",
    "packages/api/src/tests/oracles/stray.oracle.ts",
    "tests/unit/acceptance/issue-1/stray.postgrest.test.ts",
    "tests/unit/stray.localstack.test.ts",
    "packages/api/tests/unit/stray.realstack.test.ts",
    "packages/api/tests/unit/stray.stripe-live.test.ts",
  ])("reports %s, which no runner collects", (stray) => {
    expect(
      reported(
        testRunnerProblems([...tracked, stray], (file) =>
          file === stray ? "" : readTracked(file),
        ),
      ),
    ).toEqual([stray]);
  });

  it("reports a tagged spec that the project of the tag's CI step ignores", () => {
    const stray = "tests/e2e/n2-on-stray.spec.ts";

    expect(
      reported(
        testRunnerProblems([...tracked, stray], (file) =>
          file === stray ? 'test("@cms opens", run);' : readTracked(file),
        ),
      ),
    ).toEqual([stray]);
  });

  it("does not count a spec that a runner's own configuration ignores", () => {
    const tree = (settings: string) => ({
      "playwright.shop.config.ts": `testDir: "./tests/e2e",\n${settings}`,
      ".github/workflows/ci.yml": workflow(
        "node cli.js test -c playwright.shop.config.ts",
      ),
      [SPEC]: "",
    });

    expect(problemsOf(tree('testMatch: ["**/checkout.spec.ts"],'))).toEqual([]);
    expect(problemsOf(tree('testIgnore: ["**/checkout.spec.ts"],'))).toEqual([
      UNRUN,
    ]);
  });

  it.each([
    ["api-contract.yml", "tests/integration/api-contract/live-stack.test.ts"],
    ["local-supabase.yml", "tests/e2e/auth-session-cookie.spec.ts"],
    ["local-supabase.yml", "tests/e2e/public-release.spec.ts"],
    ["local-supabase.yml", "tests/e2e/guest-giving.spec.ts"],
    ["ci-integration.yml and ci.yml", "tests/e2e/cms-publish-flow.spec.ts"],
    ["ci-integration.yml", "tests/e2e/upload-crop.spec.ts"],
    [
      "qa-smoke-preview-deploy.yml",
      "tests/e2e/development-smoke/donor.smoke.spec.ts",
    ],
  ])("reads the runner that %s starts for %s", (files, test) => {
    const workflows = new Set(
      files.split(" and ").map((file) => `.github/workflows/${file}`),
    );

    const without = testRunnerProblems(tracked, (name) =>
      workflows.has(name) ? "" : readTracked(name),
    );

    expect(reported(without)).toContain(test);
  });

  it("follows a CI step through a package script, a script file and that runner's own configuration", () => {
    const tree = {
      "package.json": JSON.stringify({
        scripts: { "test:mail": "node scripts/e2e/run-mail.mjs" },
      }),
      "scripts/e2e/run-mail.mjs": 'spawn(["-c", "playwright.mail.config.ts"]);',
      "playwright.mail.config.ts":
        'testDir: "./tests/e2e",\ntestMatch: ["**/checkout.spec.ts"],',
      [SPEC]: "",
    };

    expect(problemsOf(tree)).toEqual([UNRUN]);
    expect(
      problemsOf({
        ...tree,
        ".github/workflows/ci.yml": workflow("bun run test:mail"),
      }),
    ).toEqual([]);
  });

  it("counts only the specs with a test that carries the tag a CI step asks for and none it leaves out", () => {
    const tree = (spec: string) => ({
      "package.json": JSON.stringify({
        scripts: { "test:shop": `node cli.js test ${SPEC}` },
      }),
      ".github/workflows/ci.yml": workflow(
        String.raw`bun run test:shop --grep "@layout" --grep-invert "@manual|@layout-local|refund\.spec"`,
      ),
      [SPEC]: spec,
    });

    expect(problemsOf(tree('test("@layout fits")'))).toEqual([]);
    expect(
      problemsOf(tree('test("@layout fits")\ntest("@layout @manual prints")')),
    ).toEqual([PARTLY_RUN]);

    for (const spec of [
      'test("pays")',
      'test("@layout @manual prints")',
      'test("@layout-local fits")',
    ]) {
      expect(problemsOf(tree(spec)), spec).toEqual([UNRUN]);
    }
  });

  it.each([
    [
      "every test in a tagged group is left out",
      'test.describe("@layout checkout", () => {\n  test("@manual prints", run);\n});',
      UNRUN,
    ],
    [
      "a second group has no tag",
      'test.describe("@layout checkout", () => {\n  test("fits", run);\n});\ntest.describe("refunds", () => {\n  test("pays", run);\n});',
      PARTLY_RUN,
    ],
    [
      "only other code names the tag",
      'const tag = "@layout"; // @layout\ntest("pays", run);',
      UNRUN,
    ],
  ])(
    "sees that a step's filter skips tests when %s",
    (_label, spec, problem) => {
      expect(
        problemsOf({
          ".github/workflows/ci.yml": workflow(
            `node cli.js test ${SPEC} --grep "@layout" --grep-invert @manual`,
          ),
          [SPEC]: spec,
        }),
      ).toEqual([problem]);
    },
  );

  it("reads a filter that is a plain word, and a tag on a line of its own", () => {
    const tree = (spec: string) => ({
      ".github/workflows/ci.yml": workflow(
        `node cli.js test ${SPEC} --grep smoke`,
      ),
      [SPEC]: spec,
    });

    expect(problemsOf(tree('test("pays", run);'))).toEqual([UNRUN]);
    expect(
      problemsOf(
        tree('test(\n  "pays",\n  { tag: "@smoke" },\n  async () => {},\n);'),
      ),
    ).toEqual([]);
  });

  it("asks who runs the rest when a CI step picks only some tests of a file by their tag", () => {
    const tree = {
      ".github/workflows/ci.yml": workflow(
        `node cli.js test ${SPEC} --grep "@layout"`,
      ),
      [SPEC]: 'test("fits", { tag: "@layout" })\ntest("pays")',
    };

    expect(problemsOf(tree)).toEqual([PARTLY_RUN]);
    expect(
      problemsOf({
        ...tree,
        [SPEC]: `// @layout: the phone cases\n${tree[SPEC]}`,
      }),
      "a comment that names the tag runs nothing",
    ).toEqual(problemsOf(tree));
    expect(
      problemsOf({
        ...tree,
        [manualTestsFile]: JSON.stringify({
          [SPEC]: "Run it by path when checkout changes",
        }),
      }),
    ).toEqual([]);
    expect(
      problemsOf({
        ...tree,
        [SPEC]:
          'test.describe("@layout checkout", () => {\n  test("fits")\n  test("pays")',
      }),
    ).toEqual([]);
  });

  it("sees each test that every CI step leaves out, and none that another step runs", () => {
    const tree = (spec: string, more = "") => ({
      ".github/workflows/ci.yml": `${workflow(
        `node cli.js test ${SPEC} --grep-invert "@manual"`,
      )}${more}`,
      [SPEC]: spec,
    });

    const both = 'test("@manual pays")\ntest("fits")';

    expect(problemsOf(tree('test("@manual pays")'))).toEqual([UNRUN]);
    expect(problemsOf(tree(both))).toEqual([PARTLY_RUN]);
    expect(
      problemsOf(
        tree(both, `      - run: node cli.js test ${SPEC} --grep @manual\n`),
      ),
    ).toEqual([]);
  });

  it.each([
    ["a comment", workflow(`|\n          # ${SPEC}\n          true`)],
    [
      "a job that waits for a repository variable",
      workflow(
        `node cli.js test ${SPEC}`,
        "    if: >-\n      vars.PILOT == '1' &&\n      github.event_name == 'push'\n",
      ),
    ],
    [
      "a job switched off",
      workflow(`node cli.js test ${SPEC}`, "    if: false\n"),
    ],
  ])("does not count %s as a runner", (_label, text) => {
    expect(
      problemsOf({ ".github/workflows/ci.yml": text, [SPEC]: "" }),
    ).toEqual([UNRUN]);
  });

  it("judges each job alone: one that waits for a repository variable hides no other", () => {
    const pilot = workflow("true", "    if: vars.PILOT == '1'\n");

    expect(
      problemsOf({
        ".github/workflows/ci.yml": `${pilot}  checks:\n    steps:\n      - run: node cli.js test ${SPEC}\n`,
        [SPEC]: "",
      }),
    ).toEqual([]);
  });

  it("keeps the manual list true: a gone test and one CI runs are both reported", () => {
    const listed = {
      [manualTestsFile]: JSON.stringify({
        [SPEC]: "Run it by path when checkout changes",
      }),
    };

    expect(problemsOf({ ...listed, [SPEC]: "" })).toEqual([]);
    expect(problemsOf(listed)).toEqual([
      `${SPEC}: ${manualTestsFile} lists it, but no such test exists`,
    ]);
    expect(
      problemsOf({
        ...listed,
        [SPEC]: "",
        ".github/workflows/ci.yml": workflow(`node cli.js test ${SPEC}`),
      }),
    ).toEqual([`${SPEC}: CI runs it, so take it off ${manualTestsFile}`]);
  });
});
