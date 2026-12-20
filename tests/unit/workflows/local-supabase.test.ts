// The Local Supabase Stack workflow runs the chain on Supabase's own image.
// WP1.6 adds a drift guard to it: the release job's replay applies hosted
// Supabase's default privileges from scripts/sql/hosted-default-privileges.sql,
// and a replay made that way must fingerprint exactly as the stack does. On
// 18 November 2026 the image (17.11.0.004) and the hosted preview project
// carried the same default privileges, and the stack's fingerprint equalled
// such a replay's (docs/audits/core-crm-cms-database-proofs/
// wp16-hosted-proofs.md). This job runs only when a listed path changes, and
// it compares with the image the pinned CLI starts, not with hosted; a change
// of the defaults on hosted is caught by the release's gates.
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

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import { discoverSuites } from "../../../scripts/github/run-local-stack-suites.mjs";
import {
  SETUP_AND_BROWSER_READY,
  SETUP_READY,
} from "../helpers/local-supabase-steps";
import {
  LOCAL_SUPABASE_WORKFLOW,
  localSupabaseStarts,
  pullRequestStarts,
  workflowTriggers,
} from "../helpers/local-supabase-trigger";
import {
  allSteps,
  loadWorkflowDocument,
  workflowJobs,
} from "../helpers/workflow-yaml";

const suites = discoverSuites();
const workflow = readFileSync(".github/workflows/local-supabase.yml", "utf-8");
const steps = workflow.split("\n      - ");
const step = (marker: string) => steps.find((s) => s.includes(marker));

const at = (marker: string) => {
  const offset = workflow.indexOf(marker);
  expect(offset, `the workflow names ${marker}`).toBeGreaterThanOrEqual(0);

  return offset;
};

