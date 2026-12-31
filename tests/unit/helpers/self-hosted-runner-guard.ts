/**
 * #2180 self-hosted runner guard (R1-R3). Pure functions over a map of
 * workflow file name to YAML source; the guard reads only the files it is
 * given. Rules and rationale: docs/ops/self-hosted-runners.md.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { isObject, isString } from "./workflow-values";
import {
  MODELED_TRIGGER_EVENTS,
  SAME_REPO_GUARD,
  isHostedUbuntuLabels,
  jobCallsReusableWorkflow,
  jobRunsOn,
  parseWorkflowSource,
  workflowTriggerEvents,
} from "./workflow-yaml";
import type {
  WorkflowDocument,
  WorkflowJob,
  WorkflowStep,
} from "./workflow-yaml";

export type Workflows = Record<string, string>;

/**
 * Approved self-hosted reachability set (R1): empty under the hosted CI policy.
 * Re-admitting any workflow requires the documented policy/spec amendment.
 */
export const SELF_HOSTED_ALLOWLIST: readonly string[] = [];

/** Events where untrusted content arrives with base-repository privileges (R3). */
export const PRIVILEGED_TRIGGER_EVENTS: readonly string[] = [
  "issue_comment",
  "pull_request_review",
  "pull_request_review_comment",
  "pull_request_target",
  "workflow_run",
];

const DOC_POINTER = "see docs/ops/self-hosted-runners.md";
const LOCAL_WORKFLOW = /^\.\/\.github\/workflows\/([^/@]+\.ya?ml)$/;
const EXPRESSION = /\$\{\{([\s\S]*?)\}\}/g;

type Rule = 1 | 2 | 3;

type Parsed = Record<string, WorkflowDocument>;

function problem(file: string, slot: string, rule: Rule, reason: string) {
  return `${file} ${slot} [R${rule}] ${reason}; ${DOC_POINTER}`;
}

/** Every `*.yml` and `*.yaml` file in `dir`, keyed by base name. */
export function loadWorkflows(dir = ".github/workflows"): Workflows {
  return Object.fromEntries(
    readdirSync(dir)
      .filter((file) => /\.ya?ml$/.test(file))
      .sort()
      .map((file) => [file, readFileSync(path.join(dir, file), "utf-8")]),
  );
}

function parseAll(workflows: Workflows): Parsed {
  return Object.fromEntries(
    Object.entries(workflows).map(([file, source]) => [
      file,
      parseWorkflowSource(source) ?? {},
    ]),
  );
}

function jobsOf(doc: WorkflowDocument): [string, WorkflowJob][] {
  const jobs = isObject(doc.jobs) ? doc.jobs : {};

  return Object.entries(jobs).filter(([, job]) => isObject(job));
}

function triggersOf(doc: WorkflowDocument): string[] {
  try {
    return workflowTriggerEvents(doc);
  } catch {
    return [];
  }
}

/** Hosted only for a literal `ubuntu-*` label (OQ-4); anything else fails closed. */
function isHostedJob(job: WorkflowJob): boolean {
  const runsOn = jobRunsOn(job);
  const labels = Array.isArray(runsOn) ? runsOn : [runsOn];

  return (
    labels.every(isString) &&
    labels.every((label) => !label.includes("${{")) &&
    isHostedUbuntuLabels(labels)
  );
}

function expressions(text: string): string[] {
  return [...text.matchAll(EXPRESSION)].map((match) => match[0].slice(3, -2));
}

function strings(value: unknown): string[] {
  if (isString(value)) {
    return [value];
  }

  if (Array.isArray(value)) {
    return value.flatMap(strings);
  }

  if (isObject(value)) {
    return Object.values(value).flatMap(strings);
  }

  return [];
}

/** `secrets.*` / `secrets[...]` in any expression; `github.token` is allowed (R3e). */
function usesSecrets(value: unknown): boolean {
  return strings(value).some((text) =>
    expressions(text).some((e) => /\bsecrets\b/i.test(e)),
  );
}

