import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import { workflowTriggers } from "../helpers/local-supabase-trigger";
import { CI, REQUIRED_CHECKS } from "../helpers/required-ci-checks";
import {
  REPOSITORY,
  allSteps,
  loadWorkflowDocument,
  loadWorkflowJobs,
  runStepShellArgv,
  scriptSpawnEnv,
} from "../helpers/workflow-yaml";

const WORKFLOW = ".github/workflows/develop-landed.yml";
const SHADSCAN = "./.github/workflows/shadscan.yml";
const SHA = "3f2c9e1d0b8a7f6e5d4c3b2a19087f6e5d4c3b2a";
const EARLIER_SHA = "a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9";
const REQUIRED = Object.values(REQUIRED_CHECKS).flat();

const FULL_TESTS = [
  "workflow run ci.yml --ref develop",
  "workflow run local-supabase.yml --ref develop",
  "workflow run api-contract.yml --ref develop",
];

const SLEEP = String.raw`#!/usr/bin/env bash
printf 'sleep %s\n' "$*" >> "$STUB/calls"
`;

const GH = String.raw`#!/usr/bin/env bash
printf '%s\n' "$*" >> "$STUB/calls"
if [ "$1" = workflow ]; then
  exec jq -e --arg workflow "$3" '.refused | index($workflow) | not' "$STUB/state.json" > /dev/null
fi
all=false
while [ $# -gt 0 ]; do
  case $1 in
    --paginate) all=true ;;
    --jq) filter=$2; shift ;;
    *) url=$1 ;;
  esac
  shift
done
waits=$(grep -c '^sleep ' "$STUB/calls")
page=$(jq --arg url "$url" --argjson all "$all" --argjson waits "$waits" '
  ($url | split("?")) as [$path, $query]
  | ($query | split("&") | map(split("=") | { (.[0]): .[1] }) | add) as $q
  | if $waits < .backAfter and any(.down[]; . as $end | $path | endswith($end)) then
      error("HTTP 502")
    elif $path | endswith("/actions/runs") then
      { workflow_runs: [.runs[] | select((.shownAfter // 0) <= $waits and
          ($q.event // .event) == .event and ($q.head_sha // .head_sha) == .head_sha)] }
    else
      { jobs: (.runs[] | select(.id == ($path | split("/")[-2] | tonumber)) | .attempts
          | if $q.filter == "all" then add else last end) }
    end
  | map_values(if $all then . else .[:($q.per_page // "30" | tonumber)] end)
' "$STUB/state.json") || exit 1
jq -br "$filter" <<< "$page"
`;

type Job = { name: string; conclusion: string | null };

type Run = {
  shownAfter?: number;
  id: number;
  event: string;
  head_sha: string;
  attempts: Job[][];
};

const passed = (name: string): Job => ({ name, conclusion: "success" });

const queueRuns = (
  jobs: (names: readonly string[]) => Job[][] = (names) => [names.map(passed)],
): Run[] =>
  Object.values(REQUIRED_CHECKS).map((names, index) => ({
    id: index + 1,
    event: "merge_group",
    head_sha: SHA,
    attempts: jobs(names),
  }));

const withResult = (check: string, conclusion: string | null) =>
  queueRuns((names) => [
    names.map((name) => (name === check ? { name, conclusion } : passed(name))),
  ]);

const pushSchema = z.object({ branches: z.array(z.string()).optional() });

function startsOnDevelopPush(file: string): boolean {
  const triggers = workflowTriggers(file);

  if (!("push" in triggers)) {
    return false;
  }

  const { branches } = pushSchema.parse(triggers.push ?? {});

  return branches === undefined || branches.includes("develop");
}

function queueProof() {
  const job = loadWorkflowJobs(WORKFLOW)["queue-proof"];
  assert(job, `${WORKFLOW} has no job queue-proof`);
  const [step, ...others] = allSteps(job);
  assert(step?.run !== undefined && others.length === 0, "one run step");

  return {
    job,
    step,
    script: step.run,
    env: z.record(z.string(), z.string()).parse(job.env),
  };
}

