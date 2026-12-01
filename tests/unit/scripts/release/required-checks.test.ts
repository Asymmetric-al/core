import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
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
const FORK = "outside-contributor/core";
const COMMIT = "c".repeat(40);
const OTHER = "d".repeat(40);
const BRANCH = "release/2026-12-03";
const OPENED = "2026-12-03T04:00:00Z";
const AFTER = "2026-12-03T04:00:07Z";
const BEFORE = "2026-12-03T03:00:00Z";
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
  branchPulls: Row[];
  runs: Row[];
  jobsByRun: Record<string, Row[]>;
  checkRuns: Row[];
  attemptsNow: Record<string, number>;
  pullNow: Row | null;
};

const pull = (number: number, more: Row = {}) => ({
  number,
  state: "open",
  created_at: OPENED,
  closed_at: null,
  head_sha: COMMIT,
  head_ref: BRANCH,
  head_repo: REPO,
  base_ref: "production",
  ...more,
});
const run = (id: number, workflow: string, event: string, more: Row = {}) => ({
  id,
  path: workflow,
  event,
  status: "completed",
  conclusion: "success",
  head_sha: COMMIT,
  head_branch: BRANCH,
  run_attempt: 1,
  created_at: AFTER,
  html_url: `https://github.com/${REPO}/actions/runs/${id}`,
  head_repo: REPO,
  pull_requests: [{ number: 2950, base_ref: "production" }],
  ...more,
});
const job = (name: string, more: Row = {}) => ({
  name,
  status: "completed",
  conclusion: "success",
  html_url: `https://github.com/${REPO}/actions/runs/1/job/${name}`,
  run_attempt: 1,
  ...more,
});
const check = (name: string, more: Row = {}) => ({
  name,
  status: "completed",
  conclusion: "success",
  html_url: `https://github.com/${REPO}/runs/${name}`,
  app: "github-actions",
  app_id: 15368,
  ...more,
});

function green(): Facts {
  return {
    pulls: [pull(2950)],
    branchPulls: [pull(2950)],
    runs: [
      run(11, CI, "pull_request"),
      run(12, CII, "pull_request"),
      run(13, SOURCE, "pull_request_target"),
      run(21, CI, "push", { head_branch: "develop", pull_requests: [] }),
      run(22, CII, "push", { head_branch: "develop", pull_requests: [] }),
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
    attemptsNow: { "11": 1, "12": 1, "13": 1 },
    pullNow: pull(2950),
  };
}

const read = (change: (facts: Facts) => void = () => {}) => {
  const facts = green();
  change(facts);
  return requiredCheckProblems({ commit: COMMIT, ...facts });
};
const problems = (change: (facts: Facts) => void) => read(change).problems;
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

  it("passes on the one open pull request's own runs, beside a develop push run whose e2e-gate was skipped and a red check of another name", () => {
    const result = read();
    expect(result.problems).toEqual([]);
    expect(result.verdict).toEqual({
      commit: COMMIT,
      pullRequest: 2950,
      runs: [
        { workflow: CI, event: "pull_request", id: 11, attempt: 1 },
        { workflow: CII, event: "pull_request", id: 12, attempt: 1 },
        { workflow: SOURCE, event: "pull_request_target", id: 13, attempt: 1 },
      ],
    });
  });
});

