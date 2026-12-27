import { execFileSync, spawn } from "node:child_process";
import { globSync, lstatSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  commentBaselineFile,
  inCommentBanScope,
} from "../../tooling/eslint-config/no-comments.mjs";
import { uiWorkspaces } from "../../tooling/eslint-config/ui-workspaces.mjs";
import {
  BUILD_APPS,
  readCompilationChanges,
  resolveCompilation,
} from "./ci-build-policy.mjs";
import { reportTypecheckPilot } from "./ci-typecheck-pilot.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { MESSAGE_CENSUS_INPUTS } from "../lib/message-census-inputs.mjs";
import { DEFAULT_BASE, git } from "../lib/quality-base.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

const CI_FALLBACK_SUPABASE_URL = "https://ci-placeholder.supabase.co";
const CI_FALLBACK_SUPABASE_ANON_KEY = "ci-placeholder-anon-key";

const ciSupabasePublicEnv = {
  NEXT_PUBLIC_SUPABASE_URL:
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? CI_FALLBACK_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_ANON_KEY:
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? CI_FALLBACK_SUPABASE_ANON_KEY,
};

// Only a complete full-profile run may print it.
export const FULL_PASS_LINE = "==> PASS ci:preflight";

const USAGE = "Usage: ci:preflight [--fast | --full] [--only <stage>]";
const TAIL_LINES = 40;

// Windows caps a command line at 8,191 characters when a shim relays it.
const FORMAT_CHUNK_CHARS = 6000;

const AFFECTED_FILTERS = [
  "--affected",
  "--filter=./apps/*",
  "--filter=./packages/*",
  "--filter=./tooling/*",
];

// Exception to the mirror: getPreflightStages replaces `build` with the
// selected compilation (none for routine development changes). The shadcn
// upstream review is deliberately not a stage: it depends on the public
// registry, so it runs only by hand. Formatting is Oxfmt (`format:check`);
// no Prettier or Biome configuration remains (verify:eslint rejects one).
const stages = [
  {
    id: "runtime",
    script: "verify:runtime",
  },
  {
    id: "format",
    script: "format:check",
  },
  {
    id: "skills-verify",
    script: "skills:verify",
  },
  {
    id: "verify-phase25-spec",
    script: "verify:phase25-spec",
  },
  {
    id: "verify-phase27-spec",
    script: "verify:phase27-spec",
  },
  {
    id: "verify-phase28-spec",
    script: "verify:phase28-spec",
  },
  {
    id: "openspec-validate",
    script: "openspec:validate",
  },
  {
    id: "verify-openspec-deltas",
    script: "verify:openspec-deltas",
  },
  {
    id: "verify-oracles",
    script: "verify:oracles",
  },
  {
    id: "verify-down-sql-ownership",
    script: "verify:down-sql-ownership",
  },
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
  {
    id: "verify-module-mocks",
    script: "verify:module-mocks",
  },
  {
    id: "verify-typescript-programs",
    script: "verify:typescript-programs",
  },
  {
    id: "lint",
    script: "lint",
  },
  {
    id: "verify-comments",
    script: "verify:comments",
  },
  {
    id: "verify-ui-suppressions",
    script: "verify:ui-suppressions",
  },
  {
    id: "verify-service-role-clients",
    script: "verify:service-role-clients",
  },
  {
    id: "verify-data-boundary",
    script: "verify:data-boundary",
  },
  {
    id: "verify-cms-public-sole-entry",
    script: "verify:cms-public-sole-entry",
  },
  {
    id: "verify-message-census",
    script: "verify:message-census",
  },
  {
    id: "verify-cms-override-inventory",
    script: "verify:cms-override-inventory",
  },
  {
    id: "verify-workspace-contract",
    script: "verify:workspace-contract",
  },
  {
    id: "verify-bun-lock-drift",
    script: "verify:bun-lock-drift",
  },
  {
    id: "verify-eslint",
    script: "verify:eslint",
  },
  {
    id: "verify-shadcn-config",
    script: "verify:shadcn-config",
  },
  {
    id: "typecheck",
    script: "typecheck",
  },
  {
    id: "build",
    script: "build",
    env: {
      SKIP_ENV_VALIDATION: process.env.SKIP_ENV_VALIDATION ?? "1",
      ...ciSupabasePublicEnv,
    },
  },
  {
    id: "test-unit",
    script: "test:unit",
    env: ciSupabasePublicEnv,
  },
  {
    id: "acceptance",
    script: "test:acceptance",
    env: ciSupabasePublicEnv,
  },
  {
    id: "oracles",
    script: "test:oracles",
    env: ciSupabasePublicEnv,
  },
];