function prove(
  runs: Run[],
  {
    down = [],
    backAfter = Number.MAX_SAFE_INTEGER,
    refused = [],
  }: { down?: string[]; backAfter?: number; refused?: string[] } = {},
) {
  const { job, step, script, env } = queueProof();
  const [shell, args] = runStepShellArgv(step, job);
  const stub = mkdtempSync(path.join(tmpdir(), "develop-landed-"));

  try {
    writeFileSync(path.join(stub, "gh"), GH);
    chmodSync(path.join(stub, "gh"), 0o755);
    writeFileSync(path.join(stub, "sleep"), SLEEP);
    chmodSync(path.join(stub, "sleep"), 0o755);
    writeFileSync(
      path.join(stub, "state.json"),
      JSON.stringify({ runs, down, backAfter, refused }),
    );

    const withStubs = `STUB=$(cd "$STUB" && pwd)
export PATH="$STUB:$PATH"
${script}`;

    const result = spawnSync(shell, [...args, "-c", withStubs], {
      encoding: "utf-8",
      env: {
        ...scriptSpawnEnv({
          ...env,
          GH_TOKEN: "not-a-token",
          GH_REPO: REPOSITORY,
          SHA,
        }),
        STUB: stub,
      },
    });

    const log = path.join(stub, "calls");

    const calls = existsSync(log) ? readFileSync(log, "utf-8").split("\n") : [];

    const words = result.stdout.split(/\s+/);

    return {
      status: result.status,
      started: calls.filter((call) => call.startsWith("workflow ")),
      waits: calls.flatMap((call) =>
        call.startsWith("sleep ") ? [Number(call.slice("sleep ".length))] : [],
      ),
      unproven: REQUIRED.filter((check) => words.includes(check)),
      output: result.stdout,
    };
  } finally {
    rmSync(stub, { recursive: true, force: true });
  }
}

const PROVEN = { status: 0, started: [], unproven: [], waits: [] };

const unproven = (...checks: string[]) => ({
  status: 1,
  started: FULL_TESTS,
  unproven: checks,
});

describe("a commit that lands on develop is tested once, in the merge queue (AL-3537)", () => {
  it("asks on each develop push, and nowhere else, for the eight required checks", () => {
    expect(workflowTriggers(WORKFLOW)).toEqual({
      push: { branches: ["develop"] },
    });
    expect(queueProof().env.REQUIRED?.split(" ").sort()).toEqual(
      REQUIRED.toSorted(),
    );
    expect(REQUIRED).toHaveLength(8);
  });

  it("lets the proof start workflows and nothing else, and cannot skip or excuse it", () => {
    const { job, step, env } = queueProof();
    expect(loadWorkflowDocument(WORKFLOW).permissions).toEqual({
      contents: "read",
    });
    expect(job.permissions).toEqual({ actions: "write" });
    expect(Object.keys(job).sort()).toEqual([
      "env",
      "permissions",
      "runs-on",
      "steps",
      "timeout-minutes",
    ]);
    expect(Object.keys(step).sort()).toEqual(["name", "run"]);
    expect(env).toEqual({
      GH_TOKEN: `\${{ github.token }}`,
      GH_REPO: `\${{ github.repository }}`,
      SHA: `\${{ github.sha }}`,
      REQUIRED: env.REQUIRED,
    });
  });

  it("proves every landed commit at once: no concurrency group makes the proof wait for another push", () => {
    expect(loadWorkflowDocument(WORKFLOW)).not.toHaveProperty("concurrency");
    expect(queueProof().job).not.toHaveProperty("concurrency");
  });

  it("starts every workflow that holds a required check and no longer runs on a develop push", () => {
    const left = Object.keys(REQUIRED_CHECKS).filter(
      (file) => !startsOnDevelopPush(file),
    );

    expect(
      left
        .map((file) => `workflow run ${path.basename(file)} --ref develop`)
        .sort(),
    ).toEqual(FULL_TESTS.toSorted());

    for (const file of left) {
      expect(workflowTriggers(file), file).toHaveProperty(
        "workflow_dispatch",
        null,
      );
    }
  });

  it("is the one develop push run that updates the Shadscan tracking issue, with the access ci.yml gives that report and one report at a time", () => {
    const callers = readdirSync(".github/workflows")
      .map((file) => `.github/workflows/${file}`)
      .filter((file) =>
        Object.values(loadWorkflowJobs(file)).some(
          (job) => job.uses === SHADSCAN,
        ),
      );

    expect(callers.filter(startsOnDevelopPush)).toEqual([WORKFLOW]);
    expect(loadWorkflowJobs(WORKFLOW)["shadscan-report"]).toEqual({
      ...loadWorkflowJobs(CI)["shadscan-report"],
      concurrency: {
        group: "develop-landed-shadscan",
        "cancel-in-progress": false,
      },
    });
  });
});

