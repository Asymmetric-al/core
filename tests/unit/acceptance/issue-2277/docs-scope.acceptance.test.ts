import { describe, expect, it } from "vitest";

import { read } from "./harness";

const LABEL_CREATE =
  'gh label create release-blocker --repo Asymmetric-al/core --color B60205 --description "Open issue blocks bun run release:production until closed"';

/** Text from `heading` (exact line) up to the next heading of that level. */
function section(doc: string, heading: string): string {
  const lines = doc.split("\n");
  const start = lines.indexOf(heading);
  expect(start, `heading "${heading}"`).toBeGreaterThan(-1);
  const level = /^#+ /u.exec(heading)?.[0];

  if (!level) {
    throw new Error(`Missing heading prefix: ${heading}`);
  }

  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^#+ /u.test(l) && l.startsWith(level));

  return rest.slice(0, end === -1 ? undefined : end).join("\n");
}

/** Paragraphs and list items, with wrapped lines joined. */
const chunks = (text: string) =>
  text
    .split(/\n\s*\n|\n(?=\s*(?:[-*]|\d+\.)\s)/u)
    .map((c) => c.replaceAll(/\s*\n\s*/gu, " "));

describe("issue #2277 criterion 11: docs/ops/production-release.md", () => {
  const doc = read("docs/ops/production-release.md");

  it("the enforced list has a release-blocker bullet", () => {
    const enforced = section(doc, "## What the release command enforces");
    expect(enforced).toMatch(/^\s*[-*] .*release-blocker(?!s)/mu);
  });

  it("## Release blockers covers the command, auth, dry run, override, bypass", () => {
    const body = section(doc, "## Release blockers");
    const parts = chunks(body);
    expect(body).toContain(LABEL_CREATE);
    expect(body).toContain("gh auth status");
    expect(
      parts.some(
        (c) =>
          c.includes("--dry-run") &&
          /\b(gated|enforce[sd]?|refuses?|blocked|applies)\b/iu.test(c),
      ),
      "a statement that --dry-run is gated",
    ).toBe(true);
    expect(
      parts.some((c) => /\bno override\b|\bcannot be overridden\b/iu.test(c)),
      "a statement that there is no override",
    ).toBe(true);
    expect(
      parts.some(
        (c) =>
          c.includes("ASYM_PRODUCTION_PUSH_BYPASS_REASON") &&
          /\bnot gated\b|\bisn't gated\b|\bskips?\b|\bnot checked\b|\bdoes not (check|run)\b/iu.test(
            c,
          ),
      ),
      "a statement that ASYM_PRODUCTION_PUSH_BYPASS_REASON pushes are not gated",
    ).toBe(true);
  });
});

describe("issue #2277 criterion 12: label docs", () => {
  it("general.md Label taxonomy has a `release-blocker` bullet", () => {
    const taxonomy = section(
      read("docs/ai/rules/general.md"),
      "### Label taxonomy (required for every issue)",
    );

    expect(taxonomy).toMatch(/^\s*- .*`release-blocker`/mu);
  });

  it("triage-labels.md has ## Release labels after Factory labels", () => {
    const doc = read("docs/agents/triage-labels.md");
    expect(section(doc, "## Release labels")).toContain("`release-blocker`");
    expect(doc.indexOf("\n## Factory labels\n")).toBeGreaterThan(-1);
    expect(doc.indexOf("\n## Release labels\n")).toBeGreaterThan(
      doc.indexOf("\n## Factory labels\n"),
    );
  });

  it("repo-groundtruth.md release-controls bullet names release-blocker", () => {
    const doc = read("docs/ai/repo-groundtruth.md");

    const bullet =
      /^- Release controls:[^\n]*(?:\n(?![ \t]*(?:-|$))[^\n]*)*/mu.exec(doc);

    expect(bullet, "- Release controls: bullet").not.toBeNull();
    // The label itself, not just the `release-blockers.mjs` file name.
    expect(bullet?.[0]).toMatch(/release-blocker(?!s)/u);
  });
});