// skills:verify (183 s), verify:eslint (54 s) and the Supabase client
// inventory (65 s) were timed alone on the loaded Windows host.
const FAST_EXCLUDED = new Set([
  "skills-verify",
  "verify-supabase-client-inventory",
  "verify-eslint",
  "verify-comments",
  "build",
  "test-unit",
  "acceptance",
  "oracles",
]);

// Fast stages that run only when the push changes one of their inputs; any
// other push skips them with a printed line. An unknown change set runs them
// all. A string ending in "/" stands for everything under it.
//
// Inputs every traced stage shares: the lock and runtime pin, any package
// manifest (workspaces, scripts, dependency versions, and tooling options),
// Oxfmt configuration, ignore policy and this selection code.
const FORMAT_INPUTS = [
  "oxfmt.config.mts",
  "tooling/quality/format.mts",
  "tooling/quality/targets.mts",
  "scripts/lib/format-options.mts",
  "scripts/lib/format-source.mts",
  ".prettierignore",
  /(?:^|\/)\.gitignore$/iu,
  /(?:^|\/)\.editorconfig$/,
];

const SHARED_INPUTS = [
  "bun.lock",
  "bunfig.toml",
  ".npmrc",
  ".node-version",
  "scripts/verify/ci-preflight.mjs",
  "scripts/verify/ci-build-policy.mjs",
  /(?:^|\/)package\.(?:json|yaml)$/,
  ...FORMAT_INPUTS,
];

const WORKSPACE_FILE = /^(?:apps|packages)\/[^/]+\//;

const ROOT_PROGRAM_FILE =
  /\.(?:[cm]?ts|tsx)$|(?:^|\/)tsconfig[^/]*\.json$|^tooling\/typescript-config\//;

const ROOT_DOCUMENTS = new Set(["README.md", "AGENTS.md", "CLAUDE.md"]);

function isMarkdownDocument(file) {
  return (
    ROOT_DOCUMENTS.has(file) ||
    ((file.startsWith("docs/") || file.startsWith("openspec/")) &&
      path.posix.extname(file) === ".md" &&
      path.posix.normalize(file) === file &&
      !file.includes("\\"))
  );
}

const PRD = "docs/prds/sitestacker-parity/";

