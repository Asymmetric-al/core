import path from "node:path";

import { z } from "zod";

import { inRootVitest, isTestFile } from "./tests-naming-changes.mjs";
import {
  ROOT as LOCAL_STACK_ROOT,
  SUITE_GLOBS,
} from "../github/run-local-stack-suites.mjs";
import {
  ORACLE_DIRECTORY,
  ORACLE_SUFFIX,
  WORKSPACE_PARENTS,
} from "../oracles/lib/oracle-source.mjs";

export const manualTestsFile = "tooling/quality/manual-tests.json";

export const REAL_DATABASE_TEST =
  /^tests\/unit\/.*\.(?:realstack(?:\.acceptance)?|integration\.acceptance)\.test\.tsx?$/;

const SKIPS_WITHOUT_A_SERVICE =
  /\.(?:realstack|integration|postgrest|localstack|stripe-live)\./;

const LOCAL_STACK_TESTS = SUITE_GLOBS.map(
  (glob) => `${LOCAL_STACK_ROOT}/${glob}`,
);

const ORACLES = WORKSPACE_PARENTS.map(
  (parent) => `${parent}/*/${ORACLE_DIRECTORY}/**/*${ORACLE_SUFFIX}`,
);

type ReadFile = (file: string) => string;

type Filter = {
  tag?: string | undefined;
  leftOut?: string | undefined;
  project?: string | undefined;
};

type Collector = Filter & { glob: string };

const SHARED_SPECS = "tests/e2e";

const CHECKS_THAT_ONLY_NAME_TESTS = "scripts/verify/";

const DEFAULT_PLAYWRIGHT_CONFIG = "playwright.config.ts";

const DEFAULT_CONFIGS = new Set([
  DEFAULT_PLAYWRIGHT_CONFIG,
  "vitest.config.mts",
]);

const DEFAULT_PROJECTS = new Set(["chromium", "mobile-chrome"]);

const IGNORED_BY_DEFAULT_PROJECTS =
  /DEFAULT_PROJECT_TEST_IGNORE = Object\.freeze\(\[([^\]]*)\]/;

const START_OF_A_JOB = /^(?= {2}[\w-]+:)/m;

