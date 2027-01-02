import { ChildProcess } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { PassThrough } from "node:stream";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  FULL_PASS_LINE,
  completionLines,
  failureLines,
  formatChunks,
  getFastStages,
  getPreflightStages,
  parsePreflightArgs,
  rerunCommand,
  runTeed,
  selectStages,
  stagePassLine,
} from "../../../scripts/verify/ci-preflight.mjs";
import { compareTypecheckPlans } from "../../../scripts/verify/ci-typecheck-pilot.mjs";
import { createStackedRepository } from "../helpers/stacked-repository";

const PREFLIGHT_PATH = "scripts/verify/ci-preflight.mjs";

const stageSchema = z.object({
  id: z.string(),
  script: z.string().optional(),
  runs: z
    .array(
      z.object({
        command: z.string().optional(),
        args: z.array(z.string()),
        env: z.record(z.string(), z.string()).optional(),
      }),
    )
    .optional(),
  env: z.record(z.string(), z.string()).optional(),
  skip: z.string().optional(),
});

const packageJsonSchema = z.object({
  scripts: z.record(z.string(), z.string()),
});

const teedResultSchema = z.object({
  status: z.number().nullable(),
  tail: z.string(),
  error: z.string().optional(),
});

type Stage = z.infer<typeof stageSchema>;

const EXPECTED_STAGES: { id: string; script: string }[] = [
  { id: "runtime", script: "verify:runtime" },
  { id: "format", script: "format:check" },
  { id: "skills-verify", script: "skills:verify" },
  { id: "verify-phase25-spec", script: "verify:phase25-spec" },
  { id: "verify-phase27-spec", script: "verify:phase27-spec" },
  { id: "verify-phase28-spec", script: "verify:phase28-spec" },
  { id: "openspec-validate", script: "openspec:validate" },
  { id: "verify-openspec-deltas", script: "verify:openspec-deltas" },
  { id: "verify-oracles", script: "verify:oracles" },
  { id: "verify-down-sql-ownership", script: "verify:down-sql-ownership" },
  {
    id: "verify-migration-expand-only",
    script: "verify:migration-expand-only",
  },
  {
    id: "verify-migration-file-rules",
    script: "verify:migration-file-rules",
  },
  {
    id: "verify-supabase-client-inventory",
    script: "verify:supabase-client-inventory",
  },
  { id: "verify-module-mocks", script: "verify:module-mocks" },
  { id: "verify-typescript-programs", script: "verify:typescript-programs" },
  { id: "lint", script: "lint" },
  { id: "verify-comments", script: "verify:comments" },
  { id: "verify-ui-suppressions", script: "verify:ui-suppressions" },
  { id: "verify-service-role-clients", script: "verify:service-role-clients" },
  { id: "verify-data-boundary", script: "verify:data-boundary" },
  {
    id: "verify-cms-public-sole-entry",
    script: "verify:cms-public-sole-entry",
  },
  { id: "verify-publication-firewall", script: "verify:publication-firewall" },
  { id: "verify-message-census", script: "verify:message-census" },
  {
    id: "verify-cms-override-inventory",
    script: "verify:cms-override-inventory",
  },
  { id: "verify-workspace-contract", script: "verify:workspace-contract" },
  { id: "verify-bun-lock-drift", script: "verify:bun-lock-drift" },
  { id: "verify-eslint", script: "verify:eslint" },
  { id: "verify-shadcn-config", script: "verify:shadcn-config" },
  { id: "typecheck", script: "typecheck" },
  { id: "build", script: "build" },
  { id: "test-unit", script: "test:unit" },
  { id: "acceptance", script: "test:acceptance" },
  { id: "oracles", script: "test:oracles" },
];

const FAST_STAGE_IDS = [
  "runtime",
  "format",
  "verify-phase25-spec",
  "verify-phase27-spec",
  "verify-phase28-spec",
  "openspec-validate",
  "verify-openspec-deltas",
  "verify-oracles",
  "verify-down-sql-ownership",
  "verify-migration-expand-only",
  "verify-migration-file-rules",
  "verify-module-mocks",
  "verify-typescript-programs",
  "lint",
  "verify-ui-suppressions",
  "verify-service-role-clients",
  "verify-data-boundary",
  "verify-cms-public-sole-entry",
  "verify-publication-firewall",
  "verify-message-census",
  "verify-cms-override-inventory",
  "verify-workspace-contract",
  "verify-bun-lock-drift",
  "verify-shadcn-config",
  "typecheck",
];

// Fast stages that run only when the push changes one of their inputs. Each
// one except verify-shadcn-diff also runs in a required CI job on every pull
// request.
const SCOPED_STAGE_IDS = [
  "verify-phase25-spec",
  "verify-phase27-spec",
  "verify-phase28-spec",
  "openspec-validate",
  "verify-openspec-deltas",
  "verify-oracles",
  "verify-down-sql-ownership",
  "verify-migration-expand-only",
  "verify-migration-file-rules",
  "verify-ui-suppressions",
  "verify-service-role-clients",
  "verify-data-boundary",
  "verify-cms-public-sole-entry",
  "verify-publication-firewall",
  "verify-message-census",
  "verify-cms-override-inventory",
  "verify-workspace-contract",
] as const;