// Each list is every repository path the stage's scripts opened when traced
// on 2026-11-18 (Node fs calls and git commands), collapsed to the
// directories they read or list, plus the scripts themselves. Each of these
// stages also runs in the required CI `integrity` or `lint` job.
const STAGE_INPUTS = {
  "verify-ui-suppressions": [
    "scripts/lib/quality-base.mjs",
    "scripts/verify/ui-suppressions.mjs",
    "tooling/eslint-config/lint.mjs",
    "tooling/eslint-config/suppressions.json",
  ],
  "verify-phase25-spec": [
    `${PRD}phase-25-donor-dashboard-depth/`,
    `${PRD}phase-25-donor-dashboard-depth.md`,
    "openspec/changes/add-donor-dashboard-depth/",
  ],
  "verify-phase27-spec": [
    `${PRD}phase-27-donor-development/`,
    `${PRD}phase-27-donor-development.md`,
    "openspec/changes/add-donor-development/",
    "openspec/contracts/",
    "docs/features/donor-development/",
    "scripts/lib/openspec-contracts.mjs",
  ],
  "verify-phase28-spec": [
    `${PRD}phase-28-missionary-workspace-depth/`,
    `${PRD}phase-28-missionary-workspace-depth.md`,
    "openspec/changes/add-missionary-workspace-depth/",
    "openspec/contracts/",
    "docs/features/missionary-workspace-depth/",
    "scripts/lib/openspec-contracts.mjs",
    "scripts/git/environment.mjs",
  ],
  "openspec-validate": ["openspec/"],
  // openspec-delta-compatibility, phase24-authority (which also compares the
  // listings of docs/adr and the sitestacker-parity folder) and phase 29.
  "verify-openspec-deltas": [
    "openspec/",
    PRD,
    "docs/adr/",
    "docs/features/files-documents/",
    "docs/ai/document-authority.md",
    "scripts/lib/openspec-contracts.mjs",
    "scripts/verify/openspec-delta-compatibility.mjs",
    "scripts/verify/phase24-authority.mjs",
  ],
  "verify-oracles": [
    "apps/",
    "packages/",
    "openspec/",
    "docs/adr/",
    "docs/features/",
    "scripts/oracles/",
    "scripts/lib/openspec-contracts.mjs",
  ],
  "verify-down-sql-ownership": [
    "supabase/migrations/",
    "scripts/verify/down-sql-ownership.mjs",
    "scripts/lib/sql-signature.mjs",
  ],
  "verify-migration-expand-only": [
    "supabase/migrations/",
    "scripts/verify/migration-expand-only.mjs",
    "scripts/lib/sql-signature.mjs",
    "scripts/lib/migration-sql.mjs",
    "scripts/lib/migration-lock-state.mjs",
    "scripts/lib/migration-locks.mjs",
  ],
  "verify-migration-file-rules": [
    "supabase/migrations/",
    "scripts/verify/migration-file-rules.mjs",
    "scripts/lib/migration-sql.mjs",
  ],
  "verify-service-role-clients": [
    "apps/",
    "packages/",
    "scripts/",
    "tooling/",
    "docs/security/service-role-client-allowlist.json",
  ],
  "verify-data-boundary": ["apps/", "packages/", "scripts/", ".env.example"],
  "verify-cms-public-sole-entry": [
    "apps/admin/",
    "apps/donor/",
    "packages/",
    "scripts/verify/cms-public-sole-entry.mjs",
  ],
  "verify-message-census": MESSAGE_CENSUS_INPUTS,
  "verify-cms-override-inventory": [
    "apps/",
    "packages/",
    "scripts/cms/",
    "scripts/verify/cms-override-inventory.mjs",
  ],
  // Workspace manifests are shared inputs; the App Router trees are where it
  // finds route handlers, segment config and private capture routes.
  "verify-workspace-contract": [
    /^apps\/[^/]+\/app\//,
    /^apps\/[^/]+\/(?:tsconfig(?:\.[^/]+)?\.json|next\.config\.[cm]?[jt]s)$/,
    "tooling/typescript-config/",
    "docs/guides/architecture/runtime-map.md",
    "docs/maintenance/modernization/pdf-owner-release.json",
    "docs/maintenance/modernization/pdf-package-provenance.json",
    "vendor/react-pdf-packages/",
    "scripts/verify-workspace-contract.mjs",
    "scripts/verify/typescript-toolchain.mjs",
    "scripts/verify/pdf-package-provenance.mjs",
  ],
};

const LINTABLE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

const NON_LINT_RECORDS = new Set([
  "tooling/quality/manual-tests.json",
  "tooling/quality/message-census.json",
  "tooling/quality/module-mock-inventory.json",
  "tooling/quality/program-inventory.json",
  "tooling/quality/supabase-client-inventory.json",
]);

