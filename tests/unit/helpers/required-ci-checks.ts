/**
 * Structural guard: a required status check must not be able to pass while
 * the work it stands for failed. It reads parsed workflow documents, so it can
 * be exercised against fixtures and against the real workflows; the one thing
 * it runs is `e2e-smoke-gate`'s shell script, under bash, once per outcome of
 * the jobs it gates.
 *
 * It is a heuristic: it reads other run scripts as text and evaluates
 * conditions only for the events in {@link EVENT_SCENARIOS}. The exact step pins in
 * `workflow-yaml.ts` (`PINNED_STEP_BODIES`, `PINNED_JOB_IFS`) remain the
 * backstop for the `migrate` job.
 *
 * A step of a required job, or of a job it needs, must run on every develop
 * event (a pull request into develop, a push to develop, the merge queue)
 * when every job it needs succeeded. Its `steps` context holds each earlier
 * step id with the outcome that step has on that event in a healthy job
 * (`success` where its own condition holds, `skipped` where it does not, and
 * absent where its condition cannot be judged), and its `github` context holds
 * only {@link FIXED_MEMBERS}, what one develop event fixes; any other read
 * (a head ref, a pull request number, the actor, a variable) is reported, and
 * required jobs' own conditions get the same contexts. Three kinds of step
 * are by design and pass: one whose condition is exactly `failure()`; the
 * fork reject (the pinned fork-only condition and exactly the two pinned
 * lines); and the steps {@link EVENT_ALTERNATIVES} names, each carried by
 * one step, of which at least one must run on every develop event. A step
 * that uses a local action is reported unless the loader expanded it; step
 * ids inside an expanded action are read as job steps. Every workflow file
 * is read for the context rule: a guarded job reports exactly its required
 * context (no `name:` other than its id, no matrix), and no other job
 * reports one.
 *
 * Known limits, older than these rules: the run-line scan is a denylist and
 * misses, among others, a pipe without `pipefail`, `|| exit 00`, `if ! cmd`,
 * `trap 'exit 0' EXIT`, a trailing `&`, and `|| true` inside a quoted
 * command substitution; and work placed under exactly `failure()` is
 * accepted, although it never runs on a green job.
 */
import type { ExprValue } from "./github-expression";
import { isObject, isString } from "./workflow-values";
import { SMOKE_GATE_NEEDS } from "./migrate-jobs";
import {
  EVENT_SCENARIOS,
  FORK_FAIL_MESSAGE,
  evaluateIfCondition,
  gateEnforcementProblems,
  ifExpression,
  isAlwaysExpression,
  isPinnedForkRejectIf,
  jobCallsReusableWorkflow,
  needsList,
  scenarioContext,
} from "./workflow-yaml";
import type {
  EventScenario,
  WorkflowDocument,
  WorkflowJob,
  WorkflowJobs,
  WorkflowStep,
} from "./workflow-yaml";

export const CI = ".github/workflows/ci.yml";
export const CII = ".github/workflows/ci-integration.yml";
export const API_CONTRACT = ".github/workflows/api-contract.yml";
export const LOCAL_SUPABASE = ".github/workflows/local-supabase.yml";

/** Workflow documents keyed by repository path. */
export type Workflows = Record<string, WorkflowDocument>;

/**
 * `develop`'s live required status checks (docs/ci.md § Branch protection),
 * by the workflow that emits each. Production-only contexts are out of scope:
 * `e2e-gate` needs jobs that are advisory on develop by design.
 */
export const REQUIRED_CHECKS = {
  [CI]: ["ci-gate"],
  [CII]: ["e2e-smoke-gate", "migrate", "smoke"],
  [API_CONTRACT]: ["api-contract"],
  [LOCAL_SUPABASE]: [
    "local-supabase",
    "local-supabase-auth-mail-a",
    "local-supabase-auth-mail-b",
  ],
} as const;

type EventAlternatives = Readonly<
  Record<string, Readonly<Record<string, readonly (readonly string[])[]>>>
>;

export const EVENT_ALTERNATIVES = {
  [CI]: {
    typecheck: [
      [
        "Run affected typecheck on pull requests",
        "Run full typecheck on protected branch pushes",
      ],
    ],
  },
} as const satisfies EventAlternatives;

