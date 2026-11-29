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

import { describe, expect, it } from "vitest";

import {
  allSteps,
  evaluateIfCondition,
  loadWorkflowDocument,
  workflowJobs,
  type WorkflowStep,
} from "../helpers/workflow-yaml";

const workflow = readFileSync(
  ".github/workflows/qa-smoke-preview-deploy.yml",
  "utf8",
);

describe("qa smoke preview deployment workflow", () => {
  it("uses a pull_request label gate and never pull_request_target", () => {
    expect(workflow).toContain("pull_request:");
    expect(workflow).toContain("types: [labeled, ready_for_review]");
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("pr_number:");
    expect(workflow).not.toContain("pull_request_target");
  });

  it("has enough token permissions to read PRs and write the preview comment", () => {
    expect(workflow).toContain("contents: read");
    expect(workflow).toContain("issues: write");
    expect(workflow).toContain("pull-requests: write");
  });

  it("skips non-develop, draft, fork, missing-label, and non-smoke-label PRs", () => {
    expect(workflow).toContain('"${base_ref}" != "develop"');
    expect(workflow).toContain('"${draft}" == "true"');
    expect(workflow).toContain('"${head_repo}" != "${GITHUB_REPOSITORY}"');
    expect(workflow).toContain('"${has_label}" != "true"');
    expect(workflow).toContain('"${EVENT_LABEL_NAME}" != "qa:smoke"');
  });

  it("checks out the PR head SHA and deploys preview targets only", () => {
    expect(workflow).toContain("ref: ${{ steps.gate.outputs.head_sha }}");
    expect(workflow).toContain("persist-credentials: false");
    expect(workflow).toContain(
      "node scripts/qa/deploy-hosted-preview.mjs admin",
    );
    expect(workflow).toContain(
      "node scripts/qa/deploy-hosted-preview.mjs donor",
    );
    expect(workflow).toContain(
      "node scripts/qa/deploy-hosted-preview.mjs missionary",
    );
    expect(workflow).not.toContain("--prod");
    expect(workflow).not.toContain("--target=production");
  });

  it("binds the exact checked-out commit and preview settings to the API-selected PR branch", () => {
    expect(workflow).toContain("head_ref=\"$(jq -r '.head.ref'");
    expect(workflow).toContain('echo "head_ref=${head_ref}"');
    expect(workflow).toContain(
      "PR_HEAD_REF: ${{ steps.gate.outputs.head_ref }}",
    );
    expect(workflow).toContain(
      "PR_HEAD_SHA: ${{ steps.gate.outputs.head_sha }}",
    );
    expect(workflow).toContain(
      'git check-ref-format --branch "${PR_HEAD_REF}"',
    );
    expect(workflow).toContain(
      'test "$(git rev-parse HEAD)" = "${PR_HEAD_SHA}"',
    );
    expect(workflow).toContain(
      'git switch --create "${PR_HEAD_REF}" "${PR_HEAD_SHA}"',
    );
    expect(
      workflow.match(
        /CORE_PREVIEW_GIT_BRANCH: \$\{\{ steps\.gate\.outputs\.head_ref \}\}/g,
      ),
    ).toHaveLength(3);
  });

  it("uses the hosted delivery helper once per requested surface", () => {
    expect(
      workflow.match(
        /CORE_PREVIEW_GIT_SHA: \$\{\{ steps\.gate\.outputs\.head_sha \}\}/g,
      ),
    ).toHaveLength(3);
    expect(workflow).not.toContain("Install local preview build dependencies");
    expect(workflow).not.toContain("vercel pull");
    // Three label-gated surfaces, plus the preview-database job's one loop.
    expect(
      workflow.match(/node scripts\/qa\/deploy-hosted-preview\.mjs /g),
    ).toHaveLength(4);
    for (const app of ["admin", "donor", "missionary"]) {
      expect(workflow).not.toContain(`--cwd apps/${app} deploy`);
    }
  });

  it("prefers isolated preview credentials while keeping existing QA credentials as fallback", () => {
    expect(
      workflow.match(
        /QA_TEST_EMAIL: \$\{\{ secrets\.QA_PREVIEW_TEST_EMAIL && secrets\.QA_PREVIEW_TEST_PASSWORD && secrets\.QA_PREVIEW_TEST_EMAIL \|\| secrets\.QA_TEST_EMAIL \}\}/g,
      ),
    ).toHaveLength(4);
    expect(
      workflow.match(
        /QA_TEST_PASSWORD: \$\{\{ secrets\.QA_PREVIEW_TEST_EMAIL && secrets\.QA_PREVIEW_TEST_PASSWORD && secrets\.QA_PREVIEW_TEST_PASSWORD \|\| secrets\.QA_TEST_PASSWORD \}\}/g,
      ),
    ).toHaveLength(4);
    expect(workflow).toContain("QA_PREVIEW_CREDENTIALS_PARTIAL:");
    expect(workflow).toContain('"${QA_PREVIEW_CREDENTIALS_PARTIAL}" == "true"');
    expect(workflow).toContain(
      "Both QA_PREVIEW_TEST_EMAIL and QA_PREVIEW_TEST_PASSWORD must be configured together.",
    );
  });

  it("uses the required Vercel deployment and Playwright smoke secrets", () => {
    expect(workflow).toContain("secrets.VERCEL_ADMIN_PROJECT_ID");
    expect(workflow).toContain("secrets.VERCEL_DONOR_PROJECT_ID");
    expect(workflow).toContain("secrets.VERCEL_MISSIONARY_PROJECT_ID");
    expect(workflow).toContain("secrets.QA_TEST_EMAIL");
    expect(workflow).toContain("secrets.QA_TEST_PASSWORD");
    expect(workflow).toContain("secrets.VERCEL_ADMIN_AUTOMATION_BYPASS_SECRET");
    expect(workflow).toContain("secrets.VERCEL_DONOR_AUTOMATION_BYPASS_SECRET");
    expect(workflow).toContain(
      "secrets.VERCEL_MISSIONARY_AUTOMATION_BYPASS_SECRET",
    );
    expect(workflow).not.toContain("secrets.VERCEL_PROJECT_ID_ADMIN");
    expect(workflow).not.toContain("secrets.VERCEL_PROJECT_ID_DONOR");
    expect(workflow).not.toContain("secrets.VERCEL_PROJECT_ID_MISSIONARY");
  });

  it("comments preview URLs and optional Claude handoff without requiring the webhook", () => {
    expect(workflow).toContain("# QA Smoke Preview Deployments");
    expect(workflow).toContain("<!-- qa-smoke-preview-ready");
    expect(workflow).toContain("CLAUDE_QA_ROUTINE_WEBHOOK_URL");
    expect(workflow).toContain("Claude QA routine webhook is not configured");
    expect(workflow).toContain("qa_smoke_preview_ready");
  });

  it("runs headless preview smoke projects and reports PASS/FAIL separately", () => {
    expect(workflow).toContain("playwright.development-smoke.config.ts");
    expect(workflow).toContain("development-admin");
    expect(workflow).toContain("development-donor");
    expect(workflow).toContain("development-missionary");
    expect(workflow).toContain(
      "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
    );
    expect(workflow).toContain("<!-- headless-pr-preview-smoke-qa -->");
    expect(workflow).toContain("# Headless PR Preview Smoke QA");
  });

  it("uses the shared Bun version and portable install backend", () => {
    const packageManager = (
      JSON.parse(readFileSync("package.json", "utf8")) as {
        packageManager: string;
      }
    ).packageManager;
    const bunVersion = packageManager.replace(/^bun@/, "");
    expect(workflow).toContain(`BUN_VERSION: "${bunVersion}"`);
    expect(workflow).toContain("bun-version: ${{ env.BUN_VERSION }}");
    expect(workflow).toContain("bun ci --no-cache --backend=copyfile");
    expect(workflow).not.toContain('bun-version: "1.3.4"');
    expect(workflow).not.toContain("bun install --frozen-lockfile");
  });

  it("uploads only the bounded sanitized files and fails when they are absent", () => {
    const upload = workflow
      .split("- name: Upload Playwright smoke artifacts")[1]
      ?.split("- name: Comment headless smoke QA result")[0];
    expect(upload).toContain(
      "playwright-report/pr-preview-smoke-*/sanitized/index.html",
    );
    expect(upload).toContain(
      "playwright-report/pr-preview-smoke-*/sanitized/results.json",
    );
    expect(upload).toContain("if-no-files-found: error");
    expect(upload).not.toContain("test-results");
    const paths = upload
      ?.split("path: |\n")[1]
      ?.split("if-no-files-found:")[0]
      ?.trim()
      .split("\n")
      .map((line) => line.trim());
    expect(paths).toEqual([
      "playwright-report/pr-preview-smoke-*/sanitized/index.html",
      "playwright-report/pr-preview-smoke-*/sanitized/results.json",
    ]);
  });

  it("keeps the per-pull-request group, which cancels, for pull requests without a migration", () => {
    const deployJob = workflow.split("\n  preview-database:")[0]!;
    expect(workflow).not.toMatch(/^concurrency:/m);
    expect(deployJob).toContain(
      "group: qa-smoke-preview-${{ github.event.pull_request.number || inputs.pr_number }}",
    );
    expect(deployJob).toContain("cancel-in-progress: true");
    expect(deployJob).toContain(
      "^(supabase/migrations/|apps/admin/src/migrations/)",
    );
    expect(deployJob).not.toContain("release-database.mjs");
  });

  it("runs a pull request that carries a migration as one never-cancelled, repository-wide job", () => {
    const job = workflow.split("\n  preview-database:")[1]!;
    expect(job).toContain(
      "if: needs.deploy.outputs.carries_migration == 'true'",
    );
    expect(job).toMatch(
      /concurrency:\n\s+group: preview-database\n\s+cancel-in-progress: false\n\s+queue: max/,
    );
    expect(job).toContain("environment: release-preview");
    // Amended for WP1.6 (record D-18): the first hosted run stopped at the
    // fingerprint, because hosted Supabase gives `postgres` default privileges
    // in `public` that a plain replay lacks. The preview replay applies them
    // first, as the release job's does; the old marker named the script alone.
    const order = [
      "node scripts/verify/supabase-migrations.mjs --hosted-defaults",
      "schema-fingerprint.mjs capture",
      "release-database.mjs preview-rebuild",
      "release-database.mjs gates",
      "release-database.mjs record-heads",
      "node scripts/qa/deploy-hosted-preview.mjs",
      "vercel-release.mjs check",
      "playwright.development-smoke.config.ts",
      "<!-- preview-database-smoke -->",
    ].map((marker) => job.indexOf(marker));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(job).toContain("CORE_PREVIEW_CUSTOM_ENVIRONMENT: preview-database");
    expect(job).not.toContain("SUPABASE_DB_URL");
  });

  // Council round 2, A5 (record D-24) and A6a: the rebuild replaces the
  // seed's published login password, and Payload verifies the pooler.
  it("hands the preview rebuild the seeded-login password and the project's CA", () => {
    const job = workflow.split("\n  preview-database:")[1]!;
    const rebuild = job
      .split("\n      - ")
      .find((step) => step.includes("release-database.mjs preview-rebuild"))!;
    expect(rebuild).toContain(
      "RELEASE_SEED_LOGIN_PASSWORD: ${{ secrets.RELEASE_SEED_LOGIN_PASSWORD }}",
    );
    expect(rebuild).toContain(
      "RELEASE_DATABASE_SSL_CA: ${{ secrets.RELEASE_DATABASE_SSL_CA }}",
    );
  });

  // AL-2674 A10: the preview rebuild runs the wrapper with
  // SUPABASE_CLI_FORCE_PINNED, which never fetches a CLI (npx inside the
  // repository stops on the root package.json's overrides), so the job
  // installs the wrapper's pin first.
  it("installs the wrapper's pinned Supabase CLI before the preview rebuild", () => {
    const job = workflow
      .split("\n  preview-database:")[1]!
      .split(/\n  [a-z-]+:\n/)[0]!;
    const pinned = /^const PINNED_SUPABASE_CLI_VERSION = "([0-9.]*)";$/m.exec(
      readFileSync("scripts/supabase-cli.mjs", "utf8"),
    )?.[1];
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
    expect(job).toContain(
      String.raw`version="$(sed -n 's/^const PINNED_SUPABASE_CLI_VERSION = "\([0-9.]*\)";$/\1/p' scripts/supabase-cli.mjs)"`,
    );
    expect(job).toMatch(
      /- uses: supabase\/setup-cli@[0-9a-f]{40} # v\d+\.\d+\.\d+\n\s+with:\n\s+version: \$\{\{ steps\.supabase-pin\.outputs\.version \}\}/,
    );
    expect(job.indexOf("supabase/setup-cli@")).toBeLessThan(
      job.indexOf("release-database.mjs preview-rebuild"),
    );
    expect(job).not.toMatch(/npx[^\n]*supabase@/);
  });

  it("does not use bypass query parameters", () => {
    expect(workflow).not.toContain("x-vercel-set-bypass-cookie");
    expect(workflow).not.toContain("?x-vercel-protection-bypass");
  });
});

