import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  assertRequiredChecksGreen,
  evaluateRequiredChecks,
  readRequiredChecks,
  REQUIRED_RELEASE_CHECKS,
  requiredCheckProblems,
} from "../../../../scripts/release/required-checks.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const SCRIPT = path.join(REPO_ROOT, "scripts/release/required-checks.mjs");
const REPO = "Asymmetric-al/core";
const COMMIT = "c".repeat(40);
const OTHER = "d".repeat(40);
const CI = ".github/workflows/ci.yml";
const CII = ".github/workflows/ci-integration.yml";
const SOURCE = ".github/workflows/release-source.yml";
const NAMES = [
  "ci-gate",
  "e2e-gate",
  "e2e-smoke-gate",
  "migrate",
  "release-source-gate",
  "smoke",
];

type Row = Record<string, unknown>;
type Facts = {
  pulls: Row[];
  runs: Row[];
  jobsByRun: Record<string, Row[]>;
  checkRuns: Row[];
};

const run = (id: number, workflow: string, event: string, more: Row = {}) => ({
  id,
  path: workflow,
  event,
  status: "completed",
  conclusion: "success",
  head_sha: COMMIT,
  head_branch: "release/2026-12-03",
  run_attempt: 1,
  html_url: `https://github.com/${REPO}/actions/runs/${id}`,
  head_repo: REPO,
  ...more,
});
const job = (name: string, more: Row = {}) => ({
  name,
  status: "completed",
  conclusion: "success",
  run_attempt: 1,
  html_url: `https://github.com/${REPO}/actions/runs/1/job/${name}`,
  ...more,
});
const check = (name: string, more: Row = {}) => ({
  name,
  status: "completed",
  conclusion: "success",
  html_url: `https://github.com/${REPO}/runs/${name}`,
  ...more,
});

function green(): Facts {
  return {
    pulls: [
      {
        number: 2950,
        head_sha: COMMIT,
        head_ref: "release/2026-12-03",
        head_repo: REPO,
      },
    ],
    runs: [
      run(11, CI, "pull_request"),
      run(12, CII, "pull_request"),
      run(13, SOURCE, "pull_request_target"),
      run(21, CI, "push", { head_branch: "develop" }),
      run(22, CII, "push", { head_branch: "develop" }),
    ],
    jobsByRun: {
      "11": [job("lint"), job("ci-gate")],
      "12": [
        job("migrate"),
        job("smoke"),
        job("test-e2e-smoke"),
        job("e2e-smoke-gate"),
        job("test-e2e"),
        job("instant-nav"),
        job("e2e-gate"),
      ],
      "13": [job("release-source-gate")],
    },
    checkRuns: [
      ...NAMES.map((name) => check(name)),
      check("ci-gate"),
      check("migrate"),
      check("smoke"),
      check("e2e-smoke-gate"),
      check("e2e-gate", { conclusion: "skipped" }),
      check("test-unit (1)", { conclusion: "failure" }),
    ],
  };
}

const problems = (change: (facts: Facts) => void) => {
  const facts = green();
  change(facts);
  return requiredCheckProblems({ commit: COMMIT, ...facts }).problems;
};
const jobIn = (facts: Facts, runId: string, name: string) =>
  facts.jobsByRun[runId]!.find((row) => row.name === name)!;
const runWith = (facts: Facts, id: number) =>
  facts.runs.find((row) => row.id === id)!;

