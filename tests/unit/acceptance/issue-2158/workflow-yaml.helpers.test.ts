/**
 * Unit tests for issue #2158 acceptance helpers (negative fixtures + invariants).
 */

import { describe, expect, it } from "vitest";

import {
  EVENT_SCENARIOS,
  FORK_FAIL_MESSAGE,
  FORK_ONLY_STEP_GUARD,
  QUEUE_GATE_IF,
  SAME_REPO_GUARD,
  analyzeSelfHostedForkSafety,
  ciGateFailsClosedWhenHeavyNeedsSkippedOnFork,
  containsSameRepoGuard,
  evaluateRunsOn,
  forkRejectProblems,
  hostedGateFailsClosedWhenHeavyNeedsSkipped,
  isAlwaysExpression,
  isForkAwareRunsOnExpression,
  isSelfHostedJob,
  isSelfHostedRunsOn,
  referencesSecrets,
  renderNeedsContextExpressions,
  requiredJobFailsClosedOnFork,
  scenarioContext,
  stripExpressionWrapper,
} from "./workflow-yaml";
import type { WorkflowJob } from "./workflow-yaml";

const G = SAME_REPO_GUARD;
const PROXMOX_JSON = `fromJSON('["self-hosted", "linux", "x64", "proxmox"]')`;
const HOSTED_FALLBACK = "vars.CI_RUNNER_FALLBACK == 'github-hosted'";

/** Fork PRs, or any event while the GitHub-hosted fallback is on, go to ubuntu-latest. */
const FORK_AWARE_RUNS_ON = `\${{ ((${FORK_ONLY_STEP_GUARD}) || ${HOSTED_FALLBACK}) && 'ubuntu-latest' || ${PROXMOX_JSON} }}`;

/** Pre-fallback fork-aware ternary: right for forks, but strands same-repo jobs on an offline pool. */
const NO_FALLBACK_RUNS_ON = `\${{ ${FORK_ONLY_STEP_GUARD} && 'ubuntu-latest' || ${PROXMOX_JSON} }}`;

/** Static self-hosted job (fork events skipped by its if) that honours the fallback. */
const STATIC_SELF_HOSTED_RUNS_ON = `\${{ ${HOSTED_FALLBACK} && 'ubuntu-latest' || ${PROXMOX_JSON} }}`;
const INVERTED_RUNS_ON = `\${{ ${FORK_ONLY_STEP_GUARD} && fromJSON('["self-hosted", "linux", "x64", "proxmox"]') || 'ubuntu-latest' }}`;

const REJECT_STEP = {
  name: "Reject fork pull requests",
  if: FORK_ONLY_STEP_GUARD,
  run: `echo "${FORK_FAIL_MESSAGE}"\nexit 1`,
};

describe("containsSameRepoGuard", () => {
  it("accepts the exact spec rev 3 guard G", () => {
    expect(
      containsSameRepoGuard(
        "github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository",
      ),
    ).toBe(true);
  });

  it("rejects an inverted fork guard with !=", () => {
    expect(
      containsSameRepoGuard(
        "github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository",
      ),
    ).toBe(false);
  });

  it(`accepts G as one conjunct of a larger && chain, with or without \${{ }}`, () => {
    expect(
      containsSameRepoGuard(
        `\${{ needs.compilation-plan.outputs.requested == 'true' && (${G}) }}`,
      ),
    ).toBe(true);
    expect(containsSameRepoGuard(`\${{ ${G} }}`)).toBe(true);
  });

  it.each([
    ["true || G", `true || (${G})`],
    ["G || true", `(${G}) || true`],
    ["always() || G", `always() || (${G})`],
    ["X || G inside &&", `always() && (needs.a.result == 'success' || (${G}))`],
    ["!G", `!(${G})`],
  ])(
    "rejects %s structurally (G is not a necessary condition)",
    (_label, expr) => {
      expect(containsSameRepoGuard(expr)).toBe(false);
    },
  );

  it("rejects a bare github.repository mention without guard G", () => {
    expect(
      containsSameRepoGuard(
        "needs.compilation-plan.outputs.requested == 'true' && github.repository",
      ),
    ).toBe(false);
  });
});