// Review L6: a hosted release verifies every connection against the
// project's CA, so every step that runs the release script holds it.
describe("the project's CA in qa-smoke-preview-deploy.yml", () => {
  it("goes to every step that runs the release script", () => {
    const text = readFileSync(
      ".github/workflows/qa-smoke-preview-deploy.yml",
      "utf8",
    );
    const steps = text
      .split("\n      - ")
      .filter((step) => step.includes("scripts/release/release-database.mjs"));
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps)
      expect(step, step.split("\n")[0]).toContain(
        "RELEASE_DATABASE_SSL_CA: ${{ secrets.RELEASE_DATABASE_SSL_CA }}",
      );
  });
});

describe("preview-database Vercel gate, truthful comment and production refusal (AL-2671)", () => {
  const doc = loadWorkflowDocument(
    ".github/workflows/qa-smoke-preview-deploy.yml",
  );
  const previewJob = workflowJobs(
    doc,
    ".github/workflows/qa-smoke-preview-deploy.yml",
  )["preview-database"]!;
  const previewSteps = allSteps(previewJob);
  const VERCEL_READY_VAR = "PREVIEW_DATABASE_VERCEL_ENVIRONMENT_READY";
  const VERCEL_STEP_PATTERN =
    /deploy-hosted-preview\.mjs|vercel-release\.mjs|CORE_PREVIEW_CUSTOM_ENVIRONMENT|VERCEL_TOKEN|playwright install|playwright\.development-smoke\.config\.ts/;

  const isVercelOrSmokeStep = (step: WorkflowStep) =>
    VERCEL_STEP_PATTERN.test(
      `${step.run ?? ""}\n${JSON.stringify(step.env ?? {})}`,
    );

  const stepByName = (name: string) =>
    previewSteps.find((step) => step.name === name);

  function evalStep(
    step: WorkflowStep,
    vars: Record<string, string | null>,
    success = true,
  ) {
    return evaluateIfCondition(step.if, {
      contexts: { vars },
      status: { success, failure: !success, cancelled: false },
    });
  }

  function runPreviewComment(env: Record<string, string>) {
    const commentStep = stepByName("Comment preview database smoke result");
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
        '  if [[ "${arg}" == body=* ]]; then',
        `    printf '%s' "\${arg#body=}" > "${captured}"`,
        "  fi",
        "done",
        "",
      ].join("\n"),
    );
    chmodSync(ghBin, 0o755);
    try {
      const result = spawnSync("bash", ["-c", String(commentStep!.run)], {
        encoding: "utf8",
        env: {
          PATH: `${dir}:${process.env.PATH ?? ""}`,
          RUNNER_TEMP: dir,
          GITHUB_REPOSITORY: "Asymmetric-al/core",
          GH_TOKEN: "test-token",
          HEAD_SHA: "bf45f6c62c21cfdaed755bf21e9ec95058cf5ebc",
          PR_NUMBER: "2876",
          PROJECT_REF: "btewedpsxwsjczvmegby",
          ...env,
        },
      });
      return {
        status: result.status,
        stderr: result.stderr,
        body: result.status === 0 ? readFileSync(captured, "utf8") : "",
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("never reaches Vercel deployment, Chromium install or hosted smoke while the repository variable is unset or false", () => {
    const gated = previewSteps.filter(isVercelOrSmokeStep);
    expect(gated.map((step) => step.name)).toEqual([
      "Deploy previews on the preview database and check each reads it",
      "Install Playwright smoke dependencies",
      "Run headless preview smoke QA on the preview database",
    ]);

    for (const step of gated) {
      expect(step.if, step.name).toBeTruthy();
      expect(String(step.if), step.name).toContain(`vars.${VERCEL_READY_VAR}`);
      for (const vars of [
        { [VERCEL_READY_VAR]: null },
        { [VERCEL_READY_VAR]: "" },
        { [VERCEL_READY_VAR]: "false" },
        { [VERCEL_READY_VAR]: "0" },
        { [VERCEL_READY_VAR]: "1" },
        { [VERCEL_READY_VAR]: "yes" },
        { [VERCEL_READY_VAR]: " true " },
      ]) {
        expect(
          evalStep(step, vars, true),
          `${step.name} ${JSON.stringify(vars)}`,
        ).toBe(false);
      }
      for (const truthy of ["true", "TRUE", "True"]) {
        expect(
          evalStep(step, { [VERCEL_READY_VAR]: truthy }, true),
          `${step.name} ${truthy} success`,
        ).toBe(true);
        expect(
          evalStep(step, { [VERCEL_READY_VAR]: truthy }, false),
          `${step.name} ${truthy} failure`,
        ).toBe(false);
      }
    }

    const otherSteps = previewSteps.filter(
      (step) => !isVercelOrSmokeStep(step),
    );
    for (const step of otherSteps) {
      expect(
        `${step.run ?? ""}\n${JSON.stringify(step.env ?? {})}`,
        step.name,
      ).not.toMatch(VERCEL_STEP_PATTERN);
    }
  });

  it("keeps every replay and database step unconditional and blocking, and wires all six outcomes into the PR comment", () => {
    expect(previewJob["continue-on-error"]).toBeUndefined();
    const requiredSteps = [
      ["Replay every migration on a fresh database", "replay_migrations"],
      ["Replay Payload migrations on the fresh database", "replay_payload"],
      ["Fingerprint the replay", "fingerprint_replay"],
      ["Rebuild the preview database from this head", "rebuild_database"],
      [
        "Catalog gates and schema fingerprint against the replay",
        "gates_database",
      ],
      ["Record the expected migration heads", "record_heads"],
    ] as const;

    for (const [name, id] of requiredSteps) {
      const step = stepByName(name);
      expect(step, name).toBeDefined();
      expect(step?.id, name).toBe(id);
      expect(step?.if, name).toBeUndefined();
      expect(step?.["continue-on-error"], name).toBeUndefined();
    }

    const commentStep = stepByName("Comment preview database smoke result");
    expect(commentStep?.if).toBe("always()");
    expect(commentStep?.env).toMatchObject({
      JOB_STATUS: "${{ job.status }}",
      VERCEL_ENV_READY: `\${{ vars.${VERCEL_READY_VAR} }}`,
      REPLAY_MIGRATIONS_OUTCOME: "${{ steps.replay_migrations.outcome }}",
      REPLAY_PAYLOAD_OUTCOME: "${{ steps.replay_payload.outcome }}",
      FINGERPRINT_REPLAY_OUTCOME: "${{ steps.fingerprint_replay.outcome }}",
      REBUILD_OUTCOME: "${{ steps.rebuild_database.outcome }}",
      GATES_OUTCOME: "${{ steps.gates_database.outcome }}",
      RECORD_HEADS_OUTCOME: "${{ steps.record_heads.outcome }}",
      DEPLOY_OUTCOME: "${{ steps.deploy_database.outcome }}",
      SMOKE_OUTCOME: "${{ steps.smoke_database.outcome }}",
    });
  });

  it.skipIf(process.platform === "win32")(
    "reports database rehearsal pass and why hosted preview was not deployed when the variable is unset",
    () => {
      const { status, stderr, body } = runPreviewComment({
        VERCEL_ENV_READY: "",
        REPLAY_MIGRATIONS_OUTCOME: "success",
        REPLAY_PAYLOAD_OUTCOME: "success",
        FINGERPRINT_REPLAY_OUTCOME: "success",
        REBUILD_OUTCOME: "success",
        GATES_OUTCOME: "success",
        RECORD_HEADS_OUTCOME: "success",
        DEPLOY_OUTCOME: "skipped",
        SMOKE_OUTCOME: "skipped",
        SMOKE_RESULT: "",
        ADMIN_URL: "",
        DONOR_URL: "",
        MISSIONARY_URL: "",
      });
      expect(status, stderr).toBe(0);
      expect(body).toContain("Result: DATABASE REHEARSAL PASS");
      expect(body).toMatch(/Database rehearsal: PASS/);
      expect(body).toMatch(/Hosted preview: NOT DEPLOYED/);
      expect(body).toContain(VERCEL_READY_VAR);
      expect(body).not.toMatch(/^Result: PASS$/m);
      expect(body).not.toMatch(/hosted smoke passed/i);
    },
  );

  it.skipIf(process.platform === "win32").each([
    [
      "replay migrations failed",
      {
        REPLAY_MIGRATIONS_OUTCOME: "failure",
        REPLAY_PAYLOAD_OUTCOME: "skipped",
        FINGERPRINT_REPLAY_OUTCOME: "skipped",
        REBUILD_OUTCOME: "skipped",
        GATES_OUTCOME: "skipped",
        RECORD_HEADS_OUTCOME: "skipped",
      },
      "replay/migrations",
      ["replay/payload", "fingerprint", "rebuild", "gates", "record-heads"],
      true,
    ],
    [
      "replay payload failed",
      {
        REPLAY_PAYLOAD_OUTCOME: "failure",
        FINGERPRINT_REPLAY_OUTCOME: "skipped",
        REBUILD_OUTCOME: "skipped",
        GATES_OUTCOME: "skipped",
        RECORD_HEADS_OUTCOME: "skipped",
      },
      "replay/payload",
      ["fingerprint", "rebuild", "gates", "record-heads"],
      true,
    ],
    [
      "fingerprint failed",
      {
        FINGERPRINT_REPLAY_OUTCOME: "failure",
        REBUILD_OUTCOME: "skipped",
        GATES_OUTCOME: "skipped",
        RECORD_HEADS_OUTCOME: "skipped",
      },
      "fingerprint",
      ["rebuild", "gates", "record-heads"],
      true,
    ],
    [
      "rebuild failed",
      {
        REBUILD_OUTCOME: "failure",
        GATES_OUTCOME: "skipped",
        RECORD_HEADS_OUTCOME: "skipped",
      },
      "rebuild",
      ["gates", "record-heads"],
      true,
    ],
    [
      "gates failed",
      {
        GATES_OUTCOME: "failure",
        RECORD_HEADS_OUTCOME: "skipped",
      },
      "gates",
      ["record-heads"],
      false,
    ],
    [
      "gates skipped",
      {
        GATES_OUTCOME: "skipped",
        RECORD_HEADS_OUTCOME: "skipped",
      },
      "none",
      ["gates", "record-heads"],
      false,
    ],
    [
      "record-heads failed",
      {
        RECORD_HEADS_OUTCOME: "failure",
      },
      "record-heads",
      [],
      false,
    ],
  ])(
    "reports FAIL, names the failed step and skipped steps, and never claims rebuilt on pre-rebuild failure when %s",
    (_label, override, expectedFailed, expectedNotRun, forbidRebuilt) => {
      const { status, stderr, body } = runPreviewComment({
        JOB_STATUS: "failure",
        VERCEL_ENV_READY: "",
        REPLAY_MIGRATIONS_OUTCOME: "success",
        REPLAY_PAYLOAD_OUTCOME: "success",
        FINGERPRINT_REPLAY_OUTCOME: "success",
        REBUILD_OUTCOME: "success",
        GATES_OUTCOME: "success",
        RECORD_HEADS_OUTCOME: "success",
        DEPLOY_OUTCOME: "skipped",
        SMOKE_OUTCOME: "skipped",
        SMOKE_RESULT: "",
        ADMIN_URL: "",
        DONOR_URL: "",
        MISSIONARY_URL: "",
        ...override,
      });
      expect(status, stderr).toBe(0);
      expect(body).toContain("Result: FAIL");
      expect(body).toMatch(/Database rehearsal: FAIL/);
      expect(body).toContain(`failed: ${expectedFailed}`);
      if (expectedNotRun.length > 0) {
        expect(body).toContain(`did not run: ${expectedNotRun.join(", ")}`);
      } else {
        expect(body).toContain("did not run: none");
      }
      if (forbidRebuilt) {
        expect(body).not.toMatch(/\brebuilt\b/i);
      }
      expect(body).not.toContain("DATABASE REHEARSAL PASS");
      expect(body).not.toMatch(/Database rehearsal: PASS/);
    },
  );

  it.skipIf(process.platform === "win32")(
    "reports CANCELLED truthfully for both mid-database and post-record-heads cancellations",
    () => {
      const midDb = runPreviewComment({
        JOB_STATUS: "cancelled",
        VERCEL_ENV_READY: "",
        REPLAY_MIGRATIONS_OUTCOME: "success",
        REPLAY_PAYLOAD_OUTCOME: "success",
        FINGERPRINT_REPLAY_OUTCOME: "success",
        REBUILD_OUTCOME: "cancelled",
        GATES_OUTCOME: "skipped",
        RECORD_HEADS_OUTCOME: "skipped",
        DEPLOY_OUTCOME: "skipped",
        SMOKE_OUTCOME: "skipped",
        SMOKE_RESULT: "",
        ADMIN_URL: "",
        DONOR_URL: "",
        MISSIONARY_URL: "",
      });
      expect(midDb.status, midDb.stderr).toBe(0);
      expect(midDb.body).toContain("Result: CANCELLED");
      expect(midDb.body).toMatch(/Database rehearsal: CANCELLED/);
      expect(midDb.body).toContain("cancelled: rebuild");
      expect(midDb.body).toContain("did not run: gates, record-heads");
      expect(midDb.body).not.toMatch(/\brebuilt\b/i);
      expect(midDb.body).not.toContain("DATABASE REHEARSAL PASS");

      const afterHeads = runPreviewComment({
        JOB_STATUS: "cancelled",
        VERCEL_ENV_READY: "",
        REPLAY_MIGRATIONS_OUTCOME: "success",
        REPLAY_PAYLOAD_OUTCOME: "success",
        FINGERPRINT_REPLAY_OUTCOME: "success",
        REBUILD_OUTCOME: "success",
        GATES_OUTCOME: "success",
        RECORD_HEADS_OUTCOME: "success",
        DEPLOY_OUTCOME: "skipped",
        SMOKE_OUTCOME: "skipped",
        SMOKE_RESULT: "",
        ADMIN_URL: "",
        DONOR_URL: "",
        MISSIONARY_URL: "",
      });
      expect(afterHeads.status, afterHeads.stderr).toBe(0);
      expect(afterHeads.body).toContain("Result: CANCELLED");
      expect(afterHeads.body).not.toContain("Result: DATABASE REHEARSAL PASS");
      expect(afterHeads.body).not.toMatch(/^Result: PASS$/m);
    },
  );

  it.skipIf(process.platform === "win32")(
    "reports truthful hosted preview outcomes when the variable is true",
    () => {
      const base = {
        VERCEL_ENV_READY: "true",
        REPLAY_MIGRATIONS_OUTCOME: "success",
        REPLAY_PAYLOAD_OUTCOME: "success",
        FINGERPRINT_REPLAY_OUTCOME: "success",
        REBUILD_OUTCOME: "success",
        GATES_OUTCOME: "success",
        RECORD_HEADS_OUTCOME: "success",
      };
      const deployFailed = runPreviewComment({
        ...base,
        DEPLOY_OUTCOME: "failure",
        SMOKE_OUTCOME: "skipped",
        SMOKE_RESULT: "",
        ADMIN_URL: "",
        DONOR_URL: "",
        MISSIONARY_URL: "",
      });
      expect(deployFailed.status, deployFailed.stderr).toBe(0);
      expect(deployFailed.body).toContain("Result: FAIL");
      expect(deployFailed.body).toMatch(/Hosted preview: FAIL/);

      const noApps = runPreviewComment({
        ...base,
        DEPLOY_OUTCOME: "success",
        SMOKE_OUTCOME: "success",
        SMOKE_RESULT: "SKIPPED",
        ADMIN_URL: "",
        DONOR_URL: "",
        MISSIONARY_URL: "",
      });
      expect(noApps.status, noApps.stderr).toBe(0);
      expect(noApps.body).toContain("Result: DATABASE REHEARSAL PASS");
      expect(noApps.body).toMatch(/Hosted preview: NOT DEPLOYED/);
      expect(noApps.body).not.toMatch(/^Result: PASS$/m);

      for (const truthy of ["true", "TRUE", "True"]) {
        const passed = runPreviewComment({
          ...base,
          VERCEL_ENV_READY: truthy,
          DEPLOY_OUTCOME: "success",
          SMOKE_OUTCOME: "success",
          SMOKE_RESULT: "PASS",
          ADMIN_URL: "https://admin-preview.example.com",
          DONOR_URL: "",
          MISSIONARY_URL: "",
        });
        expect(passed.status, passed.stderr).toBe(0);
        expect(passed.body).toContain("Result: PASS");
        expect(passed.body).toMatch(/Hosted preview: PASS/);
        expect(passed.body).toContain("https://admin-preview.example.com");
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "reports SKIPPED rather than PASS from smoke_database when PREVIEW_APPS is empty",
    () => {
      const smokeStep = stepByName(
        "Run headless preview smoke QA on the preview database",
      );
      expect(smokeStep?.run).toBeTruthy();
      const dir = mkdtempSync(path.join(os.tmpdir(), "preview-db-smoke-"));
      const outputFile = path.join(dir, "github-output.txt");
      writeFileSync(outputFile, "");
      try {
        const result = spawnSync("bash", ["-c", String(smokeStep!.run)], {
          encoding: "utf8",
          env: {
            PATH: process.env.PATH ?? "",
            GITHUB_OUTPUT: outputFile,
            PREVIEW_APPS: "   ",
          },
        });
        expect(result.status, result.stderr).toBe(0);
        expect(readFileSync(outputFile, "utf8")).toContain("result=SKIPPED");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("pins the job to release-preview and RELEASE_ENVIRONMENT=preview, never production (guard)", () => {
    expect(previewJob.environment).toBe("release-preview");
    expect(
      (previewJob.env as Record<string, unknown>)?.RELEASE_ENVIRONMENT,
    ).toBe("preview");
    const serialized = JSON.stringify(previewJob);
    expect(serialized).not.toContain("release-production");
    expect(serialized).not.toContain("pnmlrbgjiqzzsthsoikm");
    expect(serialized).not.toContain('"RELEASE_ENVIRONMENT":"production"');
  });
});
