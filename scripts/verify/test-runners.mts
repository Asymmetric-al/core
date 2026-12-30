import path from "node:path";

import { z } from "zod";

import type { ReadFile } from "./source-tree.mts";
import { known, truthOf, UNKNOWN } from "./static-values.mts";
import type { ReadSetting } from "./static-values.mts";
import { testCaseReader } from "./test-cases.mts";
import type { TestCase } from "./test-cases.mts";
import { inRootVitest, isTestFile } from "./tests-naming-changes.mjs";
import {
  ROOT as LOCAL_STACK_ROOT,
  SUITE_GLOBS,
} from "../github/run-local-stack-suites.mjs";
import {
  REAL_DATABASE_TEST,
  discoverProgramSuitesFromTree,
  parseShardSpec,
  selectShardFiles,
} from "../github/run-realstack-shard.mjs";
import {
  ORACLE_DIRECTORY,
  ORACLE_SUFFIX,
  WORKSPACE_PARENTS,
} from "../oracles/lib/oracle-source.mjs";

export const manualTestsFile = "tooling/quality/manual-tests.json";

export { REAL_DATABASE_TEST } from "../github/run-realstack-shard.mjs";

const SKIPS_WITHOUT_A_SERVICE =
  /\.(?:realstack|integration|postgrest|localstack|stripe-live)\./;

const LOCAL_STACK_TESTS = SUITE_GLOBS.map(
  (glob) => `${LOCAL_STACK_ROOT}/${glob}`,
);

const ORACLES = WORKSPACE_PARENTS.map(
  (parent) => `${parent}/*/${ORACLE_DIRECTORY}/**/*${ORACLE_SUFFIX}`,
);

type Filter = {
  tag?: string | undefined;
  leftOut?: string | undefined;
  project?: string | undefined;
};

type Collector = Filter & { glob: string; given: ReadonlySet<string> };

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

const START_OF_A_STEP = /^(?= {6}- )/m;