describe("ciGateFailsClosedWhenHeavyNeedsSkippedOnFork", () => {
  const validCiGate: WorkflowJob = {
    if: "always()",
    needs: [
      "compilation-plan",
      "format",
      "integrity",
      "lint",
      "typecheck",
      "build",
      "test-unit",
    ],
    steps: [
      {
        name: "Validate correctness checks and requested compilation",
        env: {
          CI_BUILD_REQUESTED: `\${{ needs.compilation-plan.outputs.requested }}`,
          CI_RESULTS: `{"plan":"\${{ needs.compilation-plan.result }}","format":"\${{ needs.format.result }}","integrity":"\${{ needs.integrity.result }}","lint":"\${{ needs.lint.result }}","typecheck":"\${{ needs.typecheck.result }}","unit":"\${{ needs.test-unit.result }}","build":"\${{ needs.build.result }}"}`,
        },
        run: "node scripts/verify/ci-build-policy.mjs --gate",
      },
    ],
  };

  it("passes for a workflow that delegates to ci-build-policy --gate", () => {
    expect(ciGateFailsClosedWhenHeavyNeedsSkippedOnFork(validCiGate)).toBe(
      true,
    );
  });

  it("accepts PR A two-arg call listing build and test-unit", () => {
    expect(
      ciGateFailsClosedWhenHeavyNeedsSkippedOnFork(validCiGate, [
        "build",
        "test-unit",
      ]),
    ).toBe(true);
  });

  it("fails when requiredNeeds omits a heavy need", () => {
    expect(
      ciGateFailsClosedWhenHeavyNeedsSkippedOnFork(validCiGate, ["build"]),
    ).toBe(false);
  });

  it("fails when the gate only echoes", () => {
    const echoGate: WorkflowJob = {
      if: "always()",
      needs: ["build", "test-unit"],
      steps: [{ run: 'echo "ci-gate"' }],
    };

    expect(ciGateFailsClosedWhenHeavyNeedsSkippedOnFork(echoGate)).toBe(false);
  });
});

describe("hostedGateFailsClosedWhenHeavyNeedsSkipped", () => {
  const shellGate: WorkflowJob = {
    if: QUEUE_GATE_IF,
    needs: ["test-e2e-smoke"],
    steps: [
      {
        run: `if [ "\${{ needs['test-e2e-smoke'].result }}" != "success" ]; then
  echo "E2E smoke gate failed."
  exit 1
fi`,
      },
    ],
  };

  it("executes shell and fails when a heavy need was skipped", () => {
    expect(
      hostedGateFailsClosedWhenHeavyNeedsSkipped(shellGate, ["test-e2e-smoke"]),
    ).toBe(true);
  });

  it("fails when the gate only echoes", () => {
    const echoGate: WorkflowJob = {
      if: QUEUE_GATE_IF,
      needs: ["test-e2e-smoke"],
      steps: [{ run: 'echo "ok"' }],
    };

    expect(
      hostedGateFailsClosedWhenHeavyNeedsSkipped(echoGate, ["test-e2e-smoke"]),
    ).toBe(false);
  });
});

describe("requiredJobFailsClosedOnFork", () => {
  const validForkFailJob: WorkflowJob = {
    "runs-on": FORK_AWARE_RUNS_ON,
    steps: [
      {
        name: "Reject fork pull requests",
        if: "github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository",
        run: `echo "${FORK_FAIL_MESSAGE}"\nexit 1`,
      },
    ],
  };

  it("passes when fork step echoes message and exits 1 under fork guard", () => {
    expect(requiredJobFailsClosedOnFork(validForkFailJob)).toBe(true);
  });

  it("fails when only the step name mentions fork", () => {
    const nameOnly: WorkflowJob = {
      "runs-on": `\${{ github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository && 'ubuntu-latest' || fromJSON('["self-hosted", "linux", "x64", "proxmox"]') }}`,
      steps: [
        {
          name: "Detect fork",
          run: 'echo "noop"',
        },
      ],
    };

    expect(requiredJobFailsClosedOnFork(nameOnly)).toBe(false);
  });
});