describe("the release is read from exactly one open pull request into production", () => {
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
        facts.pulls[0]!.head_repo = FORK;
      },
      /no open pull request into production has this commit as its head/,
    ],
    [
      "two open pull requests into production at the commit, naming both",
      (facts) => {
        facts.pulls.push(pull(2951, { head_ref: "develop" }));
      },
      /more than one open pull request into production has this commit as its head \(#2950, #2951\)/,
    ],
  ])("refuses %s", (_label, change, message) => {
    expect(problems(change)).toContainEqual(expect.stringMatching(message));
  });

  it.each<[string, (facts: Facts) => void, RegExp]>([
    [
      "no pull request run of CI",
      (facts) => {
        facts.runs = facts.runs.filter((row) => row.id !== 11);
      },
      /no pull_request run of \.github\/workflows\/ci\.yml belongs to pull request #2950/,
    ],
    [
      "a run on another branch only",
      (facts) => {
        runWith(facts, 12).head_branch = "develop";
      },
      /no pull_request run of \.github\/workflows\/ci-integration\.yml belongs to pull request #2950/,
    ],
    [
      "a run of the same name from another workflow file",
      (facts) => {
        runWith(facts, 11).path = ".github/workflows/other.yml";
      },
      /no pull_request run of \.github\/workflows\/ci\.yml belongs/,
    ],
    [
      "no release-source-gate run",
      (facts) => {
        facts.runs = facts.runs.filter((row) => row.id !== 13);
      },
      /no pull_request_target run of \.github\/workflows\/release-source\.yml belongs/,
    ],
    [
      "a run created before the pull request was opened, which an earlier pull request left on the commit",
      (facts) => {
        runWith(facts, 11).created_at = BEFORE;
      },
      /no pull_request run of \.github\/workflows\/ci\.yml belongs/,
    ],
    [
      "a run that GitHub lists under another pull request",
      (facts) => {
        runWith(facts, 12).pull_requests = [
          { number: 2940, base_ref: "production" },
        ];
      },
      /no pull_request run of \.github\/workflows\/ci-integration\.yml belongs/,
    ],
    [
      "a run that GitHub lists under this pull request into another base",
      (facts) => {
        runWith(facts, 11).pull_requests = [
          { number: 2950, base_ref: "develop" },
        ];
      },
      /no pull_request run of \.github\/workflows\/ci\.yml belongs/,
    ],
    [
      "a fork's green run as the only run of CI",
      (facts) => {
        runWith(facts, 11).head_repo = FORK;
      },
      /no pull_request run of \.github\/workflows\/ci\.yml belongs/,
    ],
  ])(
    "counts no run that is not the pull request's: %s",
    (_label, change, message) => {
      expect(problems(change)).toContainEqual(expect.stringMatching(message));
    },
  );

  it("accepts a run that lists no pull request when every other field binds it, as GitHub lists none for some runs", () => {
    expect(
      problems((facts) => {
        for (const row of facts.runs) row.pull_requests = [];
      }),
    ).toEqual([]);
  });

  it("ignores a fork's failed run beside the pull request's own green run", () => {
    expect(
      problems((facts) => {
        facts.runs.push(
          run(31, CI, "pull_request", {
            head_repo: FORK,
            conclusion: "failure",
          }),
        );
        facts.jobsByRun["31"] = [job("ci-gate", { conclusion: "failure" })];
      }),
    ).toEqual([]);
  });

  it("takes the latest of the pull request's runs of a workflow as its verdict", () => {
    const newer = "2026-12-03T05:00:00Z";
    const redThenGreen = read((facts) => {
      runWith(facts, 11).conclusion = "failure";
      jobIn(facts, "11", "ci-gate").conclusion = "failure";
      facts.runs.push(run(14, CI, "pull_request", { created_at: newer }));
      facts.jobsByRun["14"] = [job("ci-gate")];
    });
    expect(redThenGreen.problems).toEqual([]);
    expect(redThenGreen.verdict.runs[0]).toEqual({
      workflow: CI,
      event: "pull_request",
      id: 14,
      attempt: 1,
    });
    expect(
      problems((facts) => {
        facts.runs.push(
          run(14, CI, "pull_request", {
            created_at: newer,
            conclusion: "failure",
          }),
        );
        facts.jobsByRun["14"] = [job("ci-gate", { conclusion: "failure" })];
      }),
    ).toEqual([
      expect.stringMatching(/required check ci-gate is failure .*runs\/14/),
    ]);
  });
});