const LINT_CONFIG_INPUTS = [
  "scripts/lib/eslint-policy.mjs",
  "scripts/verify-eslint-config.mjs",
  "oxlint.config.mts",
  "oxfmt.config.mts",
  "tooling/quality/",
  "tooling/eslint-config/",
  "tooling/typescript-config/",
  "bun.lock",
  /(?:^|\/)package\.json$/,
  /(?:^|\/)[^/]*eslint[^/]*\.config\.[cm]?[jt]s$/,
  /(?:^|\/)\.eslintrc(?:\.[^/]+)?$/,
  /(?:^|\/)tsconfig[^/]*\.json$/,
];

const UI_SHARED_WORKSPACE = "packages/ui";
const UI_LINT_INPUT = /(?:\.(?:[cm]?[jt]s|[jt]sx|css)|\/components\.json)$/;

const LINT_DISCOVERY =
  /(?:^|\/)(?:\.(?:git|eslint)ignore|(?:eslint|oxlint)-suppressions\.json)$/iu;

function matchesInput(file, input) {
  if (input instanceof RegExp) {
    return input.test(file);
  }

  return input.endsWith("/") ? file.startsWith(input) : file === input;
}

/** True when any changed path is one of the inputs. */
export function touchesInputs(changedFiles, inputs) {
  return changedFiles.some((file) =>
    inputs.some((input) => matchesInput(file, input)),
  );
}

/**
 * Inputs per scoped stage. The traced stages also take the shared inputs.
 */
function scopedStageInputs() {
  return Object.fromEntries(
    Object.entries(STAGE_INPUTS).map(([id, inputs]) => [
      id,
      [...inputs, ...SHARED_INPUTS],
    ]),
  );
}

function isExistingFile(root, file) {
  try {
    return statSync(path.join(root, file)).isFile();
  } catch {
    return false;
  }
}

/** Groups paths so each formatter command line stays well under OS limits. */
export function formatChunks(files, limit = FORMAT_CHUNK_CHARS) {
  const chunks = [];
  let chunk = [];
  let length = 0;

  for (const file of files) {
    if (chunk.length > 0 && length + 1 + file.length > limit) {
      chunks.push(chunk);
      chunk = [];
      length = 0;
    }

    length += (chunk.length > 0 ? 1 : 0) + file.length;
    chunk.push(file);
  }

  if (chunk.length > 0) {
    chunks.push(chunk);
  }

  return chunks;
}

export function changedUiWorkspaces(changedFiles, workspaces = uiWorkspaces) {
  const changed = workspaces.filter((workspace) =>
    changedFiles.some(
      (file) => file.startsWith(`${workspace}/`) && UI_LINT_INPUT.test(file),
    ),
  );

  return changed.includes(UI_SHARED_WORKSPACE) ? [...workspaces] : changed;
}

function generatedCommentCounts(text) {
  const counts = JSON.parse(text);

  if (
    !counts ||
    typeof counts !== "object" ||
    Array.isArray(counts) ||
    text !== `${JSON.stringify(counts, null, 2)}\n` ||
    !Object.entries(counts).every(
      ([file, count]) =>
        inCommentBanScope(file) && Number.isSafeInteger(count) && count > 0,
    )
  ) {
    return null;
  }

  return counts;
}