type Gate = {
  workflow: string;
  /** Jobs the gate must need and read; "every-other-job" = all other jobs of its workflow. */
  gates: "every-other-job" | readonly string[];
  /** Jobs of the workflow that are advisory by design and may stay ungated. */
  advisory?: readonly string[];
  /**
   * Run the gate's script for each outcome of the jobs it gates
   * ({@link gateEnforcementProblems}): it must pass when they all succeeded
   * and fail when any one failed, was cancelled or was skipped. A result read
   * only in a log line does not count. `ci-gate` is not run here: its policy
   * script allows planned skips, and issue-2153 and the ci-build-policy tests
   * run it.
   */
  failsUnlessAllSucceed?: true;
};

/** Gate jobs and the jobs each one exists to gate. */
export const GATES = {
  "ci-gate": {
    workflow: CI,
    gates: "every-other-job",
    advisory: ["shadscan-report"],
  },
  "e2e-smoke-gate": {
    workflow: CII,
    gates: SMOKE_GATE_NEEDS,
    failsUnlessAllSucceed: true,
  },
} satisfies Readonly<Record<string, Gate>>;

/** The required jobs that exist plus every job they need, transitively. */
function closure(jobs: WorkflowJobs, roots: readonly string[]) {
  const seen = new Map<string, WorkflowJob>();

  const visit = (id: string) => {
    if (seen.has(id) || !jobs[id]) {
      return;
    }

    seen.set(id, jobs[id]);

    for (const need of needsList(jobs[id])) {
      visit(need);
    }
  };

  roots.forEach(visit);

  return [...seen.entries()].sort(([a], [b]) => {
    if (a === b) {
      return 0;
    }

    return a < b ? -1 : 1;
  });
}

/** Same-repo events whose results branch protection on `develop` reads. */
const DEVELOP_EVENTS: readonly EventScenario[] = EVENT_SCENARIOS.filter(
  (scenario) => {
    if (scenario.fork) {
      return false;
    }

    const github = scenario.github;

    if (
      !isObject(github) ||
      Array.isArray(github) ||
      !isString(github.event_name)
    ) {
      return false;
    }

    const ref = github.ref;

    switch (github.event_name) {
      case "pull_request": {
        return github.base_ref === "develop";
      }

      case "push": {
        return ref === "refs/heads/develop";
      }

      case "merge_group": {
        return (
          isString(ref) &&
          ref.startsWith("refs/heads/gh-readonly-queue/develop/")
        );
      }

      default: {
        return false;
      }
    }
  },
);

/** Every job the given job needs, as having succeeded. */
function healthyNeeds(job: WorkflowJob) {
  return Object.fromEntries(
    needsList(job).map((id) => [id, { result: "success", outputs: {} }]),
  );
}

export const FIXED_MEMBERS = {
  pull_request: [
    "github.event_name",
    "github.repository",
    "github.base_ref",
    "github.event.pull_request.head.repo.full_name",
  ],
  push: [
    "github.event_name",
    "github.repository",
    "github.base_ref",
    "github.ref",
    "github.ref_name",
  ],
  merge_group: ["github.event_name", "github.repository", "github.base_ref"],
} as const;

function prune(source: ExprValue, paths: readonly string[][]): ExprValue {
  if (paths.some((path) => path.length === 0)) {
    return source;
  }

  if (!isObject(source) || Array.isArray(source)) {
    throw new Error("a fixed member is not in the develop scenario");
  }

  const keys = [...new Set(paths.map(([key]) => key ?? ""))];

  return Object.fromEntries(
    keys.map((key) => {
      if (!Object.hasOwn(source, key)) {
        throw new Error(`the develop scenario has no ${key}`);
      }

      const below = paths.flatMap(([first, ...rest]) =>
        first === key ? [rest] : [],
      );

      return [key, prune(source[key] ?? null, below)];
    }),
  );
}

function fixedMembers(scenario: EventScenario): readonly string[] {
  const github = scenario.github;

  const event =
    isObject(github) && !Array.isArray(github) ? github.event_name : undefined;

  return (
    Object.entries(FIXED_MEMBERS).find(([name]) => name === event)?.[1] ?? []
  );
}