describe("the verdict is the six required jobs' own results", () => {
  it.each<[string, (facts: Facts) => void, RegExp]>([
    [
      "a skipped e2e-gate",
      (facts) => {
        jobIn(facts, "12", "e2e-gate").conclusion = "skipped";
      },
      /required check e2e-gate is skipped/,
    ],
    [
      "a neutral migrate",
      (facts) => {
        jobIn(facts, "12", "migrate").conclusion = "neutral";
      },
      /required check migrate is neutral/,
    ],
    [
      "a smoke that is still running",
      (facts) => {
        Object.assign(jobIn(facts, "12", "smoke"), {
          status: "in_progress",
          conclusion: null,
        });
      },
      /required check smoke is in_progress/,
    ],
    [
      "a release-source-gate with no job of that name",
      (facts) => {
        facts.jobsByRun["13"] = [];
      },
      /required check release-source-gate: 0 jobs of that name/,
    ],
    [
      "two jobs named ci-gate in one run",
      (facts) => {
        facts.jobsByRun["11"]!.push(job("ci-gate"));
      },
      /required check ci-gate: 2 jobs of that name/,
    ],
  ])("refuses %s, and names the required job", (_label, change, message) => {
    expect(problems(change)).toContainEqual(expect.stringMatching(message));
  });

  it("neither refuses nor allows on a job outside the six, failed or still running", () => {
    expect(
      problems((facts) => {
        Object.assign(runWith(facts, 11), {
          status: "completed",
          conclusion: "failure",
        });
        facts.jobsByRun["11"]!.push(
          job("shadscan-report / report", { conclusion: "failure" }),
        );
        Object.assign(runWith(facts, 12), {
          status: "in_progress",
          conclusion: null,
        });
        facts.jobsByRun["12"]!.push(
          job("local-only-advisory", {
            status: "in_progress",
            conclusion: null,
          }),
        );
      }),
    ).toEqual([]);
  });
});

