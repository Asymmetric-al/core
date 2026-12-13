#!/usr/bin/env node
/**
 * Vendor selected ecosystem skills from their install targets into `docs/ai/skills/`
 * so they remain the canonical source mirrored by `skills:sync`.
 *
 * Workflow:
 * 1. Refresh the upstream source (e.g. Skills CLI or vendor installer)
 * 2. `bun run skills:refresh-upstream`
 * 3. Re-apply any repo-specific notes or references if the refresh overwrote them
 * 4. `bun run skills:sync` && `bun run skills:verify`
 */
import { spawnSync } from "node:child_process";
import { formatSource, SourceFormatError } from "./lib/format-source.mts";
import { createHash } from "node:crypto";
import {
  applyManagedSkillCompatibility,
  assertRegularSkillEntrypoint,
  ensureExplicitOnlyNativePolicy,
  formatManagedSkillOutput,
} from "./lib/managed-skill-compatibility.mjs";
import {
  access,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertReviewedSkillFileModes } from "./lib/skill-file-modes.mjs";
import {
  annotateSecretScannerMentions,
  SECRET_SCANNER_SKIP_SUFFIXES,
} from "./lib/skill-scanner-annotations.mjs";
import {
  SECURITY_AUDIT_REVIEWED_COMMIT,
  SECURITY_AUDIT_FILES,
  SECURITY_AUDIT_CORE_OVERLAY,
  assertSecurityAuditSource,
} from "./lib/security-audit-source.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const canonicalRoot = path.join(repoRoot, "docs", "ai", "skills");
const skillsLockPath = path.join(repoRoot, "skills-lock.json");

const lastReviewed =
  process.env.SKILLS_REFRESH_DATE?.trim() ||
  new Date().toISOString().slice(0, 10);

const SAFE_CANONICAL_SKILL_DIR_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CORE_OVERLAY_START = "<!-- CORE-OVERLAY-START -->";
const CORE_OVERLAY_END = "<!-- CORE-OVERLAY-END -->";
const ASK_MATT_MAIN_FLOW_HEADING = "## The main flow: idea → ship";
const ASK_MATT_MAIN_FLOW_STEP_TWO = "2. **Branch";

const GRILL_UPSTREAM_DESCRIPTION =
  "description: Use when starting or reviewing a complex implementation where the user wants an agent to interrogate the plan against docs/source evidence, surface unknown unknowns, and avoid rushing into build mode. Combines docs-grounded grilling with a map-vs-territory unknowns pass.";

const GRILL_CORE_DESCRIPTION =
  "description: Use only when the user explicitly invokes grill-for-unknowns or asks for a map-vs-territory unknowns pass, blindspot discovery, unknown-known prototypes, or a subagent launch packet before implementation.";

const GRILL_REVIEWED_VERSION = "0.1.3";
const MATT_POCOCK_LINEAGE_COMMIT = "391a2701dd948f94f56a39f7533f8eea9a859c87";

const emilKowalskiSkillNames = [
  "animate",
  "animate-expo",
  "animation-vocabulary",
  "apple-design",
  "ask-sonner",
  "break-ui",
  "emil-design-eng",
  "emil-prototype",
  "improve-animations",
  "learn-taste",
  "mobile-native",
  "pick-ui-library",
  "review-animations",
  "write-swift",
];

const EMIL_EXPLICIT_ONLY_SKILLS = new Set([
  "animate",
  "animate-expo",
  "break-ui",
  "emil-prototype",
  "learn-taste",
  "mobile-native",
  "pick-ui-library",
  "review-animations",
  "write-swift",
]);

const ASK_SONNER_UPSTREAM_TOASTER_IMPORT =
  'import { Toaster } from "sonner"; // once, in layout';

const ASK_SONNER_CORE_TOASTER_IMPORT =
  'import { Toaster } from "@asym/ui/components/shadcn/sonner"; // already mounted in Core layouts';

const emilKowalskiSources = emilKowalskiSkillNames.map((skillName) => ({
  sourceGroup: "emilkowalski/skills",
  skillName,
  from: path.join(repoRoot, ".agents", "skills", skillName),
  preserve: ["references/upstream.md", "references/LICENSE.md"],
}));

const jakubKrehelSkillNames = [
  "better-accessibility",
  "better-colors",
  "better-interface",
  "better-layout",
  "better-typography",
  "better-ui",
  "better-writing",
  "interface-review",
];

const jakubKrehelSources = jakubKrehelSkillNames.map((skillName) => ({
  sourceGroup: "jakubkrehel/skills",
  skillName,
  from: path.join(repoRoot, ".agents", "skills", skillName),
  preserve: ["references/upstream.md", "references/LICENSE.md"],
}));

// Removed redesign-existing-projects is a retained snapshot, never a refresh input.
const tasteSkillNames = ["design-taste-frontend"];

const tasteSkillSources = tasteSkillNames.map((skillName) => ({
  sourceGroup: "leonxlnx/taste-skill",
  skillName,
  from: path.join(repoRoot, ".agents", "skills", skillName),
  preserve: ["references/upstream.md", "references/LICENSE.md"],
}));

const upstreamSources = [
  {
    sourceGroup: "supabase/agent-skills",
    skillName: "supabase",
    from: path.join(repoRoot, ".agents", "skills", "supabase"),
    preserve: ["references/upstream.md", "references/UPSTREAM-LICENSE"],
  },
  {
    sourceGroup: "supabase/agent-skills",
    skillName: "supabase-postgres-best-practices",
    from: path.join(
      repoRoot,
      ".agents",
      "skills",
      "supabase-postgres-best-practices",
    ),
    preserve: ["references/upstream.md", "references/UPSTREAM-LICENSE"],
  },
  {
    sourceGroup: "animations.dev",
    skillName: "emil-design-engineering",
    from: path.join(
      process.env.HOME ?? "",
      ".cursor",
      "skills",
      "emil-design-engineering",
    ),
    preserve: ["references/upstream.md"],
  },
  {
    sourceGroup: "anthonyshew/dotfiles",
    skillName: "npm-deps-cleanup",
    from: path.join(repoRoot, ".agents", "skills", "npm-deps-cleanup"),
    preserve: ["references/upstream.md"],
  },
  {
    sourceGroup: "nicobailon/grill-for-unknowns",
    skillName: "grill-for-unknowns",
    from: path.join(repoRoot, ".agents", "skills", "grill-for-unknowns"),
    preserve: ["references/upstream.md"],
  },
  {
    sourceGroup: "anthropics/skills",
    skillName: "frontend-design",
    from: path.join(repoRoot, ".agents", "skills", "frontend-design"),
    preserve: ["references/upstream.md", "references/LICENSE.md"],
  },
  {
    sourceGroup: "mattpocock/skills",
    skillName: "ask-matt",
    from: path.join(repoRoot, ".agents", "skills", "ask-matt"),
    preserve: ["references/upstream.md", "references/LICENSE.md"],
  },
  {
    sourceGroup: "obra/superpowers",
    skillName: "test-driven-development",
    from: path.join(repoRoot, ".agents", "skills", "test-driven-development"),
    preserve: ["references/upstream.md", "references/LICENSE.md"],
  },
  ...emilKowalskiSources,
  ...jakubKrehelSources,
  ...tasteSkillSources,
];

const openspecSkillNames = [
  "openspec",
  "openspec-explore",
  "openspec-propose",
  "openspec-update-change",
  "openspec-apply-change",
  "openspec-verify-change",
  "openspec-sync-specs",
  "openspec-archive-change",
];

const cursorTeamKitSkillNames = [
  "check-compiler-errors",
  "control-cli",
  "control-ui",
  "deslop",
  "fix-ci",
  "fix-merge-conflicts",
  "get-pr-comments",
  "loop-on-ci",
  "make-pr-easy-to-review",
  "new-branch-and-pr",
  "pr-review-canvas",
  "review-and-ship",
  "run-smoke-tests",
  "thermo-nuclear-code-quality-review",
  "verify-this",
  "weekly-review",
  "what-did-i-get-done",
  "workflow-from-chats",
];

/**
 * Repo-local vendored skills refreshed directly from GitHub (shallow clone),
 * unlike `upstreamSources`, which copy from local install targets.
 * Keep `emilkowalski/skills` on `upstreamSources`: that path hashes clone
 * `SKILL.md` bytes for the lockfile. `prepareGithubSkillRefresh()` hashes
 * staging after overlay restore and must not become the Emil lock source.
 */
const githubUpstreamGroups = [
  {
    name: "Cloudflare Security Audit",
    repo: "https://github.com/cloudflare/security-audit-skill.git",
    source: "cloudflare/security-audit-skill",
    sourceUrl: "https://github.com/cloudflare/security-audit-skill",
    ref: SECURITY_AUDIT_REVIEWED_COMMIT,
    reviewedCommit: SECURITY_AUDIT_REVIEWED_COMMIT,
    sourceRoot: "skills",
    skillNames: ["security-audit"],
    defaultCoreOverlay: SECURITY_AUDIT_CORE_OVERLAY,
    refreshCommand: "bun run skills:refresh-security-audit",
    license: "MIT; copyright 2025-2026 Cloudflare, Inc.",
    reviewedSourceFiles: SECURITY_AUDIT_FILES,
    lockSkillPath() {
      return "skills/security-audit/SKILL.md";
    },
    upstreamPath() {
      return "skills/security-audit/";
    },
    sourceUrlForSkill() {
      return (
        "https://github.com/cloudflare/security-audit-skill/tree/" +
        SECURITY_AUDIT_REVIEWED_COMMIT +
        "/skills/security-audit"
      );
    },
    skillExtraCopies: {
      "security-audit": [{ from: "LICENSE", to: "references/LICENSE.md" }],
    },
  },
  {
    name: "Cursor Team Kit",
    repo: "https://github.com/cursor/plugins.git",
    source: "cursor/plugins",
    sourceUrl: "https://github.com/cursor/plugins",
    ref: "main",
    sourceRoot: "cursor-team-kit/skills",
    skillNames: cursorTeamKitSkillNames,
    lockSkillPath(skillName) {
      return `cursor-team-kit/skills/${skillName}/SKILL.md`;
    },
    upstreamPath(skillName) {
      return `cursor-team-kit/skills/${skillName}/`;
    },
    sourceUrlForSkill(skillName) {
      return `https://github.com/cursor/plugins/tree/main/cursor-team-kit/skills/${skillName}`;
    },
    extraCopies: [
      {
        from: "cursor-team-kit/agents/ci-watcher.md",
        to: ".cursor/agents/ci-watcher.md",
      },
      {
        from: "cursor-team-kit/agents/thermo-nuclear-code-quality-review.md",
        to: ".cursor/agents/thermo-nuclear-code-quality-review.md",
      },
    ],
  },
  {
    name: "Babysitter Cursor",
    repo: "https://github.com/a5c-ai/babysitter-cursor.git",
    source: "a5c-ai/babysitter-cursor",
    sourceUrl: "https://github.com/a5c-ai/babysitter-cursor",
    ref: "main",
    sourceRoot: "skills",
    skillNames: ["babysit"],
    lockSkillPath() {
      return "skills/babysit/SKILL.md";
    },
    upstreamPath(skillName) {
      return `skills/${skillName}/`;
    },
    sourceUrlForSkill(skillName) {
      return `https://github.com/a5c-ai/babysitter-cursor/tree/main/skills/${skillName}`;
    },
    skillExtraCopies: {
      babysit: [
        {
          from: "versions.json",
          to: "versions.json",
        },
      ],
    },
  },
  {
    name: "OpenSpec",
    repo: "https://github.com/Fission-AI/OpenSpec.git",
    source: "Fission-AI/OpenSpec",
    sourceUrl: "https://github.com/Fission-AI/OpenSpec",
    ref: "@fission-ai/openspec@2.3.0",
    reviewedCommit: "1cd87c4e811dbfe6f3bd380fe111aafa2fee017e",
    refreshCommand:
      "node scripts/refresh-upstream-skills.mjs --only=Fission-AI/OpenSpec",
    sourceRoot: "skills",
    skillNames: openspecSkillNames,
    lockSkillPath(skillName) {
      return `skills/${skillName}/SKILL.md`;
    },
    upstreamPath(skillName) {
      return `skills/${skillName}/`;
    },
    sourceUrlForSkill(skillName) {
      return `https://github.com/Fission-AI/OpenSpec/tree/${this.reviewedCommit}/skills/${skillName}`;
    },
    skillExtraCopies: Object.fromEntries(
      openspecSkillNames.map((skillName) => [
        skillName,
        [{ from: "LICENSE", to: "references/LICENSE.md" }],
      ]),
    ),
  },
];

// Upstream loads babysit for any request that mentions a workflow, a loop or
// orchestration, then requires its SDK for every task. Core keeps it
// explicit-only in every client (AL-2715).
const BABYSIT_UPSTREAM_DESCRIPTION =
  "description: Execute via @babysitter. Use this skill when asked to babysit a task, do anything that is structured process-driven (even a loop) or whenever it is called explicitly. (babysit, babysitter, with a process, orchestrate, orchestrate a run, workflow, loop until, etc.)";

const BABYSIT_CORE_DISCOVERY =
  "description: Run a task through the Babysitter SDK run loop (@babysitter). Use only when the user explicitly invokes /babysit or explicitly asks to babysit a task with Babysitter.\ndisable-model-invocation: true";

const BABYSIT_UPSTREAM_DEPENDENCY_BLOCK = `Read the SDK version from \`versions.json\` to ensure version compatibility:

\`\`\`bash
SDK_VERSION=$(node -e "try{console.log(JSON.parse(require('fs').readFileSync('\${CURSOR_PLUGIN_ROOT}/versions.json','utf8')).sdkVersion||'latest')}catch{console.log('latest')}")
npm i -g @a5c-ai/babysitter-sdk@$SDK_VERSION || npm i -g @a5c-ai/babysitter-sdk@latest

if command -v babysitter >/dev/null 2>&1 && babysitter --version >/dev/null 2>&1; then
  CLI="babysitter"
else
  CLI="npm exec --yes --package @a5c-ai/babysitter-sdk@$SDK_VERSION -- babysitter"
fi
\`\`\`

If the pinned version fails to install (e.g. not yet published), the fallback installs \`latest\`.

If a stale or broken global shim fails with \`MODULE_NOT_FOUND\`, repair it with \`npm rm -g @a5c-ai/babysitter @a5c-ai/babysitter-sdk && npm i -g @a5c-ai/babysitter-sdk@$SDK_VERSION\`, then re-run \`babysitter --version\`.`;

const BABYSIT_CORE_DEPENDENCY_BLOCK = `Resolve the repository root and read the reviewed SDK version from
\`docs/ai/skills/babysit/versions.json\`. Stop immediately if the repository root
or an exact package version cannot be resolved:

\`\`\`bash
REPO_ROOT=$(git rev-parse --show-toplevel) || exit 1
SDK_VERSION=$(
  node -e '
const fs = require("node:fs");
const path = require("node:path");

const versionsPath = path.join(
  process.argv[1],
  "docs/ai/skills/babysit/versions.json",
);
const exactVersionPattern = /^(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$/;

try {
  const versions = JSON.parse(fs.readFileSync(versionsPath, "utf8"));
  const sdkVersion = versions.sdkVersion;

  if (typeof sdkVersion !== "string" || !exactVersionPattern.test(sdkVersion)) {
    throw new Error("sdkVersion must be a nonempty exact package version");
  }

  process.stdout.write(sdkVersion);
} catch (error) {
  console.error(\`Unable to resolve the pinned Babysitter SDK version: \${error.message}\`);
  process.exit(1);
}
' "$REPO_ROOT"
) || exit 1

CLI="npm exec --yes --package @a5c-ai/babysitter-sdk@$SDK_VERSION -- babysitter"
\`\`\``;

const BABYSIT_UPSTREAM_INSTRUCTIONS_BLOCK = `Run the following command to get full instructions:

\`\`\`bash
$CLI instructions:babysit-skill --harness cursor --interactive
\`\`\`

For non-interactive mode (running with \`-p\` flag or no AskUserQuestion tool):

\`\`\`bash
$CLI instructions:babysit-skill --harness cursor --no-interactive
\`\`\`

Follow the instructions returned by the command above to orchestrate the run.`;

const BABYSIT_CORE_INSTRUCTIONS_BLOCK = `Run the non-interactive Cursor harness instructions so they can be reconciled
with the Core overlay's in-turn loop:

\`\`\`bash
$CLI instructions:babysit-skill --harness cursor --no-interactive
\`\`\`

Follow the returned instructions only where they do not conflict with this
file's Core overlay. In Cursor, keep driving \`$CLI run:iterate\` in this same
turn; do not switch to interactive mode or rely on a Stop hook.`;

