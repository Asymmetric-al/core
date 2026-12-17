import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, expect } from "vitest";
import { z } from "zod";

import {
  evaluateExpression,
  parseExpression,
} from "../../helpers/github-expression";
import type { EvalContext } from "../../helpers/github-expression";
import {
  allSteps,
  loadWorkflowDocument,
  workflowJobs,
} from "../../helpers/workflow-yaml";
import type { WorkflowStep } from "../../helpers/workflow-yaml";

export const WORKFLOW_PATH = ".github/workflows/qa-smoke-preview-deploy.yml";
export const VERCEL_READY_VAR = "PREVIEW_DATABASE_VERCEL_ENVIRONMENT_READY";

export const VERCEL_STEP_PATTERN =
  /deploy-hosted-preview\.mjs|vercel-release\.mjs|CORE_PREVIEW_CUSTOM_ENVIRONMENT|VERCEL_TOKEN|playwright install|install-chromium\.sh|playwright\.development-smoke\.config\.ts/;

export const VALID_SHA = "bf45f6c62c21cfdaed755bf21e9ec95058cf5ebc";
export const FORK_ONLY_SHA = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
export const MISMATCHED_BRANCH_SHA = "1111111111111111111111111111111111111111";

export const PRE_DB_SETUP_STEPS = [
  ["actions/checkout@", "checkout", "CHECKOUT_OUTCOME", "checkout"],
  [
    "Verify checked-out commit and bind PR branch",
    "verify_commit",
    "VERIFY_COMMIT_OUTCOME",
    "verify-commit",
  ],
  ["actions/setup-node@", "setup_node", "SETUP_NODE_OUTCOME", "setup-node"],
  [
    "Read the pinned Supabase CLI version",
    "supabase-pin",
    "SUPABASE_PIN_OUTCOME",
    "supabase-pin",
  ],
  [
    "supabase/setup-cli@",
    "setup_supabase_cli",
    "SETUP_SUPABASE_CLI_OUTCOME",
    "setup-supabase-cli",
  ],
  ["oven-sh/setup-bun@", "setup_bun", "SETUP_BUN_OUTCOME", "setup-bun"],
  [
    "Require the repository's Bun and Node.js",
    "require_runtime",
    "REQUIRE_RUNTIME_OUTCOME",
    "runtime-guard",
  ],
  [
    "Stage verified canvas prebuild",
    "install_canvas_deps",
    "INSTALL_CANVAS_DEPS_OUTCOME",
    "canvas-deps",
  ],
  [
    "Install dependencies",
    "install_dependencies",
    "INSTALL_DEPENDENCIES_OUTCOME",
    "install-dependencies",
  ],
  [
    "Install PostgreSQL client",
    "install_postgresql_client",
    "INSTALL_POSTGRESQL_CLIENT_OUTCOME",
    "postgresql-client",
  ],
] as const;

export function loadPreviewWorkflow() {
  const workflowText = readFileSync(WORKFLOW_PATH, "utf-8");
  const doc = loadWorkflowDocument(WORKFLOW_PATH);
  const jobs = workflowJobs(doc, WORKFLOW_PATH);
  const deployJob = jobs.deploy;
  const previewJob = jobs["preview-database"];

  if (!deployJob || !previewJob) {
    throw new Error("Missing deploy or preview-database job");
  }

  const deploySteps = allSteps(deployJob);
  const previewSteps = allSteps(previewJob);

  const isVercelOrSmokeStep = (step: WorkflowStep) =>
    VERCEL_STEP_PATTERN.test(
      `${step.run ?? ""}\n${JSON.stringify(step.env ?? {})}`,
    );

  const deployStepByName = (name: string) =>
    deploySteps.find((step) => step.name === name);

  const previewStepByName = (name: string) =>
    previewSteps.find((step) => step.name === name);

  return {
    workflowText,
    doc,
    jobs,
    deployJob,
    previewJob,
    deploySteps,
    previewSteps,
    isVercelOrSmokeStep,
    deployStepByName,
    previewStepByName,
  };
}