const JOB_THAT_MAY_NEVER_RUN =
  /^ {4}if: (?:>-?\n(?: {6,}.*\n)*? {6,})?(?:.*\bvars\.|(?:\$\{\{ *)?false\b)/m;

const CONDITION_OF_A_JOB = /^ {4}if: (?:[|>]-?\n)?(.*(?:\n {6,}.*)*)/m;

const QUOTED_CONDITION = /^(["']?)(?:\$\{\{)?(.*?)(?:\}\})?\1\s*$/s;

const LABELS = /\.\*(?=\.)/g;

const NOTHING = /\bnull\b/g;

const STARTED_BY_HAND = /\bgithub\.event_name == 'workflow_dispatch'/g;

const STARTED_OTHERWISE = /\bgithub\.event_name != 'workflow_dispatch'/g;

const TRIGGERS = /^on:.*(?:\n(?: .*)?)*/m;

const TRIGGER = /^ {2}(?:- )?(\w+)|(?<=^(?:on:| {2}\[)[^#\n]*)\b\w+/gm;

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

const MANUAL = "@manual";

const ONLY_MANUAL = ` ${MANUAL}`;

const WHOLE_ROOT_SUITE = "the suite of vitest.config.mts";

const ROOT_SUITE_SCRIPTS = new Set(["test:unit", "test:acceptance"]);

const ROOT_SUITE_SETTINGS = [
  "vitest.config.mts",
  "tests/setup/unit-env.ts",
  "scripts/verify/unit-tests.mjs",
  "scripts/verify/acceptance-tests.mjs",
];

const LOCAL_STACK_RUNNER = "scripts/github/run-local-stack-suites.mjs";

const REALSTACK_SHARD_RUNNER = "scripts/github/run-realstack-shard.mjs";

const REALSTACK_SHARD_ARG =
  /scripts\/github\/run-realstack-shard\.mjs\s+(\d+\/\d+)\b/;

const SETTING =
  /(?<![\w.$]|\$\{)[A-Z][A-Z0-9_]+\b|(?<=\.)[A-Z][A-Z0-9_]+(?= *(?:\?\?|\|\|)?=(?!=))/g;

const SET_BY_THE_RUNNER =
  /^(?:GITHUB|RUNNER|NODE|VITEST)(?:_|$)|^(?:HOME|PATH)$/;

const SETS_A_SETTING =
  /\b[A-Z][A-Z0-9_]+(?=["'\]]*:)|(?<=[."'])[A-Z][A-Z0-9_]+(?=["'\]]* (?:\?\?|\|\|)?= )|(?<=\bstubEnv\(\s*["'])[A-Z][A-Z0-9_]+/g;

const NAMES_A_SETTING = /\bconst ([A-Z][A-Z0-9_]+) = "([A-Z][A-Z0-9_]+)"/g;

const IMPORTED_FILE = /\b(?:from|import)\s*\(?\s*"(\.{1,2}\/[^"]+)"/g;

const ACTION = /\buses: \.\/(\.github\/actions\/[\w-]+)/g;

const scriptsSchema = z.object({ scripts: z.record(z.string(), z.string()) });

const reasonsSchema = z.record(
  z.string(),
  z.string().min(20, "Say why CI leaves it out and how to run it"),
);

const found = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].map((match) => match[1] ?? match[0]);

function startsOnlyByHand(job: string) {
  const condition = CONDITION_OF_A_JOB.exec(job)?.[1];

  return (
    !!condition &&
    truthOf(
      condition
        .replace(QUOTED_CONDITION, "$2")
        .replaceAll(LABELS, "")
        .replaceAll(NOTHING, "unknown")
        .replaceAll(STARTED_BY_HAND, "false")
        .replaceAll(STARTED_OTHERWISE, "true"),
    ) === false
  );
}

function hasOnlyHandStarts(shared: string) {
  const triggers = found(TRIGGERS.exec(shared)?.[0] ?? "", TRIGGER);

  return (
    triggers.length > 0 &&
    triggers.every((trigger) => trigger === "workflow_dispatch")
  );
}

const option = (command: string, pattern: RegExp) =>
  pattern.exec(command)?.slice(1).find(Boolean);

function settingsReader(files: ReadonlySet<string>, read: ReadFile) {
  const perFile = new Map<string, ReadonlySet<string>>();

  const named = (text: string) =>
    found(text.replaceAll(COMMENT_LINE, ""), SETTING);

  function inFile(file: string): ReadonlySet<string> {
    const earlier = perFile.get(file);

    if (earlier) {
      return earlier;
    }

    const names = new Set<string>();

    perFile.set(file, names);

    if (files.has(file)) {
      const text = read(file);

      for (const name of [
        ...named(text),
        ...found(text, IMPORTED_FILE).flatMap((specifier) => [
          ...inFile(path.posix.join(file, "..", specifier)),
        ]),
      ]) {
        names.add(name);
      }
    }

    return names;
  }

  const passedOn = (step: string) =>
    [
      step,
      ...[
        ...found(step, SCRIPT_FILE),
        ...found(step, ACTION).map((action) => `${action}/action.yml`),
      ].flatMap((file) => (files.has(file) ? [read(file)] : [])),
    ].flatMap((text) => (text.includes("GITHUB_ENV") ? named(text) : []));

  return { named, inFile, passedOn };
}

const NO_SETTINGS: ReturnType<typeof settingsReader> = {
  named: () => [],
  inFile: () => new Set(),
  passedOn: () => [],
};

function ciCollectors(
  files: readonly string[],
  read: ReadFile,
  settings: typeof NO_SETTINGS,
) {
  const { scripts } = scriptsSchema.parse(JSON.parse(read("package.json")));
  const tree = new Set(files);
  const collectors: Collector[] = [];
  const visited = new Set<string>();

  const visit = (
    source: string,
    text: string,
    before: ReadonlySet<string>,
    inherited: Filter = {},
  ) => {
    const given = new Set([
      ...before,
      ...settings.named(text),
      ...settings.inFile(source),
    ]);

    const visitKey = JSON.stringify([source, inherited, ...given]);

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

      const collect = (
        globs: readonly string[],
        added: Iterable<string> = [],
      ) => {
        const settingsThere = new Set([...given, ...added]);

        collectors.push(
          ...globs.map((glob) => ({ glob, given: settingsThere, ...filter })),
        );
      };

      const globs = found(command, TEST_GLOB);

      if (own && command.includes("cli.js test") && globs.length === 0) {
        globs.push(`${SHARED_SPECS}/**`);
      }

      for (const name of found(command, PACKAGE_SCRIPT)) {
        if (ROOT_SUITE_SCRIPTS.has(name) && globs.length === 0) {
          collect(
            [WHOLE_ROOT_SUITE],
            ROOT_SUITE_SETTINGS.flatMap((file) => [...settings.inFile(file)]),
          );
        }

        visit(name, scripts[name] ?? "", given, filter);
      }

      for (const file of [
        ...found(command, SCRIPT_FILE),
        ...found(command, RUNNER_CONFIG),
      ]) {
        if (
          tree.has(file) &&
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

            collect(
              (testMatch.length > 0 ? testMatch : ["**"]).map((glob) =>
                path.posix.join(directory, glob),
              ),
              settings.inFile(file),
            );
            visit(file, config.replaceAll(TEST_GLOB, ""), given, filter);
          } else {
            visit(file, config, given, filter);
          }

          if (file === LOCAL_STACK_RUNNER) {
            collect(localStackFiles(files, read), settings.inFile(file));
          }

          if (file === REALSTACK_SHARD_RUNNER) {
            const spec = REALSTACK_SHARD_ARG.exec(command)?.[1];

            if (spec) {
              const { shard, total } = parseShardSpec(spec);

              collect(
                selectShardFiles(
                  discoverProgramSuitesFromTree(files, read),
                  shard,
                  total,
                ),
                settings.inFile(file),
              );
            }
          }
        }
      }

      collect(globs);
    }
  };

  for (const file of files) {
    if (!file.startsWith(".github/workflows/")) {
      continue;
    }

    const text = read(file);
    const [shared = ""] = text.split(/^jobs:/m);

    for (const job of hasOnlyHandStarts(shared)
      ? []
      : text.split(START_OF_A_JOB)) {
      if (!JOB_THAT_MAY_NEVER_RUN.test(job) && !startsOnlyByHand(job)) {
        const [header = "", ...steps] = job.split(START_OF_A_STEP);

        const inJob = new Set(settings.named(shared + header));

        for (const step of steps) {
          const given = new Set([...inJob, ...settings.named(step)]);

          for (const [source, , block, line] of step.matchAll(RUN_STEP)) {
            visit(source, block ?? line ?? "", given);
          }

          for (const name of settings.passedOn(step)) {
            inJob.add(name);
          }
        }
      }
    }
  }

  return collectors;
}

const waitsForAService = (file: string) =>
  inRootVitest(file) &&
  SKIPS_WITHOUT_A_SERVICE.test(file) &&
  !REAL_DATABASE_TEST.test(file) &&
  !LOCAL_STACK_TESTS.some((glob) => path.matchesGlob(file, glob));

const localStackSchema = z.object({
  files: z.record(z.string(), z.string()).optional(),
});

const localStackFiles = (files: readonly string[], read: ReadFile) =>
  files
    .filter((file) => file.endsWith("/local-stack.json"))
    .flatMap((file) =>
      Object.keys(
        localStackSchema.parse(JSON.parse(read(file))).files ?? {},
      ).map((name) => path.posix.join(file, "..", name)),
    );

function testMatcher(glob: string) {
  const suffix =
    process.platform === "linux" &&
    !glob.includes("..") &&
    /^[\w*./-]+$/.test(glob)
      ? path.posix.basename(glob).split("*").at(-1)
      : undefined;

  return (file: string) =>
    (!suffix || file.endsWith(suffix)) && path.matchesGlob(file, glob);
}

const asksFor = ({ tag = "" }: Filter, word: string) => tag.includes(word);

const reaches = ({ tag = "", leftOut }: Filter, title: string) =>
  new RegExp(tag).test(title) && !(leftOut && new RegExp(leftOut).test(title));

const chooses = (filter: Filter, title: string) =>
  reaches(filter, title) &&
  (!title.includes(MANUAL) || asksFor(filter, MANUAL));

function readRunners(
  files: readonly string[],
  read: ReadFile,
  settings = NO_SETTINGS,
) {
  const collectors = ciCollectors(files, read, settings).map((collector) => ({
    ...collector,
    matches: testMatcher(path.posix.join("**", collector.glob)),
  }));

  const casesIn = testCaseReader(new Set(files), read);

  const ignoredByDefault = found(
    IGNORED_BY_DEFAULT_PROJECTS.exec(read(DEFAULT_PLAYWRIGHT_CONFIG))?.[1] ??
      "",
    TEST_GLOB,
  );

  const runsOf = (file: string) =>
    collectors.filter(({ glob, matches, project }) =>
      glob === WHOLE_ROOT_SUITE
        ? inRootVitest(file)
        : matches(file) &&
          !(
            DEFAULT_PROJECTS.has(project ?? "") &&
            ignoredByDefault.some((ignored) => path.matchesGlob(file, ignored))
          ),
    );

  return { runsOf, casesIn };
}

export function testRunnerProblems(files: readonly string[], read: ReadFile) {
  const tests = files.filter(
    (file) => isTestFile(file) || file.endsWith(ORACLE_SUFFIX),
  );

  const { runsOf, casesIn } = readRunners(files, read);

  const entries = Object.keys(
    reasonsSchema.parse(JSON.parse(read(manualTestsFile))),
  );

  const manual = entries
    .filter((entry) => !entry.endsWith(ONLY_MANUAL))
    .map((glob) => ({ glob, matches: testMatcher(glob) }));

  const partly = entries.filter((entry) => entry.endsWith(ONLY_MANUAL));
  const titlesByFile = new Map<string, readonly string[]>();

  const titlesIn = (file: string) => {
    const titles =
      titlesByFile.get(file) ?? casesIn(file).map(({ title }) => title);

    titlesByFile.set(file, titles);

    return titles;
  };

  const isManual = (title: string) => title.includes(MANUAL);

  const selected = (file: string, filters: readonly Filter[]) => {
    const unfiltered = filters.some(({ tag, leftOut }) => !(tag ?? leftOut));

    if (
      unfiltered &&
      !(read(file).includes(MANUAL) && titlesIn(file).some(isManual))
    ) {
      return "all";
    }

    const titles = titlesIn(file).filter(
      (title) => !(isManual(title) && partly.includes(`${file}${ONLY_MANUAL}`)),
    );

    const chosen = titles.filter((title) =>
      filters.some((filter) => chooses(filter, `${file} ${title}`)),
    );

    if (chosen.length === 0) {
      return "none";
    }

    return chosen.length === titles.length ? "all" : "some";
  };

  const inCi = (file: string) => {
    if (inRootVitest(file)) {
      return waitsForAService(file) ? "none" : selected(file, [{}]);
    }

    return ORACLES.some((glob) => path.matchesGlob(file, glob))
      ? "all"
      : selected(file, runsOf(file));
  };

  const unlisted = tests.filter(
    (file) => !manual.some(({ matches }) => matches(file)),
  );

  return [
    ...unlisted.flatMap((file) => {
      const answer = inCi(file);

      if (answer === "all") {
        return [];
      }

      return [
        answer === "some"
          ? `${file}: CI runs only some of these tests, because of the tags its steps ask for or leave out. Change the tags, or list the file in ${manualTestsFile} and say how to run them`
          : `${file}: no CI job runs this test. Move a unit test to a folder that vitest.config.mts collects, such as tests/unit. Name any other test in full in the command, script or Playwright config its CI step uses, or list it with a reason in ${manualTestsFile}`,
      ];
    }),
    ...partly.flatMap((entry) => {
      const file = entry.slice(0, -ONLY_MANUAL.length);

      return tests.includes(file) && titlesIn(file).some(isManual)
        ? []
        : [`${entry}: ${manualTestsFile} lists it, but no such test exists`];
    }),
    ...manual.flatMap(({ glob, matches }) => {
      const listed = tests.filter(matches);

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

function skipsInFile(
  file: string,
  cases: readonly TestCase[],
  runs: readonly Collector[],
  passed: ReadonlySet<string>,
) {
  const settingIn =
    ({ given }: Collector, unset: Set<string>): ReadSetting =>
    (name) => {
      if (name === "CI" || name === "GITHUB_ACTIONS") {
        return known("true");
      }

      if (given.has(name) || passed.has(name) || SET_BY_THE_RUNNER.test(name)) {
        return UNKNOWN;
      }

      unset.add(name);

      return known(undefined);
    };

  const skipped = new Map<number, { count: number; unset: Set<string> }>();
  let runsManual = false;

  for (const { title, skips } of cases) {
    const unset = new Set<string>();

    const stopsIn = (run: Collector) =>
      skips.filter(({ applies }) => {
        const names = new Set<string>();
        const stops = applies(settingIn(run, names)) === true;

        for (const name of stops ? names : []) {
          unset.add(name);
        }

        return stops;
      });

    const outcomes = runs.flatMap((run) =>
      reaches(run, `${file} ${title}`)
        ? [{ asked: asksFor(run, MANUAL), stops: stopsIn(run) }]
        : [],
    );

    const [first] = outcomes;

    if (title.includes(MANUAL)) {
      runsManual ||= outcomes.some(
        ({ asked, stops }) => !asked && stops.length === 0,
      );
    } else if (first && outcomes.every(({ stops }) => stops.length > 0)) {
      const common = first.stops.find((stop) =>
        outcomes.every(({ stops }) => stops.includes(stop)),
      );

      const line = (common ?? first.stops[0])?.line ?? 1;
      const entry = skipped.get(line) ?? { count: 0, unset: new Set() };

      entry.count += 1;

      for (const name of unset) {
        if (!runs.some(({ given }) => given.has(name))) {
          entry.unset.add(name);
        }
      }

      skipped.set(line, entry);
    }
  }

  return [
    ...[...skipped].map(([line, { count, unset }]) => {
      const cause =
        unset.size > 0
          ? `, because no CI run that picks the file up sets ${[...unset].join(" or ")}`
          : "";

      return `${file}:${line}: every CI run skips ${count === 1 ? "a test" : `${count} tests`} here${cause}. Let a CI job run it, or put ${MANUAL} in its title and say in ${manualTestsFile} how to run it`;
    }),
    ...(runsManual
      ? [
          `${file}: CI runs a test whose title says ${MANUAL}. Take ${MANUAL} off the title, or let CI's command leave it out`,
        ]
      : []),
  ];
}

export function skippedTestProblems(files: readonly string[], read: ReadFile) {
  const { runsOf, casesIn } = readRunners(
    files,
    read,
    settingsReader(new Set(files), read),
  );

  const tests = files.filter(isTestFile);

  const setIn = (...sources: string[]) =>
    new Set(
      sources.flatMap((source) => {
        const text = read(source);
        const names = found(text, SETS_A_SETTING);

        return [
          ...names,
          ...[...text.matchAll(NAMES_A_SETTING)].flatMap(([, name, setting]) =>
            setting && names.includes(name ?? "") ? [setting] : [],
          ),
        ];
      }),
    );

  return tests.flatMap((file) => {
    const runs = waitsForAService(file) ? [] : runsOf(file);

    if (runs.length === 0) {
      return [];
    }

    const cases = casesIn(file);

    if (
      !runs.some(({ tag, leftOut }) => tag || leftOut) &&
      !cases.some(
        ({ title, skips }) => skips.length > 0 || title.includes(MANUAL),
      )
    ) {
      return [];
    }

    const problems = skipsInFile(file, cases, runs, setIn(file));

    if (problems.length === 0 || !inRootVitest(file)) {
      return problems;
    }

    const starters = tests.filter(
      (other) =>
        inRootVitest(other) && read(other).includes(path.posix.basename(file)),
    );

    return skipsInFile(file, cases, runs, setIn(file, ...starters));
  });
}