describe("the release reads GitHub's required checks on the exact commit (AL-2671)", () => {
  it("names the six checks production requires, each by the workflow file and event that must report it", () => {
    expect(REQUIRED_RELEASE_CHECKS.map((entry) => entry.check).sort()).toEqual(
      NAMES,
    );
    const discipline = readFileSync(
      path.join(REPO_ROOT, "scripts/verify/deployment-discipline.mjs"),
      "utf8",
    );
    const production =
      /branch: PRODUCTION_BRANCH,[\s\S]*?requiredContexts: \[([^\]]*)\]/u.exec(
        discipline,
      );
    expect(
      [...production![1]!.matchAll(/"([^"]+)"/gu)]
        .map((match) => match[1])
        .sort(),
    ).toEqual(NAMES);
    expect(
      Object.fromEntries(
        REQUIRED_RELEASE_CHECKS.map((entry) => [
          entry.check,
          `${entry.workflow} ${entry.event}`,
        ]),
      ),
    ).toEqual({
      "ci-gate": `${CI} pull_request`,
      "e2e-gate": `${CII} pull_request`,
      "e2e-smoke-gate": `${CII} pull_request`,
      migrate: `${CII} pull_request`,
      "release-source-gate": `${SOURCE} pull_request_target`,
      smoke: `${CII} pull_request`,
    });
  });

  it("passes when the pull request's own runs are green, beside a develop push run whose e2e-gate was skipped and a red check of another name", () => {
    const result = requiredCheckProblems({ commit: COMMIT, ...green() });
    expect(result.problems).toEqual([]);
    expect(result.pullRequests).toEqual([2950]);
  });

  it.each<[string, (facts: Facts) => void, RegExp]>([
    [
      "no open pull request into production",
      (facts) => {
        facts.pulls = [];
      },
      /no open pull request into production has this commit as its head/,
    ],
    [
      "a pull request whose head is another commit",
      (facts) => {
        facts.pulls[0]!.head_sha = OTHER;
      },
      /no open pull request into production has this commit as its head/,
    ],
    [
      "a pull request from another repository",
      (facts) => {
        facts.pulls[0]!.head_repo = "outside-contributor/core";
      },
      /no open pull request into production has this commit as its head/,
    ],
    [
      "no pull request run of CI",
      (facts) => {
        facts.runs = facts.runs.filter((row) => row.id !== 11);
      },
      /no pull_request run of \.github\/workflows\/ci\.yml/,
    ],
    [
      "a pull request run on another branch only",
      (facts) => {
        runWith(facts, 12).head_branch = "develop";
      },
      /no pull_request run of \.github\/workflows\/ci-integration\.yml/,
    ],
    [
      "a run of the same name from another workflow file",
      (facts) => {
        runWith(facts, 11).path = ".github/workflows/other.yml";
      },
      /no pull_request run of \.github\/workflows\/ci\.yml/,
    ],
    [
      "no release-source-gate run",
      (facts) => {
        facts.runs = facts.runs.filter((row) => row.id !== 13);
      },
      /no pull_request_target run of \.github\/workflows\/release-source\.yml/,
    ],
    [
      "a queued run",
      (facts) => {
        Object.assign(runWith(facts, 12), {
          status: "queued",
          conclusion: null,
        });
      },
      /ci-integration\.yml .*is queued/,
    ],
    [
      "a running run",
      (facts) => {
        Object.assign(runWith(facts, 11), {
          status: "in_progress",
          conclusion: null,
        });
      },
      /ci\.yml .*is in_progress/,
    ],
    [
      "a failed run",
      (facts) => {
        runWith(facts, 11).conclusion = "failure";
      },
      /ci\.yml .*is failure/,
    ],
    [
      "a cancelled run",
      (facts) => {
        runWith(facts, 12).conclusion = "cancelled";
      },
      /ci-integration\.yml .*is cancelled/,
    ],
    [
      "a skipped e2e-gate in the pull request's own run",
      (facts) => {
        jobIn(facts, "12", "e2e-gate").conclusion = "skipped";
      },
      /required check e2e-gate is skipped/,
    ],
    [
      "a neutral required check",
      (facts) => {
        jobIn(facts, "12", "migrate").conclusion = "neutral";
      },
      /required check migrate is neutral/,
    ],
    [
      "a required check that is still running",
      (facts) => {
        Object.assign(jobIn(facts, "12", "smoke"), {
          status: "in_progress",
          conclusion: null,
        });
      },
      /required check smoke is in_progress/,
    ],
    [
      "a required check with no job of that name",
      (facts) => {
        facts.jobsByRun["13"] = [];
      },
      /required check release-source-gate: 0 jobs of that name/,
    ],
    [
      "a cancelled check of a required name beside the green one (release 10)",
      (facts) => {
        facts.checkRuns.push(check("migrate", { conclusion: "cancelled" }));
      },
      /a check named migrate is cancelled on this commit/,
    ],
    [
      "a failed check of a required name from another run",
      (facts) => {
        facts.checkRuns.push(check("ci-gate", { conclusion: "failure" }));
      },
      /a check named ci-gate is failure on this commit/,
    ],
    [
      "a timed-out check of a required name",
      (facts) => {
        facts.checkRuns.push(check("smoke", { conclusion: "timed_out" }));
      },
      /a check named smoke is timed_out on this commit/,
    ],
    [
      "an unfinished check of a required name from another run",
      (facts) => {
        facts.checkRuns.push(
          check("e2e-smoke-gate", { status: "queued", conclusion: null }),
        );
      },
      /a check named e2e-smoke-gate is still queued on this commit/,
    ],
  ])("refuses %s", (_label, change, message) => {
    expect(problems(change)).toContainEqual(expect.stringMatching(message));
  });

  it("refuses an older failed pull request run even when a later one passed, because its checks stay on the commit", () => {
    expect(
      problems((facts) => {
        facts.runs.push(run(14, CI, "pull_request", { conclusion: "failure" }));
        facts.jobsByRun["14"] = [job("ci-gate", { conclusion: "failure" })];
      }),
    ).toEqual([
      expect.stringMatching(/ci\.yml .*runs\/14 is failure/),
      expect.stringMatching(/required check ci-gate is failure .*runs\/14/),
    ]);
  });
});

