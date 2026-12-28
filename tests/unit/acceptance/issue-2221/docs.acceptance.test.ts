/**
 * Acceptance tests for #2221 criterion 12 / I6: docs/ci.md documents the
 * `ci-gate-comment` job as ruled (delete + re-post, cancelled posts nothing).
 * Owned by Acceptance; implementers must not edit this file to satisfy their PR.
 * Spec: https://github.com/Asymmetric-al/core/issues/2221#issuecomment-6375001482
 * Rulings: https://github.com/Asymmetric-al/core/issues/2221#issuecomment-6375027774
 */
import { describe, expect, it } from "vitest";

import * as H from "./harness";

const lines = () => H.text(H.DOC).split("\n");

/** Body of the first heading matching `re`, up to the next heading of level <= `level`. */
function section(re: RegExp, level: number, within = lines()): string[] {
  const start = within.findIndex((l) => re.test(l));

  if (start === -1) {
    return [];
  }

  const stop = new RegExp(`^#{1,${level}} `);
  const end = within.findIndex((l, i) => i > start && stop.test(l));

  return within.slice(start, end === -1 ? within.length : end);
}

const HEADING = /^### `?ci-gate-comment`?\s*$/;
const fastChecks = () => section(/^## Fast-checks workflow/, 2);

const jobSection = () => {
  const body = section(HEADING, 3, fastChecks());

  if (body.length === 0) {
    throw new Error(
      `${H.DOC} has no "### ci-gate-comment" subsection under "## Fast-checks workflow" (spec I6)`,
    );
  }

  return body.join("\n");
};

const liveRequired = () => section(/^### Live required checks\s*$/, 3);

/** Markdown list items (with wrapped continuation lines) of a section. */
const bullets = (body: string[]) => {
  const out: string[] = [];

  for (const l of body) {
    if (l.startsWith("- ")) {
      out.push(l);
    } else if (/^\s+\S/.test(l) && out.length) {
      out[out.length - 1] += ` ${l.trim()}`;
    }
  }

  return out;
};

describe("#2221 criterion 12: `### ci-gate-comment` subsection under Fast-checks workflow", () => {
  it("exists exactly once, inside the Fast-checks section", () => {
    expect(lines().filter((l) => HEADING.test(l))).toHaveLength(1);
    expect(fastChecks().some((l) => HEADING.test(l))).toBe(true);
  });

  it.each([
    [
      "the trigger: needs ci-gate, runs on pull_request",
      [/ci-gate/, /pull_request/],
    ],
    ["event matrix: forks", [/fork/i]],
    ["event matrix: merge_group", [/merge_group/]],
    ["event matrix: push", [/\bpush/]],
    ["event matrix: workflow_dispatch", [/workflow_dispatch/]],
    ["cancelled runs post nothing (ruling 2)", [/cancel/i]],
    ["permission pull-requests: write", [/pull-requests: write/]],
    ["token: GITHUB_TOKEN / github.token", [/GITHUB_TOKEN|github\.token/]],
    ["the marker", [/<!-- ci-gate-status -->/]],
    ["the author it matches", [/github-actions\[bot\]/]],
    [
      "delete then re-post (ruling 1)",
      [/delet/i, /re-?post|re-?creat|new comment|posts? a new/i],
    ],
    [
      "stale guard: head moved",
      [/head/i, /stale|moved|changed|differs|no longer/i],
    ],
    ["failure tolerance", [/::warning::|warning/i, /continue-on-error/]],
  ] as const)("covers %s", (_label, patterns) => {
    const body = jobSection();

    for (const re of patterns) {
      expect(body).toMatch(re);
    }
  });

  it("negative: does not describe editing the comment in place (ruling 1)", () => {
    // "edit" ... "in place" within one sentence, any words in between.
    expect(jobSection()).not.toMatch(
      /\bedit(s|ed|ing)?\b[^.\n]{0,80}?\bin[- ]place\b|\bPATCH\b/i,
    );
  });
});

describe("#2221 criterion 12: one Live required checks bullet saying it is not required", () => {
  it("has exactly one bullet for ci-gate-comment, saying it is not a required check", () => {
    const items = bullets(liveRequired()).filter((b) =>
      b.includes("`ci-gate-comment`"),
    );

    expect(
      items,
      `${H.DOC} "### Live required checks" needs one ci-gate-comment bullet`,
    ).toHaveLength(1);
    expect(items[0]).toMatch(/^- `ci-gate-comment`/);
    expect(items[0]).toMatch(/\bnot\b[^.]*\brequired\b/i);
  });

  it("negative: the develop/production required lists do not gain ci-gate-comment", () => {
    const items = bullets(liveRequired());

    for (const start of ["- `develop` requires ", "- `production` uses "]) {
      const rules = items.filter((item) => item.startsWith(start));
      expect(rules, start).toHaveLength(1);
      expect(rules[0]).not.toContain("ci-gate-comment");
    }
  });
});

describe("#2221 criterion 12 negatives: overview table and ci-gate bullet unchanged (I6, #2153)", () => {
  it("overview table does not list ci-gate-comment", () => {
    const all = lines();
    const start = all.findIndex((l) => /^\|?\s*Workflow\s*\|/.test(l));
    expect(start, "overview table").toBeGreaterThanOrEqual(0);
    // Validate the GFM delimiter row immediately following the header row.
    expect(all[start + 1] ?? "", "overview table delimiter row").toMatch(
      /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/,
    );

    // A GFM table ends at the first blank line or non-table line (e.g., heading).
    const end = all.findIndex(
      (l, i) =>
        i > start + 1 &&
        (l.trim() === "" || !l.includes("|") || /^\s*#{1,6}\s/.test(l)),
    );

    const table = all.slice(start, end === -1 ? undefined : end);

    for (const row of [
      /^\|?\s*Fast checks\s*\|/,
      /^\|?\s*Integration \+ E2E\s*\|/,
    ]) {
      expect(
        table.some((l) => row.test(l)),
        `overview row ${row}`,
      ).toBe(true);
    }

    expect(table.join("\n")).not.toContain("ci-gate-comment");
  });

  it("there is still exactly one top-level - `ci-gate` bullet", () => {
    expect(lines().filter((l) => l.startsWith("- `ci-gate`"))).toHaveLength(1);
  });
});