const windowsToolchainTriggers = {
  workflow_dispatch: null,
  pull_request: {
    paths: [
      ".github/workflows/windows-toolchain.yml",
      ".bun-version",
      ".node-version",
      ".husky/**",
      "bun.lock",
      "package.json",
      "oxfmt.config.mts",
      "oxlint.config.mts",
      "vitest.config.mts",
      "vitest.per-importer-alias.mts",
      "vitest.pin-workspace-packages.mts",
      "scripts/agent-hooks/**",
      "scripts/git/**",
      "scripts/github/local-stack-suite-profiles.mjs",
      "scripts/github/run-local-stack-suites.mjs",
      "scripts/github/realstack-suite-seconds.json",
      "scripts/github/run-realstack-shard.mjs",
      "scripts/lib/**",
      "scripts/oracles/lib/oracle-source.mjs",
      "scripts/verify/bun-version.mjs",
      "scripts/verify/failure-summary-reporter.cjs",
      "scripts/verify/module-mock-inventory.mts",
      "scripts/verify/node-version.mjs",
      "scripts/verify/source-tree.mts",
      "scripts/verify/static-values.mts",
      "scripts/verify/test-cases.mts",
      "scripts/verify/test-runners.mts",
      "scripts/verify/tests-naming-changes.mjs",
      "scripts/verify/typescript-*",
      "tooling/quality/**",
      "tooling/eslint-config/**",
      "tooling/typescript-config/**",
      "tests/fixtures/quality/**",
      "tests/setup/**",
      "tests/unit/helpers/self-hosted-runner-guard.ts",
      "tests/unit/scripts/agent-checkout.test.ts",
      "tests/unit/scripts/quality-*.test.ts",
      "tests/unit/scripts/typescript-*.test.ts",
      "tests/unit/workflows/windows-toolchain.test.ts",
    ],
  },
};

function isHostedPlacement(
  file: string,
  doc: WorkflowDocument,
  id: string,
  job: WorkflowJob,
): boolean {
  if (isHostedJob(job)) {
    return true;
  }

  return (
    file === "windows-toolchain.yml" &&
    id === "windows-toolchain" &&
    jobRunsOn(job) === "windows-2025" &&
    jobsOf(doc).length === 1 &&
    job.if === SAME_REPO_GUARD &&
    job.strategy === undefined &&
    job.environment === undefined &&
    job.permissions === undefined &&
    job.secrets === undefined &&
    isDeepStrictEqual(doc.permissions, { contents: "read" }) &&
    isDeepStrictEqual(doc.on, windowsToolchainTriggers) &&
    !usesSecrets(doc)
  );
}

/** The called workflow's file name for a local reusable call, else undefined. */
function localCallee(job: WorkflowJob): string | undefined {
  return LOCAL_WORKFLOW.exec(String(job.uses))?.[1];
}

function isRemoteCall(job: WorkflowJob): boolean {
  return jobCallsReusableWorkflow(job) && !String(job.uses).startsWith("./");
}

/** Workflow file name to whether it can reach a self-hosted runner (R1). */
function reachability(parsed: Parsed): Map<string, boolean> {
  const reach = new Map(Object.keys(parsed).map((file) => [file, false]));

  const jobReaches = (
    file: string,
    doc: WorkflowDocument,
    id: string,
    job: WorkflowJob,
  ): boolean => {
    if (!jobCallsReusableWorkflow(job)) {
      return !isHostedPlacement(file, doc, id, job);
    }

    const callee = localCallee(job);

    // Remote calls and unresolvable local calls fail closed.
    if (callee === undefined || !(callee in parsed)) {
      return true;
    }

    return reach.get(callee) === true;
  };

  // Fixpoint over local calls, so call cycles terminate without losing reach.
  for (let changed = true; changed;) {
    changed = false;

    for (const [file, doc] of Object.entries(parsed)) {
      if (
        reach.get(file) ||
        !jobsOf(doc).some(([id, job]) => jobReaches(file, doc, id, job))
      ) {
        continue;
      }

      reach.set(file, true);
      changed = true;
    }
  }

  return reach;
}

/** Sorted names of the workflows that can reach a self-hosted runner. */
export function reachableWorkflows(workflows: Workflows): string[] {
  const reach = reachability(parseAll(workflows));

  return [...reach]
    .flatMap(([file, reachable]) => (reachable ? [file] : []))
    .sort();
}

function r1Problems(parsed: Parsed, reach: Map<string, boolean>): string[] {
  const problems: string[] = [];

  for (const [file, doc] of Object.entries(parsed)) {
    for (const [jobId, job] of jobsOf(doc)) {
      if (isRemoteCall(job)) {
        problems.push(
          problem(
            file,
            jobId,
            1,
            `calls remote reusable workflow ${String(job.uses)} (fails closed)`,
          ),
        );
      } else if (jobCallsReusableWorkflow(job)) {
        const callee = localCallee(job);

        if (callee === undefined || !(callee in parsed) || reach.get(callee)) {
          problems.push(
            problem(
              file,
              jobId,
              1,
              `calls ${String(job.uses)}, which can reach a self-hosted runner`,
            ),
          );
        }
      } else if (!isHostedPlacement(file, doc, jobId, job)) {
        problems.push(
          problem(
            file,
            jobId,
            1,
            `runs-on ${JSON.stringify(jobRunsOn(job) ?? null)} is outside the approved hosted placements; the approved self-hosted reachability set is empty`,
          ),
        );
      }
    }
  }

  return problems;
}