describe("the scan of every check of a required name on the commit fails closed", () => {
  it("refuses an empty list of check runs, naming each required check", () => {
    expect(
      problems((facts) => {
        facts.checkRuns = [];
      }),
    ).toEqual(
      NAMES.map((name) =>
        expect.stringMatching(
          new RegExp(`no check run named ${name} from GitHub Actions`),
        ),
      ),
    );
  });

  it("does not take another app's check of the same name for the required one", () => {
    expect(
      problems((facts) => {
        facts.checkRuns = facts.checkRuns.map((row) =>
          row.name === "migrate"
            ? { ...row, app: "another-app", app_id: 99 }
            : row,
        );
      }),
    ).toEqual([
      expect.stringMatching(/no check run named migrate from GitHub Actions/),
    ]);
  });

  it.each([
    "failure",
    "cancelled",
    "timed_out",
    "stale",
    "action_required",
    "startup_failure",
    "a-conclusion-nobody-knows",
  ])(
    "refuses a completed check of a required name that is %s",
    (conclusion) => {
      expect(
        problems((facts) => {
          facts.checkRuns.push(check("migrate", { conclusion }));
        }),
      ).toEqual([
        expect.stringMatching(
          new RegExp(`a check named migrate is ${conclusion} on this commit`),
        ),
      ]);
    },
  );

  it("refuses a completed check with no conclusion", () => {
    expect(
      problems((facts) => {
        facts.checkRuns.push(check("smoke", { conclusion: null }));
      }),
    ).toEqual([
      expect.stringMatching(/a check named smoke is without a conclusion/),
    ]);
  });

  it.each(["queued", "in_progress", "waiting", "a-status-nobody-knows"])(
    "refuses a check of a required name whose status is %s",
    (status) => {
      expect(
        problems((facts) => {
          facts.checkRuns.push(
            check("e2e-smoke-gate", { status, conclusion: null }),
          );
        }),
      ).toEqual([
        expect.stringMatching(
          new RegExp(`a check named e2e-smoke-gate is still ${status}`),
        ),
      ]);
    },
  );

  it("refuses an older failed run of the pull request through its check, although a later run passed", () => {
    expect(
      problems((facts) => {
        facts.checkRuns.push(check("ci-gate", { conclusion: "failure" }));
      }),
    ).toEqual([
      expect.stringMatching(/a check named ci-gate is failure on this commit/),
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
    const runNow = /\/actions\/runs\/(\d+)$/u.exec(endpoint);
    let stdout = "";
    if (jobs) stdout = lines(facts.jobsByRun[jobs[1]!] ?? []);
    else if (runNow)
      stdout = lines([
        {
          id: Number(runNow[1]),
          run_attempt: facts.attemptsNow[runNow[1]!] ?? 1,
        },
      ]);
    else if (/\/pulls\/\d+$/u.test(endpoint))
      stdout = lines(facts.pullNow ? [facts.pullNow] : []);
    else if (endpoint.includes("/pulls?") && endpoint.includes("base="))
      stdout = lines(facts.pulls);
    else if (endpoint.includes("/pulls?")) stdout = lines(facts.branchPulls);
    else if (endpoint.includes("/actions/runs?")) stdout = lines(facts.runs);
    else if (endpoint.includes("/check-runs?")) stdout = lines(facts.checkRuns);
    else return { status: 2, stdout: "", stderr: `unexpected ${endpoint}` };
    return { status: 0, stdout, stderr: "" };
  };
  return { gh, calls };
}

describe("the release's read: what it asks GitHub, and what it does when it cannot read", () => {
  it("asks github.com by name, in the fixed repository, by the exact commit, for the latest attempt, and reads the jobs of the three bound runs only", () => {
    const { gh, calls } = fakeGh(green());
    const result = readRequiredChecks({ commit: COMMIT, run: gh });
    expect(result.ok).toBe(true);
    expect(
      calls.map((args) => args.find((arg) => arg.startsWith("repos/"))),
    ).toEqual([
      `repos/${REPO}/pulls?state=open&base=production&per_page=100`,
      `repos/${REPO}/pulls?state=all&head=Asymmetric-al:release%2F2026-12-03&per_page=100`,
      `repos/${REPO}/actions/runs?head_sha=${COMMIT}&per_page=100`,
      `repos/${REPO}/actions/runs/11/jobs?filter=latest&per_page=100`,
      `repos/${REPO}/actions/runs/12/jobs?filter=latest&per_page=100`,
      `repos/${REPO}/actions/runs/13/jobs?filter=latest&per_page=100`,
      `repos/${REPO}/actions/runs/11`,
      `repos/${REPO}/actions/runs/12`,
      `repos/${REPO}/actions/runs/13`,
      `repos/${REPO}/commits/${COMMIT}/check-runs?filter=latest&per_page=100`,
      `repos/${REPO}/pulls/2950`,
    ]);
    for (const args of calls) {
      expect(args.slice(0, 4)).toEqual([
        "api",
        "--hostname",
        "github.com",
        "--paginate",
      ]);
      expect(args).toContain("--jq");
      expect(args.join(" ")).not.toMatch(/-X|--method|-f |-F |--input/u);
    }
  });

  it("stops after the first question when no single pull request can be read", () => {
    const facts = green();
    facts.pulls = [];
    const { gh, calls } = fakeGh(facts);
    const result = readRequiredChecks({ commit: COMMIT, run: gh });
    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(evaluateRequiredChecks(result, COMMIT).allowed).toBe(false);
  });

  it("reads rows from more than one page: the pull request's run is found after a hundred others", () => {
    const facts = green();
    const others = Array.from({ length: 120 }, (_unused, index) =>
      run(1000 + index, ".github/workflows/api-contract.yml", "push", {
        head_branch: "develop",
        pull_requests: [],
      }),
    );
    facts.runs = [...others, ...facts.runs];
    const { gh } = fakeGh(facts);
    const result = readRequiredChecks({ commit: COMMIT, run: gh });
    expect(evaluateRequiredChecks(result, COMMIT).allowed).toBe(true);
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
      { "base=": { status: null, error: new Error("spawnSync gh ENOENT") } },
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
      "a second page fails after a first page of rows was printed",
      {
        "/actions/runs?": {
          status: 1,
          stdout: JSON.stringify(run(11, CI, "pull_request")),
          stderr: "gh: Server Error (HTTP 502)",
        },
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
    [
      "a pull request row lacks the time it was opened",
      {
        "base=": {
          status: 0,
          stdout: JSON.stringify({ ...pull(2950), created_at: null }),
        },
      },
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
    expect(source).not.toMatch(/process\.env\s*\.|process\.env\s*\[/u);
  });
});

describe("the reader refuses where it cannot be sure (AL-2671, fix round 2, R5b)", () => {
  const EARLIER_PULL = {
    state: "closed",
    created_at: "2026-12-03T03:00:00Z",
  };

  it("counts no run that started before the pull request was opened, by any margin: there is no grace period", () => {
    expect(
      problems((facts) => {
        runWith(facts, 11).created_at = "2026-12-03T03:59:59Z";
      }),
    ).toEqual([
      expect.stringMatching(
        /no pull_request run of \.github\/workflows\/ci\.yml belongs to pull request #2950 on this commit \(1 started before it was opened at 2026-12-03T04:00:00Z and belong to an earlier pull request\)/,
      ),
    ]);
  });

  it("refuses a run that may be a predecessor's: another pull request into production from the branch closed less than five minutes before the run started", () => {
    expect(
      problems((facts) => {
        facts.branchPulls.push(
          pull(2940, { ...EARLIER_PULL, closed_at: "2026-12-03T03:59:30Z" }),
        );
      }),
    ).toEqual(
      [11, 12, 13].map((id) =>
        expect.stringMatching(
          new RegExp(
            `cannot tell whether .*runs/${id} is a run of pull request #2950 or of #2940, which went into production from the same branch and closed at 2026-12-03T03:59:30Z`,
          ),
        ),
      ),
    );
  });

  it("counts the run when the predecessor closed more than five minutes before it started", () => {
    expect(
      problems((facts) => {
        facts.branchPulls.push(
          pull(2940, { ...EARLIER_PULL, closed_at: "2026-12-03T03:55:00Z" }),
        );
      }),
    ).toEqual([]);
  });

  it.each<[string, (facts: Facts) => void]>([
    [
      "the second reading shows it closed",
      (facts) => {
        facts.branchPulls = [pull(2950, { state: "closed", closed_at: AFTER })];
      },
    ],
    [
      "the second reading does not list it",
      (facts) => {
        facts.branchPulls = [];
      },
    ],
    [
      "the second reading shows another head",
      (facts) => {
        facts.branchPulls = [pull(2950, { head_sha: OTHER })];
      },
    ],
    [
      "the second reading shows another base",
      (facts) => {
        facts.branchPulls = [pull(2950, { base_ref: "develop" })];
      },
    ],
    [
      "the last reading shows it closed",
      (facts) => {
        facts.pullNow = pull(2950, { state: "closed", closed_at: AFTER });
      },
    ],
    [
      "the last reading shows it merged away",
      (facts) => {
        facts.pullNow = null;
      },
    ],
  ])(
    "reads the pull request once and refuses when a later answer differs: %s",
    (_label, change) => {
      expect(problems(change)).toContainEqual(
        expect.stringMatching(
          /pull request #2950 changed while its checks were being read \(it was open into production at c{12}; a later answer shows it /,
        ),
      );
    },
  );

  it("refuses another open pull request into production from the branch that only the second reading shows", () => {
    expect(
      problems((facts) => {
        facts.branchPulls.push(
          pull(2952, { head_sha: OTHER, created_at: BEFORE }),
        );
      }),
    ).toContainEqual(
      expect.stringMatching(
        /the branch release\/2026-12-03 has another open pull request into production \(#2952\)/,
      ),
    );
  });

  it.each<[string, (facts: Facts) => void]>([
    [
      "the run's attempt, read again after its jobs, is a later one",
      (facts) => {
        facts.attemptsNow["12"] = 2;
      },
    ],
    [
      "the jobs read are those of a later attempt",
      (facts) => {
        for (const row of facts.jobsByRun["12"]!) row.run_attempt = 2;
      },
    ],
  ])(
    "refuses a re-run that started between two answers: %s",
    (_label, change) => {
      const result = read(change);
      expect(result.problems).toEqual([
        expect.stringMatching(
          /runs\/12 was re-run while its jobs were being read \(attempt 1 in the list of runs, attempt 2 after it\)/,
        ),
      ]);
      expect(result.verdict.runs[1]).toEqual({
        workflow: CII,
        event: "pull_request",
        id: 12,
        attempt: 1,
      });
    },
  );

  it("reads each bound run again after its jobs, and the pull request again last", () => {
    const facts = green();
    facts.attemptsNow["13"] = 3;
    const { gh, calls } = fakeGh(facts);
    const verdict = evaluateRequiredChecks(
      readRequiredChecks({ commit: COMMIT, run: gh }),
      COMMIT,
    );
    expect(verdict.allowed).toBe(false);
    expect(verdict.message).toMatch(/runs\/13 was re-run/);
    const endpoints = calls.map(
      (args) => args.find((arg) => arg.startsWith("repos/")) ?? "",
    );
    const at = (fragment: string) =>
      endpoints.findIndex((endpoint) => endpoint.endsWith(fragment));
    expect(at("/actions/runs/13")).toBeGreaterThan(
      at("/actions/runs/13/jobs?filter=latest&per_page=100"),
    );
    expect(at("/pulls/2950")).toBe(endpoints.length - 1);
  });
});

describe("the reader does not refuse a healthy release (AL-2671, fix round 2, R5c)", () => {
  const siblingRuns = (facts: Facts, created_at: string, more: Row = {}) => {
    facts.runs.push(
      run(41, CI, "pull_request", { created_at, ...more }),
      run(42, CII, "pull_request", { created_at, ...more }),
    );
    facts.jobsByRun["41"] = [job("lint"), job("ci-gate")];
    facts.jobsByRun["42"] = [
      job("migrate"),
      job("smoke"),
      job("e2e-smoke-gate"),
      job("e2e-gate", { conclusion: "skipped" }),
    ];
    facts.checkRuns.push(
      check("ci-gate"),
      check("migrate"),
      check("smoke"),
      check("e2e-smoke-gate"),
      check("e2e-gate", { conclusion: "skipped" }),
    );
  };

  it("passes with a sibling pull request into another base that was opened later and closed: its newer run, which skips e2e-gate, is not the production pull request's", () => {
    const result = read((facts) => {
      facts.branchPulls.push(
        pull(2952, {
          base_ref: "develop",
          state: "closed",
          created_at: "2026-12-03T05:00:00Z",
          closed_at: "2026-12-03T05:30:00Z",
        }),
      );
      siblingRuns(facts, "2026-12-03T05:00:07Z", { pull_requests: [] });
    });
    expect(result.problems).toEqual([]);
    expect(result.verdict.runs[1]).toEqual({
      workflow: CII,
      event: "pull_request",
      id: 12,
      attempt: 1,
    });
  });

  it("passes with a sibling pull request into another base that is open at the same time, whose runs GitHub lists under both", () => {
    const both = [
      { number: 2950, base_ref: "production" },
      { number: 2952, base_ref: "develop" },
    ];
    const result = read((facts) => {
      facts.branchPulls.push(
        pull(2952, { base_ref: "develop", created_at: BEFORE }),
      );
      for (const row of facts.runs) {
        if (row.head_branch === BRANCH) row.pull_requests = both;
      }
      siblingRuns(facts, "2026-12-03T04:00:08Z", { pull_requests: both });
    });
    expect(result.problems).toEqual([]);
    expect(result.verdict.runs[1]!.id).toBe(12);
  });

  it("still refuses when only the sibling's run is there: a run that skips e2e-gate is never taken for the production pull request's", () => {
    expect(
      problems((facts) => {
        facts.branchPulls.push(
          pull(2952, { base_ref: "develop", created_at: BEFORE }),
        );
        jobIn(facts, "12", "e2e-gate").conclusion = "skipped";
      }),
    ).toEqual([
      expect.stringMatching(
        /no pull_request run of \.github\/workflows\/ci-integration\.yml belongs to pull request #2950 on this commit \(1 skipped e2e-gate and were taken for #2952 into develop, from the same branch\)/,
      ),
    ]);
  });

  it("passes with a failed check of a required name that another app reported: only GitHub Actions' rows decide, as branch protection selects that app", () => {
    expect(
      problems((facts) => {
        facts.checkRuns.push(
          check("migrate", {
            conclusion: "failure",
            app: "another-ci",
            app_id: 4242,
          }),
          check("ci-gate", {
            status: "in_progress",
            conclusion: null,
            app: null,
            app_id: null,
          }),
        );
      }),
    ).toEqual([]);
  });
});

describe("the last read compares itself with the first", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0))
      rmSync(dir, { recursive: true, force: true });
  });
  const verdictFile = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "release-verdict-"));
    dirs.push(dir);
    return path.join(dir, "checks.json");
  };
  const assertWith = (facts: Facts, options: Row) =>
    assertRequiredChecksGreen({
      commit: COMMIT,
      run: fakeGh(facts).gh,
      log: () => {},
      ...options,
    });

  it("writes what it read, and accepts the same reading again", () => {
    const file = verdictFile();
    assertWith(green(), { writeVerdict: file });
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
      commit: COMMIT,
      pullRequest: 2950,
    });
    expect(() => assertWith(green(), { sameAs: file })).not.toThrow();
  });

  it.each<[string, (facts: Facts) => void]>([
    [
      "a run was re-run and is green again",
      (facts) => {
        runWith(facts, 12).run_attempt = 2;
        facts.attemptsNow["12"] = 2;
        for (const row of facts.jobsByRun["12"]!) row.run_attempt = 2;
      },
    ],
    [
      "another pull request now holds the commit",
      (facts) => {
        facts.pulls = [pull(2960)];
        facts.branchPulls = [pull(2960)];
        facts.pullNow = pull(2960);
        for (const row of facts.runs) {
          if (row.head_branch === BRANCH) {
            row.pull_requests = [{ number: 2960, base_ref: "production" }];
          }
        }
      },
    ],
  ])(
    "refuses a green reading that differs from the first: %s",
    (_label, change) => {
      const file = verdictFile();
      assertWith(green(), { writeVerdict: file });
      const later = green();
      change(later);
      expect(() => assertWith(later, { sameAs: file })).toThrow(
        /changed on c{40} since the release command read them/,
      );
    },
  );

  it("refuses when the first reading cannot be read", () => {
    expect(() =>
      assertWith(green(), { sameAs: path.join(verdictFile(), "absent") }),
    ).toThrow(/could not read the release command's first reading/);
  });
});