function onlyLowersCommentCounts(root, files) {
  try {
    const base = git(root, [
      "merge-base",
      "--all",
      DEFAULT_BASE,
      "HEAD",
    ]).trim();

    if (
      !base ||
      base.includes("\n") ||
      git(root, ["rev-parse", "--is-shallow-repository"]).trim() !== "false"
    ) {
      return false;
    }

    const baseline = path.join(root, commentBaselineFile);

    if (!lstatSync(baseline).isFile()) {
      return false;
    }

    const text = readFileSync(baseline, "utf-8");

    if (
      git(root, ["show", `HEAD:${commentBaselineFile}`]) !== text ||
      git(root, ["show", `:${commentBaselineFile}`]) !== text
    ) {
      return false;
    }

    const before = generatedCommentCounts(
      git(root, ["show", `${base}:${commentBaselineFile}`]),
    );

    const after = generatedCommentCounts(text);

    if (
      !before ||
      !after ||
      Object.keys(before).length !== Object.keys(after).length
    ) {
      return false;
    }

    const changed = Object.keys(before).filter(
      (file) => before[file] !== after[file],
    );

    const modified = new Set(
      git(root, [
        "diff",
        "--no-renames",
        "--diff-filter=M",
        "--name-only",
        "-z",
        base,
        "HEAD",
        "--",
      ]).split("\0"),
    );

    return (
      changed.length > 0 &&
      changed.every(
        (file) =>
          after[file] < before[file] &&
          modified.has(file) &&
          files.has(file) &&
          lstatSync(path.join(root, file)).isFile(),
      )
    );
  } catch {
    return false;
  }
}

function fastLintStage(stage, changedFiles, exists, root) {
  if (touchesInputs(changedFiles, [LINT_DISCOVERY])) {
    return {
      id: stage.id,
      runs: [{ args: ["run", "verify:eslint"] }, { args: ["run", "lint"] }],
    };
  }

  const otherInputs = changedFiles.filter(
    (file) => file !== commentBaselineFile && !NON_LINT_RECORDS.has(file),
  );

  if (touchesInputs(otherInputs, LINT_CONFIG_INPUTS)) {
    return stage;
  }

  const lintable = changedFiles.filter((file) => LINTABLE.test(file));
  const existing = lintable.filter(exists);

  if (
    changedFiles.includes(commentBaselineFile) &&
    !onlyLowersCommentCounts(root, new Set(existing))
  ) {
    return stage;
  }

  const ui = changedUiWorkspaces(changedFiles);

  const nextConfigs = touchesInputs(changedFiles, [/(?:^|\/)turbo\.jsonc?$/])
    ? globSync("apps/*/next.config.{js,mjs,ts,mts}", { cwd: root })
        .map((file) => file.replaceAll("\\", "/"))
        .filter((file) => !lintable.includes(file))
        .sort()
    : [];

  if (lintable.length === 0 && ui.length === 0 && nextConfigs.length === 0) {
    return {
      ...stage,
      runs: [],
      skip: "no changed JavaScript or TypeScript file to lint",
    };
  }

  const files = existing.map((file) => `./${file}`);

  const chunks = formatChunks(files);

  return {
    id: stage.id,
    runs: [
      ...chunks.map((chunk) => ({
        args: ["run", "lint:fast", "--typed", ...chunk],
      })),
      ...formatChunks([
        ...files,
        ...nextConfigs.map((file) => `./${file}`),
      ]).map((chunk) => ({
        command: "node",
        args: ["tooling/quality/eslint-bridge.mjs", "residual-files", ...chunk],
      })),
      ...(lintable.length > 0
        ? [
            {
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
            },
          ]
        : []),
      ...(ui.length > 0 ? [{ args: ["run", "lint:ui", ...ui] }] : []),
    ],
  };
}

