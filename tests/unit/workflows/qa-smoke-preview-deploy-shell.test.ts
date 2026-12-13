import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  FORK_ONLY_SHA,
  loadPreviewWorkflow,
  MISMATCHED_BRANCH_SHA,
  PRE_DB_SETUP_STEPS,
  requireJqOnHost,
  runCommitSummary,
  runDeployDatabaseStep,
  runGatePrStep,
  runPreviewComment,
  runTargetStep,
  runVerifyCommitStep,
  VALID_SHA,
  VERCEL_READY_VAR,
} from "./support/qa-smoke-preview-deploy-helpers";

const { previewStepByName } = loadPreviewWorkflow();

describe("qa-smoke-preview-deploy shell probes (AL-2671)", () => {
  it.skipIf(process.platform === "win32")(
    "reports a clear error when jq is absent from PATH",
    () => {
      const emptyDir = mkdtempSync(path.join(os.tmpdir(), "preview-no-jq-"));

      try {
        expect(() => requireJqOnHost(emptyDir)).toThrow(
          /jq is required on the test host/i,
        );
      } finally {
        rmSync(emptyDir, { recursive: true, force: true });
      }
    },
  );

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

  it
    .skipIf(process.platform === "win32")
    .each(
      PRE_DB_SETUP_STEPS.map(([, , envKey, label]) => [label, envKey] as const),
    )(
    "names blocking pre-DB setup step %s as failed and lists all six database steps as not run",
    (label, envKey) => {
      const setupOverrides: Record<string, string> = {};
      let failedReached = false;

      for (const [, , key] of PRE_DB_SETUP_STEPS) {
        if (key === envKey) {
          setupOverrides[key] = "failure";
          failedReached = true;
        } else {
          setupOverrides[key] = failedReached ? "skipped" : "success";
        }
      }

      const prReport = runPreviewComment({
        JOB_STATUS: "failure",
        TARGET_OUTCOME: "success",
        VERCEL_ENV_READY: "",
        ...setupOverrides,
        REPLAY_MIGRATIONS_OUTCOME: "skipped",
        REPLAY_PAYLOAD_OUTCOME: "skipped",
        FINGERPRINT_REPLAY_OUTCOME: "skipped",
        REBUILD_OUTCOME: "skipped",
        GATES_OUTCOME: "skipped",
        RECORD_HEADS_OUTCOME: "skipped",
        DEPLOY_OUTCOME: "skipped",
        SMOKE_OUTCOME: "skipped",
      });

      expect(prReport.status, prReport.stderr).toBe(0);
      expect(prReport.body).toContain("Result: FAIL");
      expect(prReport.body).toContain(`failed: ${label}`);
      expect(prReport.body).not.toContain("failed: none");
      expect(prReport.body).toContain(
        "did not run: replay/migrations, replay/payload, fingerprint, rebuild, gates, record-heads",
      );

      const commitReport = runCommitSummary({
        JOB_STATUS: "failure",
        TARGET_OUTCOME: "success",
        VERCEL_ENV_READY: "",
        ...setupOverrides,
        REPLAY_MIGRATIONS_OUTCOME: "skipped",
        REPLAY_PAYLOAD_OUTCOME: "skipped",
        FINGERPRINT_REPLAY_OUTCOME: "skipped",
        REBUILD_OUTCOME: "skipped",
        GATES_OUTCOME: "skipped",
        RECORD_HEADS_OUTCOME: "skipped",
      });

      expect(commitReport.status, commitReport.stderr).toBe(0);
      expect(commitReport.summary).toContain("Result: FAIL");
      expect(commitReport.summary).toContain(`failed: ${label}`);
      expect(commitReport.summary).toContain(
        "did not run: replay/migrations, replay/payload, fingerprint, rebuild, gates, record-heads",
      );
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
    "reports deployed-but-unverified previews with their URL instead of not deployed, and withholds them from verified outputs",
    () => {
      const deployed = runDeployDatabaseStep({
        previewApps: "admin donor missionary",
        failCheckFor: "donor",
      });

      expect(deployed.status).not.toBe(0);
      expect(deployed.outputs).toEqual({
        admin_deployed: "https://admin-preview.example.com",
        admin: "https://admin-preview.example.com",
        donor_deployed: "https://donor-preview.example.com",
      });

      const report = runPreviewComment({
        JOB_STATUS: "failure",
        VERCEL_ENV_READY: "true",
        REPLAY_MIGRATIONS_OUTCOME: "success",
        REPLAY_PAYLOAD_OUTCOME: "success",
        FINGERPRINT_REPLAY_OUTCOME: "success",
        REBUILD_OUTCOME: "success",
        GATES_OUTCOME: "success",
        RECORD_HEADS_OUTCOME: "success",
        DEPLOY_OUTCOME: "failure",
        SMOKE_OUTCOME: "skipped",
        SMOKE_RESULT: "",
        ADMIN_URL: deployed.outputs.admin ?? "",
        ADMIN_DEPLOYED_URL: deployed.outputs.admin_deployed ?? "",
        DONOR_URL: deployed.outputs.donor ?? "",
        DONOR_DEPLOYED_URL: deployed.outputs.donor_deployed ?? "",
        MISSIONARY_URL: deployed.outputs.missionary ?? "",
        MISSIONARY_DEPLOYED_URL: deployed.outputs.missionary_deployed ?? "",
      });

      expect(report.status, report.stderr).toBe(0);
      expect(report.body).toContain("Result: FAIL");
      expect(report.body).toContain(
        "- Admin: https://admin-preview.example.com",
      );
      expect(report.body).not.toContain(
        "- Admin: https://admin-preview.example.com (deployed, unverified)",
      );
      expect(report.body).toContain(
        "- Donor: https://donor-preview.example.com (deployed, unverified)",
      );
      expect(report.body).toContain("- Missionary: not deployed");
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
          ADMIN_DEPLOYED_URL: "https://admin-preview.example.com",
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
      const smokeStep = previewStepByName(
        "Run headless preview smoke QA on the preview database",
      );

      expect(smokeStep?.run).toBeTruthy();
      const dir = mkdtempSync(path.join(os.tmpdir(), "preview-db-smoke-"));
      const outputFile = path.join(dir, "github-output.txt");
      writeFileSync(outputFile, "");

      try {
        const result = spawnSync("bash", ["-c", String(smokeStep!.run)], {
          encoding: "utf-8",
          env: {
            PATH: process.env.PATH ?? "",
            GITHUB_OUTPUT: outputFile,
            PREVIEW_APPS: "   ",
          },
        });

        expect(result.status, result.stderr).toBe(0);
        expect(readFileSync(outputFile, "utf-8")).toContain("result=SKIPPED");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "accepts one full in-repo SHA and fails closed on bad, missing, unknown, fork-only or ambiguous inputs",
    () => {
      const okCommit = runTargetStep({
        EVENT_NAME: "workflow_dispatch",
        INPUT_COMMIT_SHA: VALID_SHA,
        INPUT_PR_NUMBER: "",
        DEPLOY_HEAD_SHA: "",
        DEPLOY_HEAD_REF: "",
        DEPLOY_PR_NUMBER: "",
      });

      expect(okCommit.status, okCommit.stderr).toBe(0);
      expect(okCommit.outputs).toEqual({
        mode: "commit",
        head_sha: VALID_SHA,
        head_ref: "",
        pr_number: "",
      });

      const okPr = runTargetStep({
        EVENT_NAME: "pull_request",
        INPUT_COMMIT_SHA: "",
        INPUT_PR_NUMBER: "",
        DEPLOY_HEAD_SHA: VALID_SHA,
        DEPLOY_HEAD_REF: "fix/example",
        DEPLOY_PR_NUMBER: "2882",
      });

      expect(okPr.status, okPr.stderr).toBe(0);
      expect(okPr.outputs).toEqual({
        mode: "pr",
        head_sha: VALID_SHA,
        head_ref: "fix/example",
        pr_number: "2882",
      });

      for (const badPr of ["0", "02882", "abc"]) {
        const res = runTargetStep({
          EVENT_NAME: "pull_request",
          INPUT_COMMIT_SHA: "",
          INPUT_PR_NUMBER: "",
          DEPLOY_HEAD_SHA: VALID_SHA,
          DEPLOY_HEAD_REF: "fix/example",
          DEPLOY_PR_NUMBER: badPr,
        });

        expect(res.status, `DEPLOY_PR_NUMBER=${badPr}`).not.toBe(0);
      }

      for (const badSha of [
        "bf45f6c62",
        "develop",
        "HEAD",
        VALID_SHA.toUpperCase(),
        ` ${VALID_SHA}`,
        `${VALID_SHA} `,
        "   ",
        `${VALID_SHA.slice(0, 39)}g`,
      ]) {
        const res = runTargetStep({
          EVENT_NAME: "workflow_dispatch",
          INPUT_COMMIT_SHA: badSha,
          INPUT_PR_NUMBER: "",
          DEPLOY_HEAD_SHA: "",
          DEPLOY_HEAD_REF: "",
          DEPLOY_PR_NUMBER: "",
        });

        expect(res.status, `badSha=${JSON.stringify(badSha)}`).not.toBe(0);
        expect(res.ghCalls, `badSha=${JSON.stringify(badSha)}`).toBe("");
      }

      const notInRepo = runTargetStep({
        EVENT_NAME: "workflow_dispatch",
        INPUT_COMMIT_SHA: "0".repeat(40),
        INPUT_PR_NUMBER: "",
        DEPLOY_HEAD_SHA: "",
        DEPLOY_HEAD_REF: "",
        DEPLOY_PR_NUMBER: "",
      });

      expect(notInRepo.status).not.toBe(0);

      const bothInputs = runTargetStep({
        EVENT_NAME: "workflow_dispatch",
        INPUT_COMMIT_SHA: VALID_SHA,
        INPUT_PR_NUMBER: "2882",
        DEPLOY_HEAD_SHA: "",
        DEPLOY_HEAD_REF: "",
        DEPLOY_PR_NUMBER: "",
      });

      expect(bothInputs.status).not.toBe(0);
      expect(bothInputs.ghCalls).toBe("");

      const missingPrTarget = runTargetStep({
        EVENT_NAME: "pull_request",
        INPUT_COMMIT_SHA: "",
        INPUT_PR_NUMBER: "",
        DEPLOY_HEAD_SHA: "",
        DEPLOY_HEAD_REF: "",
        DEPLOY_PR_NUMBER: "",
      });

      expect(missingPrTarget.status).not.toBe(0);

      const forkOnly = runTargetStep({
        EVENT_NAME: "workflow_dispatch",
        INPUT_COMMIT_SHA: FORK_ONLY_SHA,
        INPUT_PR_NUMBER: "",
        DEPLOY_HEAD_SHA: "",
        DEPLOY_HEAD_REF: "",
        DEPLOY_PR_NUMBER: "",
      });

      expect(forkOnly.status).not.toBe(0);
      expect(forkOnly.outputs.head_sha).toBeUndefined();
      expect(forkOnly.ghCalls).toContain(
        `repos/Asymmetric-al/core/commits/${FORK_ONLY_SHA}/branches-where-head`,
      );

      const mismatched = runTargetStep({
        EVENT_NAME: "workflow_dispatch",
        INPUT_COMMIT_SHA: MISMATCHED_BRANCH_SHA,
        INPUT_PR_NUMBER: "",
        DEPLOY_HEAD_SHA: "",
        DEPLOY_HEAD_REF: "",
        DEPLOY_PR_NUMBER: "",
      });

      expect(mismatched.status).not.toBe(0);
      expect(mismatched.outputs.head_sha).toBeUndefined();
    },
  );

  it.skipIf(process.platform === "win32")(
    "enforces positive non-zero-padded pr_number in Gate PR, uses the API number, and handles temp paths containing $scratch",
    () => {
      for (const prInput of ["", "0", "00", "02882", "abc", "12 34"]) {
        const res = runGatePrStep(
          { INPUT_PR_NUMBER: prInput },
          { tempPrefix: "preview-gate-pr-$scratch-" },
        );

        expect(res.status, `prInput=${JSON.stringify(prInput)}`).not.toBe(0);
        expect(res.ghCalls, `prInput=${JSON.stringify(prInput)}`).toBe("");
      }

      const validPrJson = JSON.stringify({
        number: 2882,
        base: { ref: "develop" },
        draft: false,
        head: {
          repo: { full_name: "Asymmetric-al/core" },
          sha: VALID_SHA,
          ref: "fix/example",
        },
        labels: [{ name: "qa:smoke" }],
      });

      const ok = runGatePrStep(
        { INPUT_PR_NUMBER: "2882" },
        { tempPrefix: "preview-gate-pr-$scratch-", prJson: validPrJson },
      );

      expect(ok.status, ok.stderr).toBe(0);
      expect(ok.tempDir).toContain("$scratch");
      expect(ok.ghCalls).toBe("api repos/Asymmetric-al/core/pulls/2882");
      expect(ok.outputs.pr_number).toBe("2882");
      expect(ok.outputs.should_run).toBe("true");

      const canonicalFromApi = runGatePrStep(
        { INPUT_PR_NUMBER: "2882" },
        {
          prJson: JSON.stringify({
            number: 2999,
            base: { ref: "develop" },
            draft: false,
            head: {
              repo: { full_name: "Asymmetric-al/core" },
              sha: VALID_SHA,
              ref: "fix/example",
            },
            labels: [{ name: "qa:smoke" }],
          }),
        },
      );

      expect(canonicalFromApi.status, canonicalFromApi.stderr).toBe(0);
      expect(canonicalFromApi.outputs.pr_number).toBe("2999");
    },
  );

  it.skipIf(process.platform === "win32")(
    "verifies checked-out HEAD against TARGET_HEAD_SHA and binds PR branch in a real temporary git repository",
    () => {
      const commitOk = runVerifyCommitStep({ mode: "commit" });
      expect(commitOk.status, commitOk.stderr).toBe(0);
      expect(commitOk.currentBranch).toBe("");

      const commitMismatch = runVerifyCommitStep({
        mode: "commit",
        targetSha: "0".repeat(40),
      });

      expect(commitMismatch.status).not.toBe(0);

      const prOk = runVerifyCommitStep({
        mode: "pr",
        prHeadRef: "fix/rehearsal-branch",
      });

      expect(prOk.status, prOk.stderr).toBe(0);
      expect(prOk.currentBranch).toBe("fix/rehearsal-branch");

      const prBadBranch = runVerifyCommitStep({
        mode: "pr",
        prHeadRef: "bad..branch",
      });

      expect(prBadBranch.status).not.toBe(0);
    },
  );

  it.skipIf(process.platform === "win32")(
    "writes commit-SHA rehearsal results to GITHUB_STEP_SUMMARY and evaluates failed-target workflow expressions",
    () => {
      const pass = runCommitSummary({
        JOB_STATUS: "success",
        VERCEL_ENV_READY: "true",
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

      expect(pass.status, pass.stderr).toBe(0);
      expect(pass.summary).toContain("Result: DATABASE REHEARSAL PASS");
      expect(pass.summary).toMatch(/Database rehearsal: PASS/);
      expect(pass.summary).toMatch(/Hosted preview: NOT APPLICABLE/);
      expect(pass.summary).toContain(`Commit: ${VALID_SHA}`);
      expect(pass.summary).not.toMatch(/^Result: PASS$/m);

      const failDb = runCommitSummary({
        JOB_STATUS: "failure",
        VERCEL_ENV_READY: "true",
        REPLAY_MIGRATIONS_OUTCOME: "failure",
        REPLAY_PAYLOAD_OUTCOME: "skipped",
        FINGERPRINT_REPLAY_OUTCOME: "skipped",
        REBUILD_OUTCOME: "skipped",
        GATES_OUTCOME: "skipped",
        RECORD_HEADS_OUTCOME: "skipped",
        DEPLOY_OUTCOME: "skipped",
        SMOKE_OUTCOME: "skipped",
        SMOKE_RESULT: "",
        ADMIN_URL: "",
        DONOR_URL: "",
        MISSIONARY_URL: "",
      });

      expect(failDb.status, failDb.stderr).toBe(0);
      expect(failDb.summary).toContain("Result: FAIL");
      expect(failDb.summary).toContain("failed: replay/migrations");
      expect(failDb.summary).toContain(
        "did not run: replay/payload, fingerprint, rebuild, gates, record-heads",
      );
      expect(failDb.summary).not.toMatch(/\brebuilt\b/i);

      const failTarget = runCommitSummary(
        {
          JOB_STATUS: "failure",
          TARGET_OUTCOME: "failure",
          VERCEL_ENV_READY: "",
          REPLAY_MIGRATIONS_OUTCOME: "skipped",
          REPLAY_PAYLOAD_OUTCOME: "skipped",
          FINGERPRINT_REPLAY_OUTCOME: "skipped",
          REBUILD_OUTCOME: "skipped",
          GATES_OUTCOME: "skipped",
          RECORD_HEADS_OUTCOME: "skipped",
          DEPLOY_OUTCOME: "skipped",
          SMOKE_OUTCOME: "skipped",
          SMOKE_RESULT: "",
          ADMIN_URL: "",
          DONOR_URL: "",
          MISSIONARY_URL: "",
        },
        {
          contexts: {
            github: { event_name: "workflow_dispatch" },
            inputs: { commit_sha: FORK_ONLY_SHA, pr_number: "" },
            steps: {
              target: {
                outputs: { mode: "", head_sha: "", pr_number: "" },
              },
            },
            needs: {
              deploy: {
                result: "skipped",
                outputs: { head_sha: "", pr_number: "" },
              },
            },
          },
        },
      );

      expect(failTarget.evaluatedEnv).toEqual({
        REHEARSAL_MODE: "commit",
        HEAD_SHA: FORK_ONLY_SHA,
        PR_NUMBER: "",
      });
      expect(failTarget.status, failTarget.stderr).toBe(0);
      expect(failTarget.summary).toContain(
        "# Preview Database Commit Rehearsal",
      );
      expect(failTarget.summary).toContain(`Commit: ${FORK_ONLY_SHA}`);
      expect(failTarget.summary).toContain("Result: FAIL");
      expect(failTarget.summary).toContain("failed: target");
      expect(failTarget.summary).toContain(
        "did not run: replay/migrations, replay/payload, fingerprint, rebuild, gates, record-heads",
      );
      expect(failTarget.summary).not.toMatch(/\brebuilt\b/i);

      const cancelled = runCommitSummary({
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

      expect(cancelled.status, cancelled.stderr).toBe(0);
      expect(cancelled.summary).toContain("Result: CANCELLED");
      expect(cancelled.summary).not.toContain("DATABASE REHEARSAL PASS");
    },
  );
});