describe("renderNeedsContextExpressions", () => {
  it("renders needs results and outputs", () => {
    expect(
      renderNeedsContextExpressions(
        `{"unit":"\${{ needs.test-unit.result }}"} \${{ needs.compilation-plan.outputs.requested }}`,
        {
          results: { "test-unit": "skipped" },
          outputs: { "compilation-plan": { requested: "true" } },
        },
      ),
    ).toBe('{"unit":"skipped"} true');
  });

  it("throws when a need result is not supplied", () => {
    expect(() =>
      renderNeedsContextExpressions(`\${{ needs.build.result }}`, {
        results: {},
      }),
    ).toThrow(/needs\.build/);
  });

  it("throws when a non-needs expression would be left unrendered", () => {
    expect(() =>
      renderNeedsContextExpressions(`\${{ github.event_name }}`, {
        results: {},
      }),
    ).toThrow(/Unrendered expression/);
  });
});

describe("stripExpressionWrapper", () => {
  it(`removes one \${{ }} wrapper and normalizes whitespace`, () => {
    expect(stripExpressionWrapper(`\${{  a ==\n  'b' }}`)).toBe("a == 'b'");
  });

  it("leaves bare expressions unchanged apart from whitespace", () => {
    expect(stripExpressionWrapper("  always() ")).toBe("always()");
  });
});

describe("isAlwaysExpression", () => {
  it.each(["always()", `\${{ always() }}`, " always( ) "])(
    "accepts %j",
    (expr) => {
      expect(isAlwaysExpression(expr)).toBe(true);
    },
  );

  it.each([
    "always() && false",
    "!always()",
    "success() || always()",
    "always() && needs.a.result == 'success'",
    "'always()'",
    "",
    undefined,
  ])("rejects %j", (expr) => {
    expect(isAlwaysExpression(expr)).toBe(false);
  });
});

describe("isForkAwareRunsOnExpression (evaluated per event)", () => {
  it("accepts the fork -> ubuntu-latest / same-repo -> proxmox ternary with the hosted fallback", () => {
    expect(isForkAwareRunsOnExpression(FORK_AWARE_RUNS_ON)).toBe(true);
  });

  it.each([
    ["inverted ternary", INVERTED_RUNS_ON],
    [
      "same-repo condition instead of fork condition",
      `\${{ (${G}) && 'ubuntu-latest' || fromJSON('["self-hosted", "linux", "x64", "proxmox"]') }}`,
    ],
    [
      "fork goes to self-hosted ubuntu label",
      `\${{ ${FORK_ONLY_STEP_GUARD} && fromJSON('["self-hosted", "ubuntu-latest"]') || fromJSON('["self-hosted", "linux", "x64", "proxmox"]') }}`,
    ],
    [
      "same-repo misses the proxmox label",
      `\${{ ${FORK_ONLY_STEP_GUARD} && 'ubuntu-latest' || fromJSON('["self-hosted", "linux", "x64"]') }}`,
    ],
    [
      "substrings only (old helper accepted this)",
      `\${{ 'pull_request head.repo.full_name ubuntu-latest self-hosted proxmox' }}`,
    ],
    ["static labels", ["self-hosted", "linux", "x64", "proxmox"]],
    ["ignores the GitHub-hosted fallback", NO_FALLBACK_RUNS_ON],
    [
      "inverted fallback (unset sends same-repo to hosted)",
      `\${{ ((${FORK_ONLY_STEP_GUARD}) || vars.CI_RUNNER_FALLBACK != 'github-hosted') && 'ubuntu-latest' || ${PROXMOX_JSON} }}`,
    ],
    [
      "fallback reads an unmodelled variable",
      `\${{ ((${FORK_ONLY_STEP_GUARD}) || vars.OTHER == 'github-hosted') && 'ubuntu-latest' || ${PROXMOX_JSON} }}`,
    ],
  ])("rejects %s", (_label, runsOn) => {
    expect(isForkAwareRunsOnExpression(runsOn)).toBe(false);
  });
});