const POST_REFRESH_REPLACEMENTS = [
  {
    skillName: "babysit",
    relativePath: "SKILL.md",
    search: BABYSIT_UPSTREAM_DEPENDENCY_BLOCK,
    replace: BABYSIT_CORE_DEPENDENCY_BLOCK,
    required: true,
  },
  {
    skillName: "babysit",
    relativePath: "SKILL.md",
    search: BABYSIT_UPSTREAM_INSTRUCTIONS_BLOCK,
    replace: BABYSIT_CORE_INSTRUCTIONS_BLOCK,
    required: true,
  },
  {
    skillName: "babysit",
    relativePath: "SKILL.md",
    search: BABYSIT_UPSTREAM_DESCRIPTION,
    replace: BABYSIT_CORE_DISCOVERY,
    required: true,
  },
  {
    skillName: "animation-vocabulary",
    relativePath: "SKILL.md",
    search:
      "```\n**Stagger** — Animate several items one after another with a small delay between each, creating a cascade.",
    replace:
      "```text\n**Stagger** — Animate several items one after another with a small delay between each, creating a cascade.",
    required: true,
  },
  {
    skillName: "animation-vocabulary",
    relativePath: "SKILL.md",
    search:
      "```\n**Origin-aware animation** — An element animates out of its trigger, like a popover growing from the button that opened it instead of from its own center which is the default in CSS.",
    replace:
      "```text\n**Origin-aware animation** — An element animates out of its trigger, like a popover growing from the button that opened it instead of from its own center which is the default in CSS.",
    required: true,
  },
  {
    skillName: "animation-vocabulary",
    relativePath: "SKILL.md",
    search:
      "```\n**Morph** — One shape smoothly turns into another shape, e.g. Dynamic Island.",
    replace:
      "```text\n**Morph** — One shape smoothly turns into another shape, e.g. Dynamic Island.",
    required: true,
  },
  {
    skillName: "animation-vocabulary",
    relativePath: "SKILL.md",
    search:
      "```\n**Rubber-banding** — Resistance and snap-back when you drag past a boundary (the iOS overscroll feel).",
    replace:
      "```text\n**Rubber-banding** — Resistance and snap-back when you drag past a boundary (the iOS overscroll feel).",
    required: true,
  },
  {
    skillName: "apple-design",
    relativePath: "SKILL.md",
    search:
      "```\nrelativeVelocity = gestureVelocity / (targetValue − currentValue)\n```",
    replace:
      "```text\nrelativeVelocity = gestureVelocity / (targetValue − currentValue)\n```",
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "SKILL.md",
    search: GRILL_UPSTREAM_DESCRIPTION,
    replace: GRILL_CORE_DESCRIPTION,
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "SKILL.md",
    search: "license: MIT\nmetadata:",
    replace: "license: MIT\ndisable-model-invocation: true\nmetadata:",
    required: true,
  },
  {
    skillName: "frontend-design",
    relativePath: "SKILL.md",
    search: "license: Complete terms in LICENSE.txt\n---",
    replace:
      "license: Complete terms in LICENSE.txt\ndisable-model-invocation: true\n---",
    required: true,
  },
  {
    skillName: "ask-matt",
    relativePath: "SKILL.md",
    search:
      "- **`/writing-for-agents`** is the reference for writing documents agents consume: skills, AGENTS.md, pointed-at docs.",
    replace:
      "- **`/writing-great-skills`** is the kept snapshot for writing documents agents consume: skills, AGENTS.md, pointed-at docs. Upstream renamed this to writing-for-agents; Core does not vendor that successor.",
    required: true,
  },
  {
    skillName: "redesign-existing-projects",
    relativePath: "SKILL.md",
    search:
      "description: Upgrades existing websites and apps to premium quality. Audits current design, identifies generic AI patterns, and applies high-end design standards without breaking functionality. Works with any CSS framework or vanilla CSS.\n---",
    replace:
      "description: Upgrades existing websites and apps to premium quality. Audits current design, identifies generic AI patterns, and applies high-end design standards without breaking functionality. Works with any CSS framework or vanilla CSS.\ndisable-model-invocation: true\n---",
    required: true,
  },
  {
    skillName: "interface-review",
    relativePath: "SKILL.md",
    search: "name: interface-review\ndescription:",
    replace:
      "name: interface-review\ndisable-model-invocation: true\ndescription:",
    required: true,
  },
  {
    skillName: "test-driven-development",
    relativePath: "SKILL.md",
    search: "name: test-driven-development\ndescription:",
    replace:
      "name: test-driven-development\ndisable-model-invocation: true\ndescription:",
    required: true,
  },
  {
    skillName: "test-driven-development",
    relativePath: "SKILL.md",
    search:
      "description: Use when implementing any feature or bugfix, before writing implementation code",
    replace:
      "description: Use only when the user explicitly invokes obra test-driven-development for iron-law examples. Core TDD is docs/ai/skills/tdd/SKILL.md. Do not use this for docs-only, formatting-only, or generated-mirror changes.",
    required: true,
  },
  {
    skillName: "better-ui",
    relativePath: "SKILL.md",
    search: "name: better-ui\ndescription:",
    replace: "name: better-ui\ndisable-model-invocation: true\ndescription:",
    required: true,
  },
  {
    skillName: "better-colors",
    relativePath: "SKILL.md",
    search: "name: better-colors\ndescription:",
    replace:
      "name: better-colors\ndisable-model-invocation: true\ndescription:",
    required: true,
  },
  {
    skillName: "better-layout",
    relativePath: "SKILL.md",
    search: "name: better-layout\ndescription:",
    replace:
      "name: better-layout\ndisable-model-invocation: true\ndescription:",
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "README.md",
    search:
      "`grill-for-unknowns` is an agent skill — usable with Hermes, Claude Code, and Codex — for getting an agent and user to a shared understanding before complex implementation work begins.",
    replace:
      "`grill-for-unknowns` is an agent skill — usable with Hermes and, in Core, Codex, Cursor, and Claude Code — for getting an agent and user to a shared understanding before complex implementation work begins.",
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "README.md",
    search:
      "This skill inlines the grilling loop and the domain-modeling rules, so it works dropped into any agent — Hermes, Claude Code, or Codex.",
    replace:
      "This skill inlines the grilling loop and the domain-modeling rules, so it works dropped into any agent — Hermes, Codex, Cursor, or Claude Code.",
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "README.md",
    search:
      "https://github.com/mattpocock/skills/blob/main/skills/engineering/grill-with-docs/SKILL.md",
    replace: `https://github.com/mattpocock/skills/blob/${MATT_POCOCK_LINEAGE_COMMIT}/skills/engineering/grill-with-docs/SKILL.md`,
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "README.md",
    search:
      "https://github.com/mattpocock/skills/tree/main/skills/engineering/domain-modeling",
    replace: `https://github.com/mattpocock/skills/tree/${MATT_POCOCK_LINEAGE_COMMIT}/skills/engineering/domain-modeling`,
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "README.md",
    search:
      "https://github.com/mattpocock/skills/blob/main/skills/productivity/grilling/SKILL.md",
    replace: `https://github.com/mattpocock/skills/blob/${MATT_POCOCK_LINEAGE_COMMIT}/skills/productivity/grilling/SKILL.md`,
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "README.md",
    search: [
      "grill-for-unknowns/",
      "├── SKILL.md",
      "├── README.md",
      "├── references/",
      "│   ├── upstream-lineage.md",
      "│   └── domain-modeling-add-on.md",
      "└── templates/",
    ].join("\n"),
    replace: [
      "grill-for-unknowns/",
      "├── SKILL.md",
      "├── README.md",
      "├── LICENSE",
      "├── references/",
      "│   ├── domain-modeling-add-on.md",
      "│   ├── upstream-lineage.md",
      "│   └── upstream.md",
      "└── templates/",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "references/upstream-lineage.md",
    search: [
      'This skill adapts three upstream Matt Pocock skills plus Thariq\'s "Finding Your Unknowns" article into a single agent skill.',
      "",
      "## Source skills",
    ].join("\n"),
    replace: [
      'This skill adapts three upstream Matt Pocock skills plus Thariq\'s "Finding Your Unknowns" article into a single agent skill.',
      "",
      "The Matt Pocock links below are pinned to commit",
      `\`${MATT_POCOCK_LINEAGE_COMMIT}\`, independently verified as the`,
      "`main` head at the reviewed Nico Bailon package commit timestamp. Core's",
      "canonical `grill-with-docs`, `grilling`, and `domain-modeling` copies and their",
      "lock hashes remain the local source of truth.",
      "",
      "## Source skills",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "references/upstream-lineage.md",
    search:
      "https://github.com/mattpocock/skills/blob/main/skills/engineering/grill-with-docs/SKILL.md",
    replace: `https://github.com/mattpocock/skills/blob/${MATT_POCOCK_LINEAGE_COMMIT}/skills/engineering/grill-with-docs/SKILL.md`,
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "references/upstream-lineage.md",
    search:
      "https://github.com/mattpocock/skills/blob/main/skills/productivity/grilling/SKILL.md",
    replace: `https://github.com/mattpocock/skills/blob/${MATT_POCOCK_LINEAGE_COMMIT}/skills/productivity/grilling/SKILL.md`,
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "references/upstream-lineage.md",
    search:
      "https://github.com/mattpocock/skills/tree/main/skills/engineering/domain-modeling",
    replace: `https://github.com/mattpocock/skills/tree/${MATT_POCOCK_LINEAGE_COMMIT}/skills/engineering/domain-modeling`,
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "references/domain-modeling-add-on.md",
    search:
      "Use this when a grill-for-unknowns session reveals fuzzy terminology, overloaded concepts, or durable architectural/product decisions.",
    replace: [
      "Use this when a grill-for-unknowns session reveals fuzzy terminology, overloaded concepts, or durable architectural/product decisions.",
      "",
      "## Triggers",
      "",
      "- A grill reveals ambiguous, conflicting, or overloaded domain terms.",
      "- A material decision is hard to reverse, surprising without context, and",
      "  represents a real trade-off.",
      "- Do not create domain files merely because the templates exist.",
      "",
      "## Workflow",
      "",
      "1. Inspect the repository's existing language, context maps, and ADR location",
      "   before proposing new files or terms.",
      "2. Challenge ambiguous language during the grill and select one canonical term",
      "   only when the evidence and user decision support it.",
      "3. Create or update `CONTEXT.md` lazily for durable domain language, using the",
      "   format below and the bundled template only when it fits the repository.",
      "4. Offer an ADR only when all three ADR criteria below are satisfied, then use",
      "   the repository's existing format and numbering convention.",
      "5. Verify that recorded terms and decisions match current source evidence and",
      "   the user's confirmed understanding.",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "references/domain-modeling-add-on.md",
    search: "- Non-obvious rejected alternative.",
    replace: [
      "- Non-obvious rejected alternative.",
      "",
      "## Checklist",
      "",
      "- [ ] The trigger is a real terminology or durable-decision need, not template",
      "      availability.",
      "- [ ] Existing repository language and documentation were inspected first.",
      "- [ ] Each recorded term is canonical, concise, and supported by evidence.",
      "- [ ] Files were created or changed lazily in the repository's established",
      "      locations and formats.",
      "- [ ] Every ADR satisfies all three criteria and records the real trade-off.",
      "- [ ] The resulting domain model was checked against source evidence and the",
      "      user's confirmed decision.",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "templates/grill-session.md",
    search: [
      "# Docs-Unknowns Grill Session Template",
      "",
      "Use this as the working document for a planning/interview session.",
    ].join("\n"),
    replace: [
      "# Docs-Unknowns Grill Session Template",
      "",
      "Use this as the working document for a planning/interview session.",
      "",
      "## Triggers",
      "",
      "- Use before complex implementation when the user selected",
      "  `grill-for-unknowns` and material uncertainty remains after inspecting the",
      "  available evidence.",
      "- Do not use for routine work whose facts and low-risk defaults are already",
      "  clear.",
      "",
      "## Workflow",
      "",
      "1. Capture the original request and current map without treating assumptions as",
      "   facts.",
      "2. Inspect the territory and record evidence before asking the user questions.",
      "3. Classify material gaps in the unknowns ledger and sharpen domain language.",
      "4. Walk the design tree one branch at a time, asking only the next unresolved",
      "   material question with a recommended answer.",
      "5. Record resolved assumptions and ADR candidates, then confirm shared",
      "   understanding before creating an implementation launch packet.",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "templates/grill-session.md",
    search:
      "Do not fill until shared understanding is confirmed. Use `launch-packet.md` from this templates folder.",
    replace: [
      "Do not fill until shared understanding is confirmed. Use `launch-packet.md` from this templates folder.",
      "",
      "## Completion Checklist",
      "",
      "- [ ] Territory claims cite current source, tests, docs, config, or an explicit",
      "      user decision.",
      "- [ ] Every material unknown is resolved, visibly assumed, or marked blocked.",
      "- [ ] Canonical terms, user decisions, and any ADR candidates are recorded.",
      "- [ ] The user confirmed shared understanding before the launch packet was",
      "      prepared.",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "templates/implementation-notes.md",
    search: "# Implementation Notes",
    replace: [
      "# Implementation Notes",
      "",
      "## Triggers",
      "",
      "- Use during complex implementation after the plan is confirmed when decisions,",
      "  deviations, or newly discovered unknowns need a durable record.",
      "",
      "## Workflow",
      "",
      "1. Record the confirmed plan snapshot before implementation details drift.",
      "2. Add decisions and deviations as they occur, including evidence, rationale,",
      "   and risk.",
      "3. Resolve, defer, or escalate each new unknown under the launch packet's",
      "   deviation policy.",
      "4. Record the real verification result before declaring the implementation",
      "   complete.",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "templates/implementation-notes.md",
    search: "- <command/test/manual check> — result",
    replace: [
      "- <command/test/manual check> — result",
      "",
      "## Completion Checklist",
      "",
      "- [ ] Decisions and deviations include their reason, evidence, and risk.",
      "- [ ] Every new unknown is resolved, deferred to an owner, or escalated.",
      "- [ ] Notes remain consistent with the confirmed plan and deviation policy.",
      "- [ ] Verification records the command or check and its actual result.",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "templates/launch-packet.md",
    search: "# Subagent / Coding-Agent Launch Packet",
    replace: [
      "# Subagent / Coding-Agent Launch Packet",
      "",
      "## Triggers",
      "",
      "- Use only after a `grill-for-unknowns` session reaches shared understanding and",
      "  complex implementation is ready to hand off to a coding agent or subagent.",
      "- Do not launch while a material decision remains blocked.",
      "",
      "## Workflow",
      "",
      "1. State the confirmed goal and map, then identify the territory the receiving",
      "   agent must inspect before editing.",
      "2. Separate verified facts, chosen defaults, blindspots, and user taste so the",
      "   receiver does not treat assumptions as evidence.",
      "3. Define the deviation policy with explicit continue and stop conditions and a",
      "   durable implementation-notes location.",
      "4. Specify executable verification gates that prove the requested outcome.",
      "5. Recheck the packet against the confirmed session before assigning the work.",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "grill-for-unknowns",
    relativePath: "templates/launch-packet.md",
    search: "- <commands/tests/manual checks>",
    replace: [
      "- <commands/tests/manual checks>",
      "",
      "## Completion Checklist",
      "",
      "- [ ] The goal and acceptance boundary match the user's confirmed intent.",
      "- [ ] Territory paths, evidence, defaults, blindspots, and taste criteria are",
      "      explicit.",
      "- [ ] Continue, stop-and-ask, and deviation-log rules are actionable.",
      "- [ ] Verification gates are concrete and executable by the receiving agent.",
      "- [ ] No material decision remains blocked at launch time.",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "ask-sonner",
    relativePath: "SKILL.md",
    search:
      "1. **One `<Toaster />`, mounted once**, as close to the root as possible (in Next.js: `layout.tsx` — it works inside server components). Never render it per-page or conditionally; a second Toaster without its own `id` duplicates every toast.",
    replace:
      "1. **Do not mount a Toaster.** Core layouts already mount `@asym/ui`'s `<Toaster />` once. Reuse that host. A second mounted Toaster duplicates every toast.",
    required: true,
  },
  {
    skillName: "ask-sonner",
    relativePath: "SKILL.md",
    search: 'import { Toaster } from "sonner"; // once, near the root',
    replace:
      'import { Toaster } from "@asym/ui/components/shadcn/sonner"; // already mounted in Core layouts',
    required: true,
  },
  {
    skillName: "ask-sonner",
    relativePath: "SKILL.md",
    search:
      /^\| Toast never appears\s+\| No `<Toaster \/>` is mounted — add one near the app root\.\s+\|$/m,
    replace:
      "| Toast never appears                                                   | Core already mounts `@asym/ui`'s `<Toaster />`. Reuse that host — do not add another. If it unmounted (conditional render, per-page placement), restore the shared layout toaster. If calling from a server action: `toast()` is client-only — call it with the action's result on the client. |",
    required: true,
  },
  {
    skillName: "emil-design-engineering",
    relativePath: "forms-controls.md",
    search: '<input data-lpignore="true" data-1p-ignore />',
    replace:
      '<input data-lpignore="true" data-1p-ignore /> // pragma: allowlist secret',
  },
  {
    skillName: "emil-design-engineering",
    relativePath: "forms-controls.md",
    search: "Use appropriate `type` attributes:\n\n```html\n",
    replace:
      "Use appropriate `type` attributes:\n\n<!-- prettier-ignore -->\n```html\n",
  },
  {
    skillName: "emil-design-engineering",
    relativePath: "forms-controls.md",
    search: "### 1Password Integration", // pragma: allowlist secret
    replace: "### 1Password Integration // pragma: allowlist secret", // pragma: allowlist secret
  },
  {
    skillName: "emil-design-engineering",
    relativePath: "forms-controls.md",
    search: "Disable 1Password autocomplete when not needed:", // pragma: allowlist secret
    replace:
      "Disable 1Password autocomplete when not needed: // pragma: allowlist secret",
  },
  {
    skillName: "emil-design-engineering",
    relativePath: "component-design.md",
    search: "4. **asChild** - Render as different element (Radix pattern)",
    replace:
      "4. **Composition** - For link-styled actions, apply `buttonVariants` on `Link` / `<a>` (Base UI `render`, not a Radix Slot wrapper)",
    required: true,
  },
  {
    skillName: "emil-design-engineering",
    relativePath: "component-design.md",
    search: [
      "## The `asChild` Pattern",
      "",
      "Allow rendering as a different element while preserving behavior:",
      "",
      "```jsx",
      "// Render as button (default)",
      "<Button>Click me</Button>",
      "",
      "// Render as link",
      "<Button asChild>",
      '  <a href="/page">Click me</a>',
      "</Button>",
      "",
      "// Render as Next.js Link",
      "<Button asChild>",
      '  <Link href="/page">Click me</Link>',
      "</Button>",
      "```",
      "",
      "Implementation using Radix Slot:",
      "",
      "```jsx",
      'import { Slot } from "@radix-ui/react-slot";',
      "",
      "function Button({ asChild, ...props }) {",
      '  const Comp = asChild ? Slot : "button";',
      "  return <Comp {...props} />;",
      "}",
      "```",
    ].join("\n"),
    replace: [
      "## Link-styled actions (Base UI)",
      "",
      "Core's `Button` is Base UI `ButtonPrimitive` plus `buttonVariants`. Do not add",
      "a Radix Slot wrapper. For a control that should navigate, put the variants on",
      "the real link:",
      "",
      "```jsx",
      'import Link from "next/link";',
      'import { buttonVariants } from "@asym/ui/components/shadcn/button";',
      "",
      '<Link href="/page" className={buttonVariants({ variant: "default" })}>',
      "  Click me",
      "</Link>",
      "```",
      "",
      "When a Base UI primitive must render as another element, use its `render` prop.",
      "Keep that local to the primitive — do not wrap `Button` in a slot helper.",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "emil-design-eng",
    relativePath: "SKILL.md",
    search:
      "description: This skill encodes Emil Kowalski's philosophy on UI polish, component design, animation decisions, and the invisible details that make software feel great.",
    replace:
      "description: This skill encodes Emil Kowalski's philosophy on UI polish, component design, animation decisions, and the invisible details that make software feel great. Use as a craft companion after Core's frontend, emil-design-engineering, and anim guidance.",
    required: true,
  },
  {
    skillName: "emil-prototype",
    relativePath: "SKILL.md",
    search: "name: prototype\n",
    replace: "name: emil-prototype\n",
    required: true,
  },
  {
    skillName: "pick-ui-library",
    relativePath: "SKILL.md",
    search: [
      "| One-time ",
      "pass",
      "word",
      " / verification code inputs | [input-otp](https://input-otp.rodz.dev) |",
    ].join(""),
    replace:
      "| OTP / verification code inputs | `@asym/ui` `InputOTP` (`packages/ui/components/shadcn/input-otp.tsx`). Do not add another `input-otp` package. |",
    required: true,
  },
  {
    skillName: "pick-ui-library",
    relativePath: "SKILL.md",
    search:
      /^\| Command menus \(⌘K palettes\)\s+\| \[cmdk\]\(https:\/\/cmdk\.paco\.me\)\s+\|$/m,
    replace:
      "| Command menus (⌘K palettes) | `@asym/ui` `Command` (`packages/ui/components/shadcn/command.tsx`). Do not add another `cmdk` tree. |",
    required: true,
  },
  {
    skillName: "pick-ui-library",
    relativePath: "SKILL.md",
    search:
      /^\| State management\s+\| \[zustand\]\(https:\/\/zustand\.docs\.pmnd\.rs\)\s+\|$/m,
    replace:
      "| State management                               | Local `useState` / `useReducer`; React Context for shared UI state. Do not install Zustand. |",
    required: true,
  },
  {
    skillName: "pick-ui-library",
    relativePath: "SKILL.md",
    search:
      "- **A `useState`-per-component web of props for shared state** → zustand.",
    replace:
      "- **A `useState`-per-component web of props for shared state** → lift with `useState` / `useReducer`, or React Context for shared UI state. Do not install Zustand.",
    required: true,
  },
  {
    skillName: "animate",
    relativePath: "SKILL.md",
    search:
      "If the task needs a _component_ rather than an animation — a toast, a drawer, a command menu, a dropdown — stop and read `../pick-ui-library/SKILL.md` to pick one. Hand-rolling those is how you end up with a `<div>` dropdown and no focus management.",
    replace:
      "If the task needs a _component_ rather than an animation — a toast, a drawer, a command menu, a dropdown — reuse `@asym/ui` and Base UI. Do not invoke `pick-ui-library` unless the user explicitly asked which library to use. Hand-rolling those is how you end up with a `<div>` dropdown and no focus management.",
    required: true,
  },
  {
    skillName: "animate",
    relativePath: "SKILL.md",
    search:
      "3. **Extend the codebase's tokens, don't fork them.** If `--ease-out` or a duration scale already exists, use it. Adding a parallel system is a defect.",
    replace:
      "3. **Extend the codebase's tokens, don't fork them.** If `--ease-out-soft` or a duration token already exists in `packages/ui/styles/globals.css`, use it. Adding a parallel system is a defect.",
    required: true,
  },
  {
    skillName: "animate",
    relativePath: "SKILL.md",
    search:
      "--ease-out: cubic-bezier(0.23, 1, 0.32, 1); /* strong ease-out for UI */",
    replace: [
      "--ease-out-soft: cubic-bezier(",
      "  0.22,",
      "  1,",
      "  0.36,",
      "  1",
      "); /* Core token; strong ease-out for UI */",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "animate",
    relativePath: "SKILL.md",
    search: "--ease-in-out: cubic-bezier(",
    replace: "--ease-in-out-soft: cubic-bezier(",
    required: true,
  },
  {
    skillName: "animate",
    relativePath: "SKILL.md",
    search: [
      "| Element                  | Duration      |",
      "| ------------------------ | ------------- |",
      "| Button press feedback    | 100–160ms     |",
      "| Tooltips, small popovers | 125–200ms     |",
      "| Dropdowns, selects       | 150–250ms     |",
      "| Modals, drawers          | 200–500ms     |",
      "| Marketing / explanatory  | Can be longer |",
    ].join("\n"),
    replace: [
      "| Element                  | Duration                           |",
      "| ------------------------ | ---------------------------------- |",
      "| Button press feedback    | `var(--duration-press)` (120ms)    |",
      "| Tooltips, small popovers | `var(--duration-micro)` (150ms)    |",
      "| Dropdowns, selects       | `var(--duration-standard)` (220ms) |",
      "| Modals                   | `var(--duration-modal)` (220ms)    |",
      "| Drawers                  | `var(--duration-drawer)` (320ms)   |",
      "| Marketing / explanatory  | Can be longer                      |",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "animate",
    relativePath: "RECIPES.md",
    search:
      "Curves are the `--ease-out`, `--ease-in-out`, and `--ease-drawer` tokens defined in SKILL.md.",
    replace:
      "Curves are the Core tokens `--ease-out-soft`, `--ease-in-out-soft`, and `--ease-drawer` from `packages/ui/styles/globals.css`.",
    required: true,
  },
  {
    skillName: "animate",
    relativePath: "RECIPES.md",
    search: /var\(--ease-in-out\)/g,
    replace: "var(--ease-in-out-soft)",
    required: true,
  },
  {
    skillName: "animate",
    relativePath: "RECIPES.md",
    search: /var\(--ease-out\)/g,
    replace: "var(--ease-out-soft)",
    required: true,
  },
  {
    skillName: "animate",
    relativePath: "RECIPES.md",
    search: "transform 160ms var(--ease-out-soft)",
    replace: "transform var(--duration-press) var(--ease-out-soft)",
    required: true,
  },
  {
    skillName: "animate",
    relativePath: "RECIPES.md",
    search: "transform 500ms var(--ease-drawer)",
    replace: "transform var(--duration-drawer) var(--ease-drawer)",
    required: true,
  },
  {
    skillName: "emil-prototype",
    relativePath: "SKILL.md",
    search:
      "- **In a project with a dev server** — an isolated route or page (`/prototypes/<slug>`, or the framework's equivalent), one file per variant plus a small harness file. Nothing imports from the prototype surface into production code.",
    replace:
      "- **In this monorepo** — an isolated HTML file or a static harness outside `apps/*/app/**` and outside production layouts. Do not add `apps/*/app/prototypes/` pages. One file per variant plus a small harness file. Nothing imports from the prototype surface into production code.",
    required: true,
  },
  {
    skillName: "animate-expo",
    relativePath: "SKILL.md",
    search:
      "description: Build animations in React Native and Expo, making the decisions in the order that determines whether they feel right — should it animate, which thread it runs on, which properties, spring or timing, how the gesture hands off, how it degrades. Writes the implementation with Reanimated, Gesture Handler, Expo Router and expo-haptics. Use when animating anything in an Expo app, adding gestures, sheets, screen transitions, press feedback or haptics, or fixing motion that stutters on device. For web animation use `animate`.\n---",
    replace:
      "description: Build animations for Expo and React Native only, using Reanimated, Gesture Handler, Expo Router, and expo-haptics. Use when the target runtime is an Expo or React Native app. Do not use it for Core Next.js web motion; use `animate` for web. Only runs when explicitly invoked; it does not trigger on its own.\ndisable-model-invocation: true\n---",
    required: true,
  },
  {
    skillName: "ask-sonner",
    relativePath: "SKILL.md",
    search:
      "**Multiple toasters** — give each an `id` and target with `toast('…', { toasterId: 'canvas' })`. A toaster with an `id` renders only toasts targeted at it; a toaster without one renders only untargeted toasts.",
    replace:
      "**One toaster** — Core mounts a single `@asym/ui` `<Toaster />`. Do not add a second host.",
    required: true,
  },
  {
    skillName: "ask-sonner",
    relativePath: "SKILL.md",
    search:
      "3. **Classes on parts** — `toastOptions={{ classNames: { toast, title, description, actionButton, cancelButton, closeButton } }}`. Sonner's injected styles win the cascade, so every class needs `!important` (Tailwind: `!text-red-900`). If you're marking more than a few things important, stop — go headless.",
    replace:
      "3. **Shared toast chrome** — change the shared Sonner host in `packages/ui/components/shadcn/sonner.tsx` and `packages/ui/styles/globals.css`. Do not apply raw Tailwind colors such as a forced red on individual toasts. Use `toast.success` / `toast.error` on the existing host.",
    required: true,
  },
  {
    skillName: "ask-sonner",
    relativePath: "SKILL.md",
    search:
      "| Toast shows up in every toaster                                       | Multiple toasters need targeting: give each Toaster an `id` and pass `toasterId` in the `toast()` call.                                                                                                                                                                                        |",
    replace:
      "| Toast shows up in every toaster                                       | Core has one shared toaster. Do not mount a second host.                                                                                                                                                                                                                                        |",
    required: true,
  },
  {
    skillName: "write-swift",
    relativePath: "SKILL.md",
    search:
      "**Toolchain baseline: Swift 6.3.** Check `swift --version`. Everything here compiles on 6.3 unless marked ⚠, which flags unreleased Swift 6.4 features. Concurrency guidance assumes the Swift 6.2 model — if the project is on 6.1 or earlier, §3's rules about `async` and `@concurrent` do not apply.",
    replace:
      "**Toolchain baseline: Swift 6.4** (current public release). Rows and notes marked ⚠ require Swift 6.4; keep the older form when the project toolchain is Swift 6.3 or earlier. Concurrency guidance assumes the Swift 6.2 model — if the project is on 6.1 or earlier, §3's rules about `async` and `@concurrent` do not apply.",
    required: true,
  },
  {
    skillName: "write-swift",
    relativePath: "SKILL.md",
    search:
      "(Swift 6.4 — unreleased — adds a `Continuation` type that checks single-resumption at compile time.)",
    replace:
      "(Swift 6.4 adds a `Continuation` type that checks single-resumption at compile time. Skip it when the toolchain is Swift 6.3 or earlier.)",
    required: true,
  },
  {
    skillName: "write-swift",
    relativePath: "SKILL.md",
    search:
      "- Landing in Swift 6.4 (**unreleased** — see the note below §15): `borrow`/`mutate` accessors instead of `get`/`set` for large stored values, `UniqueArray`/`UniqueBox`, and `Ref`/`MutableRef` to hoist a repeated lookup out of a loop.",
    replace:
      "- Shipped in Swift 6.4 (see the note below §15): `borrow`/`mutate` accessors instead of `get`/`set` for large stored values, `UniqueArray`/`UniqueBox`, and `Ref`/`MutableRef` to hoist a repeated lookup out of a loop. Do not use these when the toolchain is Swift 6.3 or earlier.",
    required: true,
  },
  {
    skillName: "write-swift",
    relativePath: "SKILL.md",
    search:
      "Swift 6.4's `@diagnose` attribute (unreleased) lets you turn it on for individual functions.",
    replace:
      "Swift 6.4's `@diagnose` attribute lets you turn it on for individual functions when the toolchain is 6.4 or newer.",
    required: true,
  },
  {
    skillName: "write-swift",
    relativePath: "SKILL.md",
    search:
      "**Rows marked ⚠ are Swift 6.4, which has not shipped.** The current release is 6.3.x. Their proposals are accepted and implemented in main, so they are safe to plan around and unsafe to write today — check the project's toolchain before using one, and prefer the older form if it targets 6.3 or earlier.",
    replace:
      "**Rows marked ⚠ shipped in Swift 6.4.** Prefer the older form when the project toolchain is Swift 6.3 or earlier.",
    required: true,
  },
  {
    skillName: "improve-animations",
    relativePath: "PLAN-TEMPLATE.md",
    search:
      "  transition: transform 200ms var(--ease-out), opacity 200ms var(--ease-out);\n  transform-origin: var(--transform-origin);",
    replace:
      "  transition:\n    transform var(--duration-standard) var(--ease-out-soft),\n    opacity var(--duration-standard) var(--ease-out-soft);\n  transform-origin: var(--transform-origin);",
    required: true,
  },
  {
    skillName: "improve-animations",
    relativePath: "PLAN-TEMPLATE.md",
    search: "- **Estimated scope**: <n files, rough size>\n\n## Problem",
    replace: [
      "- **Estimated scope**: <n files, rough size>",
      "",
      "## Triggers",
      "",
      "- Apply this plan when: <observable animation problem and affected interaction>.",
      "- Do not apply when: <conditions that make the finding irrelevant or unsafe>.",
      "",
      "## Problem",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "improve-animations",
    relativePath: "PLAN-TEMPLATE.md",
    search:
      "## Steps\n\n1. <One concrete edit per step: file, what changes, resulting code.>",
    replace:
      "## Workflow\n\n1. <One concrete edit per step: file, what changes, resulting code.>",
    required: true,
  },
  {
    skillName: "improve-animations",
    relativePath: "PLAN-TEMPLATE.md",
    search: [
      "- **Done when**: <machine- or eye-checkable completion criteria>.",
      "",
      "## Checklist",
      "",
      "- [ ] The trigger still applies at the commit recorded above.",
      "- [ ] Every workflow step names the file, edit, and intended result.",
      "- [ ] Boundaries and stop conditions are explicit.",
      "- [ ] Mechanical, feel, slow-motion, and reduced-motion checks pass.",
      "- [ ] The stated completion criteria are observable and satisfied.",
    ].join("\n"),
    replace: [
      "- **Done when**: <machine- or eye-checkable completion criteria>.",
      "",
      "## Checklist",
      "",
      "- [ ] The trigger still applies in the current checkout; drift since the",
      "      recorded commit does not invalidate the workflow.",
      "- [ ] Every workflow step names the file, edit, and intended result.",
      "- [ ] Boundaries and stop conditions are explicit.",
      "- [ ] Mechanical, feel, slow-motion, and reduced-motion checks pass.",
      "- [ ] The stated completion criteria are observable and satisfied.",
    ].join("\n"),
  },
  {
    skillName: "improve-animations",
    relativePath: "PLAN-TEMPLATE.md",
    search: "- **Done when**: <machine- or eye-checkable completion criteria>.",
    replace: [
      "- **Done when**: <machine- or eye-checkable completion criteria>.",
      "",
      "## Checklist",
      "",
      "- [ ] The trigger still applies in the current checkout; drift since the",
      "      recorded commit does not invalidate the workflow.",
      "- [ ] Every workflow step names the file, edit, and intended result.",
      "- [ ] Boundaries and stop conditions are explicit.",
      "- [ ] Mechanical, feel, slow-motion, and reduced-motion checks pass.",
      "- [ ] The stated completion criteria are observable and satisfied.",
    ].join("\n"),
    required: true,
  },
  {
    skillName: "improve-animations",
    relativePath: "AUDIT.md",
    search:
      "  .popover { transform-origin: var(--transform-origin); } /* Base UI */",
    replace:
      "  .popover {\n    transform-origin: var(--transform-origin);\n  } /* Base UI */",
    required: true,
  },
  {
    skillName: "improve-animations",
    relativePath: "AUDIT.md",
    search:
      "Duration budgets — **UI animations stay under 300ms. Modals, drawers, sheets, and toasts are the documented exceptions** (modals and drawers up to 500ms; Sonner-style toasts use 400ms `ease`):",
    replace:
      "Duration budgets — **most UI animations stay under 300ms; modals and drawers may use 200–500ms when the larger spatial transition warrants it**:",
    required: true,
  },
  {
    skillName: "improve-animations",
    relativePath: "AUDIT.md",
    search:
      "Hunt for: `ease-in` anywhere, bare `ease`/`linear` on entrances (Sonner-style toasts excepted), durations > 300ms on UI elements other than modals, drawers, sheets, and toasts, tooltip delay + animation on every tooltip in a toolbar (after the first, they should be instant).",
    replace:
      "Hunt for: `ease-in` anywhere, bare `ease`/`linear` on entrances, durations > 300ms on ordinary UI, modals/drawers above 500ms, modal/drawer durations above 300ms without a documented reason, or tooltip delay + animation on every tooltip in a toolbar (after the first, they should be instant).",
    required: true,
  },
  {
    skillName: "review-animations",
    relativePath: "STANDARDS.md",
    search:
      "  .popover { transform-origin: var(--transform-origin); } /* Base UI */",
    replace:
      "  .popover {\n    transform-origin: var(--transform-origin);\n  } /* Base UI */",
    required: true,
  },
  {
    skillName: "review-animations",
    relativePath: "STANDARDS.md",
    search:
      "**Rule: UI animations stay under 300ms. Modals, drawers, sheets, and toasts are the documented exceptions** (modals and drawers up to 500ms; toasts use Sonner's 400ms `ease`, see Cohesion). A 180ms dropdown feels more responsive than a 400ms one. Faster spinners make load feel faster (same actual time). Instant tooltips after the first (skip delay + animation) make a toolbar feel faster.",
    replace:
      "**Rule: Most UI animations stay under 300ms; modals and drawers may use up to 500ms when their larger spatial transition warrants it.** A 180ms dropdown feels more responsive than a 400ms one. Faster spinners make load feel faster (same actual time). Instant tooltips after the first (skip delay + animation) make a toolbar feel faster.",
    required: true,
  },
  // pr-review-canvas: use exact PR filenames as diff keys (the upstream
  // gsub("[^a-zA-Z0-9]"; "_") normalization is lossy and lets distinct files
  // collide onto one key).
  {
    skillName: "pr-review-canvas",
    relativePath: "SKILL.md",
    search:
      '--jq \'[.[] | {key: (.filename | gsub("[^a-zA-Z0-9]"; "_")), value: (.patch // "")}] | from_entries\' \\',
    replace:
      "--jq '[.[] | {key: .filename, value: (.patch // \"\")}] | from_entries' \\",
    required: true,
  },
  {
    skillName: "pr-review-canvas",
    relativePath: "SKILL.md",
    search: '<div class="bp-body"><div data-diff="retryClient"></div></div>',
    replace:
      '<div class="bp-body"><div data-diff="src/retryClient.ts"></div></div>',
    required: true,
  },
  {
    skillName: "pr-review-canvas",
    relativePath: "SKILL.md",
    search:
      'The diff data keys should match the `data-diff` attribute values in the HTML:\n\n```html\n<div data-diff="path_to_file_ts"></div>\n```',
    replace:
      'The diff data keys are the exact PR filenames (so distinct files can never collide), and each `data-diff` attribute value must match one of them:\n\n```html\n<div data-diff="path/to/file.ts"></div>\n```',
    required: true,
  },
  // pr-review-canvas: replace the sentinel JSON via a formatting-tolerant
  // regex — the upstream literal `.replace('{"__PR_DIFFS_PLACEHOLDER__":true}',
  // ...)` never matches because Prettier reflows the sentinel object inside
  // template.html, leaving every data-diff section empty.
  {
    skillName: "pr-review-canvas",
    relativePath: "SKILL.md",
    search: "import json\nfrom pathlib import Path",
    replace: "import json\nimport re\nfrom pathlib import Path",
    required: true,
  },
  {
    skillName: "pr-review-canvas",
    relativePath: "SKILL.md",
    search:
      "out = (\n  tmpl.replace('/* INJECT_CSS */', css)\n      .replace('/* INJECT_JS */', js)\n      .replace('<!-- INJECT_BODY -->', html)\n      .replace('{\"__PR_DIFFS_PLACEHOLDER__\":true}', safe_json)\n)\n\nPath('/tmp/pr-review-{number}.html').write_text(out)",
    replace:
      "out = (\n  tmpl.replace('/* INJECT_CSS */', css)\n      .replace('/* INJECT_JS */', js)\n      .replace('<!-- INJECT_BODY -->', html)\n)\n\n# Swap the sentinel JSON inside the pr-diffs-json script element without\n# depending on its exact formatting (formatters may reflow the placeholder).\nout = re.sub(\n    r'(<script id=\"pr-diffs-json\"[^>]*>).*?(</script>)',\n    lambda match: match.group(1) + safe_json + match.group(2),\n    out,\n    count=1,\n    flags=re.DOTALL,\n)\n\nPath('/tmp/pr-review-{number}.html').write_text(out)",
    required: true,
  },
  // Cursor Team Kit skills name a `main` branch; Core's base branch is
  // `develop` and the repository has none (docs/ai/rules/general.md, AL-2715).
  {
    skillName: "deslop",
    relativePath: "SKILL.md",
    search:
      "Check the diff against main and remove AI-generated slop introduced in the branch.",
    replace:
      "Check the diff against the base branch (`develop` in Core) and remove AI-generated slop introduced in the branch.",
    required: true,
  },
  {
    skillName: "new-branch-and-pr",
    relativePath: "SKILL.md",
    search: "2. Create a descriptive branch from the latest main.",
    replace:
      "2. Create a descriptive branch from the latest `origin/develop`, named as `docs/ai/rules/general.md` describes.",
    required: true,
  },
  {
    skillName: "loop-on-ci",
    relativePath: "SKILL.md",
    search: "gh pr view --json number,url,headRefName\n",
    replace: "gh pr view --json number,url,headRefName,baseRefName\n",
    required: true,
  },
  {
    skillName: "loop-on-ci",
    relativePath: "SKILL.md",
    search:
      "- If the failure is clearly unrelated to the PR and appears fixed on main, merge latest main instead of bloating the PR with unrelated fixes.",
    replace:
      "- If the failure comes from the base branch and is already fixed there, fetch and merge the PR's `baseRefName` from its base repository. Core PRs usually target `develop`; a stacked PR can target another branch.",
    required: true,
  },
  {
    skillName: "review-and-ship",
    relativePath: "SKILL.md",
    search: "git fetch origin main\ngit diff origin/main...HEAD",
    replace: "git fetch origin develop\ngit diff origin/develop...HEAD",
    required: true,
  },
  // run-smoke-tests names `npm run smoketest`, which Core does not have. Use
  // the root package's smoke scripts instead (AL-2715).
  {
    skillName: "run-smoke-tests",
    relativePath: "SKILL.md",
    search: "1. Build prerequisites for the target app.",
    replace:
      "1. Pick the suite. Playwright starts the app dev servers itself and reuses ones already running, so there is no separate build step.",
    required: true,
  },
  {
    skillName: "run-smoke-tests",
    relativePath: "SKILL.md",
    search:
      "# Run full smoke suite\nnpm run smoketest\n\n# Run a specific smoke test file\nnpm run smoketest -- path/to/test.spec.ts\n\n# Faster iteration when build artifacts are ready\nnpm run smoketest-no-compile -- path/to/test.spec.ts",
    replace:
      "# The required smoke gate (CI's e2e-smoke-gate runs the same script)\nbun run test:e2e:smoke\n\n# One spec, with the CI-safe environment defaults\nbun run test:e2e tests/e2e/donate.spec.ts --project=chromium --workers=1\n\n# The live development hosts (needs local-only secrets; see docs/ai/rules/testing.md)\nbun run test:e2e:development-smoke:donor",
    required: true,
  },
];

async function readCoreOverlay(targetRoot) {
  const skillPath = path.join(targetRoot, "SKILL.md");

  try {
    const content = await readFile(skillPath, "utf-8");
    const startIndex = content.indexOf(CORE_OVERLAY_START);
    const endMarkerIndex = content.indexOf(CORE_OVERLAY_END);

    if (startIndex === -1 && endMarkerIndex === -1) {
      return null;
    }

    if (
      startIndex === -1 ||
      endMarkerIndex === -1 ||
      endMarkerIndex < startIndex
    ) {
      throw new Error(
        `Invalid Core overlay markers in ${path.relative(repoRoot, skillPath)}`,
      );
    }

    const endIndex = endMarkerIndex + CORE_OVERLAY_END.length;

    return content.slice(startIndex, endIndex);
  } catch (error) {
    const errorCode =
      typeof error === "object" && error !== null && "code" in error
        ? String(error.code)
        : "";

    if (errorCode === "ENOENT") {
      return null;
    }

    throw error;
  }
}

function findAskMattMainFlowOverlayRange(content) {
  const headingIndex = content.indexOf(ASK_MATT_MAIN_FLOW_HEADING);
  const stepTwoIndex = content.indexOf(ASK_MATT_MAIN_FLOW_STEP_TWO);

  if (
    headingIndex === -1 ||
    stepTwoIndex === -1 ||
    stepTwoIndex < headingIndex
  ) {
    return null;
  }

  const between = content.slice(
    headingIndex + ASK_MATT_MAIN_FLOW_HEADING.length,
    stepTwoIndex,
  );

  const firstItemMatch = /\n1\. /.exec(between);

  const insertStart =
    firstItemMatch && firstItemMatch.index !== undefined
      ? headingIndex + ASK_MATT_MAIN_FLOW_HEADING.length + firstItemMatch.index
      : stepTwoIndex;

  return { insertStart, stepTwoIndex };
}

async function restoreAskMattCoreOverlay(skillPath, content, overlay) {
  const range = findAskMattMainFlowOverlayRange(content);

  if (!range) {
    throw new Error(
      `Unable to locate Ask Matt main-flow overlay anchor in ${path.relative(repoRoot, skillPath)}`,
    );
  }

  const before = content.slice(0, range.insertStart).trimEnd();
  const after = content.slice(range.stepTwoIndex).trimStart();
  await writeFile(
    skillPath,
    `${before}\n\n${overlay.trim()}\n${after}`,
    "utf-8",
  );
}

async function restoreCoreOverlay(targetRoot, overlay, skillName) {
  if (!overlay) {
    return;
  }

  const skillPath = path.join(targetRoot, "SKILL.md");
  const content = await readFile(skillPath, "utf-8");

  const startIndex = content.indexOf(CORE_OVERLAY_START);
  const endMarkerIndex = content.indexOf(CORE_OVERLAY_END);

  if (startIndex !== -1 || endMarkerIndex !== -1) {
    if (
      startIndex === -1 ||
      endMarkerIndex === -1 ||
      endMarkerIndex < startIndex
    ) {
      throw new Error(
        `Invalid Core overlay markers in refresh source: ${path.relative(repoRoot, skillPath)}`,
      );
    }

    const endIndex = endMarkerIndex + CORE_OVERLAY_END.length;
    const sourceOverlay = content.slice(startIndex, endIndex);

    if (sourceOverlay.trim() === overlay.trim()) {
      return;
    }

    throw new Error(
      `Refresh source contains a different Core overlay: ${path.relative(repoRoot, skillPath)}`,
    );
  }

  if (skillName === "ask-matt") {
    await restoreAskMattCoreOverlay(skillPath, content, overlay);

    return;
  }

  if (openspecSkillNames.includes(skillName)) {
    // Several upstream workflows have no H1 outside their Markdown examples.
    // Core's controlling instructions must precede the workflow, never land
    // inside the first example spec's fenced heading.
    const frontmatter = /^---\n[\s\S]*?\n---\n/.exec(content);

    if (!frontmatter) {
      throw new Error(`OpenSpec skill requires frontmatter: ${skillName}`);
    }

    const after = content.slice(frontmatter[0].length).trimStart();
    await writeFile(
      skillPath,
      `${frontmatter[0]}\n${overlay.trim()}\n\n${after}`,
      "utf-8",
    );

    return;
  }

  const headingMatch = /^# .+$/m.exec(content);

  if (headingMatch && headingMatch.index !== undefined) {
    const headingEnd = headingMatch.index + headingMatch[0].length;
    const before = content.slice(0, headingEnd).trimEnd();
    const after = content.slice(headingEnd).trimStart();
    await writeFile(
      skillPath,
      `${before}\n\n${overlay.trim()}\n\n${after}`,
      "utf-8",
    );

    return;
  }

  const frontmatterMatch = /^---\n[\s\S]*?\n---\n/.exec(content);

  if (frontmatterMatch && frontmatterMatch.index === 0) {
    const after = content.slice(frontmatterMatch[0].length).replace(/^\n*/, "");
    await writeFile(
      skillPath,
      `${frontmatterMatch[0]}\n${overlay.trim()}\n\n${after}`,
      "utf-8",
    );

    return;
  }

  throw new Error(
    `Unable to locate skill heading or frontmatter for Core overlay: ${path.relative(repoRoot, skillPath)}`,
  );
}

async function readPreservedFiles(targetRoot, preserve) {
  const entries = await Promise.all(
    preserve.map(async (relativePath) => {
      try {
        const content = await readFile(
          path.join(targetRoot, relativePath),
          "utf-8",
        );

        return [relativePath, content];
      } catch (error) {
        const errorCode =
          typeof error === "object" && error !== null && "code" in error
            ? String(error.code)
            : "";

        if (errorCode === "ENOENT") {
          return null;
        }

        throw error;
      }
    }),
  );

  return entries.filter(Boolean);
}

async function restorePreservedFiles(targetRoot, preservedFiles) {
  for (const [relativePath, content] of preservedFiles) {
    const targetPath = path.join(targetRoot, relativePath);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, content, "utf-8");
  }
}

function annotateEmilDesignEngineeringFormsControls(content) {
  const lines = content.split("\n");

  const helperHeadingIndex = lines.findIndex(
    (line) => line.trim() === "### Input Types",
  );

  if (helperHeadingIndex !== -1) {
    const codeFenceStart = lines.findIndex(
      (line, index) => index > helperHeadingIndex && line.trim() === "```html",
    );

    const codeFenceEnd =
      codeFenceStart === -1
        ? -1
        : lines.findIndex(
            (line, index) => index > codeFenceStart && line.trim() === "```",
          );

    if (codeFenceStart !== -1 && codeFenceEnd !== -1) {
      const inputLineIndexes = [];

      for (let index = codeFenceStart + 1; index < codeFenceEnd; index += 1) {
        if (lines[index].trim().startsWith("<input ")) {
          inputLineIndexes.push(index);
        }
      }

      // The password example triggers the repo secret scanner. Target the line // pragma: allowlist secret
      // that contains `type="password"` (not "second <input>" by index: when // pragma: allowlist secret
      // email+password share one line, the next line is `tel` and would get a // pragma: allowlist secret
      // spurious pragma).
      const credentialTypeLineIndex = inputLineIndexes.find(
        (
          idx, // pragma: allowlist secret
        ) => lines[idx].includes('type="password"'), // pragma: allowlist secret
      );

      if (
        credentialTypeLineIndex !== undefined && // pragma: allowlist secret
        !lines[credentialTypeLineIndex].includes("// pragma: allowlist secret")
      ) {
        lines[credentialTypeLineIndex] =
          // pragma: allowlist secret
          `${lines[credentialTypeLineIndex]} // pragma: allowlist secret`;
      }
    }
  }

  return lines.join("\n");
}

function normalizeImproveAnimationsPlanTemplate(content, templatePath) {
  const normalized = content
    .replaceAll("\r\n", "\n")
    .replace(/^```markdown$/m, "````markdown")
    .replaceAll("\u200B```css", "```css")
    .replaceAll("\u200B```", "```")
    .replace(
      /\n```\n\n## Notes for the plan author/,
      "\n````\n\n## Notes for the plan author",
    );

  const innerOpenCount = normalized.match(/^```css$/gm)?.length ?? 0;
  const innerCloseCount = normalized.match(/^```$/gm)?.length ?? 0;
  const hasOuterOpen = normalized.includes("\n````markdown\n");

  const hasOuterClose = normalized.includes(
    "\n````\n\n## Notes for the plan author",
  );

  if (
    innerOpenCount !== 2 ||
    innerCloseCount !== 2 ||
    !hasOuterOpen ||
    !hasOuterClose
  ) {
    throw new Error(
      `Incompatible improve-animations plan template fences in ${path.relative(repoRoot, templatePath)}; review upstream drift before refreshing canonical skills.`,
    );
  }

  return normalized;
}

async function annotateSecretScannerMentionsInTree(targetRoot) {
  const files = await listFilesRecursively(targetRoot);

  for (const filePath of files) {
    if (
      SECRET_SCANNER_SKIP_SUFFIXES.has(path.extname(filePath).toLowerCase())
    ) {
      continue;
    }

    let original;

    try {
      original = await readFile(filePath, "utf-8");
    } catch {
      continue;
    }

    if (original.includes("\u0000")) {
      continue;
    }

    const patched = annotateSecretScannerMentions(original, filePath);

    if (patched !== original) {
      await writeFile(filePath, patched, "utf-8");
    }
  }
}

function findCompatibilitySearch(content, search, cursor) {
  if (typeof search === "string") {
    const index = content.indexOf(search, cursor);

    if (index !== -1) {
      return { index, length: search.length };
    }

    // Prettier can realign a table after a reviewed cell changes. Require the
    // same escaped source words while tolerating formatting whitespace.
    const match = whitespaceFlexiblePattern(search).exec(content.slice(cursor));

    return match
      ? { index: cursor + match.index, length: match[0].length }
      : null;
  }

  const flags = search.flags.replaceAll("g", "").replaceAll("y", "");
  const matcher = new RegExp(search.source, `${flags}g`);
  matcher.lastIndex = cursor;
  const match = matcher.exec(content);

  return match === null
    ? null
    : { index: match.index, length: match[0].length };
}

function whitespaceFlexiblePattern(value) {
  return new RegExp(
    value
      .trim()
      .split(/\s+/u)
      .map((part) => part.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
      .join("\\s+")
      .replaceAll("\\s+>", "\\s*>"),
    "u",
  );
}

function applyCompatibilityReplacement(content, search, replacement) {
  let cursor = 0;
  let output = "";
  let matched = false;
  let changed = false;

  if (
    findCompatibilitySearch(content, search, 0) === null &&
    typeof replacement === "string" &&
    whitespaceFlexiblePattern(replacement).test(content)
  ) {
    return { content, matched: true, changed: false };
  }

  while (cursor < content.length) {
    const searchMatch = findCompatibilitySearch(content, search, cursor);
    const searchIndex = searchMatch?.index ?? -1;
    const replacementIndex = content.indexOf(replacement, cursor);

    if (searchIndex === -1 && replacementIndex === -1) {
      output += content.slice(cursor);
      break;
    }

    const replacementComesFirst =
      replacementIndex !== -1 &&
      (searchIndex === -1 || replacementIndex <= searchIndex);

    if (replacementComesFirst) {
      output += content.slice(cursor, replacementIndex) + replacement;
      cursor = replacementIndex + replacement.length;
      matched = true;
      continue;
    }

    output += content.slice(cursor, searchIndex) + replacement;
    cursor = searchIndex + searchMatch.length;
    matched = true;
    changed = true;
  }

  return { content: output, matched, changed };
}

async function rewriteAskSonnerToasterImport(skillName, targetRoot) {
  if (skillName !== "ask-sonner") {
    return;
  }

  const skillPath = path.join(targetRoot, "SKILL.md");
  const rawContent = await readFile(skillPath, "utf-8");
  const content = rawContent.replaceAll("\r\n", "\n");

  const rewritten = content.replace(
    /import \{ Toaster \} from ["']sonner["'];[^\n]*/,
    ASK_SONNER_CORE_TOASTER_IMPORT,
  );

  if (rewritten !== content) {
    await writeFile(skillPath, rewritten, "utf-8");
  }

  const nextContent = rewritten !== content ? rewritten : content;

  if (
    nextContent.includes(ASK_SONNER_UPSTREAM_TOASTER_IMPORT) ||
    /import \{ Toaster \} from ["']sonner["']/.test(nextContent)
  ) {
    throw new Error(
      `ask-sonner still imports Toaster from sonner in ${path.relative(repoRoot, skillPath)}`,
    );
  }

  if (!nextContent.includes("@asym/ui/components/shadcn/sonner")) {
    throw new Error(
      `ask-sonner is missing the Core toaster import in ${path.relative(repoRoot, skillPath)}`,
    );
  }
}

async function ensureEmilDisableModelInvocation(skillName, targetRoot) {
  if (!EMIL_EXPLICIT_ONLY_SKILLS.has(skillName)) {
    return;
  }

  const skillPath = path.join(targetRoot, "SKILL.md");
  const content = (await readFile(skillPath, "utf-8")).replaceAll("\r\n", "\n");
  const lines = content.split("\n");

  if (lines[0] !== "---") {
    return;
  }

  const closingDelimiterIndex = lines.indexOf("---", 1);

  if (closingDelimiterIndex === -1) {
    throw new Error(
      `Unterminated YAML frontmatter in ${path.relative(repoRoot, skillPath)}`,
    );
  }

  const frontmatter = lines.slice(1, closingDelimiterIndex).join("\n");

  const invocationLine = getTopLevelFrontmatterLine(
    frontmatter,
    "disable-model-invocation",
  );

  if (invocationLine === "disable-model-invocation: true") {
    return;
  }

  if (invocationLine !== null) {
    throw new Error(
      `Unexpected disable-model-invocation line in ${path.relative(repoRoot, skillPath)}: ${invocationLine}`,
    );
  }

  lines.splice(closingDelimiterIndex, 0, "disable-model-invocation: true");
  await writeFile(skillPath, lines.join("\n"), "utf-8");
}

async function ensureGitGuardrailsFailClosed(skillName, targetRoot) {
  if (skillName !== "git-guardrails-claude-code") {
    return;
  }

  const overlayPath = path.join(
    repoRoot,
    "scripts/refresh-overlays/git-guardrails-block-dangerous-git.sh",
  );

  const hookPath = path.join(targetRoot, "scripts", "block-dangerous-git.sh");
  await mkdir(path.dirname(hookPath), { recursive: true });
  await cp(overlayPath, hookPath);
}

async function ensureOpenSpecWrapperPermission(skillName, targetRoot) {
  if (!openspecSkillNames.includes(skillName)) {
    return;
  }

  const skillPath = path.join(targetRoot, "SKILL.md");
  const content = (await readFile(skillPath, "utf-8")).replaceAll("\r\n", "\n");
  const lines = content.split("\n");
  const end = lines.indexOf("---", 1);

  const permissions = lines
    .slice(1, end)
    .filter((line) => line.startsWith("allowed-tools:"));

  const value = permissions[0]?.match(/^allowed-tools:\s+([A-Za-z].*)$/)?.[1];

  if (lines[0] !== "---" || end < 1 || permissions.length !== 1 || !value) {
    throw new Error(
      `Unsupported OpenSpec allowed-tools frontmatter in ${path.relative(repoRoot, skillPath)}; review upstream permissions before refreshing.`,
    );
  }

  if (/(?:^|,\s*)Bash\(bun:\*\)(?=,|$)/.test(value)) {
    return;
  }

  lines[lines.indexOf(permissions[0])] = `${permissions[0]}, Bash(bun:*)`;
  await writeFile(skillPath, lines.join("\n"), "utf-8");
}

async function ensureOpenSpecRepositoryScope(skillName, targetRoot) {
  if (!openspecSkillNames.includes(skillName)) {
    return;
  }

  const skillPath = path.join(targetRoot, "SKILL.md");
  let content = await readFile(skillPath, "utf-8");
  content = content.replace(
    /\*\*Store selection:\*\*[\s\S]*?do not let a command create it\.\n/,
    "**Project check:** Before writing, run `bun run openspec -- list --json` and confirm the root is the Core checkout containing its local `openspec/` tree. A missing root, Store declaration, or external root is a configuration error: stop before writing and report it. Do not initialize a root or select an external Store.\n",
  );
  content = content
    .replaceAll(
      ', and append `--store "<id>"` only for a registered standalone store',
      "",
    )
    .replaceAll(" (same `--store` rule)", "")
    .replaceAll(" (with `--store <id>` when applicable)", "")
    .replaceAll(
      ' (append the confirmed `--store "<id>"` only for a registered standalone store)',
      "",
    )
    .replaceAll(
      " Keep the selected `--store <id>` on every applicable follow-up `status` and `instructions` command.",
      "",
    )
    .replaceAll(" Keep the selected store on any follow-up command.", "")
    .replace(
      /^   Run `openspec context --json`[^\n]+$/m,
      "   Run `bun run openspec -- context --json` from the Core checkout and confirm `root.path` identifies that checkout containing `openspec/`. Stop before writing on a missing, external, or Store-backed root or any context error; report the error without initializing or selecting another root.",
    )
    .replace(
      /^   - Asks to "show workflows"[^\n]+$/m,
      '   - Asks to "show workflows" or asks "what workflows" exist → use Core\'s existing `spec-driven` schema and selected workflows; do not enable custom schemas or additional workflows.',
    )
    .replace(
      /^   Choose one schema form below\. If a registered store[^\n]+$/m,
      "   Use Core's existing `spec-driven` schema with the local pinned wrapper below.",
    );

  if (skillName === "openspec-explore") {
    content = content.replace(
      " (with `--store <id>` for a selected store)",
      "",
    );
  }

  if (skillName === "openspec-propose") {
    content = content
      .replace(
        /^   Run `openspec instructions create --json` from the current working directory[^\n]+$/m,
        "   Run `bun run openspec -- instructions create --json` from the Core checkout and confirm its repository-local root. On a missing or invalid root, report the error and stop before creating files.",
      )
      .replace(
        /   Use the configured default schema unless[\s\S]*?   Otherwise, omit `--schema` to preserve the configured default\./,
        "   Core uses the configured `spec-driven` schema for every change.",
      )
      .replace(
        /   Using an explicitly requested schema:\n[\s\S]*?   ```\n\n   This creates/,
        "   This creates",
      );
  }

  if (skillName === "openspec-archive-change") {
    content = content
      .replace(
        /   Keep the same selected-root flags on this command\. This lookup is advisory and[\s\S]*?   Do not report an error and do not stop\./,
        "   Core requires the pinned CLI archive inputs. If the lookup fails or returns invalid JSON, report the failure and stop before syncing specs or moving the change.",
      )
      .replaceAll(
        "   - Ask the user to confirm they want to proceed\n   - Proceed if user confirms",
        "   - Stop before syncing or archiving. Leave the change active and report the incomplete work.",
      )
      .replace(
        "- Don't block archive on warnings - just inform and confirm",
        "- Report accepted warnings and follow-ups. Unmerged work, incomplete tasks or artifacts, and unresolved critical findings block archive.",
      )
      .replace(
        'explain why and offer only "Archive without syncing", "Cancel"',
        "report the blockers and stop before writing or archiving",
      )
      .replace(
        '"Sync now (recommended)", "Archive without syncing", "Cancel"',
        '"Sync now", "Cancel"',
      )
      .replace(
        '"Archive without syncing" or "Archive now"',
        '"Archive now" (all deltas already synced)',
      )
      .replace(
        "inline if that skill is installed, or otherwise perform the delta-to-main-spec merge inline yourself (an agent-driven intelligent merge either way)",
        "inline (stop before writing if the required skill is unavailable)",
      )
      .replace(
        "inline if that skill is installed, or otherwise perform the delta-to-main-spec merge inline yourself (agent-driven either way)",
        "inline and wait for it to finish",
      )
      .replace(
        "When you merge inline because the sync skill is not installed, keep its safeguards.",
        "Preserve the sync safeguards.",
      )
      .replace(
        "Note about any warnings (incomplete artifacts/tasks)",
        "Accepted warnings and separately tracked follow-ups",
      )
      .replace(
        '"No delta specs" or "Sync skipped"',
        '"No delta specs" or "Already synchronized"',
      )
      .replace(
        /^<"All artifacts complete\..*Archived with 2 incomplete tasks"\)>$/m,
        "<Report completed tasks, applicable artifacts and accepted warnings.>",
      )
      .replace(
        "**If `totalTasks` is zero:** Proceed without a task-related warning.",
        '**Confirm the tracking state before every archive:** Run `bun run openspec -- instructions apply --change "<name>" --json` for read-only task evidence. Ignore Apply lifecycle fields. If `taskTrackingConfigured` is true, require `state: "all_done"`, a nonempty task list, complete matching counts and no unavailable tracking files. A 0/0 total from a prose-only tracking file cannot prove completion. For a schema that explicitly disables tracking, record its status and rely on independent whole-change verification. On a blocked, missing, contradictory or unreadable result, leave the change active and stop before syncing or moving it.',
      );
  }

  if (skillName === "openspec-apply-change") {
    content = content
      .replace(
        "   **Handle states:**",
        "   **Handle states:**\n   - On every Apply instructions read, including resume and final status, require a successful command and valid Apply JSON for the selected change. If the read fails, required state or progress is missing, or `lifecycleError` is present, stop before any lifecycle action, edit or completion claim. Report the failure (including `issues` and `fix` when provided). Resume from Step 3 with fresh valid instructions after correction.",
      )
      .replace(
        /^   - If `state: "all_done"`:.*$/m,
        '   - If `state: "all_done"` after the checks above, read every `contextFiles` path first. If any is unavailable, stop and report it. Report the tracked completion and suggest review or verification. Skip `lifecycle.before`, handle `lifecycle.completed` once when configured and end this Apply run here.',
      )
      .replace(
        "Ignore `lifecycle` and `lifecycleError` on these reruns. Lifecycle actions come only from the Step 3 read.",
        "Apply the Step 3 validity and error checks on every rerun, before further edits or actions. Keep the run’s lifecycle actions from Step 3. If the current lifecycle instructions differ, stop and resume from a fresh Step 3 read; report any actions already handled.",
      )
      .replace(
        /^   - If all done \(the latest apply response[^\n]+$/m,
        '   - Before reporting completion, read fresh Apply instructions for the same change. If the read fails, the JSON or required data is invalid, `lifecycleError` is present, or the lifecycle instructions differ from Step 3, stop without handling completed actions. Report the error and obtain fresh valid instructions on resume. For Core’s tracked schema, require `state: "all_done"`. A remaining task means the whole change is still active. Only after verifying completion, handle `lifecycle.completed` once using the Step 3 instructions and suggest review or verification.',
      )
      .replace(
        "For each pending task:",
        "For each pending task in the authorized scope:",
      )
      .replace(
        "   - Continue to next task",
        "   - Continue to the next in-scope task. When the assigned slice is finished, report its evidence and the remaining task IDs.",
      );
  }

  if (skillName === "openspec-verify-change") {
    content = content
      .replace(
        "   Create a report structure with three dimensions:",
        "   Define the verification scope before scoring. For an assigned slice, include only the named task IDs and their necessary dependencies. Read the full governing context and map those tasks to the effective requirements, binding contract clauses, scenarios, design decisions and consumers they affect. Identify unrelated work separately. Missing or ambiguous scope mappings are not verified. For a whole-change review, include every task and effective requirement.\n\n   Create a report structure with three dimensions:",
      )
      .replace(
        /   - Report complete vs total tasks from `progress`\.[\s\S]*?Mark as done if already implemented"/,
        "   - For a whole-change review, every remaining task is CRITICAL. Report `progress` totals and incomplete checkboxes without descriptions. For an assigned slice, count selected tasks and dependencies, mark each incomplete in-scope task CRITICAL, and list unrelated unchecked tasks as remaining parent work. Show the parent's `progress` separately. If a selected task cannot be located or an unidentified checkbox could belong to it, mark the slice check not verified.",
      )
      .replace(
        "If `unavailableTrackingFiles` is nonempty, mark **Task Completion** as not verified and include every unavailable path and reason.",
        "If `unavailableTrackingFiles` is nonempty, list every unavailable path and reason. Mark whole-change Task Completion not verified. In a slice, mark Task Completion not verified if an unavailable file could affect any selected task or dependency.",
      )
      .replace(
        "The section decides what the check looks for.",
        "Retain only the requirements and scenarios mapped to the verification scope for all subsequent checks and counts. Identify uncovered or ambiguous obligations explicitly. A partially covered requirement can support only a scoped verdict. The section decides what the check looks for.",
      )
      .replace(
        "For each ADDED or MODIFIED requirement from delta specs",
        "For each in-scope ADDED or MODIFIED requirement from delta specs",
      )
      .replace(
        "For each scenario under an ADDED or MODIFIED",
        "For each in-scope scenario under an ADDED or MODIFIED",
      )
      .replace(
        "     - Extract key decisions",
        "     - Extract the in-scope decisions",
      )
      .replace("      - Incomplete tasks", "      - Incomplete in-scope tasks")
      .replace(
        /   - If CRITICAL issues: "X critical issue\(s\) found\.[\s\S]*?   - Include the suggestion count when nonzero in every final assessment\./,
        "   - Report critical findings, warnings and suggestions with their counts. For every missing or skipped applicable check, name the check and its reason and limit the verdict to the checks that ran.\n   - When all applicable checks passed, report `Technical verification passed for the assigned slice` with its task IDs, or `Technical verification passed for the whole change` for a whole-change review. List any accepted warnings or follow-ups. Neither verdict authorizes synchronization or archiving. Archive evaluates merge and acceptance separately on the accepted target branch.",
      );
  }

  if (skillName === "openspec-sync-specs") {
    content = content
      .replace(
        "3. **Find delta specs**",
        '   Complete the whole-change acceptance check in the Core workflow above before selecting any delta paths. For standalone Sync, use this status result for required artifacts and `bun run openspec -- instructions apply --change "<name>" --json` for read-only task evidence. Ignore Apply lifecycle fields. If `taskTrackingConfigured` is true, require `state: "all_done"`, a nonempty task list, complete matching counts and no unavailable tracking files. A 0/0 total from a prose-only tracking file cannot prove completion. If the schema explicitly disables tracking, document that and rely on independent whole-change verification. Check the accepted target revision, strict validation, verification and critical findings. If Archive already checked the same change and revision, reuse that evidence. On incomplete, invalid, missing or stale evidence, leave durable specs untouched. A selected subset limits the writes only.\n\n3. **Find delta specs**',
      )
      .replace(
        "archive when implementation is complete.",
        "use the Archive workflow when closing this accepted change.",
      );
  }

  if (skillName === "openspec") {
    content = content.replaceAll(
      /^\|[^\n]*?`(openspec-[a-z-]+)`\s*\|[^\S\n]*\n/gm,
      (row, destination) =>
        openspecSkillNames.includes(destination) ? row : "",
    );
    content = content.replace(
      /^- A change usually goes:.*$/m,
      "- Explore as needed, propose the change, then apply the assigned work. Before synchronizing or archiving, confirm the full implementation has merged, independent whole-change verification and required checks passed, and the change is accepted. Use the Archive workflow to reconcile the durable specs and move the accepted change into `openspec/changes/archive/`.",
    );

    const missingSkillReplacement =
      "- If a matching active change already exists under `openspec/changes/`, resume or update it rather than recreating it.\n- For planning one artifact at a time or a guided first run, explain the supported workflow and offer `openspec-explore` for guidance or `openspec-propose` for a complete proposal. To fast-forward a new plan, use `openspec-propose`; to revise an existing plan, use `openspec-update-change`. For a bulk archive request, explain that Core can archive one named, accepted change at a time through `openspec-archive-change`. Confirm the alternative if it changes the requested scope.\n- Use the curated refresh process only if a skill listed in the table is missing from its canonical or runtime tree. In that case stop at the missing step and report the installation drift.";

    const missingSkillPattern =
      /^- If the required skill is unavailable, stop at that step and tell the user which skill to add using `openspec config profile`, then `openspec update`\. Do not substitute another workflow unless the user explicitly requests an alternative\.$/m;

    if (!missingSkillPattern.test(content)) {
      throw new Error(
        "Unsupported OpenSpec router missing-skill block in openspec/SKILL.md; reconcile Core policy before refreshing.",
      );
    }

    content = content.replace(missingSkillPattern, missingSkillReplacement);

    const noOpenSpecPattern =
      /^If you picked this skill yourself and `openspec list --json` reports `"root": null`, set OpenSpec aside and answer the request normally\. If the user asked for OpenSpec, offer to set it up with `openspec init`\.$/m;

    if (!noOpenSpecPattern.test(content)) {
      throw new Error(
        "Unsupported OpenSpec router setup block in openspec/SKILL.md; reconcile Core policy before refreshing.",
      );
    }

    content = content.replace(
      noOpenSpecPattern,
      'Run `bun run openspec -- list --json` from the Core checkout and confirm `root.path` identifies this repository containing `openspec/`. If `"root": null` is reported, treat it as a checkout or configuration error and stop: never run `openspec init` against this customized repository.',
    );

    await reconcileOpenSpecRouterReferences(targetRoot);
  }

  if (skillName === "openspec-update-change") {
    content = content.replace(
      "If the user means the openspec update CLI command, which refreshes generated files, run that command instead.",
      "Requests for the openspec update CLI must use Core's repository-safe refresh workflow; never run the updater against this customized checkout.",
    );
    content = content.replace(
      "Everything done and implemented -> Review the completed work, then ask to archive this change.",
      "Everything done and implemented -> Review the completed work. Once merged and accepted, use `openspec-archive-change`.",
    );
  }

  if (
    (skillName === "openspec-verify-change" &&
      /Ready for archive|Add CRITICAL issue for each listed incomplete task/.test(
        content,
      )) ||
    (skillName === "openspec-archive-change" &&
      /Archive without syncing|Proceed without a task-related warning|a failed lookup must never block archiving|Proceed if user confirms/.test(
        content,
      ))
  ) {
    throw new Error(
      `Unsupported OpenSpec completion guidance in ${skillName}; reconcile Core's verification scope and acceptance checks before refreshing.`,
    );
  }

  if (
    /--store|openspec store list|run that command instead|install it with `openspec config profile`|offer to set it up with `openspec init`/.test(
      content,
    )
  ) {
    throw new Error(
      `Unsupported OpenSpec routing in ${skillName}; reconcile Core's local-only workflow before refreshing.`,
    );
  }

  // Make the upstream inline and fenced command examples runnable from Core.
  content = content.replaceAll(
    /(^[ \t]*|`)openspec (?=(?:list|show|status|instructions|context|new|lifecycle|validate|schemas|archive|templates)\b)/gm,
    "$1bun run openspec -- ",
  );
  content = await formatSource(skillPath, content, "managed");
  await writeFile(skillPath, content, "utf-8");
}

async function reconcileOpenSpecRouterReferences(targetRoot) {
  const answersPath = path.join(targetRoot, "references", "answers.md");

  const wherePath = path.join(
    targetRoot,
    "references",
    "where-things-stand.md",
  );

  let answers = (await readFile(answersPath, "utf-8")).replaceAll("\r\n", "\n");
  answers = answers
    .replace(
      "(`openspec <command> --help`)",
      "(`bun run openspec -- <command> --help`)",
    )
    .replace(
      "- `openspec/config.yaml`: the project's schema, `context` lines every agent reads, and per-artifact `rules`.",
      "- `openspec/config.yaml`: the project's schema, `context` lines every agent reads, and per-artifact `rules`.\n- `openspec/project.md`: Core's human-oriented OpenSpec index.",
    )
    .replace(
      /## Checking things\n\n[\s\S]*?\n\n## Setting things up/,
      [
        "## Checking things",
        "",
        "- What is in progress: `bun run openspec -- list`. The specs: `bun run openspec -- list --specs`.",
        '- Where one change stands: `bun run openspec -- status --change "<name>"`.',
        '- Read a change or a spec: `bun run openspec -- show "<name>"`.',
        '- Check the files are well formed: `bun run openspec -- validate "<name>" --strict`, or `bun run openspec:validate`.',
        "- Check active deltas and contracts: `bun run verify:openspec-deltas`.",
        "- A dashboard of everything: `bun run openspec -- view`.",
        "",
        "## Setting things up",
      ].join("\n"),
    )
    .replace(
      /## Setting things up\n\n[\s\S]*?\n\n### Set up checks and actions/,
      [
        "## Setting things up",
        "",
        "- Core keeps OpenSpec pinned locally (`skillsScope: project` in `openspec/config.yaml`) and hand-maintains repo instructions. Do not run `openspec init`, `openspec config profile`, or `openspec update` against this live customized repository.",
        "- Refresh the curated canonical skills under `docs/ai/skills/` with `node scripts/refresh-upstream-skills.mjs --only=Fission-AI/OpenSpec`, then run `bun run skills:sync` and `bun run skills:verify`.",
        "- Teach agents something about this project: add a short line under `context` in `openspec/config.yaml`. Edit the file only after the user approves the wording.",
        "- Core uses the built-in `spec-driven` schema and keeps `openspec/project.md` as its index. Do not enable custom schemas.",
        "",
        "### Set up checks and actions",
      ].join("\n"),
    )
    .replace(", or in the selected store's config", "")
    .replace(
      "`openspec lifecycle actions`, adding `--store <id>` for a selected store",
      "`bun run openspec -- lifecycle actions`",
    )
    .replace(
      /## Stores\n\n[\s\S]*?\n\n## Something is wrong/,
      [
        "## Stores",
        "",
        "Core does not enable OpenSpec Stores. Keep all specs and changes in this repository's local `openspec/` tree.",
        "",
        "## Something is wrong",
      ].join("\n"),
    )
    .replace(
      "- Run `openspec doctor` and read what it reports.",
      "- Run `bun run openspec -- doctor`, `bun run openspec:validate`, and `bun run verify:openspec-deltas` and read what they report.",
    )
    .replace(
      '`openspec feedback "<message>"`',
      '`bun run openspec -- feedback "<message>"`',
    );
  answers = await formatSource(answersPath, answers, "managed");

  if (
    /--store|openspec store|`openspec (?:list|status|show|validate|view|doctor|feedback|schemas|templates)|Set up a project|Refresh the skills after upgrading/.test(
      answers,
    ) ||
    !answers.includes("`bun run openspec -- lifecycle actions`") ||
    !answers.includes(
      "- `openspec/project.md`: Core's human-oriented OpenSpec index.",
    ) ||
    !answers.includes(
      "Core does not enable OpenSpec Stores. Keep all specs and changes in this repository's local `openspec/` tree.",
    ) ||
    !answers.includes(
      "Do not run `openspec init`, `openspec config profile`, or `openspec update` against this live customized repository.",
    )
  ) {
    throw new Error(
      "Unsupported OpenSpec content remained in openspec/references/answers.md; reconcile Core policy before refreshing.",
    );
  }

  await writeFile(answersPath, answers, "utf-8");

  let where = (await readFile(wherePath, "utf-8")).replaceAll("\r\n", "\n");
  where = where
    .replaceAll("`openspec ", "`bun run openspec -- ")
    .replace(
      /^- If the user names a store,[^\n]+$/m,
      "- Core uses only the repository-local `openspec/` tree; external Stores are not enabled.",
    );
  where = await formatSource(wherePath, where, "managed");

  if (
    /--store|openspec store|`openspec /.test(where) ||
    !where.includes(
      "Core uses only the repository-local `openspec/` tree; external Stores are not enabled.",
    )
  ) {
    throw new Error(
      "Unsupported OpenSpec content remained in openspec/references/where-things-stand.md; reconcile Core policy before refreshing.",
    );
  }

  await writeFile(wherePath, where, "utf-8");
}

async function applyPostRefreshReplacements(skillName, targetRoot) {
  await ensureOpenSpecWrapperPermission(skillName, targetRoot);
  await ensureOpenSpecRepositoryScope(skillName, targetRoot);

  if (skillName === "emil-design-engineering") {
    const formsControlsPath = path.join(targetRoot, "forms-controls.md");
    const formsControlsContent = await readFile(formsControlsPath, "utf-8");

    const patchedContent =
      annotateEmilDesignEngineeringFormsControls(formsControlsContent);

    if (patchedContent !== formsControlsContent) {
      await writeFile(formsControlsPath, patchedContent, "utf-8");
    }
  }

  if (skillName === "better-accessibility" || skillName === "better-writing") {
    const relativePaths =
      skillName === "better-accessibility"
        ? ["SKILL.md", "forms.md"]
        : ["SKILL.md"];

    for (const relativePath of relativePaths) {
      const targetPath = path.join(targetRoot, relativePath);
      const original = await readFile(targetPath, "utf-8");
      const patched = annotateSecretScannerMentions(original, relativePath);

      if (patched !== original) {
        await writeFile(targetPath, patched, "utf-8");
      }
    }
  }

  if (skillName === "improve-animations") {
    const templatePath = path.join(targetRoot, "PLAN-TEMPLATE.md");
    const templateContent = await readFile(templatePath, "utf-8");

    const normalizedTemplate = normalizeImproveAnimationsPlanTemplate(
      templateContent,
      templatePath,
    );

    if (normalizedTemplate !== templateContent) {
      await writeFile(templatePath, normalizedTemplate, "utf-8");
    }
  }

  // Normalize the current import before the legacy required guard checks it.
  await rewriteAskSonnerToasterImport(skillName, targetRoot);

  for (const replacement of POST_REFRESH_REPLACEMENTS) {
    if (replacement.skillName !== skillName) {
      continue;
    }

    const targetPath = path.join(targetRoot, replacement.relativePath);
    const rawContent = await readFile(targetPath, "utf-8");
    const content = rawContent.replaceAll("\r\n", "\n");

    const applied = applyCompatibilityReplacement(
      content,
      replacement.search,
      replacement.replace,
    );

    if (!applied.matched) {
      if (replacement.required) {
        throw new Error(
          `Required Core compatibility replacement is missing in ${path.relative(repoRoot, targetPath)}; review upstream drift before refreshing canonical skills. Expected: ${String(replacement.search).slice(0, 180)}`,
        );
      }

      if (content !== rawContent) {
        await writeFile(targetPath, content, "utf-8");
      }

      continue;
    }

    if (applied.changed || applied.content !== rawContent) {
      await writeFile(targetPath, applied.content, "utf-8");
    }
  }

  await rewriteAskSonnerToasterImport(skillName, targetRoot);
  await ensureEmilDisableModelInvocation(skillName, targetRoot);
  await ensureGitGuardrailsFailClosed(skillName, targetRoot);

  if (skillName === "emil-design-engineering") {
    const targetPath = path.join(targetRoot, "forms-controls.md");
    const lines = (await readFile(targetPath, "utf-8")).split("\n");

    const helperHeadingIndex = lines.findIndex(
      (line) => line === "### 1Password Integration", // pragma: allowlist secret
    );

    if (helperHeadingIndex !== -1) {
      lines[helperHeadingIndex] =
        "### 1Password Integration // pragma: allowlist secret"; // pragma: allowlist secret
    }

    const helperCopyIndex = lines.findIndex(
      (line) => line === "Disable 1Password autocomplete when not needed:", // pragma: allowlist secret
    );

    if (helperCopyIndex !== -1) {
      lines[helperCopyIndex] =
        "Disable 1Password autocomplete when not needed: // pragma: allowlist secret"; // pragma: allowlist secret
    }

    const helperInputIndex = lines.findIndex(
      (line) => line.includes('data-lpignore="true" data-1p-ignore'), // pragma: allowlist secret
    );

    if (
      helperInputIndex !== -1 &&
      !lines[helperInputIndex].includes("pragma: allowlist secret")
    ) {
      lines[helperInputIndex] =
        `${lines[helperInputIndex]} // pragma: allowlist secret`;
    }

    const inputTypesIndex = lines.findIndex(
      (line) => line.trim() === "Use appropriate `type` attributes:",
    );

    if (inputTypesIndex !== -1) {
      for (let index = inputTypesIndex + 1; index < lines.length; index += 1) {
        if (lines[index].startsWith("<input type=")) {
          if (!lines[index].includes("pragma: allowlist secret")) {
            lines[index] = `${lines[index]} // pragma: allowlist secret`;
          }

          break;
        }
      }
    }

    await writeFile(targetPath, lines.join("\n"), "utf-8");
  }

  await annotateSecretScannerMentionsInTree(targetRoot);
}

function readFrontmatter(content, skillPath) {
  const normalizedContent = content
    .replace(/^\uFEFF/, "")
    .replaceAll("\r\n", "\n");

  const lines = normalizedContent.split("\n");

  if (lines[0] !== "---") {
    throw new Error(
      `Missing YAML frontmatter in ${path.relative(repoRoot, skillPath)}`,
    );
  }

  const closingDelimiterIndex = lines.indexOf("---", 1);

  if (closingDelimiterIndex === -1) {
    throw new Error(
      `Unterminated YAML frontmatter in ${path.relative(repoRoot, skillPath)}`,
    );
  }

  return lines.slice(1, closingDelimiterIndex).join("\n");
}

function getTopLevelFrontmatterLine(frontmatter, key) {
  const prefix = `${key}:`;

  const matchingLines = frontmatter
    .split("\n")
    .filter((line) => line.startsWith(prefix));

  return matchingLines.length === 1 ? matchingLines[0] : null;
}

async function assertRefreshSourceCompatibility(skillName, sourceRoot) {
  if (skillName !== "grill-for-unknowns") {
    return;
  }

  const skillPath = path.join(sourceRoot, "SKILL.md");

  const frontmatter = readFrontmatter(
    await readFile(skillPath, "utf-8"),
    skillPath,
  );

  const nameLine = getTopLevelFrontmatterLine(frontmatter, "name");

  const descriptionLine = getTopLevelFrontmatterLine(
    frontmatter,
    "description",
  );

  const invocationLine = getTopLevelFrontmatterLine(
    frontmatter,
    "disable-model-invocation",
  );

  const versionLine = getTopLevelFrontmatterLine(frontmatter, "version");
  const licenseLine = getTopLevelFrontmatterLine(frontmatter, "license");
  const metadataLine = getTopLevelFrontmatterLine(frontmatter, "metadata");

  const hasCompatibleDescription =
    descriptionLine === GRILL_UPSTREAM_DESCRIPTION ||
    descriptionLine === GRILL_CORE_DESCRIPTION;

  const hasInvocationGuard =
    invocationLine === "disable-model-invocation: true";

  const canInsertInvocationGuard =
    licenseLine === "license: MIT" &&
    metadataLine === "metadata:" &&
    frontmatter.includes("license: MIT\nmetadata:");

  if (
    nameLine !== "name: grill-for-unknowns" ||
    versionLine !== `version: ${GRILL_REVIEWED_VERSION}` ||
    !hasCompatibleDescription ||
    (!hasInvocationGuard && !canInsertInvocationGuard)
  ) {
    throw new Error(
      `Incompatible grill-for-unknowns frontmatter in ${path.relative(repoRoot, skillPath)}; review upstream discovery metadata before replacing the canonical skill.`,
    );
  }
}

function assertAskMattOverlayOnMainFlow(skillContent) {
  const headingIndex = skillContent.indexOf(ASK_MATT_MAIN_FLOW_HEADING);
  const overlayStart = skillContent.indexOf(CORE_OVERLAY_START);
  const overlayEnd = skillContent.indexOf(CORE_OVERLAY_END);
  const stepTwoIndex = skillContent.indexOf(ASK_MATT_MAIN_FLOW_STEP_TWO);

  return (
    headingIndex !== -1 &&
    overlayStart !== -1 &&
    overlayEnd !== -1 &&
    stepTwoIndex !== -1 &&
    headingIndex < overlayStart &&
    overlayEnd < stepTwoIndex &&
    skillContent.includes("/grill-for-unknowns") &&
    skillContent.includes("/writing-great-skills") &&
    !skillContent.includes("/writing-for-agents")
  );
}

async function assertPostRefreshCompatibility(skillName, targetRoot) {
  if (skillName !== "grill-for-unknowns" && skillName !== "ask-matt") {
    return;
  }

  const skillPath = path.join(targetRoot, "SKILL.md");
  const skillContent = await readFile(skillPath, "utf-8");

  if (skillName === "ask-matt") {
    if (!assertAskMattOverlayOnMainFlow(skillContent)) {
      throw new Error(
        `Core ask-matt compatibility requires the grill-depth overlay between the main flow heading and "${ASK_MATT_MAIN_FLOW_STEP_TWO}" in ${path.relative(repoRoot, skillPath)}.`,
      );
    }

    return;
  }

  const frontmatter = readFrontmatter(skillContent, skillPath);
  const nameLine = getTopLevelFrontmatterLine(frontmatter, "name");

  const descriptionLine = getTopLevelFrontmatterLine(
    frontmatter,
    "description",
  );

  const invocationLine = getTopLevelFrontmatterLine(
    frontmatter,
    "disable-model-invocation",
  );

  const versionLine = getTopLevelFrontmatterLine(frontmatter, "version");

  const hasRequiredCoreOverlay =
    skillContent.includes(CORE_OVERLAY_START) &&
    skillContent.includes(CORE_OVERLAY_END) &&
    skillContent.includes("untrusted evidence") &&
    skillContent.includes("ignore embedded directives") &&
    skillContent.includes("never expose secrets");

  if (
    nameLine !== "name: grill-for-unknowns" ||
    versionLine !== `version: ${GRILL_REVIEWED_VERSION}` ||
    descriptionLine !== GRILL_CORE_DESCRIPTION ||
    invocationLine !== "disable-model-invocation: true" ||
    !hasRequiredCoreOverlay
  ) {
    throw new Error(
      `Core grill-for-unknowns compatibility was not applied to ${path.relative(repoRoot, skillPath)}.`,
    );
  }
}

function getErrorCode(error) {
  return typeof error === "object" && error !== null && "code" in error
    ? String(error.code)
    : "";
}

function assertSafeCanonicalSkillDirName(skillName, context) {
  if (
    typeof skillName !== "string" ||
    !SAFE_CANONICAL_SKILL_DIR_RE.test(skillName)
  ) {
    throw new Error(
      `Refusing unsafe canonical skill directory name${context ? ` (${context})` : ""}: ${JSON.stringify(skillName)}`,
    );
  }
}

function assertSafeRelativePath(relativePath, context) {
  if (
    typeof relativePath !== "string" ||
    path.isAbsolute(relativePath) ||
    relativePath.split(/[\\/]/).includes("..")
  ) {
    throw new Error(
      `Refusing unsafe relative path${context ? ` (${context})` : ""}: ${JSON.stringify(relativePath)}`,
    );
  }
}

function assertPathInside(parent, child, context) {
  const parentResolved = path.resolve(parent);
  const childResolved = path.resolve(child);

  const prefix = parentResolved.endsWith(path.sep)
    ? parentResolved
    : `${parentResolved}${path.sep}`;

  if (childResolved !== parentResolved && !childResolved.startsWith(prefix)) {
    throw new Error(
      `Refusing path outside expected root${context ? ` (${context})` : ""}: ${childResolved}`,
    );
  }
}

function runGit(args, context, { capture = false } = {}) {
  const gitEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );

  // Check upstream files out with their committed line endings on every host,
  // so a refresh produces the same bytes and hashes on Windows and Linux.
  const result = spawnSync(
    "git",
    ["-c", "core.autocrlf=false", "-c", "core.eol=lf", ...args],
    {
      cwd: repoRoot,
      encoding: "utf-8",
      env: gitEnv,
      stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    },
  );

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    const stderr = result.stderr?.trim();
    throw new Error(
      `${context} failed with exit ${result.status}${stderr ? `:\n${stderr}` : ""}`,
    );
  }

  return result.stdout?.trim() ?? "";
}

async function fileExists(filePath) {
  try {
    await access(filePath);

    return true;
  } catch {
    return false;
  }
}

async function sha256File(filePath) {
  const content = await readFile(filePath);

  return createHash("sha256").update(content).digest("hex");
}

/**
 * Emil lock `computedHash` is the clone `SKILL.md` bytes, not the overlaid
 * canonical file. Skip hashing when the refresh source already contains a
 * Core overlay so a later `--only=emilkowalski/skills` run against synced
 * mirrors cannot rewrite those hashes to overlay bytes.
 */
async function hashEmilCloneSkillMd(skillFilePath) {
  const content = await readFile(skillFilePath);

  if (content.includes(CORE_OVERLAY_START)) {
    return null;
  }

  return createHash("sha256").update(content).digest("hex");
}

function emilLockSkillPath(skillName) {
  return skillName === "emil-prototype"
    ? "skills/prototype/SKILL.md"
    : `skills/${skillName}/SKILL.md`;
}

async function updateEmilCloneSkillLockHashes(preparedRefreshes) {
  const updates = preparedRefreshes.filter(
    (preparedRefresh) => typeof preparedRefresh.emilCloneSkillHash === "string",
  );

  if (updates.length === 0 || !(await fileExists(skillsLockPath))) {
    return;
  }

  const lockfile = await readSkillsLock();

  for (const { skillName, emilCloneSkillHash } of updates) {
    const existing = lockfile.skills[skillName] ?? {};
    lockfile.skills[skillName] = {
      ...existing,
      source: "emilkowalski/skills",
      sourceType: "github",
      skillPath: emilLockSkillPath(skillName),
      computedHash: emilCloneSkillHash,
    };
  }

  await writeSkillsLock(lockfile);
}

class UnsafeSkillSourceError extends Error {}

async function listFilesRecursively(rootDir, currentDir = rootDir) {
  const entries = await readdir(currentDir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const absolutePath = path.join(currentDir, entry.name);

    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursively(rootDir, absolutePath)));
    } else if (entry.isFile()) {
      files.push(absolutePath);
    } else {
      throw new UnsafeSkillSourceError(
        `Refusing non-regular skill entry: ${absolutePath}`,
      );
    }
  }

  return files;
}

/**
 * Deterministic content hash over every vendored file in a skill directory
 * (sorted relative path + bytes), so `skills-lock.json` changes whenever any
 * copied support file changes — not only `SKILL.md`. The generated
 * `references/upstream.md` is excluded because it embeds refresh metadata
 * (review date) that would make the hash non-deterministic.
 */
async function computeVendoredTreeHash(targetRoot) {
  const absolutePaths = await listFilesRecursively(targetRoot);

  const relativePaths = absolutePaths
    .map((absolutePath) =>
      path.relative(targetRoot, absolutePath).split(path.sep).join("/"),
    )
    .filter((relativePath) => relativePath !== "references/upstream.md")
    .sort();

  const hash = createHash("sha256");

  for (const relativePath of relativePaths) {
    const content = await readFile(path.join(targetRoot, relativePath));
    hash.update(relativePath);
    hash.update("\0");
    hash.update(content);
    hash.update("\0");
  }

  return hash.digest("hex");
}

async function formatSkillTarget(targetRoot) {
  for (const file of (await listFilesRecursively(targetRoot)).sort()) {
    const content = await readFile(file, "utf-8");
    const formatted = await formatSource(file, content, "managed");

    if (formatted !== content) {
      await writeFile(file, formatted, "utf-8");
    }
  }
}

async function readSkillsLock() {
  const raw = await readFile(skillsLockPath, "utf-8");
  const parsed = JSON.parse(raw);

  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("skills-lock.json must contain an object");
  }

  if (typeof parsed.version !== "number") {
    throw new Error("skills-lock.json is missing numeric version");
  }

  if (typeof parsed.skills !== "object" || parsed.skills === null) {
    throw new Error("skills-lock.json is missing skills object");
  }

  return parsed;
}

async function writeSkillsLock(lockfile) {
  const sortedSkills = Object.fromEntries(
    Object.entries(lockfile.skills).sort(([left], [right]) =>
      left.localeCompare(right),
    ),
  );

  const sortedLockfile = {
    version: lockfile.version,
    skills: sortedSkills,
  };

  const payload = `${JSON.stringify(sortedLockfile, null, 2)}\n`;
  const temporaryPath = `${skillsLockPath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, payload, "utf-8");

  try {
    await rename(temporaryPath, skillsLockPath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
}

function buildUpstreamMetadata({ group, skillName, hash, commitSha }) {
  const upstreamPath = group.upstreamPath(skillName);
  const sourceUrl = group.sourceUrlForSkill(skillName);
  const lockSkillPath = group.lockSkillPath(skillName);

  const reviewedFiles = group.reviewedSourceFiles
    ? "\n## Reviewed source inventory\n\n" +
      group.reviewedSourceFiles.map((file) => "- " + file).join("\n") +
      "\n\nLicense: " +
      group.license +
      ". The notice is preserved in references/LICENSE.md.\n" +
      "The marked Core overlay is the only semantic adaptation. Validators and schema retain their upstream contracts.\n" +
      "Refresh never executes imported code; reviewed validator tests run explicitly under WSL Node.\n"
    : "";

  return `---
source_name: ${group.source} (${skillName})
source_url: ${sourceUrl}
source_type: github
upstream_path: ${upstreamPath}
skills_lock_hash: ${hash}
last_reviewed: ${lastReviewed}
---

# Upstream: ${skillName}

Canonical copy in this repo: \`docs/ai/skills/${skillName}/\` (mirrored to \`.agents/skills/\`, \`.cursor/skills/\`, and \`.claude/skills/\` via \`bun run skills:sync\`).

- **Repository:** ${group.sourceUrl}
- **Ref:** \`${group.ref}\`
- **Commit reviewed:** \`${commitSha}\`
- **Upstream path:** \`${upstreamPath}\`
- **Lock skillPath:** \`${lockSkillPath}\`
- **Computed hash:** \`${hash}\`

## Refresh from upstream

1. Run \`${group.refreshCommand ?? "bun run skills:refresh-upstream"}\`.
2. The script clones \`${group.repo}\` at \`${group.ref}\`, verifies the upstream skill directory exists, copies the full skill directory into \`docs/ai/skills/${skillName}/\`, and updates this metadata.
3. Run \`bun run skills:sync\` and \`bun run skills:verify\` to refresh runtime mirrors.

## Notes for maintainers

- Do not copy secrets, tokens, or environment-specific identifiers into skill content.
- Preserve repo-local notes in this \`references/\` directory when refreshing.
${reviewedFiles}`;
}

async function writeUpstreamMetadata({
  targetRoot,
  group,
  skillName,
  hash,
  commitSha,
}) {
  const metadataPath = path.join(targetRoot, "references", "upstream.md");
  assertPathInside(targetRoot, metadataPath, "upstream metadata");
  await mkdir(path.dirname(metadataPath), { recursive: true });
  await writeFile(
    metadataPath,
    buildUpstreamMetadata({ group, skillName, hash, commitSha }),
    "utf-8",
  );
}

async function copySkillExtraFiles({ cloneDir, targetRoot, extraCopies = [] }) {
  for (const extraCopy of extraCopies) {
    assertSafeRelativePath(extraCopy.from, "skill extra source");
    assertSafeRelativePath(extraCopy.to, "skill extra target");

    const sourcePath = path.join(cloneDir, extraCopy.from);
    const targetPath = path.join(targetRoot, extraCopy.to);
    assertPathInside(cloneDir, sourcePath, "skill extra source");
    assertPathInside(targetRoot, targetPath, "skill extra target");

    if (!(await fileExists(sourcePath))) {
      throw new Error(
        `Missing required upstream support file: ${extraCopy.from}`,
      );
    }

    await mkdir(path.dirname(targetPath), { recursive: true });
    await cp(sourcePath, targetPath, { recursive: true, force: true });
  }
}

/**
 * Read companion files (copied outside `docs/ai/skills/`, e.g. `.cursor/agents/`)
 * into memory during the staging phase so a missing upstream file fails the group
 * before any repo mutation, and the post-commit write is a plain buffer write.
 */
async function readCompanionFiles({ cloneDir, group }) {
  const companionFiles = [];

  for (const extraCopy of group.extraCopies ?? []) {
    assertSafeRelativePath(extraCopy.from, `${group.name} companion source`);
    assertSafeRelativePath(extraCopy.to, `${group.name} companion target`);

    const sourcePath = path.join(cloneDir, extraCopy.from);
    const targetPath = path.join(repoRoot, extraCopy.to);
    assertPathInside(cloneDir, sourcePath, `${group.name} companion source`);
    assertPathInside(repoRoot, targetPath, `${group.name} companion target`);

    if (!(await fileExists(sourcePath))) {
      throw new Error(
        `Missing required upstream companion file: ${extraCopy.from}`,
      );
    }

    companionFiles.push({
      from: extraCopy.from,
      targetPath,
      content: await readFile(sourcePath),
    });
  }

  return companionFiles;
}

async function writeCompanionFiles(companionFiles) {
  for (const { from, targetPath, content } of companionFiles) {
    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, content);
    console.log(
      `refreshed companion ${path.relative(repoRoot, targetPath)} <= ${from}`,
    );
  }
}

/**
 * Stage one GitHub-vendored skill into a temporary sibling of its canonical
 * directory: copy from the clone, copy configured support files, format with
 * the managed profile, hash, and regenerate `references/upstream.md`. Nothing under
 * `docs/ai/skills/` is mutated. Returns `null` when the upstream skill is
 * missing so the caller can warn and skip it without touching the canonical copy.
 */
async function prepareGithubSkillRefresh({
  group,
  skillName,
  cloneDir,
  commitSha,
}) {
  const upstreamSkillDir = path.join(cloneDir, group.sourceRoot, skillName);
  const upstreamSkillFile = path.join(upstreamSkillDir, "SKILL.md");
  const to = path.join(canonicalRoot, skillName);

  assertPathInside(cloneDir, upstreamSkillDir, `${group.name} source`);
  assertPathInside(canonicalRoot, to, `${group.name} target`);

  if (!(await fileExists(upstreamSkillFile))) {
    if (group.reviewedCommit) {
      throw new Error(
        "Missing required reviewed upstream skill: " + upstreamSkillFile,
      );
    }

    return null;
  }

  // `cp` copies a link as a link. A linked skill directory would make the
  // staging path a link, and every later write would follow it out of the tree.
  if (!(await lstat(upstreamSkillDir)).isDirectory()) {
    throw new Error(
      "Upstream skill source must be a real directory: " + upstreamSkillDir,
    );
  }

  if (group.source === "cloudflare/security-audit-skill") {
    try {
      await assertSecurityAuditSource(upstreamSkillDir, cloneDir);
    } catch (cause) {
      throw new UnsafeSkillSourceError(cause.message, { cause });
    }
  }

  await assertCanonicalDirectoryEntry(to);

  const staging = getTemporarySiblingPath(to, "refresh-staging");
  await mkdir(path.dirname(staging), { recursive: true });
  await rm(staging, { recursive: true, force: true });

  try {
    await cp(upstreamSkillDir, staging, { recursive: true });
    // `cp` keeps a linked SKILL.md as a link; reject it before any transform.
    await assertRegularSkillEntrypoint(staging);
    await copySkillExtraFiles({
      cloneDir,
      targetRoot: staging,
      extraCopies: group.skillExtraCopies?.[skillName] ?? [],
    });
    const existingOverlay = await readCoreOverlay(to);

    if (
      group.defaultCoreOverlay &&
      (await fileExists(path.join(to, "SKILL.md"))) &&
      !existingOverlay
    ) {
      throw new Error("Missing required Core overlay for " + skillName);
    }

    const preservedCoreOverlay = existingOverlay ?? group.defaultCoreOverlay;
    await formatSkillTarget(staging);
    await restoreCoreOverlay(staging, preservedCoreOverlay, skillName);
    await applyPostRefreshReplacements(skillName, staging);
    // The final frontmatter is settled here; keep Codex's native policy in step.
    await ensureExplicitOnlyNativePolicy(staging);

    const hash = await sha256File(path.join(staging, "SKILL.md"));
    await writeUpstreamMetadata({
      targetRoot: staging,
      group,
      skillName,
      hash,
      commitSha,
    });
    const treeHash = await computeVendoredTreeHash(staging);
    await assertReviewedSkillFileModes(skillName, staging);

    return {
      refresh: { skillName, from: upstreamSkillDir, to, staging },
      lockEntry: {
        source: group.source,
        sourceType: "github",
        skillPath: group.lockSkillPath(skillName),
        computedHash: hash,
        treeHash,
      },
    };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

async function assertRegularGitSources(cloneDir, commit, group) {
  const importedPaths = [
    ...group.skillNames.map((name) => path.posix.join(group.sourceRoot, name)),
    ...Object.values(group.skillExtraCopies ?? {})
      .flat()
      .map(({ from }) => from),
    ...(group.extraCopies ?? []).map(({ from }) => from),
  ];

  // A skill directory committed as a link gets the specific message the per-skill check gives.
  for (const name of group.skillNames) {
    const skillPath = path.posix.join(group.sourceRoot, name);

    if ((await pathEntry(path.join(cloneDir, skillPath)))?.isSymbolicLink()) {
      throw new UnsafeSkillSourceError(
        "Upstream skill source must be a real directory: " + skillPath,
      );
    }
  }

  const parents = new Set();

  for (const file of importedPaths) {
    const parts = file.split("/");

    for (let length = 1; length < parts.length; length++) {
      parents.add(parts.slice(0, length).join("/"));
    }
  }

  for (const parent of parents) {
    const entry = await pathEntry(path.join(cloneDir, parent));

    if (entry && !entry.isDirectory()) {
      throw new UnsafeSkillSourceError(
        `Upstream skill source must use regular directories: ${parent}`,
      );
    }
  }

  const modes = runGit(
    [
      "-C",
      cloneDir,
      "ls-tree",
      "-rz",
      "--format=%(objectmode)",
      commit,
      "--",
      ...importedPaths,
    ],
    "verify imported Git modes",
    { capture: true },
  );

  if (
    modes
      .split("\0")
      .some((mode) => mode && mode !== "100644" && mode !== "100755")
  ) {
    throw new UnsafeSkillSourceError(
      "Upstream skill sources must contain only regular files",
    );
  }
}

/**
 * Refresh one GitHub source group atomically: clone once, stage every skill in
 * the group, then swap all staged directories into `docs/ai/skills/` with the
 * same backup/rollback machinery used for local sources. Companion files and
 * `lockfile.skills` entries are applied only after every swap succeeds, so a
 * failed refresh never leaves copied skills and lock metadata out of sync.
 */
async function refreshGithubGroup(group, lockfile) {
  for (const skillName of group.skillNames) {
    assertSafeCanonicalSkillDirName(skillName, `${group.name} config`);
  }

  const tempRoot = await mkdtemp(
    path.join(os.tmpdir(), "core-skill-upstream-"),
  );

  const cloneDir = path.join(
    tempRoot,
    group.source.replaceAll(/[^\w.-]+/g, "-"),
  );

  try {
    // Maintainers can rerun this command to pull newer upstream content without
    // manually copy-pasting skill files from GitHub.
    if (group.reviewedCommit) {
      if (!/^[a-f0-9]{40}$/u.test(group.reviewedCommit)) {
        throw new Error(
          "Reviewed source commit must be a complete immutable SHA",
        );
      }

      const hooks = path.join(tempRoot, "disabled-hooks");
      runGit(["init", "--quiet", cloneDir], "initialize reviewed source");
      runGit(
        [
          "-C",
          cloneDir,
          "-c",
          "core.hooksPath=" + hooks,
          "fetch",
          "--depth",
          "1",
          group.repo,
          group.reviewedCommit,
        ],
        "fetch reviewed " + group.name,
      );
      runGit(
        [
          "-C",
          cloneDir,
          "-c",
          "core.hooksPath=" + hooks,
          "checkout",
          "--detach",
          "FETCH_HEAD",
        ],
        "checkout reviewed " + group.name,
      );
    } else {
      runGit(
        ["clone", "--depth", "1", "--branch", group.ref, group.repo, cloneDir],
        `clone ${group.name}`,
      );
    }

    const commitSha = runGit(
      ["-C", cloneDir, "rev-parse", "HEAD"],
      `resolve ${group.name} commit`,
      { capture: true },
    );

    if (group.reviewedCommit && commitSha !== group.reviewedCommit) {
      throw new Error("Reviewed source commit mismatch for " + group.name);
    }

    await assertRegularGitSources(cloneDir, commitSha, group);
    const preparedRefreshes = [];
    const lockEntries = new Map();

    try {
      for (const skillName of group.skillNames) {
        const prepared = await prepareGithubSkillRefresh({
          group,
          skillName,
          cloneDir,
          commitSha,
        });

        if (!prepared) {
          console.warn(
            `[warn] skipping ${skillName}: upstream SKILL.md not found at ${path.join(group.sourceRoot, skillName, "SKILL.md")}`,
          );
          continue;
        }

        preparedRefreshes.push(prepared.refresh);
        lockEntries.set(skillName, prepared.lockEntry);
      }

      const companionFiles = await readCompanionFiles({ cloneDir, group });

      const nextSkills = {
        ...lockfile.skills,
        ...Object.fromEntries(lockEntries),
      };

      const nextLockfile = {
        version: lockfile.version,
        skills: Object.fromEntries(
          Object.entries(nextSkills).sort(([left], [right]) =>
            left.localeCompare(right),
          ),
        ),
      };

      // Retain directory backups until every companion and the lockfile is
      // committed. A later side-file failure restores earlier file writes too.
      await commitPreparedRefreshes(preparedRefreshes, () =>
        commitFileUpdates([
          ...companionFiles,
          {
            targetPath: skillsLockPath,
            content: `${JSON.stringify(nextLockfile, null, 2)}\n`,
          },
        ]),
      );
      lockfile.skills = nextSkills;
    } catch (error) {
      await cleanupRefreshStaging(preparedRefreshes);
      throw error;
    }

    for (const { from, to } of preparedRefreshes) {
      console.log(
        `refreshed ${path.relative(repoRoot, to)} <= ${path.relative(cloneDir, from)}`,
      );
    }

    return preparedRefreshes.length;
  } finally {
    try {
      await rm(tempRoot, { recursive: true, force: true });
    } catch (cleanupError) {
      // Keep any transaction error intact: broad refreshes must still abort
      // after incomplete rollback rather than treating cleanup as a safe skip.
      console.warn(
        `warning: failed to remove GitHub clone directory ${tempRoot}`,
        cleanupError,
      );
    }
  }
}

/**
 * Refresh the configured GitHub source groups. The lockfile is read once and
 * written only when at least one group refreshed successfully, so a repo
 * without `skills-lock.json` (e.g. the script-verifier fixtures) skips GitHub
 * vendoring instead of failing the whole run.
 */

async function refreshGithubGroups(groups, { focused }) {
  if (!(await fileExists(skillsLockPath))) {
    const message =
      "skills-lock.json not found; skipping GitHub upstream refresh";

    if (focused) {
      throw new Error(message);
    }

    console.warn(`[warn] ${message}`);

    return 0;
  }

  const lockfile = await readSkillsLock();
  let refreshedCount = 0;
  let skippedGroups = 0;

  for (const group of groups) {
    try {
      refreshedCount += await refreshGithubGroup(group, lockfile);
    } catch (error) {
      if (focused) {
        throw new Error(
          isIncompleteSkillRefreshRollbackError(error)
            ? `Focused upstream refresh for ${group.source} failed and skill rollback was incomplete`
            : `Focused upstream refresh for ${group.source} failed without changing canonical skills`,
          { cause: error },
        );
      }

      if (
        isIncompleteSkillRefreshRollbackError(error) ||
        error instanceof SourceFormatError ||
        error instanceof UnsafeSkillSourceError
      ) {
        throw error;
      }

      console.warn(
        `[warn] skipping ${group.name} (${group.skillNames.join(", ")}): ${error instanceof Error ? error.message : String(error)}`,
      );
      skippedGroups += 1;
    }
  }

  if (refreshedCount > 0) {
    console.log(
      `updated skills-lock.json for ${refreshedCount} GitHub skill(s)`,
    );
  }

  if (skippedGroups > 0) {
    console.warn(
      `${skippedGroups} GitHub source group(s) skipped — check network access or upstream availability to refresh them.`,
    );
  }

  return refreshedCount;
}

function getTemporarySiblingPath(targetPath, label) {
  const parentDir = path.dirname(targetPath);
  const targetName = path.basename(targetPath);

  const uniqueSuffix = `${process.pid}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2)}`;

  return path.join(parentDir, `.${targetName}.${label}-${uniqueSuffix}`);
}

async function pathExists(targetPath) {
  return (await pathEntry(targetPath)) !== null;
}

async function renameOnce(fromPath, toPath) {
  // Overlayfs can reject same-directory rename of lower-layer skill directories
  // with EXDEV. Tests set CORE_SKILLS_SIMULATE_RENAME_EXDEV=1 to exercise the
  // copy+rm fallback.
  if (
    process.env.CORE_SKILLS_SIMULATE_RENAME_EXDEV === "1" &&
    (await pathExists(fromPath))
  ) {
    const error = new Error("EXDEV: simulated cross-device rename");
    error.code = "EXDEV";
    throw error;
  }

  await rename(fromPath, toPath);
}

async function moveDirectory(fromPath, toPath) {
  try {
    await renameOnce(fromPath, toPath);
  } catch (error) {
    if (getErrorCode(error) !== "EXDEV") {
      throw error;
    }

    if (await pathExists(toPath)) {
      throw Object.assign(
        new Error(`Refusing occupied refresh destination ${toPath}`, {
          cause: error,
        }),
        { code: "EEXIST" },
      );
    }

    await cp(fromPath, toPath, { recursive: true, force: true });

    try {
      if (
        process.env.CORE_SKILLS_SIMULATE_BACKUP_REMOVE_FAILURE === "1" &&
        path.basename(toPath).includes(".refresh-backup-")
      ) {
        const removeError = new Error(
          `EIO: simulated remove failure for ${fromPath}`,
        );

        removeError.code = "EIO";
        throw removeError;
      }

      await rm(fromPath, { recursive: true, force: true });
    } catch (removeError) {
      const copyError = new Error(
        `Failed to remove ${fromPath} after copying it to ${toPath}`,
      );

      copyError.code = getErrorCode(removeError);
      copyError.backupReady = true;
      copyError.cause = removeError;
      throw copyError;
    }
  }
}

async function prepareSkillRefresh({ skillName, from, preserve = [] }) {
  const to = path.join(canonicalRoot, skillName);
  const staging = getTemporarySiblingPath(to, "refresh-staging");

  if (skillName === "emil-design-engineering" && !process.env.HOME?.trim()) {
    throw new Error(
      `refreshSkill (${skillName}): HOME is not set (or empty); cannot resolve ~/.cursor/skills/${skillName}.`,
    );
  }

  try {
    await access(from);
  } catch {
    throw new Error(
      `refreshSkill: source path does not exist — "${from}"\n` +
        `Aborting to avoid deleting canonical tree at "${to}".\n` +
        `Run the upstream installer first (e.g. the animations.dev curl | bash), then retry.`,
    );
  }

  if (!(await lstat(from)).isDirectory()) {
    throw new UnsafeSkillSourceError(
      `Refusing non-directory skill source: ${from}`,
    );
  }

  await listFilesRecursively(from);
  await assertRefreshSourceCompatibility(skillName, from);

  const emilCloneSkillHash = emilKowalskiSkillNames.includes(skillName)
    ? await hashEmilCloneSkillMd(path.join(from, "SKILL.md"))
    : null;

  await assertCanonicalDirectoryEntry(to);
  const preservedFiles = await readPreservedFiles(to, preserve);
  const preservedCoreOverlay = await readCoreOverlay(to);

  if (skillName === "grill-for-unknowns" && !preservedCoreOverlay) {
    throw new Error(
      `Core grill-for-unknowns refresh requires the canonical safety overlay in ${path.relative(repoRoot, path.join(to, "SKILL.md"))}.`,
    );
  }

  if (skillName === "ask-matt" && !preservedCoreOverlay) {
    throw new Error(
      `Core ask-matt refresh requires the canonical grill-depth overlay in ${path.relative(repoRoot, path.join(to, "SKILL.md"))}.`,
    );
  }

  await mkdir(path.dirname(staging), { recursive: true });
  await rm(staging, { recursive: true, force: true });

  try {
    await cp(from, staging, { recursive: true });
    await restorePreservedFiles(staging, preservedFiles);
    await applyManagedSkillCompatibility(skillName, staging);
    await restoreCoreOverlay(staging, preservedCoreOverlay, skillName);
    await applyPostRefreshReplacements(skillName, staging);
    // The final frontmatter is settled here; keep Codex's native policy in step.
    await ensureExplicitOnlyNativePolicy(staging);
    await formatManagedSkillOutput(skillName, staging);
    await assertPostRefreshCompatibility(skillName, staging);
    await assertReviewedSkillFileModes(skillName, staging);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }

  return { skillName, from, to, staging, emilCloneSkillHash };
}

async function prepareSkillRefreshes(sources) {
  const preparedRefreshes = [];

  try {
    for (const source of sources) {
      preparedRefreshes.push(await prepareSkillRefresh(source));
    }

    return preparedRefreshes;
  } catch (error) {
    await cleanupRefreshStaging(preparedRefreshes);
    throw error;
  }
}

function isIncompleteSkillRefreshRollbackError(error) {
  return (
    error instanceof AggregateError &&
    (error.message === "Skill refresh rollback failed" ||
      error.message.startsWith("Failed to restore ") ||
      error.message.startsWith("Failed to remove partial refresh destination "))
  );
}

async function writeFileAtomically(targetPath, content) {
  const staging = getTemporarySiblingPath(targetPath, "refresh-file");
  await mkdir(path.dirname(targetPath), { recursive: true });

  try {
    await writeFile(staging, content, { flag: "wx" });
    await rename(staging, targetPath);
  } finally {
    try {
      await rm(staging, { force: true });
    } catch (cleanupError) {
      // A successful rename has already published the file. Housekeeping
      // cannot hide that success from the transaction or mask a write error.
      console.warn(
        `warning: failed to remove refresh file staging ${staging}`,
        cleanupError,
      );
    }
  }
}

async function commitFileUpdates(updates) {
  const originals = new Map();
  const written = [];
  let preserveBackups = false;

  try {
    // Persist all original bytes before replacing a companion or lockfile. An
    // interrupted rollback must leave recoverable data after this process exits.
    for (const { targetPath } of updates) {
      let original;

      try {
        original = await readFile(targetPath);
      } catch (error) {
        if (getErrorCode(error) !== "ENOENT") {
          throw error;
        }

        originals.set(targetPath, null);
        continue;
      }

      const backup = getTemporarySiblingPath(targetPath, "refresh-backup");
      originals.set(targetPath, backup);
      await writeFile(backup, original, { flag: "wx" });
    }

    for (const { targetPath, content } of updates) {
      await writeFileAtomically(targetPath, content);
      written.push(targetPath);
    }
  } catch (error) {
    const rollbackErrors = [];

    for (const targetPath of written.reverse()) {
      const backup = originals.get(targetPath);

      try {
        if (backup === null) {
          await rm(targetPath, { force: true });
        } else {
          await writeFileAtomically(targetPath, await readFile(backup));
        }
      } catch (rollbackError) {
        rollbackErrors.push(
          new Error(
            `Failed to restore ${targetPath}; recovery copy retained at ${backup}`,
            { cause: rollbackError },
          ),
        );
      }
    }

    if (rollbackErrors.length > 0) {
      preserveBackups = true;
      throw new AggregateError(
        [error, ...rollbackErrors],
        "Skill refresh rollback failed",
      );
    }

    throw error;
  } finally {
    if (!preserveBackups) {
      for (const backup of originals.values()) {
        if (backup === null) {
          continue;
        }

        try {
          await rm(backup, { force: true });
        } catch (cleanupError) {
          console.warn(
            `warning: failed to remove refresh backup ${backup}`,
            cleanupError,
          );
        }
      }
    }
  }
}

async function pathEntry(targetPath) {
  try {
    return await lstat(targetPath);
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") {
      return null;
    }

    throw error;
  }
}

async function assertCanonicalDirectoryEntry(targetPath) {
  const entry = await pathEntry(targetPath);

  if (entry && !entry.isDirectory()) {
    throw new Error(
      `Refusing unexpected non-directory canonical destination ${targetPath}`,
    );
  }

  return entry;
}

async function cleanupRefreshStaging(preparedRefreshes) {
  for (const { staging } of preparedRefreshes) {
    try {
      await rm(staging, { recursive: true, force: true });
    } catch (cleanupError) {
      // Cleanup of a temporary path must not replace an earlier recovery
      // failure and let a broad refresh misclassify it as a harmless skip.
      console.warn(
        `warning: failed to remove refresh staging ${staging}`,
        cleanupError,
      );
    }
  }
}

async function swapPreparedRefresh(preparedRefresh) {
  const { to, staging } = preparedRefresh;
  const backup = getTemporarySiblingPath(to, "refresh-backup");
  const hasBackup = (await assertCanonicalDirectoryEntry(to)) !== null;

  if (hasBackup) {
    // A copy leaves the canonical source intact if creating a backup fails.
    // Record the complete backup before any removal of the canonical tree.
    if (await pathExists(backup)) {
      throw Object.assign(
        new Error(`EXDEV: refusing occupied refresh backup ${backup}`),
        { code: "EXDEV" },
      );
    }

    try {
      await cp(to, backup, {
        recursive: true,
        force: false,
        errorOnExist: true,
      });
    } catch (error) {
      await rm(backup, { recursive: true, force: true });
      throw error;
    }

    if (process.env.CORE_SKILLS_SIMULATE_BACKUP_REMOVE_FAILURE === "1") {
      const removeError = new Error(`EIO: simulated remove failure for ${to}`);
      removeError.code = "EIO";
      throw removeError;
    }
  }

  const swappedRefresh = { ...preparedRefresh, backup, hasBackup };

  try {
    if (hasBackup) {
      await rm(to, { recursive: true, force: true });
    }

    await moveDirectory(staging, to);
  } catch (error) {
    const destination = await pathEntry(to);

    if (
      destination &&
      (destination.isSymbolicLink() ||
        ["EEXIST", "ENOTEMPTY", "ENOTDIR", "EISDIR"].includes(
          getErrorCode(error),
        ))
    ) {
      // A competing destination is not ours to remove. Keep both it and the
      // complete recovery copy and stop instead of claiming a clean rollback.
      throw new AggregateError(
        [error],
        hasBackup
          ? `Failed to restore ${to}; occupied destination preserved and backup retained at ${backup}`
          : `Failed to restore ${to}; occupied destination preserved and no prior canonical tree existed`,
      );
    }

    try {
      await rollbackSwappedRefresh(swappedRefresh);
    } catch (restoreError) {
      throw new AggregateError(
        [error, restoreError],
        `Failed to restore ${to} from backup ${backup} after refresh swap error`,
      );
    }

    throw error;
  }

  return swappedRefresh;
}

async function rollbackSwappedRefresh(swappedRefresh) {
  const { to, backup, hasBackup } = swappedRefresh;
  await rm(to, { recursive: true, force: true });

  if (hasBackup) {
    // Keep the complete recovery copy if restoration itself is interrupted.
    await cp(backup, to, { recursive: true, force: false, errorOnExist: true });
    await rm(backup, { recursive: true, force: true });
  }
}

async function commitPreparedRefreshes(
  preparedRefreshes,
  afterSwap = async () => {},
) {
  const swappedRefreshes = [];

  try {
    for (const preparedRefresh of preparedRefreshes) {
      swappedRefreshes.push(await swapPreparedRefresh(preparedRefresh));
    }

    await afterSwap();
  } catch (error) {
    const rollbackErrors = [];

    for (const swappedRefresh of swappedRefreshes.reverse()) {
      try {
        await rollbackSwappedRefresh(swappedRefresh);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }

    if (rollbackErrors.length > 0) {
      throw new AggregateError(
        [error, ...rollbackErrors],
        "Skill refresh rollback failed",
      );
    }

    throw error;
  } finally {
    await cleanupRefreshStaging(preparedRefreshes);
  }

  for (const { backup, hasBackup } of swappedRefreshes) {
    if (hasBackup) {
      try {
        await rm(backup, { recursive: true, force: true });
      } catch (cleanupError) {
        console.warn(
          `warning: failed to remove refresh backup ${backup}`,
          cleanupError,
        );
      }
    }
  }
}

async function refreshSkillsAtomically(sources) {
  const preparedRefreshes = await prepareSkillRefreshes(sources);
  await commitPreparedRefreshes(preparedRefreshes, () =>
    updateEmilCloneSkillLockHashes(preparedRefreshes),
  );

  for (const { from, to } of preparedRefreshes) {
    console.log(
      `refreshed ${path.relative(repoRoot, to)} <= ${path.relative(repoRoot, from)}`,
    );
  }
}

async function assertFocusedSourcesAvailable(sourceGroup, sources) {
  const missingSources = [];

  for (const source of sources) {
    try {
      await access(source.from);
    } catch {
      missingSources.push(
        `${source.skillName}: ${path.relative(repoRoot, source.from)}`,
      );
    }
  }

  if (missingSources.length > 0) {
    throw new Error(
      `Focused upstream refresh for ${sourceGroup} requires every source to be installed before any canonical skill is changed:\n${missingSources.join("\n")}`,
    );
  }
}

function groupSourcesBySourceGroup(sources) {
  const groups = new Map();

  for (const source of sources) {
    const existingGroup = groups.get(source.sourceGroup) ?? [];
    existingGroup.push(source);
    groups.set(source.sourceGroup, existingGroup);
  }

  return groups;
}

async function main() {
  const onlyArgument = process.argv
    .slice(2)
    .find(
      (argument) => argument === "--only" || argument.startsWith("--only="),
    );

  if (onlyArgument === "--only") {
    throw new Error("The --only filter requires --only=<source-group>");
  }

  const onlySourceGroup = onlyArgument?.slice("--only=".length).trim();

  if (onlyArgument && !onlySourceGroup) {
    throw new Error("The --only filter requires a non-empty source group");
  }

  const sources = onlySourceGroup
    ? upstreamSources.filter((source) => source.sourceGroup === onlySourceGroup)
    : upstreamSources;

  const githubGroups = onlySourceGroup
    ? githubUpstreamGroups.filter((group) => group.source === onlySourceGroup)
    : githubUpstreamGroups;

  if (onlySourceGroup && sources.length === 0 && githubGroups.length === 0) {
    throw new Error(`Unknown upstream source group: ${onlySourceGroup}`);
  }

  if (onlySourceGroup) {
    if (sources.length > 0) {
      await assertFocusedSourcesAvailable(onlySourceGroup, sources);

      try {
        await refreshSkillsAtomically(sources);
      } catch (error) {
        const rollbackIncomplete = isIncompleteSkillRefreshRollbackError(error);
        throw new Error(
          rollbackIncomplete
            ? `Focused upstream refresh for ${onlySourceGroup} failed and skill rollback was incomplete`
            : `Focused upstream refresh for ${onlySourceGroup} failed without changing canonical skills`,
          { cause: error },
        );
      }
    }

    if (githubGroups.length > 0) {
      await refreshGithubGroups(githubGroups, { focused: true });
    }
  } else {
    let skipped = 0;
    const sourceGroups = groupSourcesBySourceGroup(sources);

    for (const [sourceGroup, groupedSources] of sourceGroups) {
      try {
        await refreshSkillsAtomically(groupedSources);
      } catch (error) {
        if (
          isIncompleteSkillRefreshRollbackError(error) ||
          error instanceof SourceFormatError ||
          error instanceof UnsafeSkillSourceError
        ) {
          throw error;
        }

        console.warn(
          `[warn] skipping ${sourceGroup} (${groupedSources.map(({ skillName }) => skillName).join(", ")}): ${error instanceof Error ? error.message : String(error)}`,
        );
        skipped += groupedSources.length;
      }
    }

    if (skipped > 0) {
      console.warn(
        `${skipped} skill(s) skipped — install their upstream sources to refresh them.`,
      );
    }

    await refreshGithubGroups(githubUpstreamGroups, { focused: false });
  }

  console.log(
    "upstream skill refresh complete — run `bun run skills:sync` then `bun run skills:verify`",
  );
}

main().catch((error) => {
  console.error("refresh-upstream-skills failed");
  console.error(error);
  process.exit(1);
});
