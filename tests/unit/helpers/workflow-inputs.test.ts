import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { assert, describe, expect, it, onTestFinished } from "vitest";

import { evaluateExpression, parseExpression } from "./github-expression";
import { pullRequestStarts, workflowTriggers } from "./local-supabase-trigger";
import { selfHostedRunnerProblems } from "./self-hosted-runner-guard";
import {
  ciGateStepReferencesNeedResults,
  effectiveStepEnv,
  envKeyProblems,
  jobRunsOn,
  loadWorkflowDocument,
  modelledKeyProblems,
  normalizeRunsOn,
  parseWorkflowSource,
  pinnedIfProblems,
  workflowJobs,
} from "./workflow-yaml";

function workflowFile(source: string) {
  const directory = mkdtempSync(path.join(tmpdir(), "workflow-inputs-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "probe.yml");
  writeFileSync(file, source);

  return file;
}

describe("workflow inputs", () => {
  it.each([
    { group: "pool" },
    { labels: "ubuntu-latest" },
    { group: "pool", labels: ["linux", "x64"] },
  ])("keeps runner mapping %j intact for R1", (mapping) => {
    const source = `on: push\njobs:\n  probe:\n    runs-on: ${JSON.stringify(mapping)}\n`;
    const { probe } = workflowJobs(parseWorkflowSource(source));
    assert(probe);
    expect(jobRunsOn(probe)).toStrictEqual(mapping);
    expect(normalizeRunsOn(jobRunsOn(probe))).toEqual(["[object Object]"]);
    expect(selfHostedRunnerProblems({ "probe.yml": source })).toContainEqual(
      expect.stringContaining(
        `probe.yml probe [R1] runs-on ${JSON.stringify(mapping)}`,
      ),
    );
  });

  it("identifies the workflow, job and invalid field", () => {
    const file = workflowFile("jobs:\n  build:\n    runs-on: 42\n");
    expect(() => loadWorkflowDocument(file)).toThrow(
      /probe\.yml.*jobs\.build\.runs-on/,
    );
  });

  it.each(["constructor", "__proto__"])(
    "reports an inherited job policy name %s without treating it as a pin",
    (id) => {
      const source = `jobs:\n  ${id}:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n`;
      const job = workflowJobs(parseWorkflowSource(source))[id];
      assert(job);
      const reason = `Job '${id}' conflicts with an inherited policy key`;
      expect(pinnedIfProblems(job)).toContain(reason);
      expect(envKeyProblems(job)).toContain(reason);
      expect(modelledKeyProblems(job, "reject")).toContain(reason);
    },
  );

  it.each(["constructor()", "__proto__()"])(
    "refuses unmodelled inherited expression function %s",
    (expression) => {
      expect(() =>
        evaluateExpression(parseExpression(expression), { contexts: {} }),
      ).toThrow(/Unsupported function .* is not modelled/);
    },
  );

  it("preserves numeric overflow when evaluating fromJSON", () => {
    expect(
      evaluateExpression(parseExpression("fromJSON('1e999')"), {
        contexts: {},
      }),
    ).toBe(Infinity);
    expect(
      evaluateExpression(parseExpression("fromJSON('[-1e999]')"), {
        contexts: {},
      }),
    ).toEqual([-Infinity]);
  });

  it("keeps result reference checks separate from environment validation", () => {
    const env = { CI_RESULTS: ["needs.build.result"] };
    expect(ciGateStepReferencesNeedResults({ env }, ["build"])).toBe(true);
    expect(ciGateStepReferencesNeedResults({ env }, ["lint"])).toBe(false);
    expect(
      ciGateStepReferencesNeedResults(
        { env: { CI_RESULTS: { result: "needs.build.result" } } },
        ["build"],
      ),
    ).toBe(false);
    expect(() => effectiveStepEnv({}, {}, env)).toThrow(
      /CI_RESULTS is not a scalar/,
    );
  });

  it("diagnoses a scalar trigger where a map is required", () => {
    const file = workflowFile("on: pull_request\n");
    expect(() => pullRequestStarts(file, "README.md")).toThrow(TypeError);
    expect(() => workflowTriggers(file)).toThrow("probe.yml: on");
  });

  it.each(["[push]", "[push, pull_request]"])(
    "does not find a pull_request key on the event list %s",
    (events) => {
      const file = workflowFile(`on: ${events}\n`);
      expect(pullRequestStarts(file, "README.md")).toBe(false);
      expect(() => workflowTriggers(file)).toThrow("probe.yml: on");
    },
  );

  it.each(["paths", "paths-ignore"])(
    "rejects a scalar %s instead of reading individual characters as patterns",
    (key) => {
      const file = workflowFile(
        `on:\n  pull_request:\n    ${key}: 'docs/**'\n`,
      );

      expect(workflowTriggers(file)).toEqual({
        pull_request: { [key]: "docs/**" },
      });
      expect(() => pullRequestStarts(file, "README.md")).toThrow(
        `probe.yml: on.pull_request.${key}`,
      );
    },
  );
});