type Reply = {
  status?: number | null;
  stdout?: string;
  stderr?: string;
  error?: Error;
};

function fakeGh(facts: Facts, overrides: Record<string, Reply> = {}) {
  const calls: string[][] = [];
  const lines = (rows: Row[]) =>
    rows.map((row) => JSON.stringify(row)).join("\n");
  const gh = (_command: string, args: string[]) => {
    calls.push(args);
    const endpoint = args.find((arg) => arg.startsWith("repos/")) ?? "";
    for (const [fragment, reply] of Object.entries(overrides)) {
      if (endpoint.includes(fragment)) {
        return { status: 0, stdout: "", stderr: "", ...reply };
      }
    }
    const jobs = /\/actions\/runs\/(\d+)\/jobs\?/u.exec(endpoint);
    let stdout = "";
    if (jobs) stdout = lines(facts.jobsByRun[jobs[1]!] ?? []);
    else if (endpoint.includes("/pulls?")) stdout = lines(facts.pulls);
    else if (endpoint.includes("/actions/runs?")) stdout = lines(facts.runs);
    else if (endpoint.includes("/check-runs?")) stdout = lines(facts.checkRuns);
    else return { status: 2, stdout: "", stderr: `unexpected ${endpoint}` };
    return { status: 0, stdout, stderr: "" };
  };
  return { gh, calls };
}

describe("the release's read of the required checks: what it asks GitHub, and what it does when it cannot read", () => {
  it("asks by the exact commit, in the fixed repository, for the latest attempt, and reads only the runs that can hold a required check", () => {
    const { gh, calls } = fakeGh(green());
    const result = readRequiredChecks({ commit: COMMIT, run: gh });
    expect(result.ok).toBe(true);
    const endpoints = calls.map((args) =>
      args.find((arg) => arg.startsWith("repos/")),
    );
    expect(endpoints).toEqual([
      `repos/${REPO}/pulls?state=open&base=production&per_page=100`,
      `repos/${REPO}/actions/runs?head_sha=${COMMIT}&per_page=100`,
      `repos/${REPO}/actions/runs/11/jobs?filter=latest&per_page=100`,
      `repos/${REPO}/actions/runs/12/jobs?filter=latest&per_page=100`,
      `repos/${REPO}/actions/runs/13/jobs?filter=latest&per_page=100`,
      `repos/${REPO}/commits/${COMMIT}/check-runs?filter=latest&per_page=100`,
    ]);
    for (const args of calls) {
      expect(args.slice(0, 2)).toEqual(["api", "--paginate"]);
      expect(args).toContain("--jq");
      expect(args.join(" ")).not.toMatch(/-X|--method|-f |-F |--input/u);
    }
  });

  it("allows a green commit and says which pull request's runs it read", () => {
    const { gh } = fakeGh(green());
    const logged: string[] = [];
    assertRequiredChecksGreen({
      commit: COMMIT,
      run: gh,
      log: (line: string) => logged.push(line),
    });
    expect(logged.join("\n")).toMatch(
      /required checks on cccccccccccc: ci-gate, e2e-gate, e2e-smoke-gate, migrate, release-source-gate, smoke are green on the own runs of pull request #2950/,
    );
  });

  it("refuses with every problem listed, and says how to clear them", () => {
    const facts = green();
    jobIn(facts, "12", "e2e-gate").conclusion = "skipped";
    facts.checkRuns.push(check("migrate", { conclusion: "cancelled" }));
    const { gh } = fakeGh(facts);
    const verdict = evaluateRequiredChecks(
      readRequiredChecks({ commit: COMMIT, run: gh }),
      COMMIT,
    );
    expect(verdict.allowed).toBe(false);
    expect(verdict.message).toMatch(
      /^release:production refused: the required checks are not all green on c{40}/,
    );
    expect(verdict.message).toMatch(/required check e2e-gate is skipped/);
    expect(verdict.message).toMatch(/a check named migrate is cancelled/);
    expect(verdict.message).toMatch(
      /Never cancel a run on a commit that is to be released\.$/,
    );
    expect(() =>
      assertRequiredChecksGreen({ commit: COMMIT, run: gh, log: () => {} }),
    ).toThrow(/the required checks are not all green/);
  });

  it.each<[string, Record<string, Reply>]>([
    [
      "gh is not installed",
      { "/pulls?": { status: null, error: new Error("spawnSync gh ENOENT") } },
    ],
    [
      "gh times out",
      {
        "/actions/runs?": {
          status: null,
          error: new Error("spawnSync gh ETIMEDOUT"),
        },
      },
    ],
    [
      "GitHub answers an error",
      {
        "/check-runs?": { status: 1, stderr: "gh: Bad credentials (HTTP 401)" },
      },
    ],
    [
      "a page cannot be parsed",
      { "/jobs?": { status: 0, stdout: "{not json" } },
    ],
    [
      "a row has an unexpected shape",
      { "/actions/runs?": { status: 0, stdout: '{"id":"x"}' } },
    ],
  ])("fails closed when %s", (_label, overrides) => {
    const { gh } = fakeGh(green(), overrides);
    const result = readRequiredChecks({ commit: COMMIT, run: gh });
    expect(result.ok).toBe(false);
    const verdict = evaluateRequiredChecks(result, COMMIT);
    expect(verdict.allowed).toBe(false);
    expect(verdict.message).toMatch(
      /^release:production refused: could not read the required checks on c{40} \(.+\)\. Check `gh auth status` and network, then re-run\.$/,
    );
  });

  it("refuses a commit that is not a full 40-character sha without calling GitHub", () => {
    const { gh, calls } = fakeGh(green());
    for (const commit of ["", "HEAD", COMMIT.slice(0, 12), `${COMMIT}0`]) {
      expect(readRequiredChecks({ commit, run: gh }).ok).toBe(false);
    }
    expect(calls).toEqual([]);
  });

  it("holds no token, no override and no shell", () => {
    const source = readFileSync(SCRIPT, "utf8");
    expect(source).not.toMatch(
      /GH_TOKEN|GITHUB_TOKEN|ghp_|github_pat_|gho_|Authorization|auth token/u,
    );
    expect(source).not.toMatch(
      /OVERRIDE|[a-z](?:Override|Bypass)|BYPASS|--force|--skip/u,
    );
    expect(source).not.toMatch(/shell\s*:\s*true/u);
    expect(source).not.toMatch(/process\.env\.[A-Z]/u);
  });
});

