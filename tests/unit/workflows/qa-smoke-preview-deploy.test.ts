import { readFileSync } from "node:fs";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import { evaluateIfCondition } from "../helpers/workflow-yaml";
import type { WorkflowStep } from "../helpers/workflow-yaml";
import {
  FORK_ONLY_SHA,
  loadPreviewWorkflow,
  PRE_DB_SETUP_STEPS,
  VALID_SHA,
  VERCEL_READY_VAR,
  VERCEL_STEP_PATTERN,
} from "./support/qa-smoke-preview-deploy-helpers";

const {
  workflowText: workflow,
  doc,
  deployJob,
  previewJob,
  previewSteps,
  isVercelOrSmokeStep,
  deployStepByName,
  previewStepByName,
} = loadPreviewWorkflow();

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
    expect(workflow).toContain(`"\${base_ref}" != "develop"`);
    expect(workflow).toContain(`"\${draft}" == "true"`);
    expect(workflow).toContain(`"\${head_repo}" != "\${GITHUB_REPOSITORY}"`);
    expect(workflow).toContain(`"\${has_label}" != "true"`);
    expect(workflow).toContain(`"\${EVENT_LABEL_NAME}" != "qa:smoke"`);
  });

  it("checks out the PR head SHA and deploys preview targets only", () => {
    expect(workflow).toContain(`ref: \${{ steps.gate.outputs.head_sha }}`);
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
    expect(workflow).toContain(`echo "head_ref=\${head_ref}"`);
    expect(workflow).toContain(
      `PR_HEAD_REF: \${{ steps.gate.outputs.head_ref }}`,
    );
    expect(workflow).toContain(
      `PR_HEAD_SHA: \${{ steps.gate.outputs.head_sha }}`,
    );
    expect(workflow).toContain(
      `git check-ref-format --branch "\${PR_HEAD_REF}"`,
    );
    expect(workflow).toContain(
      `test "$(git rev-parse HEAD)" = "\${PR_HEAD_SHA}"`,
    );
    expect(workflow).toContain(
      `git switch --create "\${PR_HEAD_REF}" "\${PR_HEAD_SHA}"`,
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
    expect(workflow).toContain(
      `"\${QA_PREVIEW_CREDENTIALS_PARTIAL}" == "true"`,
    );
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
    const { packageManager } = z
      .object({ packageManager: z.string() })
      .parse(JSON.parse(readFileSync("package.json", "utf-8")));

    const bunVersion = packageManager.replace(/^bun@/, "");
    expect(workflow).toContain(`BUN_VERSION: "${bunVersion}"`);
    expect(workflow).toContain(`bun-version: \${{ env.BUN_VERSION }}`);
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
    const deployJobText = workflow.replace(/\n {2}preview-database:.*$/su, "");
    expect(workflow).not.toMatch(/^concurrency:/m);
    expect(deployJobText).toContain(
      `group: qa-smoke-preview-\${{ github.event.pull_request.number || inputs.pr_number }}`,
    );
    expect(deployJobText).toContain("cancel-in-progress: true");
    expect(deployJobText).toContain(
      "^(supabase/migrations/|apps/admin/src/migrations/)",
    );
    expect(deployJobText).not.toContain("release-database.mjs");
  });

  it("runs a pull request that carries a migration as one never-cancelled, repository-wide job", () => {
    const job = workflow.split("\n  preview-database:")[1];
    assert.isDefined(job);
    expect(job).toContain("needs.deploy.outputs.carries_migration == 'true'");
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
    const job = workflow.split("\n  preview-database:")[1];
    assert.isDefined(job);

    const rebuild = job
      .split("\n      - ")
      .find((step) => step.includes("release-database.mjs preview-rebuild"));

    assert.isDefined(rebuild);

    expect(rebuild).toContain(
      `RELEASE_SEED_LOGIN_PASSWORD: \${{ secrets.RELEASE_SEED_LOGIN_PASSWORD }}`,
    );
    expect(rebuild).toContain(
      `RELEASE_DATABASE_SSL_CA: \${{ secrets.RELEASE_DATABASE_SSL_CA }}`,
    );
  });

  // AL-2674 A10: the preview rebuild runs the wrapper with
  // SUPABASE_CLI_FORCE_PINNED, which never fetches a CLI (npx inside the
  // repository stops on the root package.json's overrides), so the job
  // installs the wrapper's pin first.
  it("installs the wrapper's pinned Supabase CLI before the preview rebuild", () => {
    const entry = workflow.split("\n  preview-database:")[1];

    assert.isDefined(entry);

    const job = entry.replace(/\n {2}[a-z-]+:\n.*$/su, "");

    const pinned = /^const PINNED_SUPABASE_CLI_VERSION = "([0-9.]*)";$/m.exec(
      readFileSync("scripts/supabase-cli.mjs", "utf-8"),
    )?.[1];

    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
    expect(job).toContain(
      String.raw`version="$(sed -n 's/^const PINNED_SUPABASE_CLI_VERSION = "\([0-9.]*\)";$/\1/p' scripts/supabase-cli.mjs)"`,
    );
    expect(job).toMatch(
      /- uses: supabase\/setup-cli@[0-9a-f]{40} # v\d+\.\d+\.\d+\n(?:\s+id: [a-z0-9_-]+\n)?\s+with:\n\s+version: \$\{\{ steps\.supabase-pin\.outputs\.version \}\}/,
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
      "utf-8",
    );

    const steps = text
      .split("\n      - ")
      .filter((step) => step.includes("scripts/release/release-database.mjs"));

    expect(steps.length).toBeGreaterThan(0);

    for (const step of steps) {
      expect(step, step.split("\n")[0]).toContain(
        `RELEASE_DATABASE_SSL_CA: \${{ secrets.RELEASE_DATABASE_SSL_CA }}`,
      );
    }
  });
});

