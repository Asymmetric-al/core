import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  manualTestsFile,
  skippedTestProblems,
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

const readFiles = new Map<string, string>();

function readTracked(file: string) {
  const text =
    readFiles.get(file) ?? readFileSync(path.join(root, file), "utf-8");

  readFiles.set(file, text);

  return text;
}

const reported = (problems: readonly string[]) =>
  problems.map((problem) => problem.slice(0, problem.indexOf(":")));

type Check = typeof testRunnerProblems;

function check(problems: Check, tree: Record<string, string>) {
  const files = new Map(
    Object.entries({
      "package.json": JSON.stringify({ scripts: {} }),
      [manualTestsFile]: "{}",
      ...tree,
    }),
  );

  return problems([...files.keys()], (file) => files.get(file) ?? "");
}

const problemsOf = (tree: Record<string, string>) =>
  check(testRunnerProblems, tree);

const skipsOf = (tree: Record<string, string>) =>
  check(skippedTestProblems, tree);

const workflow = (run: string, gate = "") =>
  `jobs:\n  browser:\n${gate}    steps:\n      - run: ${run}\n`;

const SPEC = "tests/e2e/checkout.spec.ts";
const UNRUN = `${SPEC}: no CI job runs this test. Move a unit test to a folder that vitest.config.mts collects, such as tests/unit. Name any other test in full in the command, script or Playwright config its CI step uses, or list it with a reason in ${manualTestsFile}`;
const PARTLY_RUN = `${SPEC}: CI runs only some of these tests, because of the tags its steps ask for or leave out. Change the tags, or list the file in ${manualTestsFile} and say how to run them`;