function developContext(scenario: EventScenario, job: WorkflowJob) {
  const ctx = scenarioContext(scenario, healthyNeeds(job));

  const github = prune(
    scenario.github,
    fixedMembers(scenario).map((member) => member.split(".").slice(1)),
  );

  return { ...ctx, contexts: { github, needs: ctx.contexts.needs ?? {} } };
}

function unprovable(error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);

  const member =
    /^Expression member '([^']+)' is not modelled/.exec(reason)?.[1] ??
    /^Unknown context '([^']+)' in expression is not modelled/.exec(
      reason,
    )?.[1];

  return member === undefined ? reason : `reads ${member}`;
}

/**
 * A skipped job reports success to branch protection, so a required job's
 * own `if` must hold on every develop event once every job it needs has
 * succeeded. A condition the event model cannot evaluate fails closed.
 */
function skipProblems(file: string, id: string, job: WorkflowJob): string[] {
  if (job.if === undefined) {
    return [];
  }

  for (const scenario of DEVELOP_EVENTS) {
    let runs: boolean;

    try {
      runs = evaluateIfCondition(job.if, developContext(scenario, job));
    } catch (error) {
      return [
        `${file} ${id}: job if cannot be shown to run on develop (${unprovable(error)})`,
      ];
    }

    if (!runs) {
      return [
        `${file} ${id}: job if skips this required check on ${scenario.label} although every job it needs succeeded`,
      ];
    }
  }

  return [];
}

/**
 * A step whose condition is false for every modelled event, whether the job
 * is passing or failing. A condition the model cannot evaluate is not
 * reported (heuristic).
 */
function neverRuns(step: WorkflowStep, job: WorkflowJob): boolean {
  if (step.if === undefined) {
    return false;
  }

  for (const scenario of EVENT_SCENARIOS) {
    const ctx = scenarioContext(scenario, healthyNeeds(job));

    for (const failed of [false, true]) {
      try {
        const status = { success: !failed, failure: failed, cancelled: false };

        if (evaluateIfCondition(step.if, { ...ctx, status })) {
          return false;
        }
      } catch {
        return false;
      }
    }
  }

  return true;
}

type StepRun = { runs: boolean } | { error: string };

function stepRuns(scenario: EventScenario, job: WorkflowJob): StepRun[] {
  const ctx = developContext(scenario, job);
  const steps: Record<string, ExprValue> = {};

  return (job.steps ?? []).map((step) => {
    let result: StepRun;

    try {
      result = {
        runs: evaluateIfCondition(step.if, {
          ...ctx,
          contexts: { ...ctx.contexts, steps: { ...steps } },
        }),
      };
    } catch (error) {
      result = { error: unprovable(error) };
    }

    if (isString(step.id) && "runs" in result) {
      const outcome = result.runs ? "success" : "skipped";
      steps[step.id] = { outcome, conclusion: outcome, outputs: {} };
    }

    return result;
  });
}

function runsOn(
  scenario: EventScenario,
  job: WorkflowJob,
  index: number,
): boolean {
  const result = stepRuns(scenario, job)[index];

  if (result === undefined) {
    throw new Error(`step #${index} is missing`);
  }

  if ("error" in result) {
    throw new Error(result.error);
  }

  return result.runs;
}

function developSkip(job: WorkflowJob, index: number): string | undefined {
  if (job.steps?.[index]?.if === undefined) {
    return undefined;
  }

  for (const scenario of DEVELOP_EVENTS) {
    try {
      if (!runsOn(scenario, job, index)) {
        return `is skipped on ${scenario.label} while the job succeeds`;
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);

      return `cannot be shown to run on every develop event (${reason})`;
    }
  }

  return undefined;
}

const FORK_REJECT_BODY = [`echo "${FORK_FAIL_MESSAGE}"`, "exit 1"];