// One path each stage reads, from a trace of every file it opened.
const STAGE_INPUT_SAMPLES = {
  "verify-phase25-spec": [
    "docs/prds/sitestacker-parity/phase-25-donor-dashboard-depth/traceability.json",
    "docs/prds/sitestacker-parity/phase-25-donor-dashboard-depth.md",
    "openspec/changes/add-donor-dashboard-depth/specs/donor-dashboard-depth/spec.md",
  ],
  "verify-phase27-spec": [
    "docs/prds/sitestacker-parity/phase-27-donor-development/stories.json",
    "docs/prds/sitestacker-parity/phase-27-donor-development.md",
    "openspec/changes/add-donor-development/specs/donor-development/spec.md",
    "openspec/contracts/summaries.json",
    "docs/features/donor-development/grill/phase27-grill-log.md",
    "scripts/lib/openspec-contracts.mjs",
  ],
  "verify-phase28-spec": [
    "docs/prds/sitestacker-parity/phase-28-missionary-workspace-depth/traceability.json",
    "docs/prds/sitestacker-parity/phase-28-missionary-workspace-depth.md",
    "openspec/changes/add-missionary-workspace-depth/tasks.md",
    "docs/features/missionary-workspace-depth/grill/d1-evidence/current-runtime.md",
    "scripts/git/environment.mjs",
  ],
  "openspec-validate": [
    "openspec/specs/agent-instruction-system/spec.md",
    "openspec/config.yaml",
  ],
  "verify-openspec-deltas": [
    "openspec/changes/speed-up-local-gates/proposal.md",
    "docs/adr/0185-tenant-owned-donor-portal-host.md",
    "docs/prds/sitestacker-parity/phase-24-multi-site-management.md",
    "docs/features/files-documents/CONTEXT.md",
    "docs/ai/document-authority.md",
    "scripts/verify/phase24-authority.mjs",
  ],
  "verify-oracles": [
    "packages/api/tests/oracles/money-units.oracle.ts",
    "packages/api/tests/oracles/money-units.oracle.md",
    "packages/api/src/money/index.ts",
    "apps/admin/tests/oracles/planted.oracle.ts",
    "openspec/specs/contribution-operations/spec.md",
    "openspec/contracts/summaries.json",
    "docs/adr/0208-currency-aware-minor-units.md",
    "docs/features/mission-control/contribution-detail/docs/adr/0004-adjustment-records-for-corrections.md",
    "scripts/oracles/verify.mjs",
    "scripts/oracles/lib/authority.mjs",
    "scripts/lib/openspec-contracts.mjs",
  ],
  "verify-down-sql-ownership": [
    "supabase/migrations/20270135010000_wp4b_pr2_support_hub.sql",
    "scripts/verify/down-sql-ownership.mjs",
    "scripts/lib/sql-signature.mjs",
  ],
  "verify-migration-expand-only": [
    "supabase/migrations/20270135010000_wp4b_pr2_support_hub.sql",
    "scripts/verify/migration-expand-only.mjs",
    "scripts/lib/sql-signature.mjs",
    "scripts/lib/migration-sql.mjs",
    "scripts/lib/migration-lock-state.mjs",
    "scripts/lib/migration-locks.mjs",
  ],
  "verify-migration-file-rules": [
    "supabase/migrations/20270135010000_wp4b_pr2_support_hub.sql",
    "scripts/verify/migration-file-rules.mjs",
    "scripts/lib/migration-sql.mjs",
  ],
  "verify-ui-suppressions": [
    "scripts/lib/quality-base.mjs",
    "scripts/verify/ui-suppressions.mjs",
    "tooling/eslint-config/lint.mjs",
    "tooling/eslint-config/suppressions.json",
  ],
  "verify-service-role-clients": [
    "apps/admin/lib/admin-access.ts",
    "packages/api/src/donate/guest/intake-route.ts",
    "scripts/verify/service-role-client-gate.mjs",
    "tooling/eslint-config/no-comments.mjs",
    "docs/security/service-role-client-allowlist.json",
  ],
  "verify-data-boundary": [
    "apps/donor/lib/public-release-request.ts",
    "packages/api/src/admin/comments/comment.ts",
    "scripts/cms/local-bootstrap.mjs",
    ".env.example",
  ],
  "verify-cms-override-inventory": [
    "apps/admin/src/cms/ports/service-port.ts",
    "packages/api/src/admin/comments/comment.ts",
    "scripts/cms/seed-local.mjs",
    "scripts/verify/cms-override-inventory.mjs",
  ],
  "verify-publication-firewall": [
    "apps/admin/src/cms/publish-serializer.ts",
    "apps/donor/app/(public)/(solid)/privacy/page.tsx",
    "packages/lib/locked-room.ts",
    "scripts/verify/publication-firewall-sole-entry.mjs",
  ],
  "verify-cms-public-sole-entry": [
    "apps/admin/src/cms/preview/serialize-published-page.ts",
    "apps/donor/app/(public)/(solid)/privacy/page.tsx",
    "packages/database/collections/admin-locations.ts",
  ],
  "verify-message-census": [
    ".oss-scanner/smoke.mjs",
    "docs/examples/mail.ts",
    "tests/helpers/mail.ts",
    "apps/admin/src/cms/payload-runtime-integrations.ts",
    "packages/api/src/email/gateway-core.ts",
    "packages/email/README.md",
    "scripts/lib/message-census-rows.mts",
    "supabase/config.toml",
    "supabase/migrations/20261211010000_wp8b_3_p3_mail_gateway.sql",
    "tests/unit/packages/email/resend.test.ts",
    "tooling/quality/message-census.json",
  ],
  "verify-workspace-contract": [
    "apps/admin/app/api/health/route.ts",
    "apps/missionary/app/(auth)/login/page.tsx",
    "docs/guides/architecture/runtime-map.md",
    "vendor/react-pdf-packages/asym-pdf-editor/package.json",
    "docs/maintenance/modernization/pdf-owner-release.json",
    "apps/donor/tsconfig.json",
    "apps/admin/next.config.ts",
    "tooling/typescript-config/nextjs.json",
  ],
} satisfies Record<(typeof SCOPED_STAGE_IDS)[number], string[]>;

// A change to any of these can alter every scoped stage's result.
const SHARED_INPUT_SAMPLES = [
  "package.json",
  "apps/admin/package.json",
  "bun.lock",
  ".node-version",
  "oxfmt.config.mts",
  "scripts/lib/format-options.mts",
  "scripts/lib/format-source.mts",
  ".prettierignore",
  ".gitignore",
  "docs/.editorconfig",
  "scripts/verify/ci-preflight.mjs",
];

const FULL_RUN = { full: true };

const AFFECTED_FILTERS = [
  "--affected",
  "--filter=./apps/*",
  "--filter=./packages/*",
  "--filter=./tooling/*",
];

const everyFileExists = () => true;

function fastStages(
  changedFiles: string[] | null,
  exists: (file: string) => boolean = everyFileExists,
) {
  return z.array(stageSchema).parse(
    getFastStages({
      changedFiles,
      exists,
      affectedBase: "origin/develop",
    }),
  );
}

function stage(stages: Stage[], id: string): Stage {
  const found = stages.find((candidate) => candidate.id === id);
  assert.isDefined(found, id);

  return found;
}

function jobSteps(job: string) {
  const lines = readFileSync(".github/workflows/ci.yml", "utf-8").split(
    /\r?\n/,
  );

  const start = lines.indexOf(`  ${job}:`);
  expect(start).toBeGreaterThanOrEqual(0);

  const end = lines.findIndex(
    (line, index) => index > start && /^ {2}\S[^:]*:\s*$/.test(line),
  );

  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join("\n")
    .split(/^ {6}- /m)
    .slice(1);
}

function integritySteps() {
  return jobSteps("integrity");
}

