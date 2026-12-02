import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const builderSurface =
  /(?:^|\/)(?:AGENTS|CLAUDE|GEMINI)\.md$|^(?:CONTRIBUTING\.md|README\.md|contribution-workflow\.md|cursor\.md|docs\/(?:ci\.md|ai\/(?:rules|skills|repo-groundtruth\.md)|guides\/|ops\/)|\.(?:agents|claude|cursor|codex|github)\/|scripts\/archon-factory\/pack\/|apps\/factory-console\/)/;
const historical =
  /^docs\/ops\/(?:phase-(?:evidence|assessments|handoffs)|deployment-reports)\//;
const whole =
  /\bbun run (?:ci:preflight(?!\s+--\s+--fast)|test:unit|test:acceptance|check)(?![\w:-])|\b(?:full (?:local )?(?:profile|preflight)|whole (?:unit |acceptance )?suite)\b/i;
const beforePr =
  /\b(?:(?:before|prior to) (?:opening |submitting |marking )?(?:(?:the|a|your|each|every) )?(?:PR|pull request|handback)|pre-PR|PR[- ]read(?:y|iness)|pull.request readiness|for (?:a |each )?pull request)\b/i;

function violations(contents: string) {
  let heading = "";
  let preceding = "";
  const hits: number[] = [];
  for (const [index, line] of contents.split("\n").entries()) {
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
  ])("detects a full local gate in %s", (example) => {
    expect(violations(example)).not.toHaveLength(0);
  });

  it("allows the required CI gate, scoped checks and the release gate", () => {
    expect(
      violations(
        "## PR readiness\nCI runs the whole suite.\nbun run ci:preflight -- --fast\n## Production release\nbun run ci:preflight -- --full",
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
    ];
    const failures = files.flatMap((file) => {
      const lines = readFileSync(file, "utf8").split("\n");
      return lines.flatMap((line, index) => {
        const directive =
          /^(?:\s*`?(?:bun run (?:test:e2e|test:unit|test:acceptance|check)|bunx vitest run)`?\s*$)|(?:\brun (?:full typecheck|.bun run check.|.bun run ci:preflight -- --full.)|\buse .bun run (?:test:unit. for the full gate|ci:preflight -- --full. for full QA))/i.test(
            line,
          );
        const context = lines
          .slice(Math.max(0, index - 2), index + 1)
          .join(" ");
        const operator =
          /(?:required CI|CI (?:runs|job)|(?:cutover|release|QA) operator|dedicated (?:release|QA) machine)/i.test(
            context,
          );
        return directive && !operator ? [file + ":" + (index + 1)] : [];
      });
    });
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
