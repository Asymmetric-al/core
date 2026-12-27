import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { assert, expect, test } from "vitest";
import { z } from "zod";

import { matchesGlob } from "../../../scripts/verify/instant-navigation-scope.mjs";
import { importClosure } from "../helpers/import-closure";
import {
  reachableWorkflows,
  selfHostedRunnerProblems,
} from "../helpers/self-hosted-runner-guard";
import {
  SAME_REPO_GUARD,
  allSteps,
  loadWorkflowJobs,
  parseWorkflowSource,
  workflowJobs,
  workflowTriggerEvents,
} from "../helpers/workflow-yaml";

const file = "windows-toolchain.yml";
const source = readFileSync(`.github/workflows/${file}`, "utf-8");
const workflow = parseWorkflowSource(source);
const jobs = workflowJobs(workflow);
const job = jobs["windows-toolchain"];

assert.isDefined(job);

const steps = allSteps(job);

test("only the dedicated same-repository job can use hosted Windows", () => {
  expect(reachableWorkflows({ [file]: source })).toEqual([]);
  expect(selfHostedRunnerProblems({ [file]: source })).toEqual([]);
  expect(reachableWorkflows({ "other.yml": source })).toEqual(["other.yml"]);
  expect(Object.keys(jobs)).toEqual(["windows-toolchain"]);
  expect(job["runs-on"]).toBe("windows-2025");
  expect(job.if).toBe(SAME_REPO_GUARD);
  expect(workflow.permissions).toEqual({ contents: "read" });
  expect(source).not.toMatch(
    /\b(?:secrets|github\.token|GH_TOKEN|GITHUB_TOKEN)\b/i,
  );
  expect(workflowTriggerEvents(workflow)).toEqual([
    "pull_request",
    "workflow_dispatch",
  ]);
});

test.each([
  ["  windows-toolchain:", "  other:"],
  ["windows-2025", "windows-latest"],
  ["windows-2025", "[windows-2025]"],
  ["windows-2025", "[self-hosted, windows-2025]"],
  ["windows-2025", "{ group: windows, labels: windows-2025 }"],
  ["windows-2025", `\${{ matrix.os }}`],
  [
    "windows-2025",
    "windows-2025\n    strategy: { matrix: { os: [windows-2025] } }",
  ],
  ["pull_request:", "pull_request_target:"],
  ["workflow_dispatch:", "workflow_call:"],
  ["    paths:", "    paths-ignore:"],
  ['"tooling/quality/**"', '"**"'],
  [SAME_REPO_GUARD, "always()"],
  ["contents: read", "contents: write"],
  ["contents: read", "contents: read\n  id-token: write"],
  ["    steps:", "    permissions: write-all\n    steps:"],
  ["    steps:", "    environment: production\n    steps:"],
  ["    steps:", `    env: { VALUE: '\${{ secrets.VALUE }}' }\n    steps:`],
])("the runner guard rejects %s changed to %s", (before, after) => {
  const changed = source.replace(before, after);
  expect(changed).not.toBe(source);
  const tree = { [file]: changed };
  expect(reachableWorkflows(tree)).toEqual([file]);
  expect(
    selfHostedRunnerProblems(tree).some((message) => message.includes("[R1]")),
  ).toBe(true);
});

test("the exact candidate uses pinned actions without cache or checkout credentials", () => {
  const actions = steps.filter((step) => step.uses);

  const approved = Object.values(loadWorkflowJobs(".github/workflows/ci.yml"))
    .flatMap(allSteps)
    .map((step) => step.uses);

  expect(steps.slice(1, 4)).toEqual(actions);

  for (const action of actions) {
    expect(approved).toContain(action.uses);
  }

  expect(actions.map((step) => step.uses)).toEqual([
    expect.stringMatching(/^actions\/checkout@[a-f0-9]{40}$/),
    expect.stringMatching(/^actions\/setup-node@[a-f0-9]{40}$/),
    expect.stringMatching(/^oven-sh\/setup-bun@[a-f0-9]{40}$/),
  ]);
  expect(actions.map((step) => step.with)).toEqual([
    {
      ref: `\${{ github.event.pull_request.head.sha || github.sha }}`,
      "persist-credentials": false,
    },
    {
      "node-version": `\${{ env.NODE_VERSION }}`,
      "package-manager-cache": false,
    },
    { "bun-version": `\${{ env.BUN_VERSION }}`, "no-cache": true },
  ]);
  expect(workflow.env).toEqual({
    BUN_VERSION: readFileSync(".bun-version", "utf-8").trim(),
    NODE_VERSION: readFileSync(".node-version", "utf-8").trim(),
  });
});