describe("ci-preflight contract", () => {
  const source = readFileSync(PREFLIGHT_PATH, "utf-8");

  it("omits compilation for routine development feedback while retaining correctness stages", () => {
    const selected = getPreflightStages({
      branch: "feature/example",
      changedFiles: ["apps/donor/app/page.tsx"],
    });

    expect(selected.map((entry: Stage) => entry.script)).toEqual(
      EXPECTED_STAGES.flatMap((entry) =>
        entry.id === "build" ? [] : [entry.script],
      ),
    );
  });

  it("requests full compilation for explicit QA and production", () => {
    for (const options of [{ full: true }, { branch: "production" }]) {
      expect(
        getPreflightStages({ changedFiles: ["docs/ci.md"], ...options }).map(
          (entry: Stage) => entry.script,
        ),
      ).toContain("build");
    }
  });

  it("compiles every app whose build configuration changed, and no other", () => {
    const scripts = getPreflightStages({
      branch: "feature/example",
      changedFiles: ["apps/admin/next.config.ts", "apps/donor/next.config.ts"],
    }).map((entry) => entry.script);

    const afterTypecheck = scripts.indexOf("typecheck") + 1;

    expect(scripts.filter((script) => script.startsWith("build"))).toEqual([
      "build:admin",
      "build:donor",
    ]);
    expect(scripts.slice(afterTypecheck, afterTypecheck + 2)).toEqual([
      "build:admin",
      "build:donor",
    ]);
  });

  it("compiles the whole product in one build for shared inputs", () => {
    const builds = getPreflightStages({
      branch: "feature/example",
      changedFiles: ["bun.lock"],
    })
      .map((entry) => entry.script)
      .filter((script) => script.startsWith("build"));

    expect(builds).toEqual(["build"]);
  });

  it("mirrors blocking ci.yml stage order documented in docs/ci.md (D-18: WP6 part 2b adds the CMS override inventory after the sole-entry check)", () => {
    expect(
      getPreflightStages(FULL_RUN).map(({ id, script }: Stage) => ({
        id,
        script,
      })),
    ).toEqual(EXPECTED_STAGES);
  });

  it("runs the acceptance suite as its own full-profile stage after the unit suite, and the oracle laws last", () => {
    const ids = getPreflightStages(FULL_RUN).map((entry: Stage) => entry.id);

    expect(ids.at(-3)).toBe("test-unit");
    expect(ids.at(-2)).toBe("acceptance");
    expect(ids.at(-1)).toBe("oracles");
  });

  it("checks that every oracle law cites accepted text in the blocking integrity job", () => {
    const steps = integritySteps();

    const oracles = steps.findIndex((step) =>
      step.includes("run: bun run verify:oracles"),
    );

    expect(oracles).toBeGreaterThanOrEqual(0);
    expect(steps[oracles]).not.toMatch(/(?:^|\n)\s*(?:if|continue-on-error):/);
  });

  it("gives the oracle check the base of a pull request or a merge group, so it names each law whose cited text the change edits", () => {
    const oracles = integritySteps().find((step) =>
      step.includes("run: bun run verify:oracles"),
    );

    expect(oracles).toContain("ORACLE_REVIEW_BASE:");
    expect(oracles).toContain("format('origin/{0}', github.base_ref)");
    expect(oracles).toContain("github.event.merge_group.base_sha");
  });

  it("runs the oracle laws in the required acceptance job, without a condition", () => {
    const steps = jobSteps("acceptance-tests");

    const oracles = steps.findIndex((step) =>
      /run: bun run test:oracles\s*$/.test(step.trimEnd()),
    );

    expect(oracles).toBeGreaterThanOrEqual(0);
    expect(steps[oracles]).not.toMatch(/(?:^|\n)\s*(?:if|continue-on-error):/);
    expect(steps[oracles]).not.toContain("--explore");

    const { scripts } = packageJsonSchema.parse(
      JSON.parse(readFileSync("package.json", "utf-8")),
    );

    expect(scripts["test:oracles"]).toBe("node scripts/oracles/run.mjs");
    expect(scripts["verify:oracles"]).toBe("node scripts/oracles/verify.mjs");
  });

  it("checks Phase 27 projections in the blocking integrity job", () => {
    const steps = integritySteps();

    const phase25 = steps.findIndex((step) =>
      step.includes("run: bun run verify:phase25-spec"),
    );

    const phase27 = steps.findIndex((step) =>
      step.includes("run: bun run verify:phase27-spec"),
    );

    expect(phase25).toBeGreaterThanOrEqual(0);
    expect(phase27).toBe(phase25 + 1);
    expect(steps[phase27]).not.toMatch(/(?:^|\n)\s*(?:if|continue-on-error):/);
  });

  it("checks Phase 28 projections and evidence in the blocking integrity job", () => {
    const steps = integritySteps();

    const phase27 = steps.findIndex((step) =>
      step.includes("run: bun run verify:phase27-spec"),
    );

    const phase28 = steps.findIndex((step) =>
      step.includes("run: bun run verify:phase28-spec"),
    );

    expect(phase28).toBe(phase27 + 1);
    expect(steps[phase28]).not.toMatch(/(?:^|\n)\s*(?:if|continue-on-error):/);

    const { scripts } = packageJsonSchema.parse(
      JSON.parse(readFileSync("package.json", "utf-8")),
    );

    expect(scripts["verify:phase28-spec"]).toContain("render-spec.mjs --check");
    expect(scripts["verify:phase28-spec"]).toContain("verify-evidence.mjs");
    expect(scripts["verify:phase28-spec"]).not.toContain("--write");
  });

  it("runs the full Supabase client inventory once in parallel with integrity, outside the fast profile", () => {
    const steps = jobSteps("format");

    const inventory = steps.filter((step) =>
      step.includes("run: bun run verify:supabase-client-inventory"),
    );

    expect(inventory).toHaveLength(1);
    expect(steps[0]).toContain("fetch-depth: 1");
    expect(steps[0]).not.toContain("sparse-checkout");
    expect(steps.indexOf(inventory[0] ?? "")).toBeGreaterThan(
      steps.findIndex((step) => step.includes("bun run format:check")),
    );
    expect(integritySteps().join("\n")).not.toContain(
      "verify:supabase-client-inventory",
    );
    expect(inventory[0]).not.toMatch(/(?:^|\n)\s*(?:if|continue-on-error):/);
    expect(readFileSync("package.json", "utf-8")).toContain(
      '"verify:supabase-client-inventory": "node --max-old-space-size=8192 scripts/verify/supabase-client-inventory.mts --check"',
    );
    expect(fastStages(null).map((candidate) => candidate.id)).not.toContain(
      "verify-supabase-client-inventory",
    );
  });

  it("checks the design L6 module mock policy in the blocking integrity job and on every fast push", () => {
    const policy = integritySteps().filter((step) =>
      step.includes("bun run verify:module-mocks"),
    );

    expect(policy).toHaveLength(1);
    expect(policy[0]?.trimEnd()).toBe("run: bun run verify:module-mocks");
    expect(policy[0]).not.toMatch(/(?:^|\n)\s*(?:if|continue-on-error):/);

    const { scripts } = packageJsonSchema.parse(
      JSON.parse(readFileSync("package.json", "utf-8")),
    );

    expect(scripts["verify:module-mocks"]).toBe(
      "node scripts/verify/module-mock-inventory.mts --policy",
    );

    for (const changedFiles of [null, [], ["README.md"], ["bun.lock"]]) {
      const selected = stage(fastStages(changedFiles), "verify-module-mocks");
      expect(selected.script).toBe("verify:module-mocks");
      expect(selected.skip).toBeUndefined();
    }
  });

  it("checks the program record after the mock policy in the blocking integrity job and on fast pushes with possible inputs", () => {
    const steps = integritySteps();

    const programs = steps.findIndex((step) =>
      step.includes("bun run verify:typescript-programs"),
    );

    const mocks = steps.findIndex((step) =>
      step.includes("bun run verify:module-mocks"),
    );

    expect(
      steps.filter((step) => step.includes("verify:typescript-programs")),
    ).toHaveLength(1);
    expect(programs).toBe(mocks + 1);
    expect(steps[programs]?.trimEnd()).toBe(
      "run: bun run verify:typescript-programs",
    );

    const { scripts } = packageJsonSchema.parse(
      JSON.parse(readFileSync("package.json", "utf-8")),
    );

    expect(scripts["verify:typescript-programs"]).toBe(
      "node scripts/verify/typescript-programs.mts --policy",
    );

    for (const changedFiles of [null, [], ["bun.lock"], ["tests/a.test.ts"]]) {
      const selected = stage(
        fastStages(changedFiles),
        "verify-typescript-programs",
      );

      expect(selected.script).toBe("verify:typescript-programs");
      expect(selected.skip).toBeUndefined();
    }
  });

  // The advisory Shadscan scan runs in its own reporting job, which makes no
  // auxiliary checkout (tests/unit/scripts/shadscan-workflow.test.ts).
  it("keeps the advisory Shadscan audit out of the blocking integrity job", () => {
    const steps = integritySteps();
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.filter((step) => /shadscan/i.test(step))).toEqual([]);
  });

  it("does not run deployment-discipline inside preflight", () => {
    expect(source).not.toContain("verify:deployment-discipline");

    for (const stages of [
      getPreflightStages(FULL_RUN),
      fastStages(null),
      fastStages(["apps/donor/app/page.tsx"]),
    ]) {
      expect(stages.map((entry: Stage) => entry.script)).not.toContain(
        "verify:deployment-discipline",
      );
    }
  });

  it("does not run the networked shadcn upstream review inside preflight", () => {
    const preflightSource = readFileSync(
      "scripts/verify/ci-preflight.mjs",
      "utf-8",
    );

    expect(preflightSource).not.toContain("verify:shadcn-diff");
    const stages = getPreflightStages(FULL_RUN);
    expect(stages.map((entry: Stage) => entry.script)).not.toContain(
      "verify:shadcn-diff",
    );
  });

  it("applies CI Supabase placeholders to build, unit and acceptance tests", () => {
    const stages = getPreflightStages(FULL_RUN);
    const build = stage(stages, "build");
    expect(Object.keys(build.env ?? {})).toEqual(
      expect.arrayContaining([
        "SKIP_ENV_VALIDATION",
        "NEXT_PUBLIC_SUPABASE_URL",
        "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      ]),
    );

    for (const id of ["test-unit", "acceptance", "oracles"]) {
      expect(Object.keys(stage(stages, id).env ?? {})).toEqual(
        expect.arrayContaining([
          "NEXT_PUBLIC_SUPABASE_URL",
          "NEXT_PUBLIC_SUPABASE_ANON_KEY",
        ]),
      );
    }
  });
});

describe("fast pre-push profile", () => {
  it("verifies the actual runtime and protects the UI ledger before pushing", () => {
    const { scripts } = packageJsonSchema.parse(
      JSON.parse(readFileSync("package.json", "utf-8")),
    );

    expect(scripts["verify:runtime"]).toBe(
      "node scripts/verify/bun-version.mjs --runtime",
    );
    expect(scripts["verify:ui-suppressions"]).toBe(
      "node scripts/verify/ui-suppressions.mjs --require-base",
    );

    for (const files of [null, [], ["README.md"]]) {
      expect(stage(fastStages(files), "runtime")).toEqual({
        id: "runtime",
        script: "verify:runtime",
      });
    }
  });

  it("runs the cheap deterministic stages in the full profile's order (D-18: WP6 part 2b adds the CMS override inventory)", () => {
    expect(fastStages(["apps/donor/app/page.tsx"]).map((s) => s.id)).toEqual(
      FAST_STAGE_IDS,
    );
    expect(fastStages(null).map((s) => s.id)).toEqual(FAST_STAGE_IDS);
  });

  it("is listed in docs/ci.md, stage by stage in its order, by each stage's script", () => {
    const text = readFileSync("docs/ci.md", "utf-8");
    const start = text.indexOf("### Fast profile (what a push runs)");

    expect(start, "docs/ci.md has no fast profile section").toBeGreaterThan(-1);

    const lines = text.slice(start).split("\n");
    const first = lines.findIndex((line) => line.startsWith("1. "));

    const list = lines.slice(first, lines.indexOf("", first)).join(" ");

    const scriptOf = new Map(
      getPreflightStages(FULL_RUN).map(({ id, script }: Stage) => [id, script]),
    );

    const scripts = new Set(scriptOf.values());

    const documented = [...list.matchAll(/`([^`]+)`/g)].flatMap((m) =>
      m[1] !== undefined && scripts.has(m[1]) ? [m[1]] : [],
    );

    expect(documented).toEqual(fastStages(null).map((s) => scriptOf.get(s.id)));
  });

  it("never runs a unit, acceptance, build or slow stage", () => {
    for (const stages of [fastStages(null), fastStages(["bun.lock"])]) {
      const commands = stages.flatMap((s) => [
        s.script ?? "",
        ...(s.runs ?? []).map((run) => run.args.join(" ")),
      ]);

      for (const forbidden of [
        "test:unit",
        "test:acceptance",
        "test:oracles",
        "build",
        "skills:verify",
        "verify:eslint",
        "verify:comments",
      ]) {
        expect(
          commands.filter(
            (command) => command === forbidden || command.endsWith(forbidden),
          ),
          forbidden,
        ).toEqual([]);
      }
    }
  });

  it("checks formatting of the changed files that still exist", () => {
    const format = stage(
      fastStages(
        [
          "apps/donor/app/page.tsx",
          "docs/removed.md",
          "README.md",
          "--write",
          "!notes.md",
        ],
        (file) => file !== "docs/removed.md",
      ),
      "format",
    );

    expect(format.script).toBeUndefined();
    expect(format.runs).toEqual([
      {
        command: "node",
        args: [
          "tooling/quality/format.mts",
          "--changed",
          "--",
          "./apps/donor/app/page.tsx",
          "./README.md",
          "./--write",
          "./!notes.md",
        ],
      },
    ]);
  });

  it("skips the format stage when no changed file remains", () => {
    const format = stage(
      fastStages(["docs/removed.md"], () => false),
      "format",
    );

    expect(format.runs).toEqual([]);
    expect(format.skip).toMatch(/no changed file/i);
  });

  it.each([
    "oxfmt.config.mts",
    "tooling/quality/format.mts",
    "tooling/quality/targets.mts",
    "packages/ui/.gitignore",
    "scripts/lib/format-options.mts",
    "scripts/lib/format-source.mts",
    ".prettierignore",
    ".gitignore",
    "packages/ui/.editorconfig",
  ])("checks formatting of the whole repository when %s changed", (input) => {
    const format = stage(
      fastStages(["apps/donor/app/page.tsx", input]),
      "format",
    );

    expect(format.script).toBe("format:check");
    expect(format.runs).toBeUndefined();
    expect(format.skip).toBeUndefined();
  });

  it("checks formatting of the whole repository for an empty change list", () => {
    const format = stage(fastStages([]), "format");

    expect(format.script).toBe("format:check");
    expect(format.runs).toBeUndefined();
    expect(format.skip).toBeUndefined();
  });

  it("splits a long changed-file list so no command line grows too long", () => {
    const files = Array.from(
      { length: 400 },
      (_, index) => `apps/admin/features/example/very/long/path/${index}.tsx`,
    );

    const chunks = z.array(z.array(z.string())).parse(formatChunks(files));
    expect(chunks.flat()).toEqual(files);

    for (const chunk of chunks) {
      expect(chunk.join(" ").length).toBeLessThanOrEqual(6000);
    }

    expect(chunks.length).toBeGreaterThan(1);
  });

  it("runs affected typecheck as pull-request CI does", () => {
    const stages = fastStages(["packages/api/src/index.ts"]);
    expect(stage(stages, "typecheck").runs).toEqual([
      {
        args: ["run", "turbo", "run", "typecheck", ...AFFECTED_FILTERS],
        env: { TURBO_SCM_BASE: "origin/develop" },
      },
    ]);
  });

  it("compares lint and typecheck with one commit after a pull request below this branch has merged", () => {
    const { root, mergeBases, remove } = createStackedRepository();

    try {
      const stages = z.array(stageSchema).parse(
        getFastStages({
          changedFiles: ["packages/api/src/index.ts"],
          root,
          exists: everyFileExists,
        }),
      );

      const [lint, typecheck] = ["lint", "typecheck"].map((id) =>
        stage(stages, id)
          .runs?.map((run) => run.env?.TURBO_SCM_BASE)
          .filter(Boolean),
      );

      expect(lint).toHaveLength(1);
      expect(typecheck).toEqual(lint);
      expect(mergeBases("origin/develop")).toContain(lint?.[0]);
    } finally {
      remove();
    }
  });

  it("skips both TypeScript stages only in the fast profile for a known documentation change", () => {
    const changedFiles = [
      "README.md",
      "AGENTS.md",
      "CLAUDE.md",
      "docs/ci.md",
      "openspec/specs/example/spec.md",
    ];

    const fast = fastStages(changedFiles);
    const full = getPreflightStages({ changedFiles });

    expect(stage(fast, "openspec-validate").script).toBe("openspec:validate");
    expect(stage(fast, "openspec-validate").skip).toBeUndefined();

    for (const [id, script] of [
      ["verify-typescript-programs", "verify:typescript-programs"],
      ["typecheck", "typecheck"],
    ] as const) {
      const skipped = stage(selectStages(fast, id), id);
      expect(skipped.runs).toEqual([]);
      expect(skipped.skip).toMatch(/Markdown/);
      expect(rerunCommand(skipped, "fast")).toBe(`bun run ${script}`);
      expect(selectStages(full, id)).toEqual([{ id, script }]);
    }
  });

  it.each([
    "CONTRIBUTING.md",
    "readme.md",
    "apps/admin/README.md",
    "packages/ui/AGENTS.md",
    "tooling/config/CLAUDE.md",
    ".agents/skills/tdd/SKILL.md",
    "docs/qa/fixtures/tsconfig.json",
    "docs/guide.mdx",
    "docs/../apps/admin/README.md",
    "openspec/changes/example/runner.test.ts",
    "tooling/quality/program-inventory.json",
    "tooling/quality/manual-tests.json",
    "vitest.config.mts",
    ".github/workflows/ci.yml",
  ])(
    "keeps both fast TypeScript stages when docs change alongside %s",
    (file) => {
      const stages = fastStages(["docs/ci.md", file]);
      expect(stage(stages, "verify-typescript-programs")).toEqual({
        id: "verify-typescript-programs",
        script: "verify:typescript-programs",
      });
      expect(stage(stages, "typecheck").runs?.[0]?.args).toContain(
        "--affected",
      );
    },
  );

  it.each([
    "scripts/verify/ci-preflight.mts",
    "tooling/quality/lint.mts",
    "vitest.config.mts",
    "tests/fixtures/base-ui-compliance/kanban-main.tsx",
    "tsconfig.root.json",
    "scripts/tsconfig.json",
    "tooling/typescript-config/base.json",
  ])(
    "requests the root programs in the same Turbo graph as affected workspaces when %s changed",
    (file) => {
      for (const files of [[file], ["apps/admin/next.config.ts", file]]) {
        expect(stage(fastStages(files), "typecheck").runs).toEqual([
          {
            args: [
              "run",
              "turbo",
              "run",
              "typecheck",
              "//#typecheck:programs",
              ...AFFECTED_FILTERS,
            ],
            env: { TURBO_SCM_BASE: "origin/develop" },
          },
        ]);
      }
    },
  );

  it.each([
    "packages/api/src/index.ts",
    "apps/admin/tsconfig.json",
    "scripts/release/migration-heads.mjs",
    "docs/config.json",
    "package.json",
  ])(
    "leaves typecheck to the affected workspaces when only %s changed",
    (file) => {
      expect(stage(fastStages([file]), "typecheck").runs).toEqual([
        {
          args: ["run", "turbo", "run", "typecheck", ...AFFECTED_FILTERS],
          env: { TURBO_SCM_BASE: "origin/develop" },
        },
      ]);
    },
  );

  it("treats an empty change list as uncertain and runs every scoped stage", () => {
    const stages = fastStages([]);
    expect(stage(stages, "lint").script).toBe("lint");
    expect(stage(stages, "lint").runs).toBeUndefined();
    expect(stage(stages, "typecheck").runs?.[0]?.args).toContain("--affected");

    for (const id of SCOPED_STAGE_IDS) {
      expect(stage(stages, id).skip, id).toBeUndefined();
      expect(stage(stages, id).script, id).toBeDefined();
    }
  });

  it("falls back to whole-repository checks when the branch diff is unknown", () => {
    const stages = fastStages(null);
    expect(stage(stages, "format").script).toBe("format:check");
    expect(stage(stages, "lint").script).toBe("lint");
    expect(stage(stages, "typecheck").script).toBe("typecheck");

    for (const id of SCOPED_STAGE_IDS) {
      expect(stage(stages, id).skip, id).toBeUndefined();
      expect(stage(stages, id).script, id).toBeDefined();
    }
  });
});

describe("local typecheck pilot", () => {
  function trial(changedFiles: string[] | null) {
    const stages = getFastStages({
      changedFiles,
      exists: everyFileExists,
      typecheckPilot: true,
      affectedBase: "origin/develop",
    });

    return stage(z.array(stageSchema).parse(stages), "typecheck");
  }

  it("compares the normal rooted graph with a direct check only on opted-in pushes", () => {
    const central = "tests/unit/scripts/ci-preflight.contract.test.ts";

    for (const files of [[central], [central, "apps/admin/next.config.ts"]]) {
      const normal = stage(fastStages(files), "typecheck");
      expect(normal.runs).toHaveLength(1);
      expect(trial(files).runs).toEqual([
        {
          args: [
            "run",
            "turbo",
            "run",
            "typecheck",
            "//#typecheck:programs",
            ...AFFECTED_FILTERS,
            "--summarize",
          ],
          env: { TURBO_SCM_BASE: "origin/develop" },
        },
        { args: ["run", "typecheck:programs"] },
      ]);
    }
  });

  it("does not add work for workspace-only, empty or unknown changes", () => {
    for (const files of [["packages/api/src/index.ts"], [], null]) {
      expect(trial(files)).toEqual(stage(fastStages(files), "typecheck"));
    }
  });

  const command =
    "node tooling/quality/typecheck.mts -p tests/tsconfig.node.json";

  const root = {
    taskId: "//#typecheck:programs",
    command,
    hash: "abc123",
    envMode: "loose",
    inputs: { "tests/unit/workflows/required-ci-checks.test.ts": "42" },
    environmentVariables: {},
    cliArguments: [],
  };

  const workspace = { ...root, taskId: "@asym/ui#typecheck", command: "check" };

  const executed = {
    ...root,
    execution: { exitCode: 0 },
    cache: { status: "MISS" },
  };

  const summary = {
    turboVersion: "2.11.10",
    execution: { exitCode: 0 },
    tasks: [executed, { ...executed, ...workspace }],
  };

  const plan = {
    turboVersion: summary.turboVersion,
    tasks: [
      workspace,
      root,
      { taskId: "config#typecheck", command: "<NONEXISTENT>" },
    ],
  };

  const compare = (tasks: readonly unknown[]) =>
    compareTypecheckPlans(summary, { ...plan, tasks }, command);

  it("counts only a real second execution of the same programs", () => {
    expect(compare(plan.tasks)).toBe("executed");
    const cached = { ...executed, cache: { status: "HIT" } };
    expect(
      compareTypecheckPlans(
        { ...summary, tasks: [cached, summary.tasks[1]] },
        plan,
        command,
      ),
    ).toBe("cached");
  });

  it("rejects a graph that omitted the explicitly requested root task", () => {
    expect(
      compareTypecheckPlans(
        { ...summary, tasks: [] },
        { ...plan, tasks: [root] },
        command,
      ),
    ).toBe("unverified");
    expect(
      compareTypecheckPlans(
        { ...summary, tasks: [summary.tasks[1]] },
        plan,
        command,
      ),
    ).toBe("unverified");
  });

  it("rejects a missing, repeated, changed or failed proof", () => {
    expect(compare([root])).toBe("unverified");
    expect(compare([workspace])).toBe("unverified");
    expect(compare([...plan.tasks, root])).toBe("unverified");
    expect(compare([workspace, { ...root, inputs: {} }])).toBe("unverified");
    expect(compare([workspace, { ...root, envMode: "strict" }])).toBe(
      "unverified",
    );
    expect(compareTypecheckPlans(summary, plan, "different")).toBe(
      "unverified",
    );
    expect(compareTypecheckPlans(null, plan, command)).toBe("unverified");
    expect(
      compareTypecheckPlans(
        { ...summary, execution: { exitCode: 1 } },
        plan,
        command,
      ),
    ).toBe("unverified");
  });
});

describe("fast profile lint scoped to the change", () => {
  const RESIDUAL = ["tooling/quality/eslint-bridge.mjs", "residual-files"];

  const QUERY_AFFECTED = {
    args: [
      "run",
      "turbo",
      "run",
      "lint:query",
      "--affected",
      "--concurrency=1",
      "--continue=always",
    ],
    env: { TURBO_SCM_BASE: "origin/develop" },
  };

  it("lints the changed files that still exist, and the affected workspaces", () => {
    const lint = stage(
      fastStages(
        [
          "packages/api/src/index.ts",
          "scripts/verify/oracle.mjs",
          "packages/api/src/removed.ts",
          "README.md",
        ],
        (file) => file !== "packages/api/src/removed.ts",
      ),
      "lint",
    );

    const files = [
      "./packages/api/src/index.ts",
      "./scripts/verify/oracle.mjs",
    ];

    expect(lint.script).toBeUndefined();
    expect(lint.skip).toBeUndefined();
    expect(lint.runs).toEqual([
      { args: ["run", "lint:fast", "--typed", ...files] },
      { command: "node", args: [...RESIDUAL, ...files] },
      QUERY_AFFECTED,
    ]);
  });

  it("runs the TanStack Query pass for a deleted file, with no file left to lint", () => {
    const lint = stage(
      fastStages(["packages/api/src/removed.ts"], () => false),
      "lint",
    );

    expect(lint.runs).toEqual([QUERY_AFFECTED]);
  });

  it.each(["turbo.json", "apps/donor/turbo.json"])(
    "rechecks Next environment reads when %s changes",
    (file) => {
      const configs = [
        "./apps/admin/next.config.ts",
        "./apps/donor/next.config.ts",
        "./apps/missionary/next.config.ts",
      ];

      expect(stage(fastStages([file]), "lint").runs).toEqual([
        { command: "node", args: [...RESIDUAL, ...configs] },
      ]);

      const mixed = stage(
        fastStages([file, "apps/admin/next.config.ts"]),
        "lint",
      );

      expect(mixed.runs).toContainEqual({
        args: ["run", "lint:fast", "--typed", "./apps/admin/next.config.ts"],
      });
      expect(mixed.runs).toContainEqual({
        command: "node",
        args: [...RESIDUAL, ...configs],
      });
    },
  );

  it("splits a long list of changed files into several lint runs", () => {
    const changed = Array.from(
      { length: 400 },
      (_, index) => `packages/api/src/example/very/long/path/${index}.ts`,
    );

    const runs = stage(fastStages(changed), "lint").runs ?? [];
    const typed = runs.filter((run) => run.args[1] === "lint:fast");
    const residual = runs.filter((run) => run.command === "node");
    expect(typed.length).toBeGreaterThan(1);
    expect(residual).toHaveLength(typed.length);
    expect(typed.flatMap((run) => run.args.slice(3))).toEqual(
      changed.map((file) => `./${file}`),
    );
  });

  it("runs the UI bridge only in the UI workspaces that changed", () => {
    const runs = (files: string[]) => stage(fastStages(files), "lint").runs;

    expect(
      (runs(["packages/api/src/index.ts"]) ?? []).filter((run) =>
        run.args.includes("lint:ui"),
      ),
    ).toEqual([]);
    expect(
      runs(["apps/donor/app/page.tsx", "apps/missionary/app/page.tsx"]),
    ).toContainEqual({
      args: ["run", "lint:ui", "apps/donor", "apps/missionary"],
    });
    expect(runs(["apps/admin/app/globals.css"])).toEqual([
      { args: ["run", "lint:ui", "apps/admin"] },
    ]);
  });

  it("runs the UI bridge in every UI workspace when packages/ui changes", () => {
    expect(
      stage(fastStages(["packages/ui/styles/globals.css"]), "lint").runs,
    ).toEqual([
      {
        args: [
          "run",
          "lint:ui",
          "apps/admin",
          "apps/donor",
          "apps/missionary",
          "packages/ui",
          "packages/missionary",
        ],
      },
    ]);
  });

  it.each([
    "eslint-suppressions.json",
    "apps/donor/eslint-suppressions.json",
    "apps/admin/.eslintignore",
    "packages/api/oxlint-suppressions.json",
    "packages/lib/.gitignore",
    ".gitignore",
  ])(
    "checks discovery and lints the entire repository when %s changes",
    (file) => {
      expect(stage(fastStages([file]), "lint").runs).toEqual([
        { args: ["run", "verify:eslint"] },
        { args: ["run", "lint"] },
      ]);
    },
  );

  const verificationRecords = [
    "manual-tests.json",
    "message-census.json",
    "module-mock-inventory.json",
    "program-inventory.json",
  ];

  it.each(verificationRecords)(
    "keeps lint scoped and formats verification data in %s",
    (name) => {
      const record = `tooling/quality/${name}`;
      const source = "apps/donor/app/page.tsx";
      const stages = fastStages([record, source]);

      expect(stage(stages, "lint")).toEqual(
        stage(fastStages([source]), "lint"),
      );
      expect(stage(stages, "format").runs?.[0]?.args).toContain(`./${record}`);
      expect(stage(fastStages([record]), "lint").runs).toEqual([]);
      expect(
        stage(fastStages([record, "oxlint.config.mts"]), "lint").script,
      ).toBe("lint");
    },
  );

  it("keeps scoped verification records out of the lint policy and launchers", () => {
    const files = [
      "oxlint.config.mts",
      ...globSync("tooling/eslint-config/*.mjs"),
      ...globSync("tooling/quality/*.{mjs,mts}", {
        exclude: ["tooling/quality/typecheck.mts"],
      }),
    ];

    for (const file of files) {
      const source = readFileSync(file, "utf-8");

      for (const name of verificationRecords) {
        expect(source, file).not.toContain(name);
      }
    }
  });

  it("lints the whole repository when lint configuration or shared tooling changes", () => {
    for (const file of [
      "oxlint.config.mts",
      "oxfmt.config.mts",
      "tooling/quality/eslint-residual.config.mjs",
      "tooling/quality/lint.mts",
      "tooling/quality/parity-rules.json",
      "tooling/quality/new-record.json",
      "tooling/quality/nested/program-inventory.json",
      "tooling/eslint-config/suppressions.json",
      "package.json",
      "bun.lock",
      "apps/donor/eslint.config.mjs",
      "apps/admin/eslint-ui.config.mjs",
      "apps/admin/.eslintrc.cjs",
      "apps/admin/tsconfig.json",
      "apps/admin/tsconfig.app.strict.json",
      "tsconfig.root.json",
      "tooling/typescript-config/base.json",
      "apps/admin/package.json",
      "packages/ui/package.json",
    ]) {
      for (const changed of [[file], ["apps/donor/app/page.tsx", file]]) {
        const lint = stage(fastStages(changed), "lint");
        expect(lint.script, file).toBe("lint");
        expect(lint.runs, file).toBeUndefined();
        expect(lint.skip, file).toBeUndefined();
      }
    }
  });

  it("runs the UI bridge in every UI workspace when a packages/ui stylesheet is deleted", () => {
    expect(
      stage(
        fastStages(["packages/ui/styles/globals.css"], () => false),
        "lint",
      ).runs,
    ).toEqual([
      {
        args: [
          "run",
          "lint:ui",
          "apps/admin",
          "apps/donor",
          "apps/missionary",
          "packages/ui",
          "packages/missionary",
        ],
      },
    ]);
  });

  it("skips lint when the push changes nothing it lints", () => {
    const lint = stage(
      fastStages(["README.md", "docs/ci.md", "apps/admin/README.md"]),
      "lint",
    );

    expect(lint.runs).toEqual([]);
    expect(lint.skip).toMatch(/no changed JavaScript or TypeScript file/);
  });

  it("re-runs the scoped lint stage through the fast profile", () => {
    expect(
      rerunCommand(stage(fastStages(["apps/admin/a.ts"]), "lint"), "fast"),
    ).toBe("bun run ci:preflight -- --fast --only lint");
  });

  it("leaves the comment ratchet to the full profile and the CI lint job", () => {
    expect(fastStages(["apps/admin/a.ts"]).map((s) => s.id)).not.toContain(
      "verify-comments",
    );
    expect(getPreflightStages(FULL_RUN).map((s) => s.id)).toContain(
      "verify-comments",
    );
    expect(
      jobSteps("lint").some((step) =>
        step.includes("run: bun run verify:comments"),
      ),
    ).toBe(true);
  });
});

describe("fast profile stages scoped to their inputs", () => {
  const unrelated = ["README.md", "docs/ai/rules/general.md"];

  it("runs each scoped stage when the push changes one of its inputs", () => {
    for (const id of SCOPED_STAGE_IDS) {
      for (const file of STAGE_INPUT_SAMPLES[id]) {
        const selected = stage(fastStages([...unrelated, file]), id);
        expect(selected.skip, `${id} for ${file}`).toBeUndefined();
        expect(selected.script, `${id} for ${file}`).toBeDefined();
      }
    }
  });

  it("skips each scoped stage with a printed reason when no input changed", () => {
    const stages = fastStages(unrelated);

    for (const id of SCOPED_STAGE_IDS) {
      const skipped = stage(stages, id);
      expect(skipped.runs, id).toEqual([]);
      expect(skipped.skip, id).toMatch(/no change to its inputs/);
    }

    // A product code change leaves the document and spec projections out.
    const code = fastStages([
      "apps/admin/features/mission-control/care/care-contact-trend.ts",
    ]);

    for (const id of [
      "verify-phase25-spec",
      "verify-phase27-spec",
      "verify-phase28-spec",
      "openspec-validate",
      "verify-openspec-deltas",
    ]) {
      expect(stage(code, id).skip, id).toMatch(/no change to its inputs/);
    }

    for (const id of [
      "verify-data-boundary",
      "verify-cms-public-sole-entry",
      "verify-publication-firewall",
    ]) {
      expect(stage(code, id).skip, id).toBeUndefined();
    }
  });

  it("runs every scoped stage when a shared input changes", () => {
    for (const file of SHARED_INPUT_SAMPLES) {
      const stages = fastStages([file]);

      for (const id of SCOPED_STAGE_IDS) {
        expect(stage(stages, id).skip, `${id} for ${file}`).toBeUndefined();
      }
    }
  });

  it("scopes only stages a required CI job also runs on every pull request", () => {
    const lines = readFileSync(".github/workflows/ci.yml", "utf-8").split(
      /\r?\n/,
    );

    const jobLines = (job: string) => {
      const start = lines.indexOf(`  ${job}:`);
      expect(start, job).toBeGreaterThanOrEqual(0);

      const end = lines.findIndex(
        (line, index) => index > start && /^ {2}\S[^:]*:\s*$/.test(line),
      );

      return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
    };

    // The jobs ci-gate (the check develop requires) waits for.
    const needs = /^ {4}needs:\s*\[([^\]]*)\]/m.exec(jobLines("ci-gate"));
    expect(needs).not.toBeNull();

    const gated = (needs?.[1] ?? "")
      .split(",")
      .map((job) => job.trim())
      .filter(Boolean);

    expect(gated.length).toBeGreaterThan(1);

    const required = gated.flatMap((job) => {
      const [header, ...steps] = jobLines(job).split(/^ {6}- /m);
      assert.isDefined(header, job);

      // A job that can skip itself or report success after failing does not
      // count, whatever its steps run.
      if (/^ {4}(?:if|continue-on-error):/m.test(header)) {
        return [];
      }

      return steps.filter((step) => {
        const onPullRequest =
          job === "typecheck"
            ? step.replace(/^ +if: github\.event_name == 'pull_request'$/m, "")
            : step;

        return !/(?:^|\n)\s*(?:if|continue-on-error):/.test(onPullRequest);
      });
    });

    const scoped = fastStages(["README.md"]).filter(
      (candidate) =>
        candidate.skip !== undefined &&
        candidate.skip.length > 0 &&
        candidate.id !== "format" &&
        candidate.id !== "lint",
    );

    const expected = new Set([
      ...SCOPED_STAGE_IDS,
      "verify-typescript-programs",
      "typecheck",
    ]);

    expect(scoped.map((candidate) => candidate.id)).toEqual(
      FAST_STAGE_IDS.filter((id) => expected.has(id)),
    );
    const full = getPreflightStages(FULL_RUN);

    for (const { id } of scoped) {
      const { script } = stage(full, id);

      const command =
        id === "typecheck"
          ? "\n          bunx turbo run typecheck //#typecheck:programs --affected"
          : `run: bun run ${script}`;

      expect(
        required.some((step) => step.includes(command)),
        id,
      ).toBe(true);
    }
  });
});

describe("preflight arguments and output", () => {
  it("keeps the bare command as the full profile and --full as full compilation", () => {
    expect(parsePreflightArgs([])).toEqual({
      profile: "full",
      full: false,
      only: null,
    });
    expect(parsePreflightArgs(["--full"])).toEqual({
      profile: "full",
      full: true,
      only: null,
    });
    expect(parsePreflightArgs(["--fast"])).toEqual({
      profile: "fast",
      full: false,
      only: null,
    });
    expect(parsePreflightArgs(["--fast", "--only", "lint"])).toEqual({
      profile: "fast",
      full: false,
      only: "lint",
    });
  });

  it.each([[["--fast", "--full"]], [["--only"]], [["--quick"]], [["lint"]]])(
    "rejects %j",
    (args) => {
      expect(() => parsePreflightArgs(args)).toThrow(/Usage: ci:preflight/);
    },
  );

  it("selects one stage by id and names the known ids otherwise", () => {
    const stages = fastStages(["README.md"]);
    expect(
      z
        .array(stageSchema)
        .parse(selectStages(stages, "lint"))
        .map((s) => s.id),
    ).toEqual(["lint"]);
    expect(() => {
      selectStages(stages, "test-unit");
    }).toThrow(/Unknown stage "test-unit".*runtime, format/s);
  });

  it("gives every failed stage a command that re-runs it alone", () => {
    const full = getPreflightStages(FULL_RUN);
    expect(rerunCommand(stage(full, "verify-eslint"), "full")).toBe(
      "bun run verify:eslint",
    );
    // Stages with CI placeholder environment re-run through the preflight,
    // which applies that environment.
    expect(rerunCommand(stage(full, "test-unit"), "full")).toBe(
      "bun run ci:preflight -- --only test-unit",
    );
    expect(rerunCommand(stage(full, "build"), "full", true)).toBe(
      "bun run ci:preflight -- --full --only build",
    );
    const fast = fastStages(["packages/api/src/index.ts"]);
    expect(rerunCommand(stage(fastStages([]), "lint"), "fast")).toBe(
      "bun run lint",
    );
    expect(rerunCommand(stage(fast, "typecheck"), "fast")).toBe(
      "bun run ci:preflight -- --fast --only typecheck",
    );
    expect(rerunCommand(stage(fast, "runtime"), "fast")).toBe(
      "bun run verify:runtime",
    );
  });

  it("ends a failure with the stage, its re-run command and the last lines of its output", () => {
    const output = Array.from({ length: 60 }, (_, index) => `line ${index}`);

    const lines = failureLines({
      stage: { id: "lint", script: "lint" },
      profile: "full",
      exit: 1,
      tail: output.join("\n"),
    });

    expect(lines[0]).toBe("==> FAIL lint (exit 1)");
    expect(lines).toContain("==> Re-run this stage alone: bun run lint");
    expect(lines).toContain("line 59");
    expect(lines).toContain("line 20");
    expect(lines).not.toContain("line 19");
    expect(lines.join("\n")).not.toContain(FULL_PASS_LINE);
  });

  it("names each passed stage with its duration", () => {
    expect(stagePassLine("lint", 12_345)).toBe("==> PASS lint (12.3s)");
    expect(stagePassLine("runtime", 40)).toBe("==> PASS runtime (0.0s)");
  });

  it("prints the full-preflight pass line only for a complete full profile", () => {
    expect(FULL_PASS_LINE).toBe("==> PASS ci:preflight");
    const full = completionLines({ profile: "full", ran: 20, seconds: 9 });
    expect(full.at(-1)).toBe(FULL_PASS_LINE);
    expect(full.join("\n")).toMatch(/full profile: all 20 stages passed/i);

    const fast = completionLines({ profile: "fast", ran: 14, seconds: 9 });
    expect(fast.join("\n")).toMatch(/fast pre-push profile/i);
    expect(fast.join("\n")).not.toContain(FULL_PASS_LINE);

    const only = completionLines({
      profile: "full",
      ran: 1,
      seconds: 9,
      only: "test-unit",
    });

    expect(only.join("\n")).not.toContain(FULL_PASS_LINE);
  });

  it("counts the fast stages that ran and those skipped separately", () => {
    const lines = completionLines({
      profile: "fast",
      ran: 6,
      skipped: 9,
      seconds: 19,
    });

    expect(lines.join("\n")).toMatch(
      /PASS fast pre-push profile: 6 stages ran and 9 were skipped/,
    );
  });

  it("closes the fast profile by saying what required CI runs that it left out, and sends nobody to the full profile", () => {
    const text = completionLines({
      profile: "fast",
      ran: 6,
      skipped: 9,
      seconds: 19,
    }).join("\n");

    expect(text).not.toMatch(/run the full preflight/);
    expect(text).not.toMatch(/build stages on every pull request/);
    expect(text).toMatch(
      /the whole-repository lint, skills:verify, verify:eslint, verify:comments and verify:supabase-client-inventory on every pull request, .*, and the whole unit and acceptance suites and the oracle laws in the merge queue;/,
    );
    expect(text).toMatch(/the build when the change calls for one/);
    expect(text).toContain("docs/ai/rules/general.md");
  });

  it("says a skipped --only stage did not run instead of passing it", () => {
    const skipped = stage(fastStages(["README.md"]), "verify-phase25-spec");

    const lines = completionLines({
      profile: "fast",
      ran: 0,
      skipped: 1,
      seconds: 0,
      only: "verify-phase25-spec",
      onlySkipped: skipped,
    });

    expect(lines.join("\n")).not.toMatch(/PASS/);
    expect(lines.join("\n")).toMatch(
      /verify-phase25-spec did not run \(no change to its inputs; .*\)/,
    );
    expect(lines.join("\n")).toContain("bun run verify:phase25-spec");
  });
});

function createFakeChild() {
  const child = Object.assign(new ChildProcess(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });

  return child;
}

function createSink() {
  const chunks: string[] = [];

  return {
    chunks,
    write(chunk: Uint8Array | string) {
      chunks.push(chunk.toString());

      return true;
    },
  };
}

describe("runTeed child completion", () => {
  it("resolves on close and forwards stdout and stderr into the tail", async () => {
    const child = createFakeChild();
    const out = createSink();
    const err = createSink();

    const pending = runTeed(
      ["run", "lint"],
      {},
      {
        spawnProcess: () => child,
        stdout: out,
        stderr: err,
      },
    );

    child.stdout.write("hello ");
    child.stderr.write("warn\n");
    child.stdout.end("world\n");
    child.stderr.end();
    child.emit("exit", 0, null);
    child.emit("close", 0, null);

    await expect(pending).resolves.toEqual({
      status: 0,
      tail: "hello warn\nworld\n",
    });
    expect(out.chunks.join("")).toBe("hello world\n");
    expect(err.chunks.join("")).toBe("warn\n");
  });

  it("starts bun unless the run names another command", async () => {
    const started: string[] = [];

    for (const command of [undefined, "node"]) {
      const child = createFakeChild();

      const pending = runTeed(
        ["--version"],
        {},
        {
          command,
          spawnProcess: (name: string) => {
            started.push(name);

            return child;
          },
          stdout: createSink(),
          stderr: createSink(),
        },
      );

      child.stdout.end();
      child.stderr.end();
      child.emit("exit", 0, null);
      child.emit("close", 0, null);
      await pending;
    }

    expect(started).toEqual(["bun", "node"]);
  });

  it("resolves after exit when detached descendants keep stdio pipes open", async () => {
    const child = createFakeChild();
    const out = createSink();
    const err = createSink();

    const pending = runTeed(
      ["run", "turbo", "run", "lint"],
      {},
      {
        spawnProcess: () => child,
        stdout: out,
        stderr: err,
        exitDrainIdleMs: 15,
        exitDrainMaxMs: 100,
      },
    );

    child.stdout.write("Tasks: 0 successful, 0 total\n");
    child.emit("exit", 0, null);
    child.stderr.write("trailing flush\n");

    const result = teedResultSchema.parse(await pending);
    expect(result).toEqual({
      status: 0,
      tail: "Tasks: 0 successful, 0 total\ntrailing flush\n",
    });
    expect(child.stdout.destroyed).toBe(true);
    expect(child.stderr.destroyed).toBe(true);
  });

  it("preserves non-zero exit codes when pipes stay open after exit", async () => {
    const child = createFakeChild();
    const out = createSink();
    const err = createSink();

    const pending = runTeed(
      ["run", "turbo", "run", "typecheck"],
      {},
      {
        spawnProcess: () => child,
        stdout: out,
        stderr: err,
        exitDrainIdleMs: 15,
        exitDrainMaxMs: 100,
      },
    );

    child.stderr.write("TS2322: type error\n");
    child.emit("exit", 1, null);

    const result = teedResultSchema.parse(await pending);
    expect(result).toEqual({
      status: 1,
      tail: "TS2322: type error\n",
    });
    expect(child.stdout.destroyed).toBe(true);
    expect(child.stderr.destroyed).toBe(true);
  });

  it("bounds pipe draining when a descendant keeps writing after exit", async () => {
    const child = createFakeChild();
    const out = createSink();
    const err = createSink();

    const pending = runTeed(
      ["run", "turbo", "run", "lint"],
      {},
      {
        spawnProcess: () => child,
        stdout: out,
        stderr: err,
        exitDrainIdleMs: 30,
        exitDrainMaxMs: 60,
      },
    );

    child.emit("exit", 0, null);

    const noise = setInterval(() => {
      if (!child.stdout.destroyed) {
        child.stdout.write("tick\n");
      }
    }, 10);

    try {
      const result = teedResultSchema.parse(await pending);
      expect(result.status).toBe(0);
      expect(child.stdout.destroyed).toBe(true);
      expect(child.stderr.destroyed).toBe(true);
    } finally {
      clearInterval(noise);
    }
  });

  it("returns an error result when spawning fails", async () => {
    const result = teedResultSchema.parse(
      await runTeed(
        ["run", "lint"],
        {},
        {
          spawnProcess: () => {
            throw new Error("spawn ENOENT");
          },
        },
      ),
    );

    expect(result).toEqual({
      status: null,
      error: "spawn ENOENT",
      tail: "",
    });
  });
});