const sandboxes: string[] = [];
afterEach(() => {
  for (const dir of sandboxes.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function cli(facts: Facts | null, args: string[]) {
  const root = mkdtempSync(path.join(tmpdir(), "release-required-checks-"));
  sandboxes.push(root);
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, path.join(bin, "node"));
  if (facts) {
    writeFileSync(path.join(root, "facts.json"), JSON.stringify(facts));
    writeFileSync(
      path.join(bin, "gh"),
      [
        "#!/usr/bin/env node",
        'const fs = require("node:fs");',
        "const facts = JSON.parse(fs.readFileSync(process.env.REQUIRED_CHECKS_FACTS, 'utf8'));",
        "const endpoint = process.argv.slice(2).find((arg) => arg.startsWith('repos/')) || '';",
        "const jobs = /\\/actions\\/runs\\/(\\d+)\\/jobs\\?/.exec(endpoint);",
        "let rows;",
        "if (jobs) rows = facts.jobsByRun[jobs[1]] || [];",
        "else if (endpoint.includes('/pulls?')) rows = facts.pulls;",
        "else if (endpoint.includes('/actions/runs?')) rows = facts.runs;",
        "else if (endpoint.includes('/check-runs?')) rows = facts.checkRuns;",
        "else process.exit(2);",
        "process.stdout.write(rows.map((row) => JSON.stringify(row)).join('\\n'));",
        "",
      ].join("\n"),
    );
    chmodSync(path.join(bin, "gh"), 0o755);
  }
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      PATH: bin,
      HOME: root,
      REQUIRED_CHECKS_FACTS: path.join(root, "facts.json"),
    },
  });
  return {
    status: result.status,
    output: `${result.stdout}\n${result.stderr}`,
  };
}

describe("bun run verify:release-required-checks", () => {
  it.skipIf(process.platform === "win32")("exits 0 on a green commit", () => {
    const result = cli(green(), ["--commit", COMMIT]);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toMatch(
      /required checks on cccccccccccc: .* are green/,
    );
  });

  it.skipIf(process.platform === "win32")(
    "exits non-zero and lists the problem when a required check is not green",
    () => {
      const facts = green();
      facts.checkRuns.push(check("migrate", { conclusion: "cancelled" }));
      const result = cli(facts, ["--commit", COMMIT]);
      expect(result.status, result.output).toBe(1);
      expect(result.output).toMatch(/a check named migrate is cancelled/);
    },
  );

  it.skipIf(process.platform === "win32")(
    "exits non-zero when gh is missing, and when no full commit is given",
    () => {
      const missing = cli(null, ["--commit", COMMIT]);
      expect(missing.status, missing.output).toBe(1);
      expect(missing.output).toMatch(/could not read the required checks/);
      for (const args of [[], ["--commit"], ["--commit", "HEAD"]]) {
        const result = cli(green(), args);
        expect(result.status, result.output).toBe(1);
        expect(result.output).toMatch(/--commit <full 40-character sha>/);
      }
    },
  );
});