const sandboxes: string[] = [];
afterEach(() => {
  for (const dir of sandboxes.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function cli(facts: Facts | null, args: string[], env: Row = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "release-required-checks-"));
  sandboxes.push(root);
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  symlinkSync(process.execPath, path.join(bin, "node"));
  const hostLog = path.join(root, "hosts.log");
  if (facts) {
    writeFileSync(path.join(root, "facts.json"), JSON.stringify(facts));
    writeFileSync(
      path.join(bin, "gh"),
      [
        "#!/usr/bin/env node",
        'const fs = require("node:fs");',
        "const facts = JSON.parse(fs.readFileSync(process.env.REQUIRED_CHECKS_FACTS, 'utf8'));",
        "const args = process.argv.slice(2);",
        "fs.appendFileSync(process.env.REQUIRED_CHECKS_HOSTS, (process.env.GH_HOST || '') + ' ' + args[args.indexOf('--hostname') + 1] + '\\n');",
        "const endpoint = args.find((arg) => arg.startsWith('repos/')) || '';",
        "const jobs = /\\/actions\\/runs\\/(\\d+)\\/jobs\\?/.exec(endpoint);",
        "const runNow = /\\/actions\\/runs\\/(\\d+)$/.exec(endpoint);",
        "let rows;",
        "if (jobs) rows = facts.jobsByRun[jobs[1]] || [];",
        "else if (runNow) rows = [{ id: Number(runNow[1]), run_attempt: facts.attemptsNow[runNow[1]] || 1 }];",
        "else if (/\\/pulls\\/\\d+$/.test(endpoint)) rows = facts.pullNow ? [facts.pullNow] : [];",
        "else if (endpoint.includes('/pulls?') && endpoint.includes('base=')) rows = facts.pulls;",
        "else if (endpoint.includes('/pulls?')) rows = facts.branchPulls;",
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
      REQUIRED_CHECKS_HOSTS: hostLog,
      ...env,
    } as NodeJS.ProcessEnv,
  });
  return {
    root,
    status: result.status,
    output: `${result.stdout}\n${result.stderr}`,
    hosts: existsSync(hostLog)
      ? readFileSync(hostLog, "utf8").split("\n").filter(Boolean)
      : [],
  };
}

describe("bun run verify:release-required-checks", () => {
  const linux = process.platform !== "win32";

  it.skipIf(!linux)(
    "exits 0 on a green commit, and asks github.com although the environment names another host",
    () => {
      const result = cli(green(), ["--commit", COMMIT], {
        GH_HOST: "github.enterprise.example",
      });
      expect(result.status, result.output).toBe(0);
      expect(result.output).toMatch(
        /required checks on cccccccccccc: .* are green/,
      );
      expect(result.hosts).toHaveLength(11);
      expect(new Set(result.hosts)).toEqual(new Set(["github.com github.com"]));
    },
  );

  it.skipIf(!linux)(
    "exits non-zero and lists the problem when a required check is not green",
    () => {
      const facts = green();
      facts.checkRuns.push(check("migrate", { conclusion: "cancelled" }));
      const result = cli(facts, ["--commit", COMMIT]);
      expect(result.status, result.output).toBe(1);
      expect(result.output).toMatch(/a check named migrate is cancelled/);
    },
  );

  it.skipIf(!linux)(
    "writes its reading for the push hook, and the hook's read with --same-as passes on the same facts",
    () => {
      const first = cli(green(), [
        "--commit",
        COMMIT,
        "--write-verdict",
        "v.json",
      ]);
      expect(first.status, first.output).toBe(0);
      const file = path.join(first.root, "v.json");
      expect(JSON.parse(readFileSync(file, "utf8")).pullRequest).toBe(2950);
      const again = cli(green(), ["--commit", COMMIT, "--same-as", file]);
      expect(again.status, again.output).toBe(0);
    },
  );

  it.skipIf(!linux)(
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

  it.skipIf(!linux).each([
    ["--same-as", ["--commit", COMMIT, "--same-as"]],
    ["--write-verdict", ["--commit", COMMIT, "--write-verdict"]],
    ["--same-as", ["--same-as", "--commit", COMMIT]],
    [
      "--write-verdict",
      ["--commit", COMMIT, "--write-verdict", "--same-as", "v.json"],
    ],
  ])(
    "R8: refuses %s given without a value, although every check is green, and reads nothing",
    (option, args) => {
      const result = cli(green(), args);
      expect(result.status, result.output).toBe(1);
      expect(result.output).toContain(`${option} is given without a value`);
      expect(result.output).toMatch(/Usage: node scripts\/release/);
      expect(result.output).not.toMatch(/are green/);
      expect(result.hosts).toEqual([]);
      expect(existsSync(path.join(result.root, "v.json"))).toBe(false);
    },
  );

  it.skipIf(!linux)(
    "R8: refuses an argument it does not know, and still takes a check-only call",
    () => {
      const unknown = cli(green(), ["--commit", COMMIT, "--verbose"]);
      expect(unknown.status, unknown.output).toBe(1);
      expect(unknown.output).toContain("unknown argument --verbose");
      const plain = cli(green(), ["--", "--commit", COMMIT]);
      expect(plain.status, plain.output).toBe(0);
    },
  );
});