test("cold and warm seeded checks run first and fail independently without retry", () => {
  expect(job.defaults).toEqual({ run: { shell: "bash" } });
  expect(job["continue-on-error"]).toBeUndefined();

  for (const step of steps) {
    expect(step.if).toBeUndefined();
    expect(step["continue-on-error"]).toBeUndefined();
    expect(step.shell).toBeUndefined();
    expect(step.run ?? "").not.toMatch(/\$\{\{|\|\||typegen|--retry|set \+e/);
  }

  const commands = steps.flatMap((step) => step.run?.trim() ?? []);

  const testCommand =
    "node node_modules/vitest/vitest.mjs run --reporter=verbose --no-file-parallelism";

  const cold = `${testCommand} tests/unit/scripts/quality-residual.test.ts tests/unit/scripts/typescript-lint-programs.test.ts`;

  expect(commands[2]).toContain('test "$(node --version)" = "v$NODE_VERSION"');
  expect(commands[2]).toContain('test "$(bun --version)" = "$BUN_VERSION"');
  expect(commands[2]).toContain("apps/*/.next");
  expect(commands[2]).toContain('test ! -e "$path"');
  expect(commands[2]).toContain('test -s "$suite"');
  expect(commands.slice(1, 6)).toEqual([
    "node scripts/verify/bun-version.mjs --runtime",
    expect.stringContaining("BUN_INSTALL_CACHE_DIR="),
    "bun ci --no-cache --backend=copyfile",
    cold,
    cold,
  ]);
  expect(commands.slice(6)).toEqual([
    "node scripts/verify/typescript-toolchain.mjs",
    "node scripts/agent-hooks/verify-checkout.mjs",
    `${testCommand} tests/unit/scripts/quality-tsrs-backend.test.ts tests/unit/scripts/quality-typecheck.test.ts tests/unit/scripts/quality-lint-launcher.test.ts tests/unit/scripts/agent-checkout.test.ts`,
    expect.stringContaining(
      'node tooling/quality/lint.mts --typed "apps/donor/app/(public)/(solid)/checkout/checkout-turnstile.tsx"',
    ),
    expect.stringContaining(
      'bun run format:check "apps/donor/app/(public)/(solid)/checkout/checkout-turnstile.tsx"',
    ),
    expect.stringContaining("git status --porcelain"),
  ]);
});

test("a change to anything the hooks, checks, configs and suites load starts the job", () => {
  const { paths } = z
    .object({ pull_request: z.object({ paths: z.array(z.string()) }) })
    .parse(workflow.on).pull_request;

  const starts = (name: string) =>
    paths.some((pattern) => matchesGlob(name, pattern));

  const roots = execFileSync("git", ["ls-files", "-z"], {
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(
      (name) =>
        starts(name) &&
        !/^(?:scripts\/lib|tests\/(?:fixtures|unit\/(?:helpers|workflows)))\//.test(
          name,
        ),
    );

  const loaded = importClosure(
    roots,
    (name) => /^(?:scripts|tooling)\//.test(name) || !name.includes("/"),
  );

  expect(loaded).toContain("scripts/agent-hooks/verify-checkout.mjs");
  expect(loaded).toContain("scripts/lib/quality-tools.mjs");
  expect(loaded.filter((name) => !starts(name))).toEqual([]);
});