export function requireJqOnHost(searchPath = process.env.PATH ?? ""): void {
  const check = spawnSync("jq", ["--version"], {
    encoding: "utf-8",
    env: { PATH: searchPath },
  });

  if (check.error || check.status !== 0) {
    throw new Error(
      "jq is required on the test host for qa-smoke-preview-deploy shell probes",
    );
  }
}

const workflowEnvValueSchema = z.union([z.string(), z.number(), z.boolean()]);
const workflowEnvSchema = z.record(z.string(), workflowEnvValueSchema);

export type GithubStepOutputs = Record<string, string>;

export function evaluateWorkflowEnvString(
  expr: string | number | boolean | undefined,
  ctx: EvalContext,
): string {
  const raw = expr === undefined ? "" : String(expr);

  if (!raw.includes("${{")) {
    return raw;
  }

  const value = evaluateExpression(parseExpression(raw), ctx);

  if (value === null) {
    return "";
  }

  return String(workflowEnvValueSchema.parse(value));
}

export function parseGithubOutputs(filePath: string): GithubStepOutputs {
  return Object.fromEntries(
    readFileSync(filePath, "utf-8")
      .split("\n")
      .flatMap((line) => {
        const eq = line.indexOf("=");

        return eq > 0 ? [[line.slice(0, eq), line.slice(eq + 1)]] : [];
      }),
  );
}