export function getFastStages({
  changedFiles,
  root = REPO_ROOT,
  exists = (file) => isExistingFile(root, file),
  typecheckPilot = false,
}) {
  const known = Array.isArray(changedFiles);
  const scopeKnown = known && changedFiles.length > 0;
  const docsOnly = scopeKnown && changedFiles.every(isMarkdownDocument);
  const scoped = scopedStageInputs();
  const skipped = (stage, skip) => ({ ...stage, runs: [], skip });

  return stages
    .values()
    .filter((stage) => !FAST_EXCLUDED.has(stage.id))
    .map((stage) => {
      if (!known) {
        return stage;
      }

      if (
        docsOnly &&
        (stage.id === "verify-typescript-programs" || stage.id === "typecheck")
      ) {
        return skipped(stage, "only Markdown documentation changed");
      }

      if (stage.id in scoped) {
        const inputs = scoped[stage.id];

        if (!scopeKnown || !inputs || touchesInputs(changedFiles, inputs)) {
          return stage;
        }

        return skipped(
          stage,
          "no change to its inputs; required CI runs it on every pull request",
        );
      }

      if (stage.id === "format") {
        if (!scopeKnown || touchesInputs(changedFiles, FORMAT_INPUTS)) {
          return stage;
        }

        const files = changedFiles.filter((file) => exists(file));

        return files.length === 0
          ? skipped(stage, "no changed file to format")
          : {
              id: stage.id,
              runs: formatChunks(files).map((chunk) => ({
                command: "node",
                args: [
                  "tooling/quality/format.mts",
                  "--changed",
                  "--",
                  ...chunk.map((file) => `./${file}`),
                ],
              })),
            };
      }

      if (stage.id === "lint") {
        return scopeKnown
          ? fastLintStage(stage, changedFiles, exists, root)
          : stage;
      }

      if (stage.id === "typecheck") {
        const programs = changedFiles.some(
          (file) => !WORKSPACE_FILE.test(file) && ROOT_PROGRAM_FILE.test(file),
        );

        const compare = programs && typecheckPilot;

        return {
          id: stage.id,
          runs: [
            {
              args: [
                "run",
                "turbo",
                "run",
                stage.id,
                ...(programs ? ["//#typecheck:programs"] : []),
                ...AFFECTED_FILTERS,
                ...(compare ? ["--summarize"] : []),
              ],
              env: { TURBO_SCM_BASE: "origin/develop" },
            },
            ...(compare ? [{ args: ["run", "typecheck:programs"] }] : []),
          ],
        };
      }

      return stage;
    })
    .toArray();
}

export function getPreflightStages({
  full = false,
  branch,
  changedFiles = null,
} = {}) {
  const apps = resolveCompilation({
    event: "pull_request",
    baseBranch: "develop",
    branch,
    changedFiles,
    full,
  });

  return stages.flatMap((stage) => {
    if (stage.id !== "build" || apps.length === BUILD_APPS.length) {
      return [stage];
    }

    return apps.map((app) => ({
      ...stage,
      id: `build-${app}`,
      script: `build:${app}`,
    }));
  });
}

export function parsePreflightArgs(argv) {
  let fast = false;
  let full = false;
  let only = null;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];

    if (argument === "--fast") {
      fast = true;
    } else if (argument === "--full") {
      full = true;
    } else if (argument === "--only") {
      const value = argv[index + 1];

      if (!value || value.startsWith("--")) {
        throw new Error(USAGE);
      }

      only = value;
      index += 1;
    } else {
      throw new Error(USAGE);
    }
  }

  if (fast && full) {
    throw new Error(USAGE);
  }

  return { profile: fast ? "fast" : "full", full, only };
}

export function selectStages(selected, only) {
  if (!only) {
    return selected;
  }

  const match = selected.filter((stage) => stage.id === only);

  if (match.length === 0) {
    throw new Error(
      `Unknown stage "${only}". Stages in this profile: ${selected
        .map((stage) => stage.id)
        .join(", ")}`,
    );
  }

  return match;
}

/** The exact command that repeats one stage, scope and environment included. */
export function rerunCommand(stage, profile, full = false) {
  if (stage.script && !stage.env) {
    return `bun run ${stage.script}`;
  }

  const flags = [
    ...(profile === "fast" ? ["--fast"] : []),
    ...(full ? ["--full"] : []),
    "--only",
    stage.id,
  ];

  return `bun run ci:preflight -- ${flags.join(" ")}`;
}

function lastLines(text, count = TAIL_LINES) {
  const lines = String(text ?? "")
    .replaceAll(/\r\n?/g, "\n")
    .split("\n");

  while (lines.length > 0 && lines.at(-1).trim() === "") {
    lines.pop();
  }

  return lines.slice(-count);
}

