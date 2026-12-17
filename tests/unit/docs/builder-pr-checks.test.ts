import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const builderSurface =
  /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI)\.md$|^(?:CONTRIBUTING\.md|README\.md|contribution-workflow\.md|cursor\.md|docs\/(?:ci\.md|ai\/(?:rules|skills|repo-groundtruth\.md)|guides\/|ops\/)|\.(?:agents|claude|cursor|codex|github)\/|scripts\/archon-factory\/pack\/|apps\/factory-console\/)/;

const historical =
  /^docs\/ops\/(?:phase-(?:evidence|assessments|handoffs)|deployment-reports)\//;

const chosenFiles = String.raw`\s+(?:--\s+)?(?!-)(?:<[^>\s]+>|[\w.@-]*\/\S*|\S+\.(?:test|spec)\.[cm]?[jt]sx?)`;
const wholeSuiteRun = String.raw`\bbun run (?:test:unit:feedback|test:acceptance|check|(?:test:unit|test:e2e(?::strict)?)(?!${chosenFiles}))(?![\w:-])|(?<![\w./@-])(?:bunx )?vitest(?:\s+run)?(?!\s+run\b)(?![\w.:/-])(?!${chosenFiles})`;
const fastOrOneStage = String.raw`(?:\s+--(?:full)?)*\s+--(?:fast(?![\w-])|only\s+\w)`;
const fullPreflight = String.raw`\bbun\s+(?:run\s+)?ci:preflight(?![\w:-])(?!${fastOrOneStage})`;
const wholeSuite = new RegExp(wholeSuiteRun);
const wholeRunCommand = new RegExp(`${fullPreflight}|${wholeSuiteRun}`);

const whole = new RegExp(
  String.raw`${fullPreflight}|${wholeSuiteRun}|\b(?:[Ff]ull (?:local )?(?:profile|preflight)|[Ww]hole (?:unit |acceptance )?suite)\b`,
);

const beforePrPhrase =
  /(before|prior to) (opening |submitting |marking )?((the|a|your|each|every) )?(PR|pull request|handback)|pre-PR|PR[- ]read(y|iness)|pull.request readiness|for (a |each )?pull request/;

const beforePr = new RegExp(String.raw`\b(${beforePrPhrase.source})\b`, "i");

const beforePrPrefilter = beforePrPhrase.source.replace(
  "pull.request",
  "pull.{1,4}request",
);

const leftToCiOrAnUnsharedMachine =
  /required CI|CI (?:runs|job)|(?:cutover|release|QA) operator|dedicated (?:release|QA) machine|machine you do not\s+share|\b(?:do not|never) (?:run|use)\b/i;

const fullProfileDirective =
  /\brun (?:full typecheck|`bun run ci:preflight -- --full`)|\buse `bun run ci:preflight -- --full` for full QA/i;

const localItem = /^[-*+] _(?:Debug locally|Coverage note):_/;
const markdownBlockStart = /^(?:(?:[-*+]|\d+[.)]|#{1,6})(?:\s|$)|\|)/;

function unscopedWholeSuiteRuns(contents: string) {
  const lines = contents.split(/\r?\n/).map((line) => line.trim());
  const hits: number[] = [];
  let fenced = "";
  let introduction = "";
  let comment = "";

  for (const [index, line] of lines.entries()) {
    const prior = lines[index - 1] ?? "";
    const marker = /^(?:`{3,}|~{3,})/.exec(line)?.[0] ?? "";

    if (
      marker &&
      (!fenced ||
        (line === marker &&
          marker.startsWith(fenced.charAt(0)) &&
          marker.length >= fenced.length))
    ) {
      fenced = fenced ? "" : marker;

      if (!fenced) {
        introduction = "";
      }

      comment = "";
    } else if (fenced && (!line || line.startsWith("#"))) {
      comment = line && `${comment} ${line}`;
    } else if (fenced || /^`[^`]+`$/.test(line)) {
      const context = `${introduction} ${comment} ${line}`;

      if (
        wholeRunCommand.test(line) &&
        !leftToCiOrAnUnsharedMachine.test(context)
      ) {
        hits.push(index + 1);
      }

      comment = "";
    } else if (line) {
      introduction = line;
      const next = lines[index + 1] ?? "";
      const nearby = `${markdownBlockStart.test(line) ? "" : prior} ${line} ${markdownBlockStart.test(next) ? "" : next}`;

      const directed = [...line.matchAll(/`([^`]+)`/g)].some((span) => {
        const before =
          line.slice(0, span.index).replaceAll(/`[^`]*`/g, "") || prior;

        const toolName = /^(?:bunx )?vitest$/.test(span[1] ?? "");

        return (
          wholeSuite.test(span[1] ?? "") &&
          (localItem.test(line) ||
            (toolName ? /\brun\b/i : /\b(?:run|use)\b/i).test(before))
        );
      });

      if (
        (directed || fullProfileDirective.test(line)) &&
        !leftToCiOrAnUnsharedMachine.test(nearby)
      ) {
        hits.push(index + 1);
      }
    }
  }

  return hits;
}