describe("every test file runs in CI or is a listed manual tool (AL-3537)", () => {
  it("holds for this repository", () => {
    expect(testRunnerProblems(tracked, readTracked)).toEqual([]);
  });

  it("resolves identical specs against their own relative helpers", () => {
    const other = "tests/e2e/other/checkout.spec.ts";

    const spec =
      'import { live } from "./helper";\ntest("@quick opens", run);\nlive("pays", run);';

    expect(
      problemsOf({
        ".github/workflows/ci.yml": workflow(
          "node cli.js test **/checkout.spec.ts --grep @quick",
        ),
        [SPEC]: spec,
        "tests/e2e/helper.ts": "export const live = another;",
        [other]: spec,
        "tests/e2e/other/helper.ts": "export const live = test;",
      }),
    ).toEqual([PARTLY_RUN.replace(SPEC, other)]);
  });

  it("matches brace patterns in CI commands and manual entries", () => {
    const glob = "tests/e2e/{basket,checkout}.spec.ts";

    expect(
      problemsOf({
        ".github/workflows/ci.yml": workflow(`node cli.js test ${glob}`),
        [SPEC]: "",
      }),
    ).toEqual([]);
    expect(
      problemsOf({
        [manualTestsFile]: JSON.stringify({
          [glob]: "Run locally when the checkout flow changes",
        }),
        [SPEC]: "",
      }),
    ).toEqual([]);
  });

  it("lets Node normalize parent segments in manual patterns", () => {
    expect(
      problemsOf({
        [manualTestsFile]: JSON.stringify({
          [`${SPEC}/tmp/..`]: "Run locally when the checkout flow changes",
        }),
        [SPEC]: "",
      }),
    ).toEqual([]);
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

  it("takes a mark on every test of a file for no test of its own", () => {
    const smoke = workflow(`node cli.js test ${SPEC} --grep @smoke`);

    const marked = (mark: string) => ({
      ".github/workflows/ci.yml": smoke,
      [SPEC]: `${mark}\ntest("@smoke pays", run);`,
    });

    for (const mark of [
      "test.slow();",
      'test.slow(({ isMobile }) => isMobile, "Phones are slow");',
      'test.slow(isPhone, "Phones are slow");',
      'test.fail(({ isMobile }) => isMobile, "Broken on phones");',
      'test.fail(isPhone, "Broken on phones");',
    ]) {
      expect(problemsOf(marked(mark)), mark).toEqual([]);
    }

    expect(problemsOf(marked('test.fail("refunds", run);'))).toEqual([
      PARTLY_RUN,
    ]);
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

  const RUN = `node cli.js test ${SPEC}`;

  const HAND_JOB = workflow(
    RUN,
    "    if: github.event_name == 'workflow_dispatch'\n",
  );

  it.each([
    ["a job for hand starts", HAND_JOB],
    [
      "a job whose hand start also asks for an input",
      workflow(
        RUN,
        "    if: >-\n      github.event_name == 'workflow_dispatch' &&\n      inputs.browser == 'yes'\n",
      ),
    ],
    [
      "a workflow with no other trigger",
      `on:\n  workflow_dispatch:\n    inputs:\n      push:\n        type: string\n\n${workflow(RUN)}`,
    ],
    ["the short form of that", `on: workflow_dispatch\n${workflow(RUN)}`],
    ["its list form", `on: [workflow_dispatch]\n${workflow(RUN)}`],
    [
      "a workflow whose only trigger describes its input with commas",
      `on:\n  workflow_dispatch:\n    inputs:\n      proof:\n        description: "Run a proof, then inspect it, push"\n\n${workflow(RUN)}`,
    ],
    [
      "a hand start that asks for one of two inputs",
      workflow(
        RUN,
        "    if: github.event_name == 'workflow_dispatch' && (inputs.browser || inputs.all)\n",
      ),
    ],
    [
      "a hand start on either of two branches",
      workflow(
        RUN,
        `    if: \${{ !(github.event_name != 'workflow_dispatch') && (github.ref_name == 'develop' || github.ref_name == 'production') }}\n`,
      ),
    ],
  ])("does not count %s, which nobody may ever start", (_label, file) => {
    expect(
      problemsOf({ ".github/workflows/ci.yml": file, [SPEC]: "" }),
    ).toEqual([UNRUN]);
  });

  it.each([
    [
      "a push",
      workflow(
        RUN,
        "    if: github.event_name == 'workflow_dispatch' || github.event_name == 'push'\n",
      ),
    ],
    [
      "a pull request into production",
      workflow(
        RUN,
        "    if: >-\n      github.event_name == 'workflow_dispatch' ||\n      (github.event_name == 'pull_request' && github.base_ref == 'production')\n",
      ),
    ],
    [
      "every event but one",
      workflow(RUN, "    if: github.event_name != 'merge_group'\n"),
    ],
    [
      "every event but the hand start",
      workflow(RUN, "    if: github.event_name != 'workflow_dispatch'\n"),
    ],
    [
      "every event but the hand start, said the other way round,",
      workflow(
        RUN,
        "    if: \"!(github.event_name == 'workflow_dispatch')\"\n",
      ),
    ],
    ...["'1' == 1", "true == 1", "null == 0", "!('1' != 1)"].map((equal) => [
      `a condition that GitHub converts to numbers (${equal})`,
      workflow(
        RUN,
        `    if: github.event_name == 'workflow_dispatch' || ${equal}\n`,
      ),
    ]),
    [
      "a label",
      workflow(
        RUN,
        "    if: contains(github.event.pull_request.labels.*.name, 'browser') || github.event_name == 'workflow_dispatch'\n",
      ),
    ],
    [
      "a push in a list of triggers",
      `on: [workflow_dispatch, push]\n${workflow(RUN)}`,
    ],
    [
      "a push in a list of triggers on lines of its own",
      `on:\n  - workflow_dispatch\n  - push\n\n${workflow(RUN)}`,
    ],
    [
      "a schedule beside the hand start",
      `on:\n  workflow_dispatch:\n  schedule:\n    - cron: "0 5 * * *"\n\n${workflow(RUN)}`,
    ],
  ])("counts a job that %s also starts", (_label, file) => {
    expect(
      problemsOf({ ".github/workflows/ci.yml": file, [SPEC]: "" }),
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

const skipped = (file: string, line: number, count: number, unset = "") =>
  `${file}:${line}: every CI run skips ${count === 1 ? "a test" : `${count} tests`} here${unset && `, because no CI run that picks the file up sets ${unset}`}. Let a CI job run it, or put @manual in its title and say in ${manualTestsFile} how to run it`;

const STEP = workflow(`node cli.js test ${SPEC}`);

const withSpec = (spec: string, step = STEP) => ({
  ".github/workflows/ci.yml": step,
  [SPEC]: spec,
});

describe("a test that every CI run skips is reported (AL-3618)", () => {
  it("holds for this repository", () => {
    expect(skippedTestProblems(tracked, readTracked)).toEqual([]);
  }, 240_000);

  it("reads a collected test without skips or manual cases only once", () => {
    const files = new Map([
      ["package.json", JSON.stringify({ scripts: {} })],
      [".github/workflows/ci.yml", STEP],
      [SPEC, 'test("pays", () => expect(true).toBe(true));'],
    ]);

    let reads = 0;

    expect(
      skippedTestProblems([...files.keys()], (file) => {
        if (file === SPEC) {
          reads += 1;
        }

        return files.get(file) ?? "";
      }),
    ).toEqual([]);
    expect(reads).toBe(1);
  });

  it.each(["--grep", "--grep-invert"])(
    "still rejects invalid %s on an ordinary case with multiple runs",
    (option) => {
      const steps = `${STEP}      - run: node cli.js test ${SPEC} ${option} "["\n`;

      expect(() => skipsOf(withSpec('test("pays", run);', steps))).toThrow(
        SyntaxError,
      );
    },
  );

  it.each([
    ['test("pays", () => test.s\\u006bip());', 1],
    ['test.beforeEach(() => test.f\\u0069xme());\ntest("pays", run);', 1],
  ])("recognizes escaped identifiers in %s", (spec, line) => {
    expect(skipsOf(withSpec(spec))).toEqual([skipped(SPEC, line, 1)]);
  });

  it.each([
    [
      "a case",
      'test("pays", () => {\n  test.skip(process.env.PROOF !== "1", "opt-in");\n});',
      skipped(SPEC, 2, 1, "PROOF"),
    ],
    [
      "a group, and not the case beside it",
      'test("opens", run);\ntest.describe("refunds", () => {\n  test.skip(!process.env.PROOF, "opt-in");\n  test("pays", run);\n  test("prints", run);\n});',
      skipped(SPEC, 3, 2, "PROOF"),
    ],
    [
      "a whole file, from a hook",
      'const PROOF = process.env.PROOF ?? null;\nconst ready = PROOF !== null;\ntest.beforeEach(() => {\n  test.skip(!ready, "opt-in");\n});\ntest("pays", run);',
      skipped(SPEC, 4, 1, "PROOF"),
    ],
    [
      "a skip inside a condition",
      'const { PROOF } = process.env;\ntest("pays", () => {\n  if (!PROOF) {\n    test.skip(true, "opt-in");\n  }\n});',
      skipped(SPEC, 4, 1, "PROOF"),
    ],
    [
      "a function that answers from a setting",
      'function ready() {\n  return process.env.PROOF === "1";\n}\ntest.skip(!ready(), "opt-in");\ntest("pays", run);',
      skipped(SPEC, 4, 1, "PROOF"),
    ],
    [
      "a skip for CI itself",
      'test("pays", () => {\n  test.skip(!!process.env.CI, "flaky");\n});',
      skipped(SPEC, 2, 1),
    ],
    [
      "a skip with no condition",
      'test.skip("pays", run);',
      skipped(SPEC, 1, 1),
    ],
    [
      "a case marked to be fixed",
      'test.fixme("pays", run);',
      skipped(SPEC, 1, 1),
    ],
    [
      "a case that only a setting adds",
      'if (process.env.PROOF) {\n  test("pays", run);\n}',
      skipped(SPEC, 1, 1, "PROOF"),
    ],
    [
      "a list of settings that must all be there",
      'const missing = ["PROOF"].filter((name) => !process.env[name]);\ntest.skip(missing.length > 0, "opt-in");\ntest("pays", run);',
      skipped(SPEC, 2, 1, "PROOF"),
    ],
    [
      "a group switched off",
      'test.describe.skip("refunds", () => {\n  test("pays", run);\n});',
      skipped(SPEC, 1, 1),
    ],
    [
      "a case that a setting adds after other work",
      'if (process.env.PROOF) {\n  const n = 1;\n  test("pays", run);\n}',
      skipped(SPEC, 1, 1, "PROOF"),
    ],
    [
      "a group that ends early without a setting",
      'test.describe("refunds", () => {\n  if (!process.env.PROOF) {\n    return;\n  }\n  test("pays", run);\n});',
      skipped(SPEC, 2, 1, "PROOF"),
    ],
    [
      "a group that ends early in the other branch",
      'test.describe("refunds", () => {\n  if (process.env.PROOF) {\n    prepare();\n  } else {\n    return;\n  }\n  test("pays", run);\n});',
      skipped(SPEC, 2, 1, "PROOF"),
    ],
    [
      "a skip after a way out that no CI run takes",
      'test("pays", () => {\n  if (process.env.PROOF) {\n    for (const step of steps) {\n      return;\n    }\n  }\n  test.skip(true, "opt-in");\n});',
      skipped(SPEC, 7, 1, "PROOF"),
    ],
    [
      "a skip after a function that returns",
      'test("pays", () => {\n  const total = () => {\n    return 1;\n  };\n  test.skip(true, "opt-in");\n});',
      skipped(SPEC, 5, 1),
    ],
    [
      "a list that the file only reads",
      'const NAMES = ["PROOF"];\nconst missing = NAMES.filter((name) => !process.env[name]);\nfor (const name of missing) {\n  console.log(name, missing[0], [...missing]);\n}\ntest.skip(missing.length > 0, missing.join(", "));\ntest("pays", run);',
      skipped(SPEC, 6, 1, "PROOF"),
    ],
    [
      "a setting that may be null",
      'const proof = (process.env.PROOF ?? null)?.trim();\ntest.skip(!proof, "opt-in");\ntest("pays", run);',
      skipped(SPEC, 2, 1, "PROOF"),
    ],
  ])("reports %s", (_label, spec, problem) => {
    expect(skipsOf(withSpec(spec))).toEqual([problem]);
  });

  it("reports a case whose runner another file chooses", () => {
    expect(
      skipsOf({
        ...withSpec(
          'import { live } from "./helpers/live";\nlive("pays", run);',
        ),
        "tests/e2e/helpers/live.ts":
          "export const live = process.env.PROOF ? test : test.skip;",
      }),
    ).toEqual([skipped(SPEC, 2, 1, "PROOF")]);
  });

  it.each([
    ["a loop", "for (const step of steps) {\n    if (step.done) return;\n  }"],
    ["an endless loop", "while (true) {\n    if (done()) return;\n  }"],
    [
      "a nested condition",
      "if (process.env.CI) {\n    if (done()) {\n      return;\n    }\n  }",
    ],
    [
      "the other branch",
      "if (!done()) {\n    prepare();\n  } else {\n    return;\n  }",
    ],
    [
      "the other branch of a setting",
      "if (process.env.PROOF) {\n    prepare();\n  } else {\n    return;\n  }",
    ],
    ["a try", "try {\n    link();\n    return;\n  } catch {}"],
    [
      "a catch",
      "try {\n    link();\n  } catch (error) {\n    throw error;\n  }",
    ],
    [
      "a switch",
      'switch (surface()) {\n    case "admin":\n      return;\n    default:\n  }',
    ],
    ["a block of its own", "{\n    if (done()) return;\n  }"],
  ])(
    "leaves a skip alone that %s may leave the test before",
    (_label, wayOut) => {
      const rest = `${wayOut}\n  test.skip(true, "Nothing to do");`;

      expect(skipsOf(withSpec(`test("pays", () => {\n  ${rest}\n});`))).toEqual(
        [],
      );
      expect(
        skipsOf(
          withSpec(
            `test.describe("refunds", () => {\n  test("opens", run);\n  ${rest}\n});`,
          ),
        ),
      ).toEqual([]);
    },
  );

  it.each([
    [
      "a try whose error is caught",
      "try {\n  link();\n  SKIP;\n} catch {\n  prepare();\n}",
    ],
    ["a loop that may not start", "for (const step of steps) {\n  SKIP;\n}"],
    ["the right side of a condition", "isPhone() && SKIP;"],
    ["one side of a choice", "isPhone() ? SKIP : prepare();"],
    ["a switch", 'switch (surface()) {\n  case "admin":\n    SKIP;\n}'],
  ])("leaves a skip in %s alone", (_label, code) => {
    const statement = code.replace("SKIP", 'test.skip(true, "Not here")');

    expect(
      skipsOf(withSpec(`test("pays", () => {\n${statement}\n});`)),
    ).toEqual([]);
    expect(skipsOf(withSpec(`${statement}\ntest("pays", run);`))).toEqual([]);
  });

  it.each([
    ["adds to", 'files.push("a");'],
    ["adds to the front of", 'files.unshift("a");'],
    ["splices", 'files.splice(0, 0, "a");'],
    ["fills by index", 'files[0] = "a";'],
    ["resizes", "files.length = 1;"],
    ["passes to a function", "collect(directory, files);"],
    ["gives another name", 'const same = files;\nsame.push("a");'],
    ["adds to in a hook", 'test.beforeAll(() => {\n  files.push("a");\n});'],
  ])("does not trust the first value of a list the file %s", (_label, line) => {
    expect(
      skipsOf(
        withSpec(
          `const files: string[] = [];\n${line}\ntest.skip(files.length === 0, "No files");\ntest("pays", run);`,
        ),
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "adds to its own list",
      'function ready() {\n  const values = [];\n  values.push("ready");\n  return values.length > 0;\n}',
    ],
    [
      "gives its input another value",
      "function ready(value = undefined) {\n  value = surface();\n  return value;\n}",
    ],
    [
      "has an input with a value of its own",
      'function ready(value = "yes") {\n  return Boolean(value);\n}',
    ],
    [
      "takes any number of inputs",
      "function ready(...values) {\n  return values.length === 1;\n}",
    ],
    [
      "gets another body later",
      "let ready = () => false;\nready = () => true;",
    ],
  ])("does not trust a helper that %s", (_label, helper) => {
    expect(
      skipsOf(
        withSpec(
          `${helper}\ntest.skip(!ready(undefined), "opt-in");\ntest("pays", run);`,
        ),
      ),
    ).toEqual([]);
  });

  it("does not trust an imported list that the file adds to", () => {
    const tree = (line: string) => ({
      ...withSpec(
        `import { files as found } from "./helpers/files";\n${line}\ntest.skip(found.length === 0, "No files");\ntest("pays", run);`,
      ),
      "tests/e2e/helpers/files.ts": "export const files: string[] = [];",
    });

    expect(skipsOf(tree('found.push("a");'))).toEqual([]);
    expect(skipsOf(tree("console.log(found.length);"))).toEqual([
      skipped(SPEC, 3, 1),
    ]);
  });

  it.each([
    'process.env.PROOF ??= "1";',
    'process.env.PROOF ||= "1";',
    'process.env["PROOF"] = "1";',
    'vi.stubEnv("PROOF", "1");',
  ])("leaves a test alone whose file sets its setting: %s", (line) => {
    expect(
      skipsOf(
        withSpec(
          `${line}\ntest.skip(!process.env.PROOF, "opt-in");\ntest("pays", run);`,
        ),
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "the Playwright project",
      'test.beforeEach(() => {\n  test.skip(test.info().project.name !== "phone", "Phones only");\n});\ntest("pays", run);',
    ],
    [
      "the app under test",
      'test("pays", () => {\n  test.skip(surface() !== "admin", "Mission Control only");\n});',
    ],
    [
      "an answer the running app gives",
      'test("pays", async ({ request }) => {\n  const answer = await request.get("/ready");\n  test.skip(!answer.ok(), "Not ready");\n});',
    ],
    [
      "a fixture Playwright passes in",
      'test.skip(({ isMobile }) => isMobile, "Desktops only");\ntest("pays", run);',
    ],
    [
      "a caught error",
      'test("pays", () => {\n  try {\n    link();\n  } catch {\n    test.skip(true, "This user cannot link files");\n  }\n});',
    ],
    [
      "a setting CI always has",
      'test("pays", () => {\n  test.skip(!process.env.CI, "CI only");\n});',
    ],
  ])("leaves a skip that depends on %s alone", (_label, spec) => {
    expect(skipsOf(withSpec(spec))).toEqual([]);
  });

  const optIn =
    'import { ready } from "./helpers/proof";\ntest.skip(!ready, "opt-in");\ntest("pays", run);';

  const proof = {
    "tests/e2e/helpers/proof.ts": 'export { ready } from "./proof-settings";',
    "tests/e2e/helpers/proof-settings.ts":
      'export const ready = process.env.PROOF === "1";',
  };

  it("follows a condition into the helper that holds it", () => {
    expect(skipsOf({ ...proof, ...withSpec(optIn) })).toEqual([
      skipped(SPEC, 2, 1, "PROOF"),
    ]);
  });

  it("follows a condition past helpers that export from each other", () => {
    expect(
      skipsOf({
        ...withSpec(optIn),
        "tests/e2e/helpers/proof.ts": 'export * from "./proof-more";',
        "tests/e2e/helpers/proof-more.ts":
          'export * from "./proof";\nexport * from "./proof-settings";',
        "tests/e2e/helpers/proof-settings.ts":
          proof["tests/e2e/helpers/proof-settings.ts"],
      }),
    ).toEqual([skipped(SPEC, 2, 1, "PROOF")]);
  });

  it.each([
    [
      "its step",
      {
        ".github/workflows/ci.yml": `${STEP}        env:\n          PROOF: "1"\n`,
      },
    ],
    [
      "its job",
      {
        ".github/workflows/ci.yml": STEP.replace(
          "    steps:",
          '    env:\n      PROOF: "1"\n    steps:',
        ),
      },
    ],
    [
      "its workflow",
      { ".github/workflows/ci.yml": `env:\n  PROOF: "1"\n${STEP}` },
    ],
    [
      "its command",
      {
        ".github/workflows/ci.yml": workflow(
          `PROOF=1 node cli.js test ${SPEC}`,
        ),
      },
    ],
    [
      "an earlier step of its job",
      {
        ".github/workflows/ci.yml": STEP.replace(
          "    steps:\n",
          '    steps:\n      - run: echo "PROOF=1" >> "$GITHUB_ENV"\n',
        ),
      },
    ],
    [
      "the script it starts",
      {
        ".github/workflows/ci.yml": workflow("bash scripts/e2e/proof.sh"),
        "scripts/e2e/proof.sh": `export PROOF=1\nnode cli.js test ${SPEC}\n`,
      },
    ],
    [
      "a module of the script it starts",
      {
        ".github/workflows/ci.yml": workflow("node scripts/e2e/proof.mjs"),
        "scripts/e2e/proof.mjs": `import { env } from "./env.mjs";\nspawn(["${SPEC}"], { env });\n`,
        "scripts/e2e/env.mjs": 'export const env = { PROOF: "1" };\n',
      },
    ],
  ])(
    "leaves a test alone when a CI run gets its setting from %s",
    (_label, run) => {
      expect(skipsOf({ ...proof, ...withSpec(optIn), ...run })).toEqual([]);
    },
  );

  it.each([
    [
      "a script that only reads the setting",
      "if (process.env.PROOF) report();",
    ],
    ["a comment that names it", "// PROOF=1 runs the opt-in cases"],
  ])("does not count %s as setting it", (_label, line) => {
    expect(
      skipsOf({
        ...proof,
        ...withSpec(optIn, workflow("node scripts/e2e/proof.mjs")),
        "scripts/e2e/proof.mjs": `${line}\nspawn(["${SPEC}"]);\n`,
      }),
    ).toEqual([skipped(SPEC, 2, 1, "PROOF")]);
  });

  it.each([
    ['process.env.PROOF || "fallback"', 'value === "fallback"'],
    ['process.env.PROOF || "fallback"', 'value !== "live"'],
    ["process.env.PROOF || true", "value === true"],
    ['process.env.PROOF && ""', 'value === ""'],
    ["process.env.PROOF && null", "value === null"],
    ['process.env.PROOF && ""', 'value?.trim() === ""'],
    ["process.env.PROOF && null", '(value ?? "none") === "none"'],
    ['process.env.PROOF || ["a"]', "value.length === 1"],
  ])(
    "does not take one side of %s for its value when CI sets the setting: %s",
    (value, condition) => {
      const spec = `const value = ${value};\ntest.skip(${condition}, "opt-in");\ntest("pays", run);`;

      expect(
        skipsOf(withSpec(spec, `${STEP}        env:\n          PROOF: "1"\n`)),
      ).toEqual([]);
    },
  );

  it.each([
    'process.env.PROOF || "always"',
    '!(process.env.PROOF && "")',
    '(process.env.PROOF || "always") ?? false',
    '(process.env.PROOF || "always") && true',
  ])("reports a skip that holds whatever CI sets: %s", (condition) => {
    const spec = `test.skip(${condition}, "off");\ntest("pays", run);`;

    expect(
      skipsOf(withSpec(spec, `${STEP}        env:\n          PROOF: "1"\n`)),
    ).toEqual([skipped(SPEC, 1, 1)]);
  });

  it.each([
    'test.skip(["a"].includes("a", 1), "off");\ntest("pays", run);',
    'test.skip("1" != 1, "off");\ntest("pays", run);',
    'test.skip(!("1" == 1), "off");\ntest("pays", run);',
    'let live = test.skip;\nlive = test;\nlive("pays", run);',
  ])("leaves a test alone that runs in CI: %s", (spec) => {
    expect(skipsOf(withSpec(spec))).toEqual([]);
  });

  it("does not follow a runner that its helper changes later", () => {
    const tree = (helper: string) => ({
      ...withSpec('import { live } from "./helpers/live";\nlive("pays", run);'),
      "tests/e2e/helpers/live.ts": helper,
    });

    expect(skipsOf(tree("export let live = test.skip;\nlive = test;"))).toEqual(
      [],
    );
    expect(skipsOf(tree("export let live = test.skip;"))).toEqual([
      skipped(SPEC, 2, 1),
    ]);
  });

  it.each([
    ['test.skip(["a"].includes("a"), "off");\ntest("pays", run);', 1],
    ['test.skip(process.env.CI != null, "off");\ntest("pays", run);', 1],
    ['test.skip("1" != "2", "off");\ntest("pays", run);', 1],
    ['const live = test.skip;\nlive("pays", run);', 2],
  ])("reports a test that no CI run runs: %s", (spec, line) => {
    expect(skipsOf(withSpec(spec))).toEqual([skipped(SPEC, line, 1)]);
  });

  it("reports a loose comparison with a setting that CI does not have", () => {
    expect(
      skipsOf(
        withSpec(
          'test.skip(process.env.PROOF != "1", "opt-in");\ntest("pays", run);',
        ),
      ),
    ).toEqual([skipped(SPEC, 1, 1, "PROOF")]);
  });

  it("does not count a setting that only a later step of its job passes on", () => {
    expect(
      skipsOf({
        ...proof,
        ...withSpec(
          optIn,
          `${STEP}      - run: echo "PROOF=1" >> "$GITHUB_ENV"\n`,
        ),
      }),
    ).toEqual([skipped(SPEC, 2, 1, "PROOF")]);
  });

  it("does not count a setting that only another CI run of other tests has", () => {
    const other = `  other:\n    steps:\n      - run: node cli.js test tests/e2e/refund.spec.ts\n        env:\n          PROOF: "1"\n`;

    expect(
      skipsOf({
        ...proof,
        ...withSpec(optIn, STEP + other),
        "tests/e2e/refund.spec.ts": 'test("refunds", run);',
      }),
    ).toEqual([skipped(SPEC, 2, 1, "PROOF")]);
    expect(
      skipsOf({
        ...proof,
        ...withSpec(optIn, STEP + other.replace("refund", "checkout")),
      }),
    ).toEqual([]);
  });

  it("does not count a run that only starts by hand", () => {
    const guarded =
      'test.skip(!process.env.PROOF, "opt-in");\ntest("pays", run);';

    const proofJob = (gate: string) =>
      `${STEP}  proof:\n    if: ${gate}\n    steps:\n      - run: PROOF=1 node cli.js test ${SPEC}\n`;

    expect(
      skipsOf(
        withSpec(guarded, proofJob("github.event_name == 'workflow_dispatch'")),
      ),
    ).toEqual([skipped(SPEC, 1, 1, "PROOF")]);
    expect(
      skipsOf(
        withSpec(guarded, proofJob("github.ref == 'refs/heads/production'")),
      ),
    ).toEqual([]);
  });

  it("asks for the manual tag in the title of each such test, also in a listed file", () => {
    const listed = {
      [manualTestsFile]: JSON.stringify({
        [SPEC]: "Run it by path when checkout changes",
      }),
    };

    const marked =
      'test.describe("@manual refunds", () => {\n  test.skip(!process.env.PROOF, "opt-in");\n  test("pays", run);\n});\ntest("opens", run);\n';

    expect(skipsOf({ ...listed, ...withSpec(marked) })).toEqual([]);
    expect(problemsOf({ ...listed, ...withSpec(marked) })).toEqual([]);
    expect(problemsOf(withSpec(marked))).toEqual([PARTLY_RUN]);
    expect(
      skipsOf({
        ...listed,
        ...withSpec(`${marked}test.skip("prints", run);\n`),
      }),
    ).toEqual([skipped(SPEC, 6, 1)]);
  });

  it("lists only a file's tests with the manual tag, and still asks who runs the rest", () => {
    const listed = {
      [manualTestsFile]: JSON.stringify({
        [`${SPEC} @manual`]: "Run it by path when checkout changes",
      }),
    };

    const both = 'test("@manual pays", run);\ntest("opens", run);';
    const leftOut = `node cli.js test ${SPEC} --grep-invert @manual`;

    expect(problemsOf({ ...listed, ...withSpec(both) })).toEqual([]);
    expect(
      problemsOf({ ...listed, ...withSpec(both, workflow(leftOut)) }),
    ).toEqual([]);
    expect(
      problemsOf({ ...listed, ...withSpec(both, workflow("true")) }),
    ).toEqual([UNRUN]);
    expect(
      problemsOf({ ...listed, ...withSpec('test("opens", run);') }),
    ).toEqual([
      `${SPEC} @manual: ${manualTestsFile} lists it, but no such test exists`,
    ]);
    expect(problemsOf(listed)).toEqual([
      `${SPEC} @manual: ${manualTestsFile} lists it, but no such test exists`,
    ]);
  });

  it("reports a test that CI runs although its title has the manual tag", () => {
    const runs = `${SPEC}: CI runs a test whose title says @manual. Take @manual off the title, or let CI's command leave it out`;

    expect(skipsOf(withSpec('test("@manual pays", run);'))).toEqual([runs]);
    expect(
      skipsOf(
        withSpec(
          'test("@manual pays", run);',
          workflow(`node cli.js test ${SPEC} --grep-invert @manual`),
        ),
      ),
    ).toEqual([]);
  });
});

describe("a Vitest case that every CI run skips is reported (AL-3618)", () => {
  const SUITE =
    "tests/unit/acceptance/issue-1/gifts.realstack.acceptance.test.ts";

  const jobs = `${workflow("bun run test:acceptance")}  database:\n    steps:\n      - env:\n          GIFTS_DATABASE_URL: local\n        run: bun x vitest run tests/unit/acceptance/issue-[0-9]/*.realstack.acceptance.test.ts\n`;

  const harness = {
    "tests/unit/acceptance/issue-1/harness.ts":
      'export const URL = process.env.GIFTS_DATABASE_URL ?? "";\nexport const IN_DATABASE_JOB = process.env.GITHUB_JOB === "database";',
  };

  const suite = (body: string) => ({
    ...harness,
    ".github/workflows/ci.yml": jobs,
    [SUITE]: `import { IN_DATABASE_JOB, URL } from "./harness";\n${body}`,
  });

  it("leaves a database suite and its guard alone: the database job runs the one, and the other fails there when the database is missing", () => {
    expect(
      skipsOf(
        suite(
          'test.runIf(IN_DATABASE_JOB && !URL)("has its database", run);\ndescribe.skipIf(!URL)("gifts", () => {\n  it("saves", run);\n});',
        ),
      ),
    ).toEqual([]);
  });

  it.each([
    [
      "a measurement that no job switches on",
      'const MEASURE = process.env.MEASURE_GIFTS === "1" && !process.env.CI;\ndescribe.runIf(Boolean(URL) && MEASURE)("timing", () => {\n  it("is fast", run);\n});',
      skipped(SUITE, 3, 1, "MEASURE_GIFTS"),
    ],
    [
      "a table of cases behind another service",
      'it.skipIf(![process.env.GIFTS_KEY].some(Boolean)).each([1, 2])("saves %s", run);',
      skipped(SUITE, 2, 1, "GIFTS_KEY"),
    ],
    [
      "a runner chosen by a setting",
      'const live = process.env.GIFTS_KEY ? describe : describe.skip;\nlive("gifts", () => {\n  it("saves", run);\n});',
      skipped(SUITE, 3, 1, "GIFTS_KEY"),
    ],
    [
      "a case that skips itself",
      'it("saves", (context) => {\n  if (!process.env.GIFTS_KEY) {\n    context.skip("no key");\n  }\n});',
      skipped(SUITE, 4, 1, "GIFTS_KEY"),
    ],
  ])("reports %s", (_label, body, problem) => {
    expect(skipsOf(suite(body))).toEqual([problem]);
  });

  it("knows what a suite gets on the local Supabase stack", () => {
    const tree = {
      ...harness,
      ".github/workflows/ci.yml": `${workflow("bun run test:acceptance")}  stack:\n    steps:\n      - run: node scripts/github/run-local-stack-suites.mjs\n`,
      "scripts/github/run-local-stack-suites.mjs":
        'import { profiles } from "./profiles.mjs";\nexport const SUITE_GLOBS = ["**/*.localstack.test.ts"];\n',
      "scripts/github/profiles.mjs":
        'export const profiles = { gifts: ["GIFTS_KEY"] };\n',
      [SUITE]: 'it.skipIf(!process.env.GIFTS_KEY)("saves", run);',
    };

    expect(skipsOf(tree)).toEqual([skipped(SUITE, 1, 1, "GIFTS_KEY")]);
    expect(
      skipsOf({
        ...tree,
        "tests/unit/acceptance/issue-1/local-stack.json": JSON.stringify({
          files: { [path.basename(SUITE)]: "gifts" },
        }),
      }),
    ).toEqual([]);
  });

  it("leaves a case alone that another test starts in a child run", () => {
    const child = 'it.runIf(process.env.IN_CHILD === "1")("reports", run);';

    expect(skipsOf(suite(child))).toEqual([skipped(SUITE, 2, 1, "IN_CHILD")]);
    expect(
      skipsOf({
        ...suite(child),
        "tests/unit/parent.test.ts": `spawn("${path.basename(SUITE)}", {\n  IN_CHILD: "1",\n});`,
      }),
    ).toEqual([]);
    expect(
      skipsOf({
        ...suite(child),
        "tests/unit/other.test.ts": 'spawn("other", {\n  IN_CHILD: "1",\n});',
      }),
    ).toEqual([skipped(SUITE, 2, 1, "IN_CHILD")]);
  });

  it("takes a listed file whose every case has the manual tag as one CI does not run", () => {
    const tree = {
      ...suite(
        'describe.runIf(process.env.MEASURE === "1")("@manual timing", () => {\n  it("is fast", run);\n});',
      ),
      [manualTestsFile]: JSON.stringify({
        [SUITE]: "Set MEASURE=1 and run it by path",
      }),
    };

    expect(skipsOf(tree)).toEqual([]);
    expect(problemsOf(tree)).toEqual([]);
    expect(reported(problemsOf({ ...tree, [manualTestsFile]: "{}" }))).toEqual([
      SUITE,
    ]);
  });
});