export function failureLines({
  stage,
  profile,
  full = false,
  exit,
  error,
  tail,
}) {
  const shown = lastLines(tail);

  return [
    `==> FAIL ${stage.id} (${error || `exit ${exit ?? "unknown"}`})`,
    `==> Re-run this stage alone: ${rerunCommand(stage, profile, full)}`,
    `==> Last ${shown.length} lines of ${stage.id}:`,
    ...shown,
    `==> The ${profile} profile stopped at ${stage.id}; later stages did not run.`,
  ];
}

/**
 * The closing lines of a run that did not fail. `ran` and `skipped` count
 * stages separately; `onlySkipped` is the stage `--only` selected when the
 * profile skipped it, which is reported as not run, never as passed.
 */
export function completionLines({
  profile,
  ran,
  skipped = 0,
  seconds,
  only,
  onlySkipped,
}) {
  if (only && onlySkipped) {
    return [
      `==> ${only} did not run (${onlySkipped.skip}); nothing was checked. Run it alone with: ${rerunCommand(onlySkipped, profile)}`,
    ];
  }

  if (only) {
    return [
      `==> PASS ${only} (only this stage ran; this is not a complete ${profile} profile)`,
    ];
  }

  if (profile === "full") {
    return [
      `==> Full profile: all ${ran} stages passed in ${seconds}s`,
      FULL_PASS_LINE,
    ];
  }

  return [
    `==> PASS fast pre-push profile: ${ran} stages ran and ${skipped} were skipped, in ${seconds}s. Required CI runs what this profile leaves out: the whole-repository lint, skills:verify, verify:eslint, verify:comments and verify:supabase-client-inventory on every pull request, the build when the change calls for one, and the whole unit and acceptance suites and the oracle laws in the merge queue; the local checks before a handback are in docs/ai/rules/general.md (CI gate)`,
  ];
}

export function stagePassLine(id, milliseconds) {
  return `==> PASS ${id} (${(milliseconds / 1000).toFixed(1)}s)`;
}

export function runTeed(
  args,
  env,
  {
    command = "bun",
    spawnProcess = spawn,
    stdout = process.stdout,
    stderr = process.stderr,
    exitDrainIdleMs = 150,
    exitDrainMaxMs = 1000,
  } = {},
) {
  return new Promise((resolve) => {
    let tail = "";
    let settled = false;
    let exited = false;
    let exitStatus = null;
    let idleTimer = null;
    let maxTimer = null;

    const clearTimers = () => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }

      if (maxTimer !== null) {
        clearTimeout(maxTimer);
        maxTimer = null;
      }
    };

    let child;

    const finish = (result, destroyStreams = false) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimers();

      if (destroyStreams) {
        child?.stdout?.destroy();
        child?.stderr?.destroy();
      }

      resolve(result);
    };

    const scheduleIdleDrain = () => {
      if (settled || !exited) {
        return;
      }

      if (idleTimer !== null) {
        clearTimeout(idleTimer);
      }

      idleTimer = setTimeout(() => {
        finish({ status: exitStatus, tail }, true);
      }, exitDrainIdleMs);
    };

    const keep = (chunk) => {
      tail = (tail + chunk.toString()).slice(-64 * 1024);
      scheduleIdleDrain();
    };

    try {
      child = spawnProcess(command, args, {
        cwd: REPO_ROOT,
        env,
        stdio: ["inherit", "pipe", "pipe"],
        shell: false,
      });
    } catch (error) {
      finish({ status: null, error: error.message, tail });

      return;
    }

    child.stdout?.on("data", (chunk) => {
      if (settled) {
        return;
      }

      stdout.write(chunk);
      keep(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      if (settled) {
        return;
      }

      stderr.write(chunk);
      keep(chunk);
    });
    child.on("error", (error) =>
      finish({ status: null, error: error.message, tail }, true),
    );
    child.on("exit", (status) => {
      if (settled) {
        return;
      }

      exited = true;
      exitStatus = status;
      scheduleIdleDrain();
      maxTimer = setTimeout(() => {
        finish({ status: exitStatus, tail }, true);
      }, exitDrainMaxMs);
    });
    child.on("close", (status) => finish({ status, tail }));
  });
}