function violations(contents: string) {
  let heading = "";
  let preceding = "";
  const hits: number[] = [];

  for (const [index, line] of contents.split("\n").entries()) {
    if (/^#{1,6} /.test(line)) {
      heading = line;
      preceding = "";
    }

    if (!line.trim() || /^\s*```/.test(line)) {
      continue;
    }

    const directs =
      beforePr.test(line) || beforePr.test(heading) || beforePr.test(preceding);

    const exempt =
      /\b(?:no whole suite|none a whole suite|not a local full profile|a test runs it|never|do not|not a step|not required|only (?:on|for)|CI runs|runs in CI|production push|factory publish)\b/i.test(
        line,
      );

    if (directs && whole.test(line) && !exempt) {
      hits.push(index + 1);
    }

    preceding = line;
  }

  return hits;
}

describe("local checks before a pull request", () => {
  it.each([
    "Before a PR run the full preflight.",
    "## PR readiness\n\n```sh\nbun run test:acceptance\n```",
    "Run `bun run ci:preflight` before opening a pull request.",
    "Run `bun run test:unit:feedback` before opening a pull request.",
    "Before a PR run `bun run test:unit -- -t tests/unit/docs`.",
  ])("detects a full local gate in %s", (example) => {
    expect(violations(example)).not.toHaveLength(0);
  });

  it("allows the required CI gate, scoped checks and the release gate", () => {
    expect(
      violations(
        "## PR readiness\nCI runs the whole suite.\nbun run ci:preflight -- --fast\nbun run test:unit -- tests/unit/docs/builder-pr-checks.test.ts\nbun run test:unit:cms\n## Production release\nbun run ci:preflight -- --full",
      ),
    ).toEqual([]);
  });

  it("keeps builder instructions aligned with required CI", () => {
    const grep = spawnSync(
      "git",
      ["grep", "-lziEw", "--untracked", "-e", beforePrPrefilter],
      { encoding: "utf-8" },
    );

    expect([0, 1], grep.stderr).toContain(grep.status);

    const failures = grep.stdout
      .split("\0")
      .filter(
        (file) =>
          builderSurface.test(file) &&
          /\.(?:md|mdc|toml|ya?ml)$/.test(file) &&
          !historical.test(file),
      )
      .flatMap((file) =>
        violations(readFileSync(file, "utf-8")).map(
          (line) => `${file}:${line}`,
        ),
      );

    expect(failures).toEqual([]);
  });

  it.each([
    [
      "Run `UNIT_FEEDBACK_GITHUB_ISSUE=203 bun run test:unit:feedback` to post failures.",
      [1],
    ],
    ["Run `bun run test:unit -- -t tests/unit/docs` for those tests.", [1]],
    ["Run `bunx vitest` to rerun the local tests.", [1]],
    ["Run `bun run test:e2e`.\nRun `bun run test:e2e:strict`.", [1, 2]],
    ["Run `bun run test:unit -- tests/unit/docs/example.test.ts`.", []],
    ["Required CI runs `bun run test:unit` on every push.", []],
    [
      "- Required CI runs `bun run test:unit` in three shards.\n- _Debug locally:_ Run `bun run test:acceptance`.",
      [2],
    ],
    [
      "- _Debug locally:_ Run `bun run test:unit`.\n- _Note:_ Required CI runs `bun run test:acceptance`.",
      [1],
    ],
    ["- Run `bun run test:e2e` only on a\n  machine you do not share.", []],
    ["On a machine you do not share:\n\n```bash\nbun run test:unit\n```", []],
    ["Use Vitest through the committed scripts or `bunx vitest`.", []],
    [
      "Run the local checks:\n\n```sh\nbun run ci:preflight -- --full\n```",
      [4],
    ],
    ["Run the local checks:\n\n```sh\nbun run ci:preflight\n```", [4]],
    ["Run the local checks:\n\n```sh\nbun run ci:preflight -- --fast\n```", []],
    [
      "Run the local checks:\n\n```sh\nbun  run ci:preflight -- --full\n```",
      [4],
    ],
    ["Run the local checks:\n\n```sh\nbun ci:preflight -- --full\n```", [4]],
    [
      "Run the local checks:\n\n~~~sh\nbun run ci:preflight -- --full\n~~~",
      [4],
    ],
    ["Run the local checks:\n\n````md\n```\nbun run ci:preflight\n````", [5]],
    [
      "Run the local checks:\n\n~~~md\n```sh\n~~~\nbun run ci:preflight\n```",
      [],
    ],
    ["Run the local checks:\n\n`bun run ci:preflight -- --full`", [3]],
    ["Run the local checks:\n\n```sh\nbun run ci:preflight --fast\n```", []],
    [
      "Run the local checks:\n\n```sh\nbun run ci:preflight -- --only format\n```",
      [],
    ],
    ["Run the local checks:\n\n```sh\nbun ci:preflight --only format\n```", []],
  ])("reports the lines of unscoped whole-suite runs in %s", (doc, lines) => {
    expect(unscopedWholeSuiteRuns(doc)).toEqual(lines);
  });

  it("keeps full runs in the hands of CI, release or cutover operators in active builder guides", () => {
    const files = [
      "docs/ai/rules/typescript-future-proofing.md",
      "docs/guides/typescript-6-readiness.md",
      "docs/ops/document-cutover/reset-rebuild.md",
      "docs/ai/rules/testing.md",
      "CONTRIBUTING.md",
      "tests/e2e/README.md",
      "docs/ai/skills/vitest/SKILL.md",
      "docs/ci.md",
    ];

    const failures = files.flatMap((file) =>
      unscopedWholeSuiteRuns(readFileSync(file, "utf-8")).map(
        (line) => `${file}:${line}`,
      ),
    );

    expect(failures).toEqual([]);
  });

  it("keeps the shipping command consistent from local validation through publication", () => {
    const ship = readFileSync(
      ".cursor/commands/5-ship-working-tree.md",
      "utf-8",
    );

    expect(ship).not.toMatch(
      /the selected preflight|Proceed anyway|Draft by default|git rebase origin/i,
    );
    expect(ship).toContain("git merge origin/<base>");
    expect(ship).toContain("bun run ci:preflight -- --fast");
  });

  it("routes both factory builder roles and the browser example to their owning checks", () => {
    expect(readFileSync(".codex/agents/bezalel.toml", "utf-8")).toContain(
      "docs/ci.md",
    );

    for (const file of [
      "docs/ci.md",
      "docs/guides/development/contributing.md",
    ]) {
      expect(readFileSync(file, "utf-8")).toContain(
        "tests/e2e/support-hub.smoke.spec.ts --project=chromium --workers=1",
      );
    }

    const active =
      "openspec/changes/size-local-checks-and-reviews-by-risk/specs/change-verification-workflow/spec.md";

    const spec = readFileSync(
      existsSync(active)
        ? active
        : "openspec/specs/change-verification-workflow/spec.md",
      "utf-8",
    );

    expect(spec).not.toContain("the only file changed is");
  });

  it("collects actual local checks and review class in every PR", () => {
    const template = readFileSync(".github/pull_request_template.md", "utf-8");
    expect(template).toContain("Local checks run");
    expect(template).toContain("Review class and reason");
  });
});