describe("referencesSecrets", () => {
  it.each(["secrets.X &&", "github.TOKEN ||"])(
    "detects a malformed expression mentioning %s",
    (body) => {
      expect(referencesSecrets({ env: { A: `\${{ ${body} }}` } })).toBe(true);
    },
  );

  it.each(["vars.secretsFile &&", "vars.my_token ||", "github.repository &&"])(
    "ignores a malformed expression without a standalone secret name: %s",
    (body) => {
      expect(referencesSecrets({ run: `echo "\${{ ${body} }}"` })).toBe(false);
    },
  );

  it.each([
    ["secrets.X", { env: { A: `\${{ secrets.X }}` } }],
    ["secrets['X']", { with: { token: `\${{ secrets['X'] }}` } }],
    ["github.token", { with: { token: `\${{ github.token }}` } }],
    ["github['token']", { env: { T: `\${{ github['token'] }}` } }],
    ["inside run", { run: `echo "\${{ format(secrets.X) }}"` }],
    ["secrets: inherit", { uses: "./x.yml", secrets: "inherit" }],
  ])("detects %s", (_label, value) => {
    expect(referencesSecrets(value)).toBe(true);
  });

  it.each([
    ["plain text mentioning secrets", { run: "echo secrets are not here" }],
    ["vars context", { env: { A: `\${{ vars.X }}` } }],
    ["github.repository", { env: { A: `\${{ github.repository }}` } }],
  ])("ignores %s", (_label, value) => {
    expect(referencesSecrets(value)).toBe(false);
  });
});

describe("fork-reject step ordering and job-level secrets", () => {
  const forkJob = (overrides: Partial<WorkflowJob>): WorkflowJob => ({
    "runs-on": FORK_AWARE_RUNS_ON,
    steps: [REJECT_STEP, { uses: "actions/checkout@v4" }],
    ...overrides,
  });

  it("reports job-level secret use for a malformed token expression", () => {
    const job = forkJob({ env: { T: `\${{ github.token && }}` } });

    expect(forkRejectProblems(job)).toContain(
      "job-level keys reference secrets in a fork-reachable job",
    );
    expect(requiredJobFailsClosedOnFork(job)).toBe(false);
  });

  it("passes when the reject step is first and nothing job-level reads secrets", () => {
    expect(forkRejectProblems(forkJob({}))).toEqual([]);
    expect(requiredJobFailsClosedOnFork(forkJob({}))).toBe(true);
  });

  it("fails when a secret-using step precedes the reject step", () => {
    const job = forkJob({
      steps: [
        { run: "echo ok", env: { T: `\${{ secrets.TURBO_TOKEN }}` } },
        REJECT_STEP,
      ],
    });

    expect(forkRejectProblems(job).join("\n")).toMatch(/not the first step/);
    expect(forkRejectProblems(job).join("\n")).toMatch(/references secrets/);
    expect(requiredJobFailsClosedOnFork(job)).toBe(false);
  });

  it("fails when any step (even without secrets) precedes the reject step", () => {
    const job = forkJob({
      steps: [{ uses: "actions/checkout@v4" }, REJECT_STEP],
    });

    expect(requiredJobFailsClosedOnFork(job)).toBe(false);
  });

  it.each([
    ["env", { env: { T: `\${{ secrets.TURBO_TOKEN }}` } }],
    ["services", { services: { db: { env: { P: `\${{ secrets.DB }}` } } } }],
    [
      "container",
      { container: { credentials: { password: `\${{ secrets.P }}` } } },
    ],
  ])("fails when job-level %s references secrets", (_label, overrides) => {
    const job = forkJob(overrides);
    expect(forkRejectProblems(job)).toContain(
      "job-level keys reference secrets in a fork-reachable job",
    );
    expect(requiredJobFailsClosedOnFork(job)).toBe(false);
  });

  it("fails when the reject step's if also matches same-repo events", () => {
    const job = forkJob({
      steps: [{ ...REJECT_STEP, if: `${FORK_ONLY_STEP_GUARD} || true` }],
    });

    expect(requiredJobFailsClosedOnFork(job)).toBe(false);
  });

  it("fails when the job if skips some fork events", () => {
    const job = forkJob({ if: "github.base_ref != 'production'" });
    expect(requiredJobFailsClosedOnFork(job)).toBe(false);
  });
});