describe("preview-database Vercel gate, setup-step wiring and routing (AL-2671)", () => {
  function evalStep(
    step: WorkflowStep,
    vars: Record<string, string | null>,
    success = true,
    extra: Record<
      string,
      Record<string, string | number | boolean | null>
    > = {},
  ) {
    return evaluateIfCondition(step.if, {
      contexts: {
        github: { event_name: "pull_request" },
        inputs: { commit_sha: "", pr_number: "" },
        vars,
        ...extra,
      },
      status: { success, failure: !success, cancelled: false },
    });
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

  it("keeps every replay, setup, and database step unconditional and blocking, and wires all outcomes into the summary", () => {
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
      const step = previewStepByName(name);
      expect(step, name).toBeDefined();
      expect(step?.id, name).toBe(id);
      expect(step?.if, name).toBeUndefined();
      expect(step?.["continue-on-error"], name).toBeUndefined();
    }

    const commentStep = previewStepByName(
      "Comment preview database smoke result",
    );

    expect(commentStep?.if).toBe("always()");

    const expectedEnv = new Map<string, string>(
      Object.entries({
        JOB_STATUS: `\${{ job.status }}`,
        VERCEL_ENV_READY: `\${{ vars.${VERCEL_READY_VAR} }}`,
        REPLAY_MIGRATIONS_OUTCOME: `\${{ steps.replay_migrations.outcome }}`,
        REPLAY_PAYLOAD_OUTCOME: `\${{ steps.replay_payload.outcome }}`,
        FINGERPRINT_REPLAY_OUTCOME: `\${{ steps.fingerprint_replay.outcome }}`,
        REBUILD_OUTCOME: `\${{ steps.rebuild_database.outcome }}`,
        GATES_OUTCOME: `\${{ steps.gates_database.outcome }}`,
        RECORD_HEADS_OUTCOME: `\${{ steps.record_heads.outcome }}`,
        DEPLOY_OUTCOME: `\${{ steps.deploy_database.outcome }}`,
        SMOKE_OUTCOME: `\${{ steps.smoke_database.outcome }}`,
        ADMIN_DEPLOYED_URL: `\${{ steps.deploy_database.outputs.admin_deployed }}`,
        DONOR_DEPLOYED_URL: `\${{ steps.deploy_database.outputs.donor_deployed }}`,
        MISSIONARY_DEPLOYED_URL: `\${{ steps.deploy_database.outputs.missionary_deployed }}`,
      }),
    );

    for (const [matcher, id, envKey] of PRE_DB_SETUP_STEPS) {
      const step = previewSteps.find(
        (candidate) =>
          candidate.name === matcher ||
          (candidate.uses ?? "").startsWith(matcher),
      );

      expect(step, matcher).toBeDefined();
      expect(step?.id, matcher).toBe(id);
      expect(step?.if, matcher).toBeUndefined();
      expect(step?.["continue-on-error"], matcher).toBeUndefined();
      expectedEnv.set(envKey, `\${{ steps.${id}.outcome }}`);
    }

    expect(commentStep?.env).toMatchObject(Object.fromEntries(expectedEnv));

    const smokeStep = previewStepByName(
      "Run headless preview smoke QA on the preview database",
    );

    expect(smokeStep?.env).toMatchObject({
      QA_ADMIN_BASE_URL: `\${{ steps.deploy_database.outputs.admin }}`,
      QA_DONOR_BASE_URL: `\${{ steps.deploy_database.outputs.donor }}`,
      QA_MISSIONARY_BASE_URL: `\${{ steps.deploy_database.outputs.missionary }}`,
    });
    expect(JSON.stringify(smokeStep?.env ?? {})).not.toContain("_deployed");
  });

  it("pins the job to release-preview and RELEASE_ENVIRONMENT=preview, never production (guard)", () => {
    expect(previewJob.environment).toBe("release-preview");

    const previewJobEnv = z
      .object({ RELEASE_ENVIRONMENT: z.string().optional() })
      .optional()
      .parse(previewJob.env);

    expect(previewJobEnv?.RELEASE_ENVIRONMENT).toBe("preview");
    const serialized = JSON.stringify(previewJob);
    expect(serialized).not.toContain("release-production");
    expect(serialized).not.toContain("pnmlrbgjiqzzsthsoikm");
    expect(serialized).not.toContain('"RELEASE_ENVIRONMENT":"production"');
  });

  it("declares optional commit_sha and pr_number workflow_dispatch inputs and routes deploy and preview-database without changing the PR path", () => {
    const on = z
      .object({
        workflow_dispatch: z
          .object({
            inputs: z
              .record(
                z.string(),
                z.object({
                  required: z.boolean().optional(),
                  type: z.string().optional(),
                }),
              )
              .optional(),
          })
          .optional(),
      })
      .parse(doc.on);

    expect(on.workflow_dispatch?.inputs?.commit_sha).toMatchObject({
      required: false,
      type: "string",
    });
    expect(on.workflow_dispatch?.inputs?.pr_number?.required).toBe(false);

    expect(
      evaluateIfCondition(deployJob.if, {
        contexts: {
          github: { event_name: "workflow_dispatch" },
          inputs: { commit_sha: VALID_SHA, pr_number: "" },
        },
      }),
    ).toBe(false);
    expect(
      evaluateIfCondition(deployJob.if, {
        contexts: {
          github: { event_name: "workflow_dispatch" },
          inputs: { commit_sha: VALID_SHA, pr_number: "2882" },
        },
      }),
    ).toBe(false);
    expect(
      evaluateIfCondition(deployJob.if, {
        contexts: {
          github: { event_name: "pull_request" },
          inputs: { commit_sha: "", pr_number: "" },
        },
      }),
    ).toBe(true);
    expect(
      evaluateIfCondition(deployJob.if, {
        contexts: {
          github: { event_name: "workflow_dispatch" },
          inputs: { commit_sha: "", pr_number: "2882" },
        },
      }),
    ).toBe(true);
    expect(
      evaluateIfCondition(deployJob.if, {
        contexts: {
          github: { event_name: "workflow_dispatch" },
          inputs: { commit_sha: "", pr_number: "" },
        },
      }),
    ).toBe(true);

    expect(
      evaluateIfCondition(previewJob.if, {
        contexts: {
          github: { event_name: "workflow_dispatch" },
          inputs: { commit_sha: VALID_SHA, pr_number: "" },
          needs: {
            deploy: { result: "skipped", outputs: { carries_migration: "" } },
          },
        },
        status: { success: false, failure: false, cancelled: false },
      }),
    ).toBe(true);
    expect(
      evaluateIfCondition(previewJob.if, {
        contexts: {
          github: { event_name: "pull_request" },
          inputs: { commit_sha: "", pr_number: "" },
          needs: {
            deploy: {
              result: "success",
              outputs: { carries_migration: "true" },
            },
          },
        },
        status: { success: true, failure: false, cancelled: false },
      }),
    ).toBe(true);
    expect(
      evaluateIfCondition(previewJob.if, {
        contexts: {
          github: { event_name: "pull_request" },
          inputs: { commit_sha: "", pr_number: "" },
          needs: {
            deploy: {
              result: "success",
              outputs: { carries_migration: "false" },
            },
          },
        },
        status: { success: true, failure: false, cancelled: false },
      }),
    ).toBe(false);
    expect(
      evaluateIfCondition(previewJob.if, {
        contexts: {
          github: { event_name: "pull_request" },
          inputs: { commit_sha: "", pr_number: "" },
          needs: {
            deploy: {
              result: "failure",
              outputs: { carries_migration: "true" },
            },
          },
        },
        status: { success: false, failure: true, cancelled: false },
      }),
    ).toBe(false);
    expect(
      evaluateIfCondition(previewJob.if, {
        contexts: {
          github: { event_name: "workflow_dispatch" },
          inputs: { commit_sha: "", pr_number: "2882" },
          needs: {
            deploy: { result: "success", outputs: { carries_migration: "" } },
          },
        },
        status: { success: true, failure: false, cancelled: false },
      }),
    ).toBe(false);
    expect(
      evaluateIfCondition(previewJob.if, {
        contexts: {
          github: { event_name: "workflow_dispatch" },
          inputs: { commit_sha: VALID_SHA, pr_number: "" },
          needs: {
            deploy: { result: "skipped", outputs: { carries_migration: "" } },
          },
        },
        status: { success: false, failure: false, cancelled: true },
      }),
    ).toBe(false);
  });

  it("never runs any Vercel or Playwright step when commit_sha is set, even if PREVIEW_DATABASE_VERCEL_ENVIRONMENT_READY is true", () => {
    const gated = previewSteps.filter(isVercelOrSmokeStep);
    expect(gated).toHaveLength(3);

    for (const step of gated) {
      for (const flag of [null, "", "false", "true", "TRUE", "True"]) {
        expect(
          evaluateIfCondition(step.if, {
            contexts: {
              github: { event_name: "workflow_dispatch" },
              inputs: { commit_sha: VALID_SHA, pr_number: "" },
              vars: { [VERCEL_READY_VAR]: flag },
            },
            status: { success: true, failure: false, cancelled: false },
          }),
          `${step.name} commit_sha with ${String(flag)}`,
        ).toBe(false);
      }

      expect(
        evaluateIfCondition(step.if, {
          contexts: {
            github: { event_name: "workflow_dispatch" },
            inputs: { commit_sha: "", pr_number: "2882" },
            vars: { [VERCEL_READY_VAR]: "true" },
          },
          status: { success: true, failure: false, cancelled: false },
        }),
        `${step.name} PR dispatch with true`,
      ).toBe(true);
    }
  });

  it("resolves target before checkout, exposes no secret on previewJob.env, target, or summary, and skips later steps on target failure", () => {
    const targetIdx = previewSteps.findIndex(
      (step) => step.name === "Resolve rehearsal target",
    );

    const checkoutIdx = previewSteps.findIndex((step) =>
      (step.uses ?? "").startsWith("actions/checkout@"),
    );

    const verifyIdx = previewSteps.findIndex(
      (step) => step.name === "Verify checked-out commit and bind PR branch",
    );

    const commentIdx = previewSteps.findIndex(
      (step) => step.name === "Comment preview database smoke result",
    );

    expect(targetIdx).toBe(0);
    expect(checkoutIdx).toBe(1);
    expect(verifyIdx).toBe(2);
    expect(commentIdx).toBe(previewSteps.length - 1);

    expect(JSON.stringify(previewJob.env ?? {})).not.toContain("secrets.");
    expect(JSON.stringify(previewSteps[targetIdx])).not.toContain("secrets.");
    expect(JSON.stringify(previewSteps[commentIdx])).not.toContain("secrets.");

    const targetStep = previewSteps[targetIdx];
    assert.isDefined(targetStep);
    expect(targetStep.id).toBe("target");
    expect(targetStep.if).toBeUndefined();
    expect(targetStep["continue-on-error"]).toBeUndefined();

    const checkoutStep = previewSteps[checkoutIdx];
    assert.isDefined(checkoutStep);
    expect(checkoutStep.if).toBeUndefined();
    expect(checkoutStep.with?.ref).toBe(
      `\${{ steps.target.outputs.head_sha }}`,
    );
    expect(checkoutStep.with?.["persist-credentials"]).toBe(false);

    const verifyStep = previewSteps[verifyIdx];
    assert.isDefined(verifyStep);
    expect(verifyStep.if).toBeUndefined();
    expect(verifyStep["continue-on-error"]).toBeUndefined();
    expect(verifyStep.env).toMatchObject({
      REHEARSAL_MODE: `\${{ steps.target.outputs.mode }}`,
      TARGET_HEAD_SHA: `\${{ steps.target.outputs.head_sha }}`,
    });

    for (const step of previewSteps.slice(targetIdx + 1, commentIdx)) {
      if (step.if === undefined) {
        continue;
      }

      expect(
        evaluateIfCondition(step.if, {
          contexts: {
            github: { event_name: "workflow_dispatch" },
            inputs: { commit_sha: FORK_ONLY_SHA, pr_number: "" },
            vars: { [VERCEL_READY_VAR]: "true" },
          },
          status: { success: false, failure: true, cancelled: false },
        }),
        `step "${step.name ?? step.uses}" must not run after target failure`,
      ).toBe(false);
    }
  });

  it("avoids Bash 4+ syntax across Gate PR and all preview-database bash steps (Bash 3.2 portable)", () => {
    const bash4Patterns = [
      /\$\{[^}]*(?:,,|\^\^|,[a-zA-Z?*]|(?<!:)\^[a-zA-Z?*])\}/,
      /\$\{[^}]*@[QEPAaKLuU]\}/,
      /\bdeclare\s+-[A-Za-z]*[An]/,
      /\b(?:mapfile|readarray)\b/,
      /\|&|&>>/,
    ];

    const checkedSteps: [string, WorkflowStep | undefined][] = [
      ["Gate PR", deployStepByName("Gate PR")],
      ...previewSteps.flatMap((step): [string, WorkflowStep][] =>
        step.run === undefined
          ? []
          : [[step.name ?? step.uses ?? "unnamed", step]],
      ),
    ];

    expect(checkedSteps.length).toBeGreaterThanOrEqual(5);

    for (const [name, step] of checkedSteps) {
      expect(step?.run, name).toBeTruthy();
      assert.isDefined(step?.run, name);
      const script = step.run;

      for (const pattern of bash4Patterns) {
        expect(script, `${name} must not match ${pattern}`).not.toMatch(
          pattern,
        );
      }
    }
  });
});
