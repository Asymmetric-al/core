import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..", "..");

const ACCEPTANCE_DIR = "tests/unit/acceptance/issue-2154/";
const MIRRORS = [".agents", ".claude", ".cursor"];

const SAMSON_SKILL = "docs/ai/skills/samson-factory/SKILL.md";
const SAMSON_PROTOCOL = "docs/ai/skills/samson-factory/references/protocol.md";
const REPO_MAPPING = "docs/agents/triage-labels.md";

const SETUP_MAPPING =
  "docs/ai/skills/setup-matt-pocock-skills/triage-labels.md";

const ISSUE_TRACKER = "docs/agents/issue-tracker.md";

const TRIAGE_DOCS = [
  "docs/ai/skills/triage/SKILL.md",
  "docs/ai/skills/triage/AGENT-BRIEF.md",
  "docs/ai/skills/triage/OUT-OF-SCOPE.md",
];

const STATE_DOCS = [
  ...TRIAGE_DOCS,
  REPO_MAPPING,
  ISSUE_TRACKER,
  SETUP_MAPPING,
  "docs/ai/skills/setup-matt-pocock-skills/SKILL.md",
  "docs/ai/rules/general.md",
];

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, {
    cwd: REPO_ROOT,
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
  });

  if (result.error) {
    throw result.error;
  }

  return {
    status: result.status ?? 1,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function read(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf-8");
}

interface Hit {
  file: string;
  line: number;
  text: string;
}

/** `git grep` over tracked files (same semantics as the spec's `rg` here). */
function grep(args: string[], pathspecs: string[]): Hit[] {
  const result = run("git", ["grep", "-n", "-I", ...args, "--", ...pathspecs]);

  if (result.status === 1) {
    return [];
  }

  if (result.status !== 0) {
    throw new Error(`git grep failed: ${args.join(",")}`);
  }

  return result.stdout
    .split("\n")
    .filter(Boolean)
    .map((raw) => {
      const match = /^(.*?):(\d+):(.*)$/.exec(raw);

      if (match?.[1] === undefined || match[3] === undefined) {
        throw new TypeError(`unparseable git grep line: ${raw}`);
      }

      return {
        file: match[1],
        line: Number(match[2]),
        text: match[3],
      };
    })
    .filter((hit) => !hit.file.startsWith(ACCEPTANCE_DIR));
}

const show = (hits: Hit[]) =>
  hits.map((hit) => `${hit.file}:${hit.line}: ${hit.text.trim()}`).join("\n");

/** Blank-line or list-item separated blocks of a Markdown file. */
function blocks(text: string): string[] {
  return text
    .split(/\n\s*\n|\n(?=\s*(?:\d+\.|[-*])\s)/)
    .map((block) => block.replaceAll(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** The table row or list item whose first backticked token is `role`. */
function roleRow(text: string, role: string): string | undefined {
  return text
    .split("\n")
    .find((line) => new RegExp(`^\\s*(?:\\||[-*])\\s*\`${role}\``).test(line));
}

// --- Criterion 1 -----------------------------------------------------------

const RETIRED = "ready-for-agent|status:(ready|blocked|todo|needs-review)";

// Addendum 1 item 1: `Ready` or an explicit historical/compatibility marker.
const REPLACEMENT_OR_MARKER =
  /`Ready`|\b(historical|legacy|retired|compatib\w*|formerly|deprecated|replac\w*|superseded)\b/i;

function retiredHits(): Hit[] {
  return grep(["-E", "-e", RETIRED], ["docs/ai", "docs/agents", ...MIRRORS]);
}

function unexplained(hits: Hit[]): Hit[] {
  const cache = new Map<string, string[]>();

  return hits.filter((hit) => {
    const lines = cache.get(hit.file) ?? read(hit.file).split("\n");
    cache.set(hit.file, lines);
    // Same line or the next one (addendum 1 item 1).
    const window = lines.slice(hit.line - 1, hit.line + 1);

    return !window.some((line) => REPLACEMENT_OR_MARKER.test(line));
  });
}

describe("issue #2154 done criterion 1: retired readiness/status labels", () => {
  it('criterion 1: `rg -n "ready-for-agent|status:(ready|blocked|todo|needs-review)"` returns only historical or compatibility references', () => {
    const hits = unexplained(retiredHits());
    expect(
      hits,
      `retired labels still used as live instructions:\n${show(hits)}`,
    ).toEqual([]);
  });
});

// --- Criterion 2 -----------------------------------------------------------

const NON_ROLE_DAVID = [
  /(^|\/)creative-director\/references\/(legendary-campaigns\/cards\/.*|scoring-calibration)\.md$/,
  /(^|\/)design-taste-frontend\/library\/photos\.json$/,
  /(^|\/)impeccable\/scripts\/data\/font-index\.json$/,
];

describe("issue #2154 done criterion 2: no David merger/coordinator role", () => {
  it("criterion 2: `rg -nw David` finds only photo credits and font names", () => {
    const hits = grep(
      ["-w", "-e", "David"],
      ["docs/ai/skills", "docs/agents", ...MIRRORS],
    ).filter(
      (hit) => !NON_ROLE_DAVID.some((allowed) => allowed.test(hit.file)),
    );

    expect(
      hits,
      `David still named outside credits/fonts:\n${show(hits)}`,
    ).toEqual([]);
  });
});

// --- Criterion 3 -----------------------------------------------------------

describe("issue #2154 done criterion 3: Samson merges under Blake's authorization", () => {
  it.each([SAMSON_SKILL, SAMSON_PROTOCOL])(
    "criterion 3: %s names Samson as the merger acting under Blake's authorization",
    (file) => {
      const merger = blocks(read(file)).filter(
        (block) =>
          /\bSamson\b/.test(block) &&
          /\bmerge/i.test(block) &&
          /\bBlake'?s?\b/.test(block) &&
          /authori[sz]/i.test(block),
      );

      expect(
        merger,
        `${file}: no block names Samson + merge + Blake's authorization`,
      ).not.toEqual([]);
    },
  );

  it.each([SAMSON_SKILL, SAMSON_PROTOCOL])(
    "criterion 3: %s has workers return DELIVERY_READY to Samson and stop before merge",
    (file) => {
      const handoff = blocks(read(file)).filter(
        (block) =>
          block.includes("DELIVERY_READY") &&
          /\bSamson\b/.test(block) &&
          /stop before merge/i.test(block),
      );

      expect(handoff).not.toEqual([]);
    },
  );

  it("criterion 3: samson-factory still requires human approval, branch protection, an expected-head merge and merge readback", () => {
    const text = [SAMSON_SKILL, SAMSON_PROTOCOL]
      .map(read)
      .join("\n")
      .replaceAll(/\s+/g, " ");

    expect(text).toMatch(/human approval/i);
    expect(text).toMatch(/protections?\b/i);
    expect(text).toMatch(/never bypass protection/i);
    expect(text).toMatch(/expected-head merge/i);
    expect(text).toMatch(
      /verif\w* merged state|merge readback|read\w* back the merge/i,
    );
  });
});

// --- Criterion 4 -----------------------------------------------------------

const NEGATED_READY = /\b(no|without|not)\b[^|]*(`Ready`|readiness)/i;

describe("issue #2154 done criterion 4: D1a triage mapping", () => {
  it.each([REPO_MAPPING, SETUP_MAPPING])(
    "criterion 4 / D1a: %s maps every triage role per D1a",
    (file) => {
      const text = read(file);
      const row = (role: string) => roleRow(text, role) ?? "";
      const problems: string[] = [];
      const needsTriage = row("needs-triage");

      if (!NEGATED_READY.test(needsTriage) || needsTriage.includes("status:")) {
        problems.push(`needs-triage (no readiness label): ${needsTriage}`);
      }

      const needsInfo = row("needs-info");

      if (
        !NEGATED_READY.test(needsInfo) ||
        !/triage[- ]notes/i.test(needsInfo) ||
        /factory:blocked|status:/.test(needsInfo)
      ) {
        problems.push(`needs-info (triage notes, no Ready): ${needsInfo}`);
      }

      const forAgent = row("ready-for-agent");

      if (
        !forAgent.includes("`Ready`") ||
        NEGATED_READY.test(forAgent) ||
        forAgent.includes("status:")
      ) {
        problems.push(`ready-for-agent (Ready): ${forAgent}`);
      }

      const forHuman = row("ready-for-human");

      if (
        !NEGATED_READY.test(forHuman) ||
        !/assign/i.test(forHuman) ||
        !/human/i.test(forHuman) ||
        forHuman.includes("status:")
      ) {
        problems.push(
          `ready-for-human (no Ready, human assignee): ${forHuman}`,
        );
      }

      const wontfix = row("wontfix");

      if (!/\bclos/i.test(wontfix) || !/comment/i.test(wontfix)) {
        problems.push(`wontfix (close with a comment): ${wontfix}`);
      }

      expect(problems, `${file} rows not on the D1a mapping`).toEqual([]);
    },
  );

  it("criterion 4 / D1a: status:needs-review maps to factory:ready-to-merge, and only the factory applies factory:* to in-flight work", () => {
    const lines = [REPO_MAPPING, ISSUE_TRACKER].flatMap((file) =>
      read(file).split("\n"),
    );

    expect(
      lines.some(
        (line) =>
          line.includes("needs-review") &&
          line.includes("`factory:ready-to-merge`"),
      ),
    ).toBe(true);
    expect(
      lines.some(
        (line) =>
          line.includes("`factory:") &&
          /\bonly\b/i.test(line) &&
          /in-flight/i.test(line),
      ),
    ).toBe(true);
  });

  it("criterion 4: no state doc still requires exactly one `status:*` label", () => {
    const hits = grep(
      ["-n", "-i", "-E", "-e", "\\bone\\s+`?status:"],
      STATE_DOCS,
    );

    expect(hits, show(hits)).toEqual([]);
    expect(read("docs/ai/rules/general.md")).not.toMatch(/^\s*-\s*Status:/m);
  });

  it("criterion 4 / D1a: triage instructions close wontfix with a comment and apply no `wontfix` label", () => {
    // AGENT-BRIEF.md is excluded: its `wontfix` label text is an example brief.
    const hits = grep(
      [
        "-n",
        "-i",
        "-E",
        "-e",
        "\\b(with|apply|applies|add|adds)\\b( the| a)? `wontfix` label",
      ],
      [
        "docs/ai/skills/triage/SKILL.md",
        "docs/ai/skills/triage/OUT-OF-SCOPE.md",
      ],
    );

    expect(hits, show(hits)).toEqual([]);
  });
});
