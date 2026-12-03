import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const builderSurface =
  /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI)\.md$|^(?:CONTRIBUTING\.md|README\.md|contribution-workflow\.md|cursor\.md|docs\/(?:ci\.md|ai\/(?:rules|skills|repo-groundtruth\.md)|guides\/|ops\/)|\.(?:agents|claude|cursor|codex|github)\/|scripts\/archon-factory\/pack\/|apps\/factory-console\/)/;
const historical =
  /^docs\/ops\/(?:phase-(?:evidence|assessments|handoffs)|deployment-reports)\//;
const narrowedToChosenFiles = String.raw`(?:\s+-\S+)*\s+(?:--\s+)?(?:<[^>\s]+>|[\w.@-]*\/\S*|\S+\.(?:test|spec)\.[cm]?[jt]sx?)`;
const wholeSuiteRun = String.raw`bun run (?:test:unit:feedback|test:acceptance|check|(?:test:unit|test:e2e)(?![\w:-])(?!${narrowedToChosenFiles}))(?![\w:-])|bunx vitest(?:\s+run)?(?!\s+run\b)(?!${narrowedToChosenFiles})(?![\w:-])`;
const environmentPrefix = String.raw`(?:[A-Z_][A-Z0-9_]*=\S*\s+)*`;
const whole = new RegExp(
  String.raw`\bbun run ci:preflight(?!\s+--\s+--fast)(?![\w:-])|\b(?:${wholeSuiteRun})|\b(?:full (?:local )?(?:profile|preflight)|whole (?:unit |acceptance )?suite)\b`,
  "i",
);
const beforePr =
  /\b(?:(?:before|prior to) (?:opening |submitting |marking )?(?:(?:the|a|your|each|every) )?(?:PR|pull request|handback)|pre-PR|PR[- ]read(?:y|iness)|pull.request readiness|for (?:a |each )?pull request)\b/i;
const wholeSuiteCommandLine = new RegExp(
  String.raw`^\s*\x60?${environmentPrefix}(?:${wholeSuiteRun})(?:\s[^\x60]*)?\x60?\s*$`,
);
const wholeSuiteCodeSpan = new RegExp(
  String.raw`^${environmentPrefix}(?:${wholeSuiteRun})`,
);
const leftToCiOrAnUnsharedMachine =
  /required CI|CI (?:runs|job)|(?:cutover|release|QA) operator|dedicated (?:release|QA) machine|machine you do not share|\b(?:do not|never) (?:run|use)\b/i;
const fullProfileDirective =
  /\brun (?:full typecheck|`bun run ci:preflight -- --full`)|\buse `bun run ci:preflight -- --full` for full QA/i;