const JOB_THAT_MAY_NEVER_RUN =
  /^ {4}if: (?:>-?\n(?: {6,}.*\n)*? {6,})?(?:.*\bvars\.|(?:\$\{\{ *)?false\b)/m;

const RUN_STEP = /^( *)(?:- )?run: *(?:[|>][-+]?\n((?:\1 .*\n| *\n)+)|(.+))/gm;

const COMMENT_LINE = /^\s*(?:#|\/\/|\/?\*).*$/gm;

const PACKAGE_SCRIPT = /\bbun run ([\w:-]+)/g;

const SCRIPT_FILE =
  /\b(?:node|bun|bash)\s+(?:-\S+\s+)*((?:scripts|\.github)\/[\w./-]+)/g;

const RUNNER_CONFIG =
  /(?:[\w.-]+\/)*(?:playwright|vitest)[\w.-]*\.config\.m?ts/g;

const TEST_GLOB = /[\w*{},./-]*\.(?:test|spec)\.[cm]?[jt]sx?\b/g;

const TEMPLATE_VALUE = /\$\{\w+\}/g;

const IGNORED_SPECS = /\btestIgnore: \[[^\]]*\]/g;

const OPTION_VALUE = `[= ](?:"([^"]+)"|'([^']+)'|(\\S+))`;
const TAG = new RegExp(`--grep${OPTION_VALUE}`);
const LEFT_OUT = new RegExp(`--grep-invert${OPTION_VALUE}`);
const PROJECT = new RegExp(`--project${OPTION_VALUE}`);

const CASE_OR_SUITE =
  /^( *)(?:(?:test|it)(\.describe(?:\.\w+)*)?|(describe)(?:\.\w+)*)\((.*?)(?==>|\n *(?:test|it|describe)\b|$(?![^]))/gms;

const scriptsSchema = z.object({ scripts: z.record(z.string(), z.string()) });

const reasonsSchema = z.record(
  z.string(),
  z.string().min(20, "Say why CI leaves it out and how to run it"),
);

const found = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].map((match) => match[1] ?? match[0]);

const option = (command: string, pattern: RegExp) =>
  pattern.exec(command)?.slice(1).find(Boolean);

function fullTitles(text: string) {
  const suites: { indent: number; title: string }[] = [];
  const titles: string[] = [];

  for (const [, space = "", testSuite, suite, title = ""] of text.matchAll(
    CASE_OR_SUITE,
  )) {
    while ((suites.at(-1)?.indent ?? -1) >= space.length) {
      suites.pop();
    }

    if (testSuite ?? suite) {
      suites.push({ indent: space.length, title });
    } else {
      titles.push([...suites.map((outer) => outer.title), title].join(" "));
    }
  }

  return titles;
}

function ciCollectors(files: readonly string[], read: ReadFile) {
  const { scripts } = scriptsSchema.parse(JSON.parse(read("package.json")));
  const collectors: Collector[] = [];
  const visited = new Set<string>();

  const visit = (source: string, text: string, inherited: Filter = {}) => {
    const visitKey = JSON.stringify([source, inherited]);

    if (visited.has(visitKey)) {
      return;
    }

    visited.add(visitKey);

    for (const command of text
      .replaceAll("\\\n", " ")
      .replaceAll(COMMENT_LINE, "")
      .split(/\n|&&|;/)) {
      const own = option(command, TAG);

      const filter = {
        tag: own ?? inherited.tag,
        leftOut: option(command, LEFT_OUT) ?? inherited.leftOut,
        project: option(command, PROJECT) ?? inherited.project,
      };

      const globs = found(command, TEST_GLOB);

      if (own && command.includes("cli.js test") && globs.length === 0) {
        globs.push(`${SHARED_SPECS}/**`);
      }

      for (const name of found(command, PACKAGE_SCRIPT)) {
        visit(name, scripts[name] ?? "", filter);
      }

      for (const file of [
        ...found(command, SCRIPT_FILE),
        ...found(command, RUNNER_CONFIG),
      ]) {
        if (
          files.includes(file) &&
          !DEFAULT_CONFIGS.has(file) &&
          !file.startsWith(CHECKS_THAT_ONLY_NAME_TESTS)
        ) {
          const config = read(file)
            .replaceAll(COMMENT_LINE, "")
            .replaceAll(IGNORED_SPECS, "");

          const testDir = /\btestDir: "(.+)"/.exec(config)?.[1];
          const directory = path.posix.join(file, "..", testDir ?? "");

          if (testDir && directory !== SHARED_SPECS) {
            const testMatch = found(
              config.replaceAll(TEMPLATE_VALUE, "*"),
              TEST_GLOB,
            );

            globs.push(
              ...(testMatch.length > 0 ? testMatch : ["**"]).map((glob) =>
                path.posix.join(directory, glob),
              ),
            );
            visit(file, config.replaceAll(TEST_GLOB, ""), filter);
          } else {
            visit(file, config, filter);
          }
        }
      }

      collectors.push(...globs.map((glob) => ({ glob, ...filter })));
    }
  };

  for (const file of files) {
    const text = file.startsWith(".github/workflows/") ? read(file) : "";

    for (const job of text.split(START_OF_A_JOB)) {
      if (!JOB_THAT_MAY_NEVER_RUN.test(job)) {
        for (const [step, , block, line] of job.matchAll(RUN_STEP)) {
          visit(step, block ?? line ?? "");
        }
      }
    }
  }

  return collectors;
}

export function testRunnerProblems(files: readonly string[], read: ReadFile) {
  const tests = files.filter(
    (file) => isTestFile(file) || file.endsWith(ORACLE_SUFFIX),
  );

  const collectors = ciCollectors(files, read);

  const ignoredByDefault = found(
    IGNORED_BY_DEFAULT_PROJECTS.exec(read(DEFAULT_PLAYWRIGHT_CONFIG))?.[1] ??
      "",
    TEST_GLOB,
  );

  const manual = Object.keys(
    reasonsSchema.parse(JSON.parse(read(manualTestsFile))),
  );

  const selected = (file: string, { tag, leftOut }: Filter) => {
    if (tag === undefined && leftOut === undefined) {
      return "all";
    }

    const cases = fullTitles(read(file).replaceAll(COMMENT_LINE, ""))
      .map((title) => `${file} ${title}`)
      .filter((title) => !(leftOut && new RegExp(leftOut).test(title)));

    const chosen = cases.filter((title) => new RegExp(tag ?? "").test(title));

    if (chosen.length === 0) {
      return "none";
    }

    return chosen.length === cases.length ? "all" : "some";
  };

  const inCi = (file: string) => {
    if (inRootVitest(file)) {
      return !SKIPS_WITHOUT_A_SERVICE.test(file) ||
        REAL_DATABASE_TEST.test(file) ||
        LOCAL_STACK_TESTS.some((glob) => path.matchesGlob(file, glob))
        ? "all"
        : "none";
    }

    if (ORACLES.some((glob) => path.matchesGlob(file, glob))) {
      return "all";
    }

    const answers = new Set(
      collectors
        .filter(
          ({ glob, project }) =>
            path.matchesGlob(file, path.posix.join("**", glob)) &&
            !(
              DEFAULT_PROJECTS.has(project ?? "") &&
              ignoredByDefault.some((ignored) =>
                path.matchesGlob(file, ignored),
              )
            ),
        )
        .map((collector) => selected(file, collector)),
    );

    if (answers.has("all")) {
      return "all";
    }

    return answers.has("some") ? "some" : "none";
  };

  const unlisted = tests.filter(
    (file) => !manual.some((glob) => path.matchesGlob(file, glob)),
  );

  return [
    ...unlisted.flatMap((file) => {
      const answer = inCi(file);

      if (answer === "all") {
        return [];
      }

      return [
        answer === "some"
          ? `${file}: CI runs only the tests with the tag its step asks for. Tag the others too, or list the file in ${manualTestsFile} and say how to run them`
          : `${file}: no CI job runs this test. Move a unit test to a folder that vitest.config.mts collects, such as tests/unit. Name any other test in full in the command, script or Playwright config its CI step uses, or list it with a reason in ${manualTestsFile}`,
      ];
    }),
    ...manual.flatMap((glob) => {
      const listed = tests.filter((file) => path.matchesGlob(file, glob));

      if (listed.length === 0) {
        return [
          `${glob}: ${manualTestsFile} lists it, but no such test exists`,
        ];
      }

      return listed.flatMap((file) =>
        inCi(file) === "all"
          ? [`${file}: CI runs it, so take it off ${manualTestsFile}`]
          : [],
      );
    }),
  ];
}