describe("Local Supabase Stack workflow: the replay matches the platform's image", () => {
  it("runs CRM data journeys in the real Auth job", () => {
    const config = readFileSync("playwright.auth-mail.config.ts", "utf-8");
    expect(config).toContain('"**/auth-crm-reads.spec.ts"');
    expect(
      localSupabaseStarts("tests/e2e/auth-crm-reads.spec.ts"),
      "tests/e2e/auth-crm-reads.spec.ts",
    ).toBe(true);
    expect(step("Run the auth email round trips")).toContain(
      "bun run test:e2e:auth-mail",
    );
  });

  it("runs the guest giving journeys with the switch on in the core stack job, and gives them no Stripe key (AL-2681)", () => {
    const command = "bun run test:e2e:guest-giving";
    const run = step(command);
    expect(run).toBeDefined();
    expect(run).toContain("steps.chromium.outcome == 'success'");
    expect(run).not.toMatch(/STRIPE_SECRET_KEY|GIVING_STRIPE_TEST_PROOF/);

    const localSupabaseJob = workflowJobs(
      loadWorkflowDocument(".github/workflows/local-supabase.yml"),
    )["local-supabase"];

    assert.isDefined(localSupabaseJob);
    expect((localSupabaseJob.steps ?? []).some((s) => s.run === command)).toBe(
      true,
    );

    for (const filePath of [
      "playwright.guest-giving.config.ts",
      "tests/e2e/guest-giving.spec.ts",
      "tests/e2e/helpers/guest-giving.ts",
      "scripts/e2e/run-guest-giving.mjs",
      "apps/donor/app/(public)/(solid)/checkout/**",
      "apps/donor/lib/route-policy.ts",
      "packages/api/src/donate/**",
    ]) {
      expect(localSupabaseStarts(filePath), filePath).toBe(true);
    }

    expect(workflow).toContain("test-results/guest-giving/");
    expect(
      readFileSync("playwright.guest-giving.config.ts", "utf-8"),
    ).toContain('testMatch: ["**/guest-giving.spec.ts"]');
  });

  it("renders the public pages and their frames from their releases with the switch on in the core stack job, after the replay's comparison (AL-2680)", () => {
    const command = "bun run test:e2e:public-release";
    const run = step(command);
    expect(run).toBeDefined();
    expect(run).toContain("steps.chromium.outcome == 'success'");
    expect(run).not.toMatch(/PUBLIC_RELEASES_ENABLED/);

    const localSupabaseJob = workflowJobs(
      loadWorkflowDocument(".github/workflows/local-supabase.yml"),
    )["local-supabase"];

    assert.isDefined(localSupabaseJob);
    expect((localSupabaseJob.steps ?? []).some((s) => s.run === command)).toBe(
      true,
    );
    expect(at("schema-fingerprint.mjs compare")).toBeLessThan(
      at(`run: ${command}`),
    );

    for (const filePath of [
      "playwright.public-release.config.ts",
      "tests/e2e/public-release.spec.ts",
      "tests/e2e/public-site-frames.spec.ts",
      "tests/e2e/helpers/public-release.ts",
      "scripts/e2e/run-public-release.mjs",
      "apps/donor/app/(public)/**",
      "apps/donor/lib/public-release-request.ts",
      "apps/donor/lib/release-admission.ts",
      "apps/donor/lib/route-policy.ts",
      "packages/api/src/cms/public/**",
      "packages/api/src/donate/**",
      "packages/lib/cms/**",
      "packages/ui/components/public/**",
    ]) {
      expect(localSupabaseStarts(filePath), filePath).toBe(true);
    }

    expect(workflow).toContain("test-results/public-release/");
    const config = readFileSync("playwright.public-release.config.ts", "utf-8");
    expect(config).toContain(
      'testMatch: ["**/public-release.spec.ts", "**/public-site-frames.spec.ts"]',
    );

    for (const opened of [
      'GUEST_GIVING_ENABLED: "true"',
      "TURNSTILE_SECRET_KEY: TURNSTILE_TEST_KEYS.secret",
      "NEXT_PUBLIC_TURNSTILE_SITE_KEY: TURNSTILE_TEST_KEYS.site",
      "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: JOURNEY_PUBLISHABLE_KEY",
      'STRIPE_SECRET_KEY: ""',
    ]) {
      expect(config).toContain(opened);
    }
  });

  it("requires the CRM caller-token suite on the seeded stack", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2677/crm-reads.postgrest.acceptance.test.ts",
      ),
    ).toBe("crm");
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2677/crm-directory.realstack.acceptance.test.ts",
      ),
    ).toBe("crm");
  });

  it("runs the moved Wave 3 handlers' suspended-tenant suite on the tenant stack, where it signs staff in and stores an upload", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2677/wp4b-wave3-suspended-handlers.postgrest.acceptance.test.ts",
      ),
    ).toBe("tenant");
  });

  it("requires the governed projection round trip on the fingerprinted stack", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2677/field-policy-reader.postgrest.acceptance.test.ts",
      ),
    ).toBe("field");
  });

  it("replays the chain on plain Postgres with the hosted defaults, as the release job does", () => {
    expect(workflow).toMatch(
      /services:\n\s+postgres:\n\s+image: ghcr\.io\/asymmetric-al\/core-ci-postgres:17\.11-alpine@sha256:[0-9a-f]{64}\n\s+credentials:\n\s+username: \$\{\{ github\.actor \}\}\n\s+password: \$\{\{ github\.token \}\}/,
    );
    const replay = step("node scripts/verify/supabase-migrations.mjs");
    expect(replay).toContain(
      "run: node scripts/verify/supabase-migrations.mjs --hosted-defaults",
    );
    expect(replay).toContain(`DATABASE_URL: \${{ env.REPLAY_DATABASE_URL }}`);
  });

  it("fails the job when the replay's fingerprint differs from the stack's", () => {
    const compare = step("schema-fingerprint.mjs compare");
    expect(compare).toBeDefined();
    expect(compare).toContain("--database-url-env REPLAY_DATABASE_URL");
    expect(compare).toContain("--database-url-env STACK_DATABASE_URL");
    expect(compare).toContain(
      "STACK_DATABASE_URL: postgresql://postgres:postgres@127.0.0.1:54322/postgres",
    );
  });

  it("fails the job when the committed database types differ from a regeneration from the migrations (#3298)", () => {
    const types = step("db:types --check");
    expect(types).toBeDefined();
    expect(types).toContain("bun run db:types --check");
    expect(types).toContain("Generated Supabase types are stale");
    expect(types).not.toContain("continue-on-error");
    expect(at("db:types --check")).toBeGreaterThan(
      at("schema-fingerprint.mjs compare"),
    );
  });

  // Review H8: nothing may skip the comparison or excuse its failure.
  it("gives the comparison step no condition and no continue-on-error, and the job no continue-on-error", () => {
    const compare = step("schema-fingerprint.mjs compare");
    assert.isDefined(compare);
    expect(compare).not.toMatch(/^\s*if:/m);
    expect(compare).not.toMatch(/continue-on-error/);

    const job = workflow.slice(
      workflow.indexOf("\n  local-supabase:\n"),
      workflow.indexOf("\n    steps:\n"),
    );

    expect(job).toContain("runs-on:");
    expect(job).not.toMatch(/continue-on-error/);
  });

  it("compares the replay before proofs write to the core stack", () => {
    const start = at("name: Start the local Supabase stack");
    const replay = at("supabase-migrations.mjs --hosted-defaults");
    const compare = at("schema-fingerprint.mjs compare");

    const suiteProof = at(
      "run: node scripts/github/run-local-stack-suites.mjs",
    );

    expect(start).toBeGreaterThan(0);
    const client = at("run: bash scripts/github/install-postgresql-client.sh");
    expect(start).toBeLessThan(client);
    expect(client).toBeLessThan(replay);
    expect(replay).toBeLessThan(compare);
    expect(compare).toBeLessThan(suiteProof);
    expect(compare).toBeLessThan(
      at("run: node scripts/e2e/run-operator-mfa.mjs"),
    );
    expect(compare).toBeLessThan(at("run: bun run test:e2e:guest-giving"));
  });

  it("runs both proofs independently once their own prerequisites pass", () => {
    expect(step("name: Start the local Supabase stack")).toContain("id: stack");
    expect(step("name: Install PostgreSQL client")).toContain("id: psql");
    expect(step("name: Install Playwright Chromium")).toContain("id: chromium");
    expect(step("name: Run the auth email round trips")).toContain(
      `if: ${SETUP_AND_BROWSER_READY}`,
    );
    expect(step("name: Prove the platform operators")).toContain(
      `if: ${SETUP_READY}`,
    );

    for (const filePath of [
      "packages/api/src/shared/request-session-client.ts",
      "scripts/lib/psql.mjs",
      "scripts/release/lib/database-target.mjs",
      "packages/env/src/database-url.mjs",
    ]) {
      expect(localSupabaseStarts(filePath), filePath).toBe(true);
    }
  });

  it("requires the signed-in tenant-record proof on the local stack on the fingerprinted stack", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2676/tenant-records.postgrest.acceptance.test.ts",
      ),
    ).toBe("tenant");

    const suite =
      "tests/unit/acceptance/issue-2676/tenant-records.postgrest.acceptance.test.ts";

    expect(localSupabaseStarts(suite), suite).toBe(true);
  });

  it("requires the Sites and claimed-name PostgREST proof on the fingerprinted stack", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2676/sites.postgrest.acceptance.test.ts",
      ),
    ).toBe("tenant");

    const suite =
      "tests/unit/acceptance/issue-2676/sites.postgrest.acceptance.test.ts";

    expect(localSupabaseStarts(suite), suite).toBe(true);
  });

  it("requires the identity-key proof through PostgREST on the fingerprinted stack (AL-2678)", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/identity-keys.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");

    const suite =
      "tests/unit/acceptance/issue-2678/identity-keys.postgrest.acceptance.test.ts";

    expect(localSupabaseStarts(suite), suite).toBe(true);

    for (const reader of [
      "packages/api/src/donor-portal/**",
      "packages/api/src/posts/**",
      "packages/api/src/donations/**",
      "packages/database/hooks/donor-feed-posts.ts",
      "packages/api/src/admin/contribution-operations/**",
    ]) {
      expect(localSupabaseStarts(reader), reader).toBe(true);
    }
  });

  it("requires the worker-name proof through PostgREST on the fingerprinted stack, with the identity-key suite's fixture (AL-2678 r2a)", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/worker-names.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");

    const suite =
      "tests/unit/acceptance/issue-2678/worker-names.postgrest.acceptance.test.ts";

    for (const file of [
      suite,
      "tests/unit/acceptance/issue-2678/identity-keys.postgrest-fixture.ts",
    ]) {
      expect(localSupabaseStarts(file), file).toBe(true);
    }
  });

  it("requires the supporter-name proof through PostgREST on the fingerprinted stack, started by every reader it drives (AL-2678 r2s)", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/supporter-names.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");

    const suite =
      "tests/unit/acceptance/issue-2678/supporter-names.postgrest.acceptance.test.ts";

    for (const file of [
      suite,
      "packages/api/src/missionary-portal/**",
      "packages/api/src/follower-requests/**",
      "packages/api/src/missionaries/**",
      "packages/api/src/donations/**",
    ]) {
      expect(localSupabaseStarts(file), file).toBe(true);
    }
  });

  it("requires the assignment-key and CRM proof through PostgREST on the fingerprinted stack, started by the CRM readers and response types it drives (AL-2678 r3; D-18: retired derive-family suites replaced by worker-keys-expand.realstack while crm-pages.postgrest keeps the identity shard CRM proof)", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/crm-pages.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");

    for (const file of [
      "tests/unit/acceptance/issue-2678/crm-pages.postgrest.acceptance.test.ts",
      "tests/unit/acceptance/issue-2678/worker-keys-expand.realstack.acceptance.test.ts",
      "tests/unit/acceptance/issue-2678/assignment-keys-migration.realstack.acceptance.test.ts",
      "packages/api/src/admin/crm/**",
      "packages/database/types/crm-detail.ts",
      "packages/database/types/crm-grid.ts",
    ]) {
      expect(localSupabaseStarts(file), file).toBe(true);
    }
  });

  it("requires the missionary workspace's proof through PostgREST (AL-2678, WP5 rest part C)", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2680/review-routes.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/workspace.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");

    const suite =
      "tests/unit/acceptance/issue-2678/workspace.postgrest.acceptance.test.ts";

    for (const file of [
      suite,
      "tests/unit/acceptance/issue-2678/workspace.postgrest-fixture.ts",
    ]) {
      expect(localSupabaseStarts(file), file).toBe(true);
    }
  });

  it("requires the worker-record proof through PostgREST (AL-2678 r2b1)", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/supporter-names.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/worker-record.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");

    const suite =
      "tests/unit/acceptance/issue-2678/worker-record.postgrest.acceptance.test.ts";

    for (const file of [
      suite,
      "packages/api/src/admin/workers/**",
      "apps/admin/app/api/admin/workers/**",
      "apps/admin/app/(app)/workers/**",
      "apps/admin/features/mission-control/workers/**",
      "tests/e2e/auth-worker-record.spec.ts",
    ]) {
      expect(localSupabaseStarts(file), file).toBe(true);
    }
  });

  it("runs the workspace's not-set-up journey on every workspace page, started by the journey, the shared state and its code (AL-2678, WP5 rest part C)", () => {
    const config = readFileSync("playwright.auth-mail.config.ts", "utf-8");
    expect(config).toContain('"**/auth-worker-not-set-up.spec.ts"');

    for (const file of [
      "tests/e2e/auth-worker-not-set-up.spec.ts",
      "packages/missionary/components/worker-record-not-set-up.tsx",
      "packages/database/worker-record-state.ts",
    ]) {
      expect(localSupabaseStarts(file), file).toBe(true);
    }
  });

  it("runs the Add Partner journey through both of the Partners page's buttons with the auth round trips, started by the journey, the dialog, the command's route and the page (AL-2678 WP5 rest)", () => {
    const config = readFileSync("playwright.auth-mail.config.ts", "utf-8");
    expect(config).toContain('"**/auth-add-partner.spec.ts"');

    for (const file of [
      "tests/e2e/auth-add-partner.spec.ts",
      "packages/missionary/components/add-partner-*",
      "packages/api/src/missionary-portal/**",
      "apps/missionary/app/donors/**",
      "apps/missionary/app/api/missionary/donors/**",
    ]) {
      expect(localSupabaseStarts(file), file).toBe(true);
    }
  });

  it("requires the own-donor proof through PostgREST (AL-2678 WP5 rest)", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/worker-record.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/own-donor-reads.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");

    const suite =
      "tests/unit/acceptance/issue-2678/own-donor-reads.postgrest.acceptance.test.ts";

    for (const file of [
      suite,
      "packages/api/src/donor-portal/**",
      "packages/api/src/donations/**",
      "packages/api/src/feed-preferences/**",
      "packages/api/src/reads/**",
      "packages/api/src/shared/queries.ts",
    ]) {
      expect(localSupabaseStarts(file), file).toBe(true);
    }
  });

  it("requires the paged-CRM proof through PostgREST (AL-2678 WP5 rest r6)", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/own-donor-reads.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/crm-pages.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");

    const suite =
      "tests/unit/acceptance/issue-2678/crm-pages.postgrest.acceptance.test.ts";

    for (const file of [suite, "packages/api/src/admin/crm/**"]) {
      expect(localSupabaseStarts(file), file).toBe(true);
    }
  });

  it("requires the added partner's visibility through PostgREST (AL-2678 WP5 rest, fix round F7)", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/crm-pages.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/added-partner-visibility.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");

    const suite =
      "tests/unit/acceptance/issue-2678/added-partner-visibility.postgrest.acceptance.test.ts";

    for (const file of [suite, "packages/api/src/missionary-portal/**"]) {
      expect(localSupabaseStarts(file), file).toBe(true);
    }
  });

  it("requires the worker's stored gift through PostgREST on the core stack, started by its suite and the entry points it drives (AL-2678 WP5 rest 2a, fix round F1)", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/added-partner-visibility.postgrest.acceptance.test.ts",
      ),
    ).toBe("identity");
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2678/worker-gift.postgrest.acceptance.test.ts",
      ),
    ).toBe("workerGift");

    const suite =
      "tests/unit/acceptance/issue-2678/worker-gift.postgrest.acceptance.test.ts";

    for (const file of [
      suite,
      "packages/api/src/donate/**",
      "packages/api/src/donations/**",
    ]) {
      expect(localSupabaseStarts(file), file).toBe(true);
    }
  });

  it("exercises the missionary handlers against the stack on the fingerprinted stack", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2675/missionary-handler-authority.postgrest.acceptance.test.ts",
      ),
    ).toBe("missionary");

    for (const filePath of [
      "packages/api/src/missionary-portal/**",
      "packages/api/src/follower-requests/**",
      "packages/api/src/missionaries/**",
      "packages/api/src/profile/**",
      "packages/api/src/shared/api-http-error.ts",
      "packages/api/src/shared/http-errors.ts",
      "packages/api/src/shared/missionary-authority.ts",
      "packages/api/src/shared/queries.ts",
      "packages/api/src/shared/route-uuid.ts",
      "packages/api/src/shared/tenant-members.ts",
      "packages/api/src/shared/with-operation.ts",
      "packages/database/supabase/admin.ts",
      "packages/database/supabase/config.ts",
      "tests/fixtures/auth-memberships.ts",
      "tests/fixtures/missionary-task-patch.ts",
      "vitest.config.mts",
      "vitest.per-importer-alias.mts",
      "vitest.pin-workspace-packages.mts",
      "tests/unit/acceptance/issue-2675/missionary-handler-authority.postgrest.acceptance.test.ts",
      "tests/unit/workflows/local-supabase.test.ts",
    ]) {
      expect(localSupabaseStarts(filePath), filePath).toBe(true);
    }

    const pullRequest = z
      .object({ paths: z.array(z.string()).optional() })
      .nullable()
      .optional()
      .parse(workflowTriggers(LOCAL_SUPABASE_WORKFLOW).pull_request);

    for (const glob of ["packages/api/src/shared/**", "packages/database/**"]) {
      expect(pullRequest?.paths ?? []).not.toContain(glob);
    }
  });

  it("runs Member Care journeys in the real Auth job (D-18: WP4b part 1)", () => {
    const config = readFileSync("playwright.auth-mail.config.ts", "utf-8");
    expect(config).toContain('"**/auth-member-care.spec.ts"');
    expect(
      localSupabaseStarts("tests/e2e/auth-member-care.spec.ts"),
      "tests/e2e/auth-member-care.spec.ts",
    ).toBe(true);
    expect(step("Run the auth email round trips")).toContain(
      "bun run test:e2e:auth-mail",
    );
  });

  it("requires the Member Care caller-token suite on the seeded stack on the fingerprinted stack (D-18: WP4b part 1)", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2677/member-care.postgrest.acceptance.test.ts",
      ),
    ).toBe("care");

    const suite =
      "tests/unit/acceptance/issue-2677/member-care.postgrest.acceptance.test.ts";

    for (const filePath of [
      "packages/api/src/reads/member-care.ts",
      "packages/api/src/admin/member-care/**",
      "apps/admin/app/api/admin/member-care/**",
      "apps/admin/app/(app)/care/**",
      "apps/admin/features/mission-control/care/**",
      suite,
      "tests/e2e/auth-member-care.spec.ts",
    ]) {
      expect(localSupabaseStarts(filePath), filePath).toBe(true);
    }
  });

  it("requires the demonstration care person suite on the seeded stack on the fingerprinted stack (D-18: WP4b part 1b)", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2677/demo-care-person.postgrest.acceptance.test.ts",
      ),
    ).toBe("demoCare");

    const suite =
      "tests/unit/acceptance/issue-2677/demo-care-person.postgrest.acceptance.test.ts";

    for (const filePath of [
      suite,
      "supabase/seed.sql",
      "supabase/migrations/**",
    ]) {
      expect(localSupabaseStarts(filePath), filePath).toBe(true);
    }
  });

  it("requires the WP3c invitations PostgREST proof on the fingerprinted stack", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2676/membership-invitations.postgrest.acceptance.test.ts",
      ),
    ).toBe("tenant");

    const suite =
      "tests/unit/acceptance/issue-2676/membership-invitations.postgrest.acceptance.test.ts";

    expect(localSupabaseStarts(suite), suite).toBe(true);
  });

  it("proves operator admin invitation second factor after the stack starts", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2676/operator-admin-invite.localstack.test.ts",
      ),
    ).toBe("operator");

    const suite =
      "tests/unit/acceptance/issue-2676/operator-admin-invite.localstack.test.ts";

    expect(localSupabaseStarts(suite), suite).toBe(true);
  });

  it("D-18 (AL-2676 WP3a part 2a adds provisioning's own second-factor proof): proves provisioning's second factor", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2676/operator-admin-invite.localstack.test.ts",
      ),
    ).toBe("operator");
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2676/tenant-provisioning.localstack.test.ts",
      ),
    ).toBe("operator");

    const suite =
      "tests/unit/acceptance/issue-2676/tenant-provisioning.localstack.test.ts";

    expect(localSupabaseStarts(suite), suite).toBe(true);
  });

  it("runs when the defaults, the replay or the fingerprint change", () => {
    for (const filePath of [
      "scripts/sql/hosted-default-privileges.sql",
      "scripts/verify/supabase-migrations.mjs",
      "scripts/verify/tenant-rls-catalog.mjs",
      "docs/security/*.json",
      "scripts/release/schema-fingerprint.mjs",
    ]) {
      expect(localSupabaseStarts(filePath), filePath).toBe(true);
    }
  });

  it("runs the WP8a part 1 real-stack suite on the seeded stack on the fingerprinted stack (finding 17)", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2681/wp8a-part1.realstack.acceptance.test.ts",
      ),
    ).toBe("database");

    const suite =
      "tests/unit/acceptance/issue-2681/wp8a-part1.realstack.acceptance.test.ts";

    expect(localSupabaseStarts(suite), suite).toBe(true);
    expect(workflow).not.toContain("supabase/seed-expectations.json");
  });

  it("verifies media custody, Storage refusal and signed-in delivery on the local stack on the fingerprinted stack (AL-2679, D-18)", () => {
    expect(
      suites.get(
        "tests/unit/acceptance/issue-2679/media-storage.postgrest.acceptance.test.ts",
      ),
    ).toBe("media");

    const suite =
      "tests/unit/acceptance/issue-2679/media-storage.postgrest.acceptance.test.ts";

    for (const filePath of [
      "packages/api/src/storage/**",
      "packages/api/src/media/**",
      "packages/api/src/cms/media/**",
      "apps/*/app/api/media/**",
      "apps/admin/app/api/cms/media/**",
      suite,
    ]) {
      expect(localSupabaseStarts(filePath), filePath).toBe(true);
    }
  });
});