function rejectsForks(step: WorkflowStep): boolean {
  const lines = (step.run ?? "")
    .trim()
    .split("\n")
    .map((line) => line.trim());

  return (
    step.uses === undefined &&
    isPinnedForkRejectIf(step.if) &&
    lines.length === FORK_REJECT_BODY.length &&
    lines.every((line, i) => line === FORK_REJECT_BODY[i])
  );
}

function eventAlternatives(
  file: string,
  id: string,
): readonly (readonly string[])[] {
  const byJob = Object.entries(EVENT_ALTERNATIVES).find(
    ([workflow]) => workflow === file,
  )?.[1];

  return Object.entries(byJob ?? {}).find(([job]) => job === id)?.[1] ?? [];
}

function alternativeChecks(
  at: string,
  job: WorkflowJob,
  groups: readonly (readonly string[])[],
) {
  const problems: string[] = [];
  const exempt = new Set<number>();
  const steps = job.steps ?? [];

  for (const group of groups) {
    const carriers = group.map((name) =>
      steps.flatMap((step, index) => (step.name === name ? [index] : [])),
    );

    const unique = carriers.flatMap((found) =>
      found.length === 1 && found[0] !== undefined ? [found[0]] : [],
    );

    for (const index of unique) {
      exempt.add(index);
    }

    const broken = group.flatMap((name, i) => {
      const count = carriers[i]?.length ?? 0;

      if (count === 0) {
        return [`${at}: event alternative step "${name}" is missing`];
      }

      return count > 1
        ? [
            `${at}: event alternative step "${name}" is carried by ${count} steps`,
          ]
        : [];
    });

    if (broken.length > 0) {
      problems.push(...broken);
      continue;
    }

    const names = group.map((name) => JSON.stringify(name)).join(", ");

    for (const scenario of DEVELOP_EVENTS) {
      let covered: boolean;

      try {
        covered = unique.some((index) => runsOn(scenario, job, index));
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        problems.push(
          `${at}: no step of ${names} can be shown to run on every develop event (${reason})`,
        );
        break;
      }

      if (!covered) {
        problems.push(`${at}: no step of ${names} runs on ${scenario.label}`);
        break;
      }
    }
  }

  return { problems, exempt };
}

/** Commands that exit 0 whatever came before them. */
const NO_OP = new Set(["true", ":", "/bin/true", "/usr/bin/true"]);

/** Commands that only report, then exit 0. */
const MESSAGE = new Set(["echo", "printf", "/bin/echo", "/usr/bin/echo"]);

const isExit = (words: readonly string[]): boolean =>
  words[0] === "exit" || words[0] === "return";

const isNoOp = (words: readonly string[]): boolean =>
  (words[0] !== undefined && NO_OP.has(words[0])) ||
  (isExit(words) && words[1] === "0");

/**
 * A `{ }` or `( )` fallback group that fails: it runs `false`, or `exit` or
 * `return` with a status other than 0. A bare `exit` returns the status of
 * the command before it, so it fails only as the group's first command,
 * where that is the command that failed.
 */
const groupFails = (commands: readonly string[][]): boolean =>
  commands.some(
    (words, i) =>
      (isExit(words) && words[1] !== undefined && words[1] !== "0") ||
      (isExit(words) && words[1] === undefined && i === 0) ||
      (words[0] !== undefined &&
        ["false", "/bin/false", "/usr/bin/false"].includes(words[0])),
  );

/** `set +e`, `set +ex`, `set +o errexit`: later failures stop failing the step. */
const disablesErrexit = (words: readonly string[]): boolean =>
  words[0] === "set" &&
  words.some(
    (word, i) =>
      /^\+[a-zA-Z]*e/.test(word) ||
      (word === "+o" && words[i + 1] === "errexit"),
  );

type ShellToken =
  | { kind: "op"; value: string; at: number }
  | { kind: "cmd"; words: string[]; at: number };

const isOp = (token: ShellToken | undefined, value: string): boolean =>
  token?.kind === "op" && token.value === value;

/**
 * The script with every character that is not shell syntax blanked, offsets
 * unchanged: `${{ }}` expressions, quoted text and comments become filler,
 * and a backslash-newline continuation becomes spaces.
 */