describe("analyzeSelfHostedForkSafety", () => {
  const PROXMOX = ["self-hosted", "linux", "x64", "proxmox"];

  it("accepts a static self-hosted job guarded by G (fork events skip it)", () => {
    const report = analyzeSelfHostedForkSafety({
      "runs-on": STATIC_SELF_HOSTED_RUNS_ON,
      if: `\${{ ${G} }}`,
      env: { T: `\${{ secrets.TURBO_TOKEN }}` },
      steps: [{ run: "echo hi" }],
    });

    expect(report).toEqual({
      forkReachable: false,
      runsForEveryFork: false,
      runsForSomeSameRepo: true,
      problems: [],
    });
  });

  it.each([
    ["no if", undefined],
    ["true || G", `\${{ true || (${G}) }}`],
    ["G || true", `\${{ (${G}) || true }}`],
    ["always() || G", `\${{ always() || (${G}) }}`],
  ])(
    "rejects a static self-hosted job whose if is %s (fork runs on proxmox)",
    (_label, ifExpr) => {
      const report = analyzeSelfHostedForkSafety({
        "runs-on": PROXMOX,
        ...(ifExpr === undefined ? undefined : { if: ifExpr }),
        steps: [{ run: "echo hi" }],
      });

      expect(report.forkReachable).toBe(true);
      expect(report.problems.join("\n")).toMatch(
        /fork .* runs on \["self-hosted"/,
      );
    },
  );

  it("rejects a static self-hosted job that ignores the GitHub-hosted fallback", () => {
    const report = analyzeSelfHostedForkSafety({
      "runs-on": PROXMOX,
      if: `\${{ ${G} }}`,
      steps: [{ run: "echo hi" }],
    });

    expect(report.forkReachable).toBe(false);
    expect(report.problems.join("\n")).toMatch(
      /same-repo .* with CI_RUNNER_FALLBACK=github-hosted resolves runs-on to \["self-hosted"/,
    );
  });

  it("rejects a fork-aware ternary that ignores the GitHub-hosted fallback", () => {
    const report = analyzeSelfHostedForkSafety({
      "runs-on": NO_FALLBACK_RUNS_ON,
      steps: [REJECT_STEP],
    });

    expect(report.problems.join("\n")).toMatch(
      /with CI_RUNNER_FALLBACK=github-hosted resolves runs-on/,
    );
    expect(report.problems.join("\n")).not.toMatch(/^fork /m);
  });

  it("rejects an inverted fork-aware ternary", () => {
    const report = analyzeSelfHostedForkSafety({
      "runs-on": INVERTED_RUNS_ON,
      steps: [REJECT_STEP],
    });

    expect(report.problems.join("\n")).toMatch(/same-repo .* resolves runs-on/);
    expect(report.problems.join("\n")).toMatch(/fork .* runs on/);
  });

  it("evaluates needs results: a needs-success-only fork path is still caught", () => {
    const report = analyzeSelfHostedForkSafety({
      "runs-on": PROXMOX,
      needs: ["a"],
      if: `\${{ always() && (needs.a.result == 'success' || (${G})) }}`,
      steps: [{ run: "echo hi" }],
    });

    expect(report.forkReachable).toBe(true);
    expect(report.problems.length).toBeGreaterThan(0);
  });

  it("rejects a job that never runs for same-repo events", () => {
    const report = analyzeSelfHostedForkSafety({
      "runs-on": PROXMOX,
      if: `\${{ false }}`,
      steps: [{ run: "echo hi" }],
    });

    expect(report.problems).toContain("job never runs for a same-repo event");
  });
});

describe("isSelfHostedRunsOn with the GitHub-hosted fallback", () => {
  it.each([
    ["static proxmox labels", ["self-hosted", "linux", "x64", "proxmox"]],
    ["fallback-aware static expression", STATIC_SELF_HOSTED_RUNS_ON],
    ["fallback-aware fork expression", FORK_AWARE_RUNS_ON],
  ])("accepts %s", (_label, runsOn) => {
    expect(isSelfHostedRunsOn(runsOn)).toBe(true);
  });

  it.each([
    ["expression without the fallback", NO_FALLBACK_RUNS_ON],
    [
      "fallback that stays self-hosted",
      `\${{ ${HOSTED_FALLBACK} && fromJSON('["self-hosted", "ubuntu-latest"]') || ${PROXMOX_JSON} }}`,
    ],
    ["hosted label", "ubuntu-latest"],
  ])("rejects %s", (_label, runsOn) => {
    expect(isSelfHostedRunsOn(runsOn)).toBe(false);
  });
});

describe("CI_RUNNER_FALLBACK uses GitHub's case-insensitive string equality", () => {
  const sameRepo = EVENT_SCENARIOS.find((scenario) => !scenario.fork);

  const withFallback = (value: string) => {
    if (sameRepo === undefined) {
      throw new Error("Expected a same-repository scenario");
    }

    const ctx = scenarioContext(sameRepo, {});
    ctx.contexts.vars = { CI_RUNNER_FALLBACK: value };

    return ctx;
  };

  it.each(["github-hosted", "GITHUB-HOSTED", "GitHub-Hosted"])(
    "%s activates the fallback",
    (value) => {
      expect(
        evaluateRunsOn(STATIC_SELF_HOSTED_RUNS_ON, withFallback(value)),
      ).toEqual(["ubuntu-latest"]);
    },
  );

  it.each(["", "true", "github_hosted", "hosted"])(
    "%j keeps same-repo jobs on proxmox",
    (value) => {
      expect(
        evaluateRunsOn(STATIC_SELF_HOSTED_RUNS_ON, withFallback(value)),
      ).toEqual(["self-hosted", "linux", "x64", "proxmox"]);
    },
  );
});

describe("fork safety evaluates job if and discovery under both fallback states", () => {
  const FORK_PR = `(${FORK_ONLY_STEP_GUARD})`;
  /** Forks get proxmox only while the fallback is on; same-repo is otherwise correct. */
  const FALLBACK_FORK_TO_PROXMOX = `\${{ (${FORK_PR} && ${HOSTED_FALLBACK}) && ${PROXMOX_JSON} || (${HOSTED_FALLBACK} && 'ubuntu-latest' || ${PROXMOX_JSON}) }}`;

  it("flags a job whose if admits forks only while the fallback is on", () => {
    const report = analyzeSelfHostedForkSafety({
      "runs-on": FALLBACK_FORK_TO_PROXMOX,
      if: `\${{ (${G}) || ${HOSTED_FALLBACK} }}`,
      steps: [{ run: "echo hi" }],
    });

    expect(report.forkReachable).toBe(true);
    expect(report.problems.join("\n")).toMatch(
      /^fork .* with CI_RUNNER_FALLBACK=github-hosted runs on \["self-hosted"/m,
    );
  });

  it("discovers a job that is self-hosted only while the fallback is on", () => {
    const job: WorkflowJob = {
      "runs-on": `\${{ ${HOSTED_FALLBACK} && ${PROXMOX_JSON} || 'ubuntu-latest' }}`,
      if: `\${{ ${G} }}`,
      steps: [{ run: "echo hi" }],
    };

    expect(isSelfHostedJob(job)).toBe(true);
    expect(analyzeSelfHostedForkSafety(job).problems.join("\n")).toMatch(
      /same-repo .* resolves runs-on to \["ubuntu-latest"\]/,
    );
  });

  it("control: the real fallback-aware static job is discovered and clean", () => {
    const job: WorkflowJob = {
      "runs-on": STATIC_SELF_HOSTED_RUNS_ON,
      if: `\${{ ${G} }}`,
      steps: [{ run: "echo hi" }],
    };

    expect(isSelfHostedJob(job)).toBe(true);
    expect(analyzeSelfHostedForkSafety(job).problems).toEqual([]);
  });
});