/** Runs one stage: "passed", "skipped" or "failed". */
async function runStage(stage, { profile, full, samples }) {
  console.log(`==> CI preflight: ${stage.id}`);

  if (stage.skip) {
    console.log(`==> SKIP ${stage.id} (${stage.skip})`);

    return "skipped";
  }

  const started = Date.now();
  const runs = stage.runs ?? [{ args: ["run", stage.script] }];

  const pilot =
    samples &&
    stage.id === "typecheck" &&
    runs.length === 2 &&
    runs[1].args[1] === "typecheck:programs";

  for (const run of runs) {
    const env = { ...process.env, ...stage.env, ...run.env };
    const start = pilot ? Date.now() : 0;
    const observe = pilot && run === runs[0];
    const result = await runTeed(run.args, env, { command: run.command });

    if (pilot) {
      samples.push({
        ms: Date.now() - start,
        tail: observe ? result.tail : undefined,
      });
    }

    if (result.error || result.status !== 0) {
      for (const line of failureLines({
        stage,
        profile,
        full,
        exit: result.status,
        error: result.error,
        tail: result.tail,
      })) {
        console.error(line);
      }

      return "failed";
    }
  }

  console.log(stagePassLine(stage.id, Date.now() - started));

  return "passed";
}

function describeChanges(changedFiles) {
  if (!Array.isArray(changedFiles)) {
    return "branch diff unknown (no origin/develop?): checking the whole repository";
  }

  return changedFiles.length === 0
    ? "no change against origin/develop: every scoped stage runs"
    : `${changedFiles.length} changed files against origin/develop, working tree included`;
}

async function main() {
  const preflightStart = Date.now();
  const { profile, full, only } = parsePreflightArgs(process.argv.slice(2));
  const changedFiles = readCompilationChanges({ includeWorkingTree: true });

  const typecheckPilot =
    profile === "fast" && process.env.CORE_TYPECHECK_PILOT === "1";

  let selected;

  if (profile === "fast") {
    console.log(
      "==> Profile: fast pre-push checks (the full preflight is `bun run ci:preflight`)",
    );
    console.log(`Scope: ${describeChanges(changedFiles)}`);
    selected = getFastStages({ changedFiles, typecheckPilot });
  } else {
    console.log(`==> Profile: full${full ? ", every app compiled" : ""}`);

    const branch = execFileSync("git", ["branch", "--show-current"], {
      cwd: REPO_ROOT,
      encoding: "utf-8",
    }).trim();

    selected = getPreflightStages({ full, branch, changedFiles });
    console.log(
      `Compilation: ${
        selected
          .filter((stage) => stage.id.startsWith("build"))
          .map((stage) => stage.script)
          .join(", ") || "not requested for routine development"
      }`,
    );
  }

  selected = selectStages(selected, only);

  const samples = typecheckPilot ? [] : null;

  const started = Date.now();
  const outcomes = [];

  for (const stage of selected) {
    const outcome = await runStage(stage, { profile, full, samples });

    if (outcome === "failed") {
      return 1;
    }

    outcomes.push(outcome);
  }

  if (samples?.length === 2) {
    reportTypecheckPilot(samples, AFFECTED_FILTERS, preflightStart, only);
  }

  for (const line of completionLines({
    profile,
    ran: outcomes.filter((outcome) => outcome === "passed").length,
    skipped: outcomes.filter((outcome) => outcome === "skipped").length,
    seconds: Math.round((Date.now() - started) / 1000),
    only,
    onlySkipped: only && selected[0]?.skip ? selected[0] : undefined,
  })) {
    console.log(line);
  }

  return 0;
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