function shellSyntax(script: string): string {
  const out = script.split("");

  const blank = (i: number, fill: string) => {
    if (out[i] !== "\n") {
      out[i] = fill;
    }
  };

  for (const m of script.matchAll(/\$\{\{[\s\S]*?\}\}/g)) {
    for (let i = m.index; i < m.index + m[0].length; i += 1) {
      blank(i, "_");
    }
  }

  let quote: string | null = null;
  let comment = false;

  for (let i = 0; i < out.length; i += 1) {
    const ch = out[i];
    const previous = out[i - 1];

    if (comment) {
      if (ch === "\n") {
        comment = false;
      } else {
        out[i] = " ";
      }
    } else if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (quote === '"' && ch === "\\") {
        blank(i, "_");
        blank(i + 1, "_");
        i += 1;
      } else {
        blank(i, "_");
      }
    } else if (ch === "\\") {
      // An escaped character, or a line continuation, is not syntax.
      const fill = out[i + 1] === "\n" ? " " : "_";
      out[i] = fill;

      if (i + 1 < out.length) {
        out[i + 1] = fill;
      }

      i += 1;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (
      ch === "#" &&
      (i === 0 || (previous !== undefined && /\s/.test(previous)))
    ) {
      comment = true;
      out[i] = " ";
    }
  }

  return out.join("");
}

/** A word after Bash quote removal: `"0"`, `'0'` and `\0` are all `0`. */
function unquote(word: string): string {
  let out = "";
  let quote: string | null = null;

  for (let i = 0; i < word.length; i += 1) {
    const ch = word.charAt(i);

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        out += ch;
      }
    } else if (ch === "\\" && i + 1 < word.length) {
      out += word[(i += 1)];
    } else if (ch === quote) {
      quote = null;
    } else if (!quote && (ch === "'" || ch === '"')) {
      quote = ch;
    } else {
      out += ch;
    }
  }

  return out;
}

function shellTokens(script: string): ShellToken[] {
  const tokens: ShellToken[] = [];
  const syntax = shellSyntax(script);

  for (const m of syntax.matchAll(/\|\||&&|;;|[;&|(){}\n]|[^;&|(){}\n]+/g)) {
    const text = m[0];

    if (/^(?:\|\||&&|;;|[;&|(){}\n])$/.test(text)) {
      tokens.push({ kind: "op", value: text, at: m.index });
    } else if (text.trim()) {
      // Words are split on the blanked syntax, so quoted text stays in one
      // word; each word's value is its literal text after quote removal.
      // A `${{ }}` expression keeps its blanked form.
      const words = [...text.matchAll(/\S+/g)].map((w) => {
        const start = m.index + w.index;
        const literal = script.slice(start, start + w[0].length);

        return literal.includes("${{") ? w[0] : unquote(literal);
      });

      tokens.push({ kind: "cmd", words, at: m.index + text.search(/\S/) });
    }
  }

  return tokens;
}

/** The commands inside the `{ }` or `( )` group that opens at `start`. */
function groupCommands(tokens: ShellToken[], start: number): string[][] {
  const commands: string[][] = [];
  let depth = 0;

  for (const token of tokens.slice(start)) {
    if (token.kind === "cmd") {
      commands.push(token.words);
    } else if (token.value === "{" || token.value === "(") {
      depth += 1;
    } else if (token.value === "}" || token.value === ")") {
      depth -= 1;
    }

    if (depth === 0) {
      break;
    }
  }

  return commands;
}

/**
 * Lines of a run script that let it exit 0 although a command failed: an
 * `||` fallback that is a no-op, a message or a group with no failing exit;
 * `; true`; or `set +e`. Quoted text, comments and `${{ }}` are ignored.
 */