function r2Problems(parsed: Parsed, reach: Map<string, boolean>): string[] {
  const modeled = new Set(MODELED_TRIGGER_EVENTS);

  return Object.entries(parsed)
    .filter(([file]) => reach.get(file))
    .flatMap(([file, doc]) =>
      triggersOf(doc)
        .filter((event) => !modeled.has(event))
        .map((event) =>
          problem(
            file,
            "on",
            2,
            `trigger ${event} is not modelled (allowed: ${MODELED_TRIGGER_EVENTS.join(", ")}) on a workflow that can reach a self-hosted runner`,
          ),
        ),
    );
}

function grantsWrite(permissions: unknown): boolean {
  if (isString(permissions)) {
    return /write/i.test(permissions);
  }

  return strings(permissions).some((scope) => /write/i.test(scope));
}

/**
 * Untrusted values for R3(f): `github.event*`, `github.head_ref`, `inputs.*`,
 * and whole `github` / `inputs` contexts (for example `toJSON(github)`), which
 * serialize those fields too. Safe members such as `github.sha` stay allowed.
 */
const UNTRUSTED_IN_RUN =
  /\bgithub\s*(?:\.\s*(?:event|head_ref)\b|\[\s*['"](?:event|head_ref)['"])|\binputs\s*[.[]|(?<![\w.'"-])(?:github|inputs)(?![\w-])(?!\s*[.[])/i;

function stepProblems(step: WorkflowStep): string[] {
  const uses = isString(step.uses) ? step.uses : "";
  const run = isString(step.run) ? step.run : "";
  const found: string[] = [];

  if (/^actions\/checkout(?:@|$)/.test(uses)) {
    found.push("(b) uses actions/checkout");
  }

  if (uses.startsWith("./")) {
    found.push(`(b) uses local ${uses}`);
  }

  if (/^actions\/download-artifact(?:@|$)/.test(uses)) {
    found.push("(b) uses actions/download-artifact");
  }

  if (/\bgh\s+run\s+download\b/.test(run)) {
    found.push("(b) runs gh run download");
  }

  if (/^actions\/cache(?:[/@]|$)/.test(uses)) {
    found.push("(c) uses actions/cache");
  }

  const cache = step.with?.cache;

  if (
    /\/setup-[^@]+/.test(uses) &&
    cache !== undefined &&
    cache !== false &&
    cache !== ""
  ) {
    found.push(`(c) ${uses.split("@")[0]} with cache:`);
  }

  if (expressions(run).some((e) => UNTRUSTED_IN_RUN.test(e))) {
    found.push(
      "(f) interpolates github.event, github.head_ref, inputs or a whole github/inputs context into run:; pass it through env:",
    );
  }

  if (usesSecrets(step)) {
    found.push("(e) references secrets");
  }

  return found;
}

function jobProblems(job: WorkflowJob): string[] {
  const found: string[] = [];

  if (jobCallsReusableWorkflow(job)) {
    found.push(`(b) calls reusable workflow ${String(job.uses)}`);
  } else if (!isHostedJob(job)) {
    found.push("(a) is not hosted-only");
  }

  if ("permissions" in job && grantsWrite(job.permissions)) {
    found.push("(d) job-level permissions grant write");
  }

  const { steps, ...jobLevel } = job;

  if (job.secrets !== undefined || usesSecrets(jobLevel)) {
    found.push("(e) references secrets");
  }

  for (const step of Array.isArray(steps) ? steps : []) {
    if (isObject(step)) {
      found.push(...stepProblems(step));
    }
  }

  return [...new Set(found)];
}

function r3Problems(parsed: Parsed): string[] {
  const problems: string[] = [];

  for (const [file, doc] of Object.entries(parsed)) {
    const privileged = triggersOf(doc).filter((e) =>
      PRIVILEGED_TRIGGER_EVENTS.includes(e),
    );

    if (privileged.length === 0) {
      continue;
    }

    const add = (slot: string, reason: string) =>
      problems.push(
        problem(
          file,
          slot,
          3,
          `${reason} under privileged trigger ${privileged.join(", ")}`,
        ),
      );

    if (!("permissions" in doc) || doc.permissions === null) {
      add("on", "(d) missing explicit top-level permissions");
    } else if (grantsWrite(doc.permissions)) {
      add("on", "(d) top-level permissions grant write");
    }

    if (usesSecrets(doc.env)) {
      add("on", "(e) workflow-level env references secrets");
    }

    for (const [jobId, job] of jobsOf(doc)) {
      for (const reason of jobProblems(job)) {
        add(jobId, reason);
      }
    }
  }

  return problems;
}

/** One problem per R1-R3 violation (§1.1); an empty list means pass. */
export function selfHostedRunnerProblems(workflows: Workflows): string[] {
  const parsed = parseAll(workflows);
  const reach = reachability(parsed);

  return [
    ...r1Problems(parsed, reach),
    ...r2Problems(parsed, reach),
    ...r3Problems(parsed),
  ];
}