describe("the queue proof reads the merge queue's own results", () => {
  it("passes and starts nothing when all eight are green", () => {
    expect(prove(queueRuns())).toMatchObject(PROVEN);
  });

  it.each(["smoke", "local-supabase"])(
    "fails and starts the full tests without %s, although a green check's name contains it",
    (check) => {
      const runs = queueRuns((names) => [
        names.filter((name) => name !== check).map(passed),
      ]);

      expect(prove(runs)).toMatchObject(unproven(check));
    },
  );

  it.each(["failure", "skipped", "cancelled", null])(
    "does not accept a required check that ended %s",
    (conclusion) => {
      expect(prove(withResult("migrate", conclusion))).toMatchObject(
        unproven("migrate"),
      );
    },
  );

  it.each([
    ["on a develop push", { event: "push" }],
    ["on another commit", { head_sha: EARLIER_SHA }],
  ])("does not accept eight green checks %s", (_where, other) => {
    const runs = queueRuns().map((run) => ({ ...run, ...other }));

    expect(prove(runs)).toMatchObject(unproven(...REQUIRED));
  });

  it("does not accept a called workflow's job that ends in a required name", () => {
    const runs = queueRuns((names) => [
      names.map((name) =>
        passed(name === "migrate" ? "nightly / migrate" : name),
      ),
    ]);

    const { status, started } = prove(runs);

    expect({ status, started }).toEqual({ status: 1, started: FULL_TESTS });
  });

  it("finds a required check behind a hundred other jobs", () => {
    const others = Array.from({ length: 120 }, (_, shard) =>
      passed(`test-unit (${shard})`),
    );

    const runs = queueRuns((names) => [[...others, ...names.map(passed)]]);

    expect(prove(runs)).toMatchObject(PROVEN);
  });

  it("reads a re-run job's latest attempt, whichever way it changed", () => {
    const red = (names: readonly string[]) =>
      names.map((name) => ({ name, conclusion: "failure" }));

    const green = (names: readonly string[]) => names.map(passed);

    expect(
      prove(queueRuns((names) => [red(names), green(names)])),
    ).toMatchObject(PROVEN);
    expect(
      prove(queueRuns((names) => [green(names), red(names)])),
    ).toMatchObject(unproven(...REQUIRED));
  });

  describe.each([
    ["the list of runs", "/actions/runs"],
    ["the first run's jobs", "/actions/runs/1/jobs"],
    ["the last run's jobs", "/actions/runs/4/jobs"],
  ])("when GitHub cannot give %s", (_, end) => {
    it.each([1, 4])(
      "asks again, and starts nothing, when it answers after %s waits",
      (backAfter) => {
        const { waits, ...result } = prove(queueRuns(), {
          down: [end],
          backAfter,
        });

        expect(result).toMatchObject({ status: 0, started: [], unproven: [] });
        expect(waits).toHaveLength(backAfter);
      },
    );

    it("proves nothing and starts the full tests when every read fails", () => {
      const { waits, ...result } = prove(queueRuns(), { down: [end] });

      expect(result).toMatchObject(unproven(...REQUIRED));
      expect(waits).toHaveLength(4);
    });
  });

  it.each([1, 2, 4])(
    "asks again, and starts nothing, when the green runs show only after %s waits",
    (shownAfter) => {
      const [first, ...others] = queueRuns();
      assert(first);
      const { waits, ...result } = prove([{ ...first, shownAfter }, ...others]);

      expect(result).toMatchObject({ status: 0, started: [], unproven: [] });
      expect(waits).toHaveLength(shownAfter);
    },
  );

  it("gives up after a few short waits that leave the job time to start the full tests", () => {
    const { waits, ...result } = prove([]);
    const total = waits.reduce((sum, wait) => sum + wait, 0);
    const limit = z.number().parse(queueProof().job["timeout-minutes"]) * 60;

    expect(result).toMatchObject(unproven(...REQUIRED));
    expect(waits).toHaveLength(4);
    expect(total).toBeGreaterThanOrEqual(45);
    expect(total).toBeLessThanOrEqual(limit / 3);
  });

  it("still starts the other two when GitHub refuses one, and says which did not start", () => {
    const result = prove([], { refused: ["ci.yml"] });

    expect(result).toMatchObject(unproven(...REQUIRED));
    expect(result.output).toContain("ci.yml");
    expect(result.output).not.toContain("api-contract.yml");
  });
});