export function swallowedFailures(script: string): string[] {
  const tokens = shellTokens(script);

  const lineAt = (at: number) => {
    const start = script.lastIndexOf("\n", at - 1) + 1;
    const end = script.indexOf("\n", start);

    return script.slice(start, end === -1 ? undefined : end).trim();
  };

  const found = new Set<string>();
  tokens.forEach((token, i) => {
    if (token.kind === "cmd") {
      if (disablesErrexit(token.words)) {
        found.add(lineAt(token.at));
      }

      return;
    }

    if (token.value === "||") {
      // A newline may follow `||` before its fallback command.
      let j = i + 1;

      while (isOp(tokens[j], "\n")) {
        j += 1;
      }

      const next = tokens[j];

      if (!next) {
        return;
      }

      const swallowed =
        next.kind === "cmd"
          ? isNoOp(next.words) ||
            (next.words[0] !== undefined && MESSAGE.has(next.words[0]))
          : (next.value === "{" || next.value === "(") &&
            !groupFails(groupCommands(tokens, j));

      if (swallowed) {
        found.add(lineAt(token.at));
      }
    } else if (token.value === ";") {
      const next = tokens[i + 1];

      if (next?.kind === "cmd" && isNoOp(next.words)) {
        found.add(lineAt(token.at));
      }
    }
  });

  return [...found];
}

function gatedJobs(gate: Gate, gateId: string, jobs: WorkflowJobs): string[] {
  if (gate.gates !== "every-other-job") {
    return [...gate.gates];
  }

  const downstream = (id: string, seen = new Set<string>()): boolean => {
    if (seen.has(id) || !jobs[id]) {
      return false;
    }

    seen.add(id);

    return needsList(jobs[id]).some(
      (need) => need === gateId || downstream(need, seen),
    );
  };

  return Object.keys(jobs)
    .filter((id) => id !== gateId)
    .filter((id) => !(gate.advisory ?? []).includes(id))
    .filter((id) => !downstream(id))
    .sort();
}

function readsResult(text: string, id: string): boolean {
  const esc = id.replaceAll(/[.*+?^${}()|[\]\\-]/g, "\\$&");

  return new RegExp(
    `needs(?:\\.${esc}|\\[\\s*['"]${esc}['"]\\s*\\])\\.result\\b`,
  ).test(text);
}

function isFalseOrUnset(value: unknown): boolean {
  return value === undefined || value === false;
}

/** A step whose condition is exactly failure() runs only once the job has failed. */
function onlyAfterFailure(condition: unknown): boolean {
  if (!isString(condition)) {
    return false;
  }

  const bare = condition
    .trim()
    .replace(/^\$\{\{\s*([\s\S]*?)\s*\}\}$/, "$1")
    .trim();

  return bare === "failure()";
}

function stringsOf(value: unknown): string[] {
  if (isString(value)) {
    return [value];
  }

  if (Array.isArray(value)) {
    return value.flatMap(stringsOf);
  }

  if (isObject(value)) {
    return Object.values(value).flatMap(stringsOf);
  }

  return [];
}

function gateProblems(
  gate: Gate,
  gateId: string,
  job: WorkflowJob,
  jobs: WorkflowJobs,
): string[] {
  const problems: string[] = [];
  const at = `${gate.workflow} ${gateId}`;

  if (!isAlwaysExpression(ifExpression(job))) {
    problems.push(
      `${at}: if is not always(), so a skipped gate reports success`,
    );
  }

  const needs = new Set(needsList(job));
  const text = stringsOf(job.steps).join("\n");
  const gated = gatedJobs(gate, gateId, jobs);

  for (const id of gated) {
    if (!needs.has(id)) {
      problems.push(`${at}: ${gateId} does not need ${id}`);
    } else if (!readsResult(text, id)) {
      problems.push(`${at}: ${gateId} never reads needs.${id}.result`);
    }
  }

  // Run the script only once its structure is sound (a job-level
  // continue-on-error is reported by blockingProblems), so each defect is
  // reported once. Each problem is reported once for all develop events.
  if (
    gate.failsUnlessAllSucceed &&
    problems.length === 0 &&
    isFalseOrUnset(job["continue-on-error"])
  ) {
    const ran = gateEnforcementProblems(job, gated, DEVELOP_EVENTS);
    const outcomes = ran.map((p) => p.slice(p.indexOf(": ") + 2));
    problems.push(...[...new Set(outcomes)].map((p) => `${at}: ${p}`));
  }

  return problems;
}