export function runPreviewComment(env: Record<string, string>) {
  const { previewStepByName } = loadPreviewWorkflow();

  const commentStep = previewStepByName(
    "Comment preview database smoke result",
  );

  expect(commentStep?.run).toBeTruthy();
  const dir = mkdtempSync(path.join(os.tmpdir(), "preview-db-comment-"));
  const captured = path.join(dir, "body.md");
  const ghBin = path.join(dir, "gh");
  writeFileSync(
    ghBin,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'if [[ "$1" == "api" && "$2" == "--paginate" ]]; then',
      "  exit 0",
      "fi",
      'for arg in "$@"; do',
      `  if [[ "\${arg}" == body=* ]]; then`,
      `    printf "%s" "\${arg#body=}" > "\${STUB_CAPTURED_FILE}"`,
      "  fi",
      "done",
      "",
    ].join("\n"),
  );
  chmodSync(ghBin, 0o755);

  try {
    assert.isDefined(commentStep?.run);

    const result = spawnSync("bash", ["-c", commentStep.run], {
      encoding: "utf-8",
      env: {
        PATH: `${dir}:${process.env.PATH ?? ""}`,
        RUNNER_TEMP: dir,
        STUB_CAPTURED_FILE: captured,
        GITHUB_REPOSITORY: "Asymmetric-al/core",
        GH_TOKEN: "test-token",
        HEAD_SHA: VALID_SHA,
        PR_NUMBER: "2876",
        PROJECT_REF: "btewedpsxwsjczvmegby",
        ...env,
      },
    });

    return {
      status: result.status,
      stderr: result.stderr,
      body: result.status === 0 ? readFileSync(captured, "utf-8") : "",
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function runCommitSummary(
  env: Record<string, string>,
  evalContext?: EvalContext,
) {
  const { previewStepByName } = loadPreviewWorkflow();
  const step = previewStepByName("Comment preview database smoke result");
  expect(step?.run).toBeTruthy();
  const stepEnv = workflowEnvSchema.parse(step?.env ?? {});

  const evaluatedEnv = evalContext
    ? {
        REHEARSAL_MODE: evaluateWorkflowEnvString(
          stepEnv.REHEARSAL_MODE,
          evalContext,
        ),
        HEAD_SHA: evaluateWorkflowEnvString(stepEnv.HEAD_SHA, evalContext),
        PR_NUMBER: evaluateWorkflowEnvString(stepEnv.PR_NUMBER, evalContext),
      }
    : {
        REHEARSAL_MODE: "commit",
        HEAD_SHA: VALID_SHA,
        PR_NUMBER: "",
      };

  const dir = mkdtempSync(path.join(os.tmpdir(), "preview-db-summary-"));
  const summaryFile = path.join(dir, "step-summary.md");
  const ghBin = path.join(dir, "gh");
  writeFileSync(summaryFile, "");
  writeFileSync(
    ghBin,
    [
      "#!/usr/bin/env bash",
      'echo "gh must not be called in commit mode: $*" >&2',
      "exit 99",
      "",
    ].join("\n"),
  );
  chmodSync(ghBin, 0o755);

  try {
    assert.isDefined(step?.run);

    const result = spawnSync("bash", ["-c", step.run], {
      encoding: "utf-8",
      env: {
        PATH: `${dir}:${process.env.PATH ?? ""}`,
        RUNNER_TEMP: dir,
        GITHUB_STEP_SUMMARY: summaryFile,
        GITHUB_REPOSITORY: "Asymmetric-al/core",
        GH_TOKEN: "test-token",
        TARGET_OUTCOME: "success",
        PROJECT_REF: "btewedpsxwsjczvmegby",
        ...evaluatedEnv,
        ...env,
      },
    });

    return {
      status: result.status,
      stderr: result.stderr,
      summary: readFileSync(summaryFile, "utf-8"),
      evaluatedEnv,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function runTargetStep(env: Record<string, string>) {
  requireJqOnHost();
  const { previewStepByName } = loadPreviewWorkflow();
  const step = previewStepByName("Resolve rehearsal target");
  expect(step?.run).toBeTruthy();
  const dir = mkdtempSync(path.join(os.tmpdir(), "preview-db-target-"));
  const outputFile = path.join(dir, "github-output.txt");
  const ghLog = path.join(dir, "gh.log");
  const ghBin = path.join(dir, "gh");
  writeFileSync(outputFile, "");
  writeFileSync(ghLog, "");
  writeFileSync(
    ghBin,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      `printf "%s\\n" "$*" >> "\${STUB_GH_LOG}"`,
      'if [[ "$1" != "api" ]]; then',
      '  echo "unexpected gh subcommand: $*" >&2',
      "  exit 2",
      "fi",
      'endpoint="$2"',
      "shift 2",
      'jq_filter=""',
      'while [[ "$#" -gt 0 ]]; do',
      '  if [[ "$1" == "--jq" ]]; then',
      '    jq_filter="$2"',
      "    shift 2",
      "  else",
      "    shift",
      "  fi",
      "done",
      "respond() {",
      `  if [[ -n "\${jq_filter}" ]]; then`,
      `    jq -r "\${jq_filter}" <<<"$1"`,
      "  else",
      '    printf "%s\\n" "$1"',
      "  fi",
      "}",
      `case "\${endpoint}" in`,
      `  "repos/Asymmetric-al/core/commits/\${STUB_VALID_SHA}")`,
      `    respond "{\\"sha\\":\\"\${STUB_VALID_SHA}\\"}"`,
      "    exit 0 ;;",
      `  "repos/Asymmetric-al/core/commits/\${STUB_VALID_SHA}/branches-where-head")`,
      `    respond "[{\\"name\\":\\"develop\\",\\"commit\\":{\\"sha\\":\\"\${STUB_VALID_SHA}\\"},\\"protected\\":true}]"`,
      "    exit 0 ;;",
      `  "repos/Asymmetric-al/core/commits/\${STUB_FORK_ONLY_SHA}")`,
      `    respond "{\\"sha\\":\\"\${STUB_FORK_ONLY_SHA}\\"}"`,
      "    exit 0 ;;",
      `  "repos/Asymmetric-al/core/commits/\${STUB_FORK_ONLY_SHA}/branches-where-head")`,
      "    respond '[]'",
      "    exit 0 ;;",
      `  "repos/Asymmetric-al/core/commits/\${STUB_MISMATCHED_BRANCH_SHA}")`,
      `    respond "{\\"sha\\":\\"\${STUB_MISMATCHED_BRANCH_SHA}\\"}"`,
      "    exit 0 ;;",
      `  "repos/Asymmetric-al/core/commits/\${STUB_MISMATCHED_BRANCH_SHA}/branches-where-head")`,
      `    respond "[{\\"name\\":\\"develop\\",\\"commit\\":{\\"sha\\":\\"\${STUB_VALID_SHA}\\"}},{\\"name\\":\\"\\",\\"commit\\":{\\"sha\\":\\"\${STUB_MISMATCHED_BRANCH_SHA}\\"}}]"`,
      "    exit 0 ;;",
      "esac",
      "echo 'HTTP 422: No commit found for SHA' >&2",
      "exit 1",
      "",
    ].join("\n"),
  );
  chmodSync(ghBin, 0o755);

  try {
    assert.isDefined(step?.run);

    const result = spawnSync("bash", ["-c", step.run], {
      encoding: "utf-8",
      env: {
        PATH: `${dir}:${process.env.PATH ?? ""}`,
        GITHUB_OUTPUT: outputFile,
        GITHUB_REPOSITORY: "Asymmetric-al/core",
        GH_TOKEN: "test-token",
        STUB_GH_LOG: ghLog,
        STUB_VALID_SHA: VALID_SHA,
        STUB_FORK_ONLY_SHA: FORK_ONLY_SHA,
        STUB_MISMATCHED_BRANCH_SHA: MISMATCHED_BRANCH_SHA,
        ...env,
      },
    });

    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      outputs: parseGithubOutputs(outputFile),
      ghCalls: readFileSync(ghLog, "utf-8").trim(),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function runGatePrStep(
  env: Record<string, string>,
  options: {
    tempPrefix?: string;
    prJson?: string;
  } = {},
) {
  requireJqOnHost();
  const { deployStepByName } = loadPreviewWorkflow();
  const gateStep = deployStepByName("Gate PR");
  expect(gateStep?.run).toBeTruthy();

  const dir = mkdtempSync(
    path.join(os.tmpdir(), options.tempPrefix ?? "preview-gate-pr-"),
  );

  const outputFile = path.join(dir, "github-output.txt");
  const ghLog = path.join(dir, "gh.log");
  const ghBin = path.join(dir, "gh");
  writeFileSync(outputFile, "");
  writeFileSync(ghLog, "");
  writeFileSync(
    ghBin,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      `printf "%s\\n" "$*" >> "\${STUB_GH_LOG}"`,
      `if [[ -n "\${STUB_PR_JSON:-}" ]]; then`,
      `  printf "%s\\n" "\${STUB_PR_JSON}"`,
      "  exit 0",
      "fi",
      "exit 99",
      "",
    ].join("\n"),
  );
  chmodSync(ghBin, 0o755);

  try {
    assert.isDefined(gateStep?.run);

    const result = spawnSync("bash", ["-c", gateStep.run], {
      encoding: "utf-8",
      env: {
        PATH: `${dir}:${process.env.PATH ?? ""}`,
        GITHUB_OUTPUT: outputFile,
        STUB_GH_LOG: ghLog,
        STUB_PR_JSON: options.prJson ?? "",
        EVENT_NAME: "workflow_dispatch",
        EVENT_ACTION: "",
        EVENT_LABEL_NAME: "",
        EVENT_PR_NUMBER: "",
        INPUT_PR_NUMBER: "",
        GITHUB_REPOSITORY: "Asymmetric-al/core",
        GH_TOKEN: "test-token",
        ...env,
      },
    });

    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      outputs: parseGithubOutputs(outputFile),
      ghCalls: readFileSync(ghLog, "utf-8").trim(),
      tempDir: dir,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function runVerifyCommitStep(options: {
  mode: "commit" | "pr";
  targetSha?: string;
  prHeadRef?: string;
}) {
  const { previewStepByName } = loadPreviewWorkflow();

  const verifyStep = previewStepByName(
    "Verify checked-out commit and bind PR branch",
  );

  expect(verifyStep?.run).toBeTruthy();
  const repoDir = mkdtempSync(path.join(os.tmpdir(), "preview-verify-git-"));

  const gitEnv = {
    PATH: process.env.PATH ?? "",
    HOME: repoDir,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };

  try {
    const init = spawnSync("git", ["init", "-q"], {
      cwd: repoDir,
      encoding: "utf-8",
      env: gitEnv,
    });

    expect(init.status, init.stderr).toBe(0);
    writeFileSync(path.join(repoDir, "README.md"), "test\n");
    expect(
      spawnSync("git", ["add", "README.md"], {
        cwd: repoDir,
        encoding: "utf-8",
        env: gitEnv,
      }).status,
    ).toBe(0);
    expect(
      spawnSync("git", ["commit", "-q", "-m", "init"], {
        cwd: repoDir,
        encoding: "utf-8",
        env: gitEnv,
      }).status,
    ).toBe(0);

    const headSha = spawnSync("git", ["rev-parse", "HEAD"], {
      cwd: repoDir,
      encoding: "utf-8",
      env: gitEnv,
    }).stdout.trim();

    expect(
      spawnSync("git", ["checkout", "-q", "--detach", headSha], {
        cwd: repoDir,
        encoding: "utf-8",
        env: gitEnv,
      }).status,
    ).toBe(0);

    assert.isDefined(verifyStep?.run);

    const result = spawnSync("bash", ["-c", verifyStep.run], {
      cwd: repoDir,
      encoding: "utf-8",
      env: {
        ...gitEnv,
        REHEARSAL_MODE: options.mode,
        TARGET_HEAD_SHA: options.targetSha ?? headSha,
        PR_HEAD_REF: options.prHeadRef ?? "",
      },
    });

    const currentBranch = spawnSync("git", ["branch", "--show-current"], {
      cwd: repoDir,
      encoding: "utf-8",
      env: gitEnv,
    }).stdout.trim();

    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      headSha,
      currentBranch,
    };
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
}

export function runDeployDatabaseStep(options: {
  previewApps: string;
  failCheckFor?: string;
  failDeployFor?: string;
}) {
  const { previewStepByName } = loadPreviewWorkflow();

  const deployStep = previewStepByName(
    "Deploy previews on the preview database and check each reads it",
  );

  expect(deployStep?.run).toBeTruthy();
  const dir = mkdtempSync(path.join(os.tmpdir(), "preview-deploy-db-"));
  const outputFile = path.join(dir, "github-output.txt");
  const callsLog = path.join(dir, "node.log");
  const nodeBin = path.join(dir, "node");
  writeFileSync(outputFile, "");
  writeFileSync(callsLog, "");
  writeFileSync(
    nodeBin,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      `printf "%s\\n" "$*" >> "\${STUB_NODE_LOG}"`,
      'if [[ "$1" == "scripts/qa/deploy-hosted-preview.mjs" ]]; then',
      '  app="$2"',
      `  if [[ "\${app}" == "\${STUB_FAIL_DEPLOY_FOR:-}" ]]; then`,
      `    echo "deploy failed for \${app}" >&2`,
      "    exit 1",
      "  fi",
      `  printf "url=https://%s-preview.example.com\\n" "\${app}" >> "\${GITHUB_OUTPUT}"`,
      "  exit 0",
      "fi",
      'if [[ "$1" == "scripts/release/vercel-release.mjs" && "$2" == "check" ]]; then',
      '  app=""',
      '  while [[ "$#" -gt 0 ]]; do',
      '    if [[ "$1" == "--app" ]]; then app="$2"; shift 2; else shift; fi',
      "  done",
      `  if [[ "\${app}" == "\${STUB_FAIL_CHECK_FOR:-}" ]]; then`,
      `    echo "health check failed for \${app}" >&2`,
      "    exit 1",
      "  fi",
      "  exit 0",
      "fi",
      'echo "unexpected node call: $*" >&2',
      "exit 98",
      "",
    ].join("\n"),
  );
  chmodSync(nodeBin, 0o755);

  try {
    assert.isDefined(deployStep?.run);

    const result = spawnSync("bash", ["-c", deployStep.run], {
      encoding: "utf-8",
      env: {
        PATH: `${dir}:${process.env.PATH ?? ""}`,
        RUNNER_TEMP: dir,
        GITHUB_OUTPUT: outputFile,
        STUB_NODE_LOG: callsLog,
        STUB_FAIL_CHECK_FOR: options.failCheckFor ?? "",
        STUB_FAIL_DEPLOY_FOR: options.failDeployFor ?? "",
        PREVIEW_APPS: options.previewApps,
        VERCEL_ADMIN_PROJECT_ID: "prj_admin",
        VERCEL_DONOR_PROJECT_ID: "prj_donor",
        VERCEL_MISSIONARY_PROJECT_ID: "prj_missionary",
      },
    });

    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      outputs: parseGithubOutputs(outputFile),
      calls: readFileSync(callsLog, "utf-8").split("\n").filter(Boolean),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