const imperativeVerb = /\b(?:run|use)\b/i;
const debugLocallyItem = /^\s*[-*+]\s+_Debug locally:_/;
const blockStart = /^\s*(?:#{1,6}\s|[-*+]\s|\d+\.\s|\|)/;
const fenceMarker = /^\s*```/;

type NumberedLine = { number: number; text: string };
type Sentence = { text: string; lineOf: (offset: number) => number };

function sentencesOf(lines: NumberedLine[]): Sentence[] {
  let joined = "";
  const starts: number[] = [];
  for (const line of lines) {
    starts.push(joined.length);
    joined += `${line.text.trim()} `;
  }
  const lineAt = (offset: number) => {
    let at = 0;
    while (at + 1 < starts.length && (starts[at + 1] ?? 0) <= offset) at += 1;
    return lines[at]?.number ?? 0;
  };
  const sentences: Sentence[] = [];
  const boundary = /[.!?]\s+/g;
  let start = 0;
  for (
    let match = boundary.exec(joined);
    match;
    match = boundary.exec(joined)
  ) {
    const end = match.index + 1;
    const offset = start;
    sentences.push({
      text: joined.slice(start, end),
      lineOf: (index) => lineAt(offset + index),
    });
    start = match.index + match[0].length;
  }
  const offset = start;
  sentences.push({
    text: joined.slice(start),
    lineOf: (index) => lineAt(offset + index),
  });
  return sentences.filter((sentence) => sentence.text.trim());
}

function firstWholeSuiteSpan(
  sentence: string,
  after: number,
  toolNameIsACommand: boolean,
) {
  const span = /`([^`]+)`/g;
  for (let match = span.exec(sentence); match; match = span.exec(sentence)) {
    const command = match[1] ?? "";
    if (
      match.index > after &&
      wholeSuiteCodeSpan.test(command) &&
      (toolNameIsACommand || command !== "bunx vitest")
    )
      return match.index;
  }
  return undefined;
}

function proseRuns(paragraph: NumberedLine[]) {
  const directive = debugLocallyItem.test(paragraph[0]?.text ?? "");
  return sentencesOf(paragraph).flatMap(({ text, lineOf }) => {
    if (leftToCiOrAnUnsharedMachine.test(text)) return [];
    const verbAt = text
      .replace(/`[^`]+`/g, (span) => `\`${" ".repeat(span.length - 2)}\``)
      .search(imperativeVerb);
    const commandAt = directive
      ? firstWholeSuiteSpan(text, -1, true)
      : verbAt < 0
        ? undefined
        : firstWholeSuiteSpan(text, verbAt, false);
    const at = commandAt ?? fullProfileDirective.exec(text)?.index;
    return at === undefined ? [] : [lineOf(at)];
  });
}

function unscopedWholeSuiteRuns(contents: string) {
  const hits: number[] = [];
  let paragraph: NumberedLine[] = [];
  let introduction = "";
  let fence:
    | { introduction: string; comments: string[]; afterCommand: boolean }
    | undefined;

  const closeParagraph = () => {
    if (paragraph.length === 0) return;
    hits.push(...proseRuns(paragraph));
    introduction = sentencesOf(paragraph).at(-1)?.text ?? "";
    paragraph = [];
  };

  for (const [index, text] of contents.split(/\r?\n/).entries()) {
    const line = { number: index + 1, text };
    if (fenceMarker.test(text)) {
      if (fence) {
        fence = undefined;
        introduction = "";
      } else {
        closeParagraph();
        fence = { introduction, comments: [], afterCommand: false };
      }
      continue;
    }
    if (fence) {
      const trimmed = text.trim();
      if (!trimmed) {
        fence.comments = [];
        fence.afterCommand = false;
      } else if (trimmed.startsWith("#")) {
        fence.comments = fence.afterCommand
          ? [trimmed]
          : [...fence.comments, trimmed];
        fence.afterCommand = false;
      } else {
        const context = [fence.introduction, ...fence.comments].join(" ");
        if (
          wholeSuiteCommandLine.test(text) &&
          !leftToCiOrAnUnsharedMachine.test(context)
        )
          hits.push(line.number);
        fence.afterCommand = true;
      }
      continue;
    }
    if (!text.trim()) {
      closeParagraph();
      continue;
    }
    if (wholeSuiteCommandLine.test(text)) {
      closeParagraph();
      if (!leftToCiOrAnUnsharedMachine.test(introduction))
        hits.push(line.number);
      continue;
    }
    if (blockStart.test(text)) closeParagraph();
    paragraph.push(line);
  }
  closeParagraph();
  return [...new Set(hits)];
}

function violations(contents: string) {
  let heading = "";
  let preceding = "";
  const hits: number[] = [];
  for (const [index, line] of contents.split(/\r?\n/).entries()) {
    if (/^#{1,6} /.test(line)) {
      heading = line;
      preceding = "";
    }
    if (!line.trim() || /^\s*```/.test(line)) continue;
    const directs =
      beforePr.test(line) || beforePr.test(heading) || beforePr.test(preceding);
    const exempt =
      /\b(?:no whole suite|none a whole suite|not a local full profile|a test runs it|never|do not|not a step|not required|only (?:on|for)|CI runs|runs in CI|production push|factory publish)\b/i.test(
        line,
      );
    if (directs && whole.test(line) && !exempt) hits.push(index + 1);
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
    "## PR readiness\n\n```bash\nUNIT_FEEDBACK_GITHUB_ISSUE=203 bun run test:unit:feedback\n```",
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

  it.each([
    ["```bash\nbun run test:unit:feedback\n```", [2]],
    [
      "To post failures to an issue:\n\n```bash\nUNIT_FEEDBACK_GITHUB_ISSUE=203 bun run test:unit:feedback\n```",
      [4],
    ],
    ["### Debug mode\n\n```bash\nbun run test:e2e --debug\n```", [4]],
    ["```bash\nbun run test:unit -- -t foo\n```", [2]],
    [
      "```bash\n# Required CI runs this\nbun run test:unit\n\n# Local triage\nbun run test:unit:feedback\n```",
      [6],
    ],
    ["Locally:\n\n`bun run test:unit`", [3]],
    ["- _Debug locally:_ For watch mode: `bunx vitest`.", [1]],
    [
      "- _Debug locally:_ Run `bun run test:acceptance`, or `bunx vitest run tests/unit/acceptance/issue-1` for one issue.",
      [1],
    ],
    [
      "- _Coverage note:_ Run `bun run test:a11y`, or the broader `bun run test:e2e` when a change affects those contracts.",
      [1],
    ],
    [
      "Iterate on one file, then run the unit gate with\n`bun run test:unit` before you hand back.",
      [2],
    ],
  ])("detects an unscoped whole-suite run in %s", (example, lines) => {
    expect(unscopedWholeSuiteRuns(example)).toEqual(lines);
  });

  it("allows CI descriptions, prohibitions, targeted runs and unshared-machine notes", () => {
    expect(
      unscopedWholeSuiteRuns(
        [
          "Required CI runs `bun run test:unit` and `bun run test:acceptance` on every push.",
          "- _What it checks:_ Runs `bun run test:acceptance`.",
          "It is the only job that runs `tests/unit/acceptance/`: `bun run test:unit` excludes that directory unless it is given test filters, in which case Vitest decides which files run.",
          "Use Vitest through the committed scripts or `bunx vitest`.",
          "Do not run `bun run test:unit` on a machine you share with other agents.",
          "- _Debug locally:_ Run `bunx vitest run <file>`. The whole suite is CI's: run `bun run test:unit` only on a",
          "  machine you do not share.",
          "",
          "```bash",
          "bun run test:unit -- tests/unit/docs/builder-pr-checks.test.ts",
          "bun run test:unit <filter>",
          "bun run test:unit:cms",
          "bunx vitest run tests/unit/path/to/example.test.ts -t 'expected behavior'",
          "bunx vitest tests/unit/path/to/example.test.ts",
          "bun run test:e2e -- tests/e2e/donate.spec.ts --debug",
          "bun run test:e2e:ui",
          "```",
          "",
          "On a machine you do not share:",
          "",
          "```bash",
          "bun run test:unit:feedback",
          "```",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("keeps builder instructions aligned with required CI", () => {
    const paths = execFileSync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      {
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      },
    ).split("\0");
    const failures = paths
      .filter(
        (file) =>
          builderSurface.test(file) &&
          /\.(?:md|mdc|toml|ya?ml)$/.test(file) &&
          !historical.test(file) &&
          existsSync(file),
      )
      .flatMap((file) =>
        violations(readFileSync(file, "utf8")).map((line) => `${file}:${line}`),
      );
    expect(failures).toEqual([]);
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
      unscopedWholeSuiteRuns(readFileSync(file, "utf8")).map(
        (line) => `${file}:${line}`,
      ),
    );
    expect(failures).toEqual([]);
  });

  it("keeps the shipping command consistent from local validation through publication", () => {
    const ship = readFileSync(
      ".cursor/commands/5-ship-working-tree.md",
      "utf8",
    );
    expect(ship).not.toMatch(
      /the selected preflight|Proceed anyway|Draft by default|git rebase origin/i,
    );
    expect(ship).toContain("git merge origin/<base>");
    expect(ship).toContain("bun run ci:preflight -- --fast");
  });

  it("routes both factory builder roles and the browser example to their owning checks", () => {
    expect(readFileSync(".codex/agents/bezalel.toml", "utf8")).toContain(
      "docs/ci.md",
    );
    for (const file of [
      "docs/ci.md",
      "docs/guides/development/contributing.md",
    ]) {
      expect(readFileSync(file, "utf8")).toContain(
        "tests/e2e/support-hub.smoke.spec.ts --project=chromium --workers=1",
      );
    }
    const active =
      "openspec/changes/size-local-checks-and-reviews-by-risk/specs/change-verification-workflow/spec.md";
    const spec = readFileSync(
      existsSync(active)
        ? active
        : "openspec/specs/change-verification-workflow/spec.md",
      "utf8",
    );
    expect(spec).not.toContain("the only file changed is");
  });

  it("collects actual local checks and review class in every PR", () => {
    const template = readFileSync(".github/pull_request_template.md", "utf8");
    expect(template).toContain("Local checks run");
    expect(template).toContain("Review class and reason");
  });
});