function blockingProblems(
  file: string,
  id: string,
  job: WorkflowJob,
): string[] {
  const problems: string[] = [];
  const at = `${file} ${id}`;
  const groups = eventAlternatives(file, id);
  const alternatives = alternativeChecks(at, job, groups);

  if (!isFalseOrUnset(job["continue-on-error"])) {
    problems.push(
      `${at}: job continue-on-error is ${JSON.stringify(job["continue-on-error"])}`,
    );
  }

  if (jobCallsReusableWorkflow(job)) {
    problems.push(
      `${at}: calls a reusable workflow (${job.uses}), so whether its steps can fail cannot be checked`,
    );
  }

  for (const [index, step] of (job.steps ?? []).entries()) {
    const name = step.name ?? step.uses ?? `#${index}`;

    if (!isFalseOrUnset(step["continue-on-error"])) {
      problems.push(`${at}: step "${name}" sets continue-on-error`);
    }

    if (isString(step.uses) && step.uses.startsWith("./")) {
      problems.push(
        `${at}: step "${name}" uses a local action the guard does not read`,
      );
    }

    if (onlyAfterFailure(step.if)) {
      continue;
    }

    if (neverRuns(step, job)) {
      problems.push(
        `${at}: step "${name}" never runs (if: ${JSON.stringify(step.if)})`,
      );
    } else if (!alternatives.exempt.has(index) && !rejectsForks(step)) {
      const skip = developSkip(job, index);

      if (skip !== undefined) {
        problems.push(
          `${at}: step "${name}" ${skip} (if: ${JSON.stringify(step.if)})`,
        );
      }
    }

    for (const swallow of swallowedFailures(step.run ?? "")) {
      problems.push(
        `${at}: step "${name}" run line swallows failure: ${swallow}`,
      );
    }
  }

  problems.push(...alternatives.problems);

  return problems;
}

function contextOf(id: string, job: WorkflowJob): string {
  return isString(job.name) ? job.name : id;
}

function hasMatrix(job: WorkflowJob): boolean {
  const strategy: unknown = job.strategy;

  return isObject(strategy) && !Array.isArray(strategy) && "matrix" in strategy;
}

function contextProblems(workflows: Workflows): string[] {
  const problems: string[] = [];
  const guarded = new Map<string, string>();

  for (const [file, required] of Object.entries(REQUIRED_CHECKS)) {
    for (const id of required) {
      guarded.set(id, file);
      const job = workflows[file]?.jobs?.[id];

      if (job === undefined) {
        continue;
      }

      const context = contextOf(id, job);

      if (context !== id) {
        problems.push(
          `${file} ${id}: reports the context ${JSON.stringify(context)}, not ${JSON.stringify(id)}`,
        );
      }

      if (hasMatrix(job)) {
        problems.push(
          `${file} ${id}: has a strategy.matrix, so it reports one context per value, not ${JSON.stringify(id)}`,
        );
      }
    }
  }

  for (const [file, doc] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(doc.jobs ?? {})) {
      const context = contextOf(id, job);
      const owner = guarded.get(context);

      if (owner !== undefined && !(owner === file && context === id)) {
        problems.push(
          `${file} ${id}: also reports the required context ${JSON.stringify(context)}`,
        );
      }
    }
  }

  return problems;
}

/** Problems that would let a required check pass while its work failed. */
export function requiredCheckProblems(workflows: Workflows): string[] {
  const problems: string[] = [];

  for (const [file, required] of Object.entries(REQUIRED_CHECKS)) {
    const jobs = workflows[file]?.jobs ?? {};

    for (const id of required) {
      if (!jobs[id]) {
        problems.push(`${file}: required job ${id} is missing`);
      } else if (!Object.hasOwn(GATES, id)) {
        problems.push(...skipProblems(file, id, jobs[id]));
      }
    }

    for (const [id, job] of closure(jobs, required)) {
      problems.push(...blockingProblems(file, id, job));
    }
  }

  for (const [gateId, gate] of Object.entries(GATES)) {
    const jobs = workflows[gate.workflow]?.jobs ?? {};
    const job = jobs[gateId];

    if (job) {
      problems.push(...gateProblems(gate, gateId, job, jobs));
    }
  }

  problems.push(...contextProblems(workflows));

  return problems;
}
