import { readFileSync } from "node:fs";

import { assert, describe, expect, it } from "vitest";

import {
  allSteps,
  ifExpression,
  loadWorkflowDocument,
  loadWorkflowJobs,
  needsList,
  SAME_REPO_GUARD,
  stripExpressionWrapper,
  workflowTriggerEvents,
} from "../helpers/workflow-yaml";
import type { WorkflowJob } from "../helpers/workflow-yaml";

const WORKFLOW = ".github/workflows/oracles.yml";
const source = readFileSync(WORKFLOW, "utf-8");
const document = loadWorkflowDocument(WORKFLOW);
const jobs = loadWorkflowJobs(WORKFLOW);
const ciJobs = loadWorkflowJobs(".github/workflows/ci.yml");

const job = (id: string): WorkflowJob => {
  const found = jobs[id];
  expect(found, id).toBeDefined();
  assert.isDefined(found, id);

  return found;
};

const commands = (id: string) =>
  allSteps(job(id))
    .map((step) => step.run ?? "")
    .filter((run) => run !== "");

const stepRunning = (id: string, command: string) => {
  const found = allSteps(job(id)).find((step) =>
    (step.run ?? "").includes(command),
  );

  expect(found, command).toBeDefined();

  return found ?? {};
};

describe("the oracles workflow is the advisory tier", () => {
  it("is no part of the required gate", () => {
    const gate = ciJobs["ci-gate"];
    expect(gate).toBeDefined();
    assert.isDefined(gate);
    expect(needsList(gate)).not.toContain("gaps");
    expect(needsList(gate)).not.toContain("explore");
    expect(Object.keys(jobs).sort()).toEqual(["explore", "gaps"]);
  });

  it("reads the repository and holds no secret", () => {
    expect(document.permissions).toEqual({ contents: "read" });
    expect(source).not.toMatch(/\bsecrets\./);
    expect(source).not.toMatch(/github\.token|GITHUB_TOKEN|GH_TOKEN/);

    for (const id of Object.keys(jobs)) {
      expect(job(id).permissions, id).toBeUndefined();
    }
  });

  it("runs on pull requests, develop, a weekly schedule and on request without repeating the queue commit", () => {
    expect(workflowTriggerEvents(document).sort()).toEqual([
      "pull_request",
      "push",
      "schedule",
      "workflow_dispatch",
    ]);
  });

  it("bounds each job on a hosted runner", () => {
    for (const id of Object.keys(jobs)) {
      expect(job(id)["runs-on"], id).toBe("ubuntu-latest");
      expect(job(id)["timeout-minutes"], id).toBe(30);
    }
  });
});

describe("the gap job", () => {
  it("runs Core's gate, which judges the results file, and never the tool alone", () => {
    const step = stepRunning("gaps", "bun run oracles:gaps");
    expect(step.run).toBe("bun run oracles:gaps");
    expect(step.if).toBeUndefined();
    expect(step["continue-on-error"]).toBeUndefined();

    for (const command of commands("gaps")) {
      expect(command).not.toMatch(/oracle-gaps\/index\.mjs|\boracle-gaps\s+--/);
    }
  });

  it("lets the gate choose how many changes run at once, so they do not take each other's share of a change's ten seconds", () => {
    expect(source).not.toContain("ORACLE_GAPS_CONTEXTS");
  });

  it("never runs code from a fork, and leaves the schedule to the explore job", () => {
    const condition = ifExpression(job("gaps"));
    expect(condition).toContain(SAME_REPO_GUARD);
    expect(condition).toContain("github.event_name != 'schedule'");
  });

  it("keeps the results for whoever triages a failure", () => {
    const upload = allSteps(job("gaps")).find((step) =>
      (step.uses ?? "").startsWith("actions/upload-artifact@"),
    );

    expect(upload?.if).toBe("always()");
    expect(upload?.with?.path).toBe(`\${{ runner.temp }}/oracle-gaps/`);
    expect(commands("gaps").join("\n")).toContain(
      'echo "TMPDIR=$RUNNER_TEMP/oracle-gaps" >> "$GITHUB_ENV"',
    );
  });
});

describe("the explore job", () => {
  it("runs on the schedule and on request only", () => {
    expect(stripExpressionWrapper(ifExpression(job("explore")))).toBe(
      "github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'",
    );
  });

  it("asks the runner for fresh seeds, so the flag is not handed to Vitest", () => {
    const step = stepRunning("explore", "bun run test:oracles");
    expect(step.run).toContain("bun run test:oracles --explore");
    expect(step.run).not.toContain("-- --explore");
    expect(step.run).toContain("set -o pipefail");
  });

  it("writes each property's seed to the job summary whether or not a law failed", () => {
    const step = stepRunning("explore", "GITHUB_STEP_SUMMARY");
    expect(step.if).toBe("always()");
    expect(step.run).toContain("grep -a '^ORACLE_SEED '");
  });
});