describe("Local Supabase Stack workflow: bounded cleanup retry on transient stack start failure (#2851)", () => {
  const workflowPath = ".github/workflows/local-supabase.yml";
  const doc = loadWorkflowDocument(workflowPath);
  const loadedLocalJob = workflowJobs(doc, workflowPath)["local-supabase"];

  if (!loadedLocalJob) {
    throw new Error("Missing local-supabase job");
  }

  const localJob = loadedLocalJob;

  const startStep = allSteps(localJob).find(
    (s) => s.name === "Start the local Supabase stack",
  );

  const startCommand =
    "bun run supabase -- start -x studio,edge-runtime,logflare,vector,imgproxy,postgres-meta,supavisor";

  function runStartScript(
    startOutcomes: number[],
    stopOutcomes: number[] = [],
  ) {
    expect(startStep?.run).toBeTruthy();
    const dir = mkdtempSync(path.join(os.tmpdir(), "local-supabase-retry-"));
    const logFile = path.join(dir, "calls.log");
    const startCountFile = path.join(dir, "start-count");
    const stopCountFile = path.join(dir, "stop-count");
    const bunBin = path.join(dir, "bun");
    const sleepBin = path.join(dir, "sleep");
    writeFileSync(logFile, "");
    writeFileSync(startCountFile, "0");
    writeFileSync(stopCountFile, "0");
    writeFileSync(
      bunBin,
      [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        `printf 'bun %s\\n' "$*" >> "${logFile}"`,
        `if [[ "\${1:-}" == "run" && "\${2:-}" == "supabase" && "\${3:-}" == "--" && "\${4:-}" == "start" ]]; then`,
        `  idx="$(cat "${startCountFile}")"`,
        `  echo "$((idx + 1))" > "${startCountFile}"`,
        `  read -r -a codes <<< "\${START_OUTCOMES}"`,
        `  exit "\${codes[$idx]:-1}"`,
        "fi",
        `if [[ "\${1:-}" == "run" && "\${2:-}" == "supabase" && "\${3:-}" == "--" && "\${4:-}" == "stop" ]]; then`,
        `  idx="$(cat "${stopCountFile}")"`,
        `  echo "$((idx + 1))" > "${stopCountFile}"`,
        `  read -r -a codes <<< "\${STOP_OUTCOMES:-0}"`,
        `  exit "\${codes[$idx]:-0}"`,
        "fi",
        "exit 99",
        "",
      ].join("\n"),
    );
    writeFileSync(
      sleepBin,
      [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        `printf 'sleep %s\\n' "$*" >> "${logFile}"`,
        "",
      ].join("\n"),
    );
    chmodSync(bunBin, 0o755);
    chmodSync(sleepBin, 0o755);

    for (const tool of ["sudo", "ss", "docker"]) {
      const toolBin = path.join(dir, tool);
      writeFileSync(toolBin, "#!/usr/bin/env bash\nexit 1\n");
      chmodSync(toolBin, 0o755);
    }

    try {
      assert.isDefined(startStep?.run);

      const result = spawnSync("bash", ["-c", startStep.run], {
        encoding: "utf-8",
        env: {
          PATH: `${dir}:${process.env.PATH ?? ""}`,
          START_OUTCOMES: startOutcomes.join(" "),
          STOP_OUTCOMES: stopOutcomes.join(" "),
        },
      });

      const calls = readFileSync(logFile, "utf-8")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);

      return {
        status: result.status,
        stderr: result.stderr,
        calls,
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("keeps the stack start step unconditional and blocking, and watches scripts/release/lib/release-environment.mjs", () => {
    expect(startStep).toBeDefined();
    expect(startStep?.id).toBe("stack");
    expect(startStep?.shell).toBe("bash");
    expect(startStep?.if).toBeUndefined();
    expect(startStep?.["continue-on-error"]).toBeUndefined();
    expect(localJob["continue-on-error"]).toBeUndefined();
    expect(
      localSupabaseStarts("scripts/release/lib/release-environment.mjs"),
    ).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "starts once without cleanup or delay when attempt 1 succeeds",
    () => {
      const res = runStartScript([0]);
      expect(res.status, res.stderr).toBe(0);
      expect(res.calls).toEqual([startCommand]);
      expect(res.stderr).not.toContain("port 54322/54324");
    },
  );

  it.skipIf(process.platform === "win32")(
    "cleans up with stop --no-backup, waits, and retries after a transient failure",
    () => {
      const res = runStartScript([1, 0]);
      expect(res.status, res.stderr).toBe(0);
      expect(res.calls).toEqual([
        startCommand,
        "bun run supabase -- stop --no-backup",
        "sleep 15",
        startCommand,
      ]);
      expect(res.stderr).toContain(
        "port 54322/54324 owners (after cleanup following attempt 1/3)",
      );
      expect(res.stderr).toContain(
        "port 54322/54324 owners (before attempt 2/3)",
      );
    },
  );

  it.skipIf(process.platform === "win32")(
    "continues bounded retries with backoff even when cleanup stop exits non-zero",
    () => {
      const res = runStartScript([1, 1, 0], [1, 0]);
      expect(res.status, res.stderr).toBe(0);
      expect(res.calls).toEqual([
        startCommand,
        "bun run supabase -- stop --no-backup",
        "sleep 15",
        startCommand,
        "bun run supabase -- stop --no-backup",
        "sleep 30",
        startCommand,
      ]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "exits non-zero after bounded attempts when every start fails",
    () => {
      const res = runStartScript([23, 23, 23]);
      expect(res.status).toBe(23);
      expect(res.calls).toEqual([
        startCommand,
        "bun run supabase -- stop --no-backup",
        "sleep 15",
        startCommand,
        "bun run supabase -- stop --no-backup",
        "sleep 30",
        startCommand,
      ]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "does not call host sudo, ss, or docker during retries",
    () => {
      const probeDir = mkdtempSync(
        path.join(os.tmpdir(), "local-supabase-host-probe-"),
      );

      const probeLog = path.join(probeDir, "host-calls.log");
      const originalPath = process.env.PATH;
      writeFileSync(probeLog, "");

      for (const tool of ["sudo", "ss", "docker"]) {
        const bin = path.join(probeDir, tool);
        writeFileSync(
          bin,
          [
            "#!/usr/bin/env bash",
            `printf '%s\\n' "${tool}" >> "${probeLog}"`,
            "exit 97",
            "",
          ].join("\n"),
        );
        chmodSync(bin, 0o755);
      }

      process.env.PATH = `${probeDir}:${originalPath ?? ""}`;

      try {
        const res = runStartScript([1, 0]);
        expect(res.status, res.stderr).toBe(0);

        const hostCalls = readFileSync(probeLog, "utf-8")
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean);

        expect(
          hostCalls,
          "retry harness must stub sudo, ss, and docker instead of calling host tools",
        ).toEqual([]);
      } finally {
        if (originalPath === undefined) {
          delete process.env.PATH;
        } else {
          process.env.PATH = originalPath;
        }

        rmSync(probeDir, { recursive: true, force: true });
      }
    },
  );
});

describe("D-18 (AL-2671 lane A3): every path pin in this file reads the pull request trigger, since the stack now starts on every pull request", () => {
  it("holds a pin only for a file the trigger starts on: under a path filter a listed file and no other, with no filter every file", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "local-supabase-trigger-"));

    try {
      const filtered = path.join(dir, "filtered.yml");
      writeFileSync(
        filtered,
        'on:\n  pull_request:\n    paths:\n      - tests/e2e/auth-crm-reads.spec.ts\njobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n      - run: "true"\n',
      );
      expect(
        pullRequestStarts(filtered, "tests/e2e/auth-crm-reads.spec.ts"),
      ).toBe(true);
      expect(pullRequestStarts(filtered, "README.md")).toBe(false);
      const open = path.join(dir, "open.yml");
      writeFileSync(
        open,
        'on:\n  pull_request:\njobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n      - run: "true"\n',
      );
      expect(pullRequestStarts(open, "README.md")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    expect(workflowTriggers(LOCAL_SUPABASE_WORKFLOW)).toHaveProperty(
      "pull_request",
    );
  });
});

describe("Local Supabase Stack workflow: the generated database types check (#3298)", () => {
  const workflowPath = ".github/workflows/local-supabase.yml";

  const job = workflowJobs(loadWorkflowDocument(workflowPath), workflowPath)[
    "local-supabase"
  ];

  const typesStep = job
    ? allSteps(job).find((s) => String(s.run).includes("db:types --check"))
    : undefined;

  const check = "bun run db:types --check";

  function runTypesStep(outcomes: ("pass" | "stale" | "fail")[]) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "local-supabase-types-"));
    const logFile = path.join(dir, "calls.log");
    const countFile = path.join(dir, "count");
    writeFileSync(logFile, "");
    writeFileSync(countFile, "0");
    writeFileSync(
      path.join(dir, "bun"),
      [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        `printf 'bun %s\\n' "$*" >> "${logFile}"`,
        `idx="$(cat "${countFile}")"`,
        `echo "$((idx + 1))" > "${countFile}"`,
        `read -r -a outcomes <<< "\${TYPES_OUTCOMES}"`,
        `case "\${outcomes[$idx]:-fail}" in`,
        "  pass) exit 0 ;;",
        `  stale) echo "Error: Generated Supabase types are stale" >&2; exit 1 ;;`,
        `  *) echo "supabase-cli.mjs failed (1)" >&2; exit 1 ;;`,
        "esac",
        "",
      ].join("\n"),
    );
    writeFileSync(
      path.join(dir, "sleep"),
      [
        "#!/usr/bin/env bash",
        `printf 'sleep %s\\n' "$*" >> "${logFile}"`,
        "",
      ].join("\n"),
    );
    chmodSync(path.join(dir, "bun"), 0o755);
    chmodSync(path.join(dir, "sleep"), 0o755);

    try {
      assert.isDefined(typesStep?.run);

      const result = spawnSync("bash", ["-c", typesStep.run], {
        encoding: "utf-8",
        env: {
          PATH: `${dir}:${process.env.PATH ?? ""}`,
          RUNNER_TEMP: dir,
          TYPES_OUTCOMES: outcomes.join(" "),
        },
      });

      return {
        status: result.status,
        stderr: result.stderr,
        calls: readFileSync(logFile, "utf-8").split("\n").filter(Boolean),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("runs in bash with a time limit and nothing that excuses a failure", () => {
    expect(typesStep).toBeDefined();
    expect(typesStep?.shell).toBe("bash");
    expect(typesStep?.["timeout-minutes"]).toBe(10);
    expect(typesStep?.["continue-on-error"]).toBeUndefined();
  });

  it.skipIf(process.platform === "win32")(
    "passes at once when the committed types are current",
    () => {
      const res = runTypesStep(["pass"]);
      expect(res.status, res.stderr).toBe(0);
      expect(res.calls).toEqual([check]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "fails at once on stale types and says how to regenerate them",
    () => {
      const res = runTypesStep(["stale", "pass"]);
      expect(res.status).toBe(1);
      expect(res.calls).toEqual([check]);
      expect(res.stderr).toContain("bun run db:types");
    },
  );

  it.skipIf(process.platform === "win32")(
    "waits and tries again after a failure that is not stale types",
    () => {
      const res = runTypesStep(["fail", "pass"]);
      expect(res.status, res.stderr).toBe(0);
      expect(res.calls).toEqual([check, "sleep 15", check]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "fails after three attempts with waits of 15 and 30 seconds",
    () => {
      const res = runTypesStep(["fail", "fail", "fail", "pass"]);
      expect(res.status).toBe(1);
      expect(res.calls).toEqual([check, "sleep 15", check, "sleep 30", check]);
    },
  );

  it.skipIf(process.platform === "win32")(
    "fails on stale types found on a later attempt",
    () => {
      const res = runTypesStep(["fail", "stale", "pass"]);
      expect(res.status).toBe(1);
      expect(res.calls).toEqual([check, "sleep 15", check]);
    },
  );
});
