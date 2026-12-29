import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";

import audit from "../../../docs/ai/skill-source-audit.json" with { type: "json" };
import manifest from "../../../docs/ai/skills/reui/references/upstream-manifest.json" with { type: "json" };
import lock from "../../../skills-lock.json" with { type: "json" };
import overlays from "../../../scripts/refresh-overlays/ecosystem-core-overlays.json" with { type: "json" };
import guidance from "../../../scripts/refresh-overlays/ecosystem-core-guidance.json" with { type: "json" };

const repoRoot = process.cwd();

const runtimeRoots = [
  ".agents/skills",
  ".cursor/skills",
  ".claude/skills",
] as const;

const retainedSnapshots = new Set([
  "clean-code",
  "remotion-best-practices",
  "pdf",
]);

// Retired 2026-11-17 (AL-2695). Their upstream deleted them as superseded or
// personal, or their guidance conflicts with Core's stack. The maintenance
// log records each source, last hash and replacement.
// Retired 2026-11-18 (AL-2715) after the owner reviewed a skill-quality pass:
// tooling for things Core does not have, unsafe deploy and provisioning
// recipes, a hook installer that overwrites Core's hooks, and recipes that
// contradict Core's Stripe and forms rules. The maintenance log records each
// source, last hash and what covers the need instead.
const retiredSkillNames = new Set([
  "design-an-interface",
  "edit-article",
  "obsidian-vault",
  "qa",
  "request-refactor-plan",
  "tailwind-v4-shadcn",
  "ubiquitous-language",
  "better-forms",
  "deploy-to-vercel",
  "scaffold-exercises",
  "setup-pre-commit",
  "stripe-integration",
  "stripe-projects",
  "vercel-cli-with-tokens",
  "webapp-testing",
]);

// Skills at reviewed baseline c4d36cb029121641b8882237632d0d6da434049e.
// Skills added after it are listed separately in expectedNames below.
const baselineSkillNames = [
  "accessibility-review",
  "agent-browser",
  "agent-email-inbox",
  "anim",
  "animate",
  "animate-expo",
  "animation-vocabulary",
  "api-design-principles",
  "apple-design",
  "architecture-patterns",
  "ask-matt",
  "ask-sonner",
  "babysit",
  "base-ui",
  "bats-testing-patterns",
  "bendc-frontend-guidelines",
  "better-accessibility",
  "better-colors",
  "better-forms",
  "better-interface",
  "better-layout",
  "better-typography",
  "better-ui",
  "better-writing",
  "cache-components",
  "check-compiler-errors",
  "claude-handoff",
  "clean-code",
  "cms-migration",
  "code-review",
  "code-review-excellence",
  "codebase-design",
  "commit",
  "components-build",
  "control-cli",
  "control-ui",
  "create-agent",
  "deploy-to-vercel",
  "deployment-pipeline-design",
  "design-an-interface",
  "design-system-patterns",
  "design-taste-frontend",
  "deslop",
  "diagnosing-bugs",
  "domain-model",
  "domain-modeling",
  "edit-article",
  "email-best-practices",
  "emil-design-eng",
  "emil-design-engineering",
  "emil-prototype",
  "eve",
  "find-animation-opportunities",
  "find-skills",
  "fix-ci",
  "fix-merge-conflicts",
  "frontend-design",
  "get-pr-comments",
  "git-guardrails-claude-code",
  "github-actions-templates",
  "grill-for-unknowns",
  "grill-me",
  "grill-with-docs",
  "grilling",
  "handoff",
  "idempotency-handling",
  "impeccable",
  "implement",
  "improve",
  "improve-animations",
  "improve-codebase-architecture",
  "inngest",
  "inngest-agents",
  "inngest-api",
  "inngest-api-cli",
  "inngest-brownfield-audit",
  "inngest-durable-functions",
  "inngest-events",
  "inngest-flow-control",
  "inngest-middleware",
  "inngest-realtime",
  "inngest-setup",
  "inngest-steps",
  "inngest-v3-v4-migration",
  "interface-design",
  "interface-review",
  "lint-and-validate",
  "loop-me",
  "loop-on-ci",
  "make-pr-easy-to-review",
  "migrate-to-shoehorn",
  "moai-library-shadcn",
  "mobile-native",
  "motion",
  "nestjs-best-practices",
  "new-branch-and-pr",
  "next-cache-components-adoption",
  "next-cache-components-optimizer",
  "next-dev-loop",
  "nextjs-app-architecture",
  "nextjs-app-router",
  "nextjs-supabase-auth",
  "nodejs-backend-patterns",
  "npm-deps-cleanup",
  "obsidian-vault",
  "openspec-apply-change",
  "openspec-archive-change",
  "openspec-explore",
  "openspec-propose",
  "openspec-sync-specs",
  "openspec-update-change",
  "openspec-verify-change",
  "payload",
  "pdf",
  "pick-ui-library",
  "playwright-best-practices",
  "playwright-cli",
  "playwright-skill",
  "pr-review-canvas",
  "prd-to-plan",
  "prompt-engineering-patterns",
  "prototype",
  "qa",
  "react-component-dev",
  "react-doctor",
  "react-email",
  "react-state-management",
  "rechart",
  "redesign-existing-projects",
  "remotion-best-practices",
  "repo-entry",
  "request-refactor-plan",
  "research",
  "resend",
  "resend-cli",
  "resolving-merge-conflicts",
  "reui",
  "review-and-ship",
  "review-animations",
  "run-smoke-tests",
  "samson-factory",
  "scaffold-exercises",
  "setup-matt-pocock-skills",
  "setup-pre-commit",
  "shadcn",
  "shadcn-ui",
  "skill-creator",
  "stripe-best-practices",
  "stripe-integration",
  "stripe-projects",
  "supabase",
  "supabase-postgres-best-practices",
  "systematic-debugging",
  "tailwind-design-system",
  "tailwind-v4-shadcn",
  "tdd",
  "teach",
  "test-driven-development",
  "thermo-nuclear-code-quality-review",
  "tiptap",
  "to-spec",
  "to-tickets",
  "triage",
  "turborepo",
  "typescript-advanced-types",
  "typescript-expert",
  "ubiquitous-language",
  "upgrade-stripe",
  "use-dom",
  "vercel-cli-with-tokens",
  "vercel-composition-patterns",
  "vercel-optimize",
  "vercel-react-best-practices",
  "vercel-react-native-skills",
  "vercel-react-view-transitions",
  "verify-this",
  "vitest",
  "wayfinder",
  "web-design-guidelines",
  "webapp-testing",
  "weekly-review",
  "what-did-i-get-done",
  "wizard",
  "workflow-from-chats",
  "write-swift",
  "writing-beats",
  "writing-fragments",
  "writing-great-skills",
  "writing-shape",
] as const;

const reviewedEcosystemSkills = [
  {
    name: "api-design-principles",
    source: "wshobson/agents",
    skillPath:
      "plugins/backend-development/skills/api-design-principles/SKILL.md",
    reviewedCommit: "c96b5f6552dba32e4492307493ee613581430715",
    computedHash:
      "1dd2a1c2eb23b279f26375eb9244860c750fee49cfbe457cc07b3b658e75a475",
    licenses: {
      "references/LICENSE.md":
        "8ceaab71b527eb5db43810b74afc618ee36556197d2d51c45fd00aac483988c1",
    },
  },
  {
    name: "architecture-patterns",
    source: "wshobson/agents",
    skillPath:
      "plugins/backend-development/skills/architecture-patterns/SKILL.md",
    reviewedCommit: "c96b5f6552dba32e4492307493ee613581430715",
    computedHash:
      "47bfefe7414168bd6a9132661c99614cf909374d8c15ae9cddeabb3b5a956567",
    licenses: {
      "references/LICENSE.md":
        "8ceaab71b527eb5db43810b74afc618ee36556197d2d51c45fd00aac483988c1",
    },
  },
  {
    name: "deployment-pipeline-design",
    source: "wshobson/agents",
    skillPath:
      "plugins/cicd-automation/skills/deployment-pipeline-design/SKILL.md",
    reviewedCommit: "c96b5f6552dba32e4492307493ee613581430715",
    computedHash:
      "4b7898c826fc2247380b00a8c893c1af73ee465eb03afc7a84c9498577b34183",
    licenses: {
      "references/LICENSE.md":
        "8ceaab71b527eb5db43810b74afc618ee36556197d2d51c45fd00aac483988c1",
    },
  },
  {
    name: "github-actions-templates",
    source: "wshobson/agents",
    skillPath:
      "plugins/cicd-automation/skills/github-actions-templates/SKILL.md",
    reviewedCommit: "0874a27b17a22e2b7c2e2bcd725768e0803cad06",
    computedHash:
      "fc3c06ddb2423804be275defbb8a2c35f1564ba28aaeb07dcf01ec9c4cc8f023",
    licenses: {
      "references/LICENSE.md":
        "8ceaab71b527eb5db43810b74afc618ee36556197d2d51c45fd00aac483988c1",
    },
  },
  {
    name: "code-review-excellence",
    source: "wshobson/agents",
    skillPath:
      "plugins/developer-essentials/skills/code-review-excellence/SKILL.md",
    reviewedCommit: "0874a27b17a22e2b7c2e2bcd725768e0803cad06",
    computedHash:
      "1e264e04e7d2db9f4de3d34576f444650233752ba79396ea96c1f8dc8df486ea",
    licenses: {
      "references/LICENSE.md":
        "8ceaab71b527eb5db43810b74afc618ee36556197d2d51c45fd00aac483988c1",
    },
  },
  {
    name: "react-state-management",
    source: "wshobson/agents",
    skillPath:
      "plugins/frontend-mobile-development/skills/react-state-management/SKILL.md",
    reviewedCommit: "0874a27b17a22e2b7c2e2bcd725768e0803cad06",
    computedHash:
      "71abf349b19fe5cef64f4e4f2dd4a89011a5e947d8ce278d53a489292f508032",
    licenses: {
      "references/LICENSE.md":
        "8ceaab71b527eb5db43810b74afc618ee36556197d2d51c45fd00aac483988c1",
    },
  },
  {
    name: "tailwind-design-system",
    source: "wshobson/agents",
    skillPath:
      "plugins/frontend-mobile-development/skills/tailwind-design-system/SKILL.md",
    reviewedCommit: "0874a27b17a22e2b7c2e2bcd725768e0803cad06",
    computedHash:
      "b6577edb7b7f71a6954f68b80c7eea1748ccdf31862759f864bce558fb2bcf83",
    licenses: {
      "references/LICENSE.md":
        "8ceaab71b527eb5db43810b74afc618ee36556197d2d51c45fd00aac483988c1",
    },
  },
  {
    name: "nodejs-backend-patterns",
    source: "wshobson/agents",
    skillPath:
      "plugins/javascript-typescript/skills/nodejs-backend-patterns/SKILL.md",
    reviewedCommit: "0874a27b17a22e2b7c2e2bcd725768e0803cad06",
    computedHash:
      "d52e1150accdc27e916f0962c9ba0872fcbe8a7d849d905dcc795c0f9d05aeae",
    licenses: {
      "references/LICENSE.md":
        "8ceaab71b527eb5db43810b74afc618ee36556197d2d51c45fd00aac483988c1",
    },
  },
  {
    name: "typescript-advanced-types",
    source: "wshobson/agents",
    skillPath:
      "plugins/javascript-typescript/skills/typescript-advanced-types/SKILL.md",
    reviewedCommit: "0874a27b17a22e2b7c2e2bcd725768e0803cad06",
    computedHash:
      "c32101c65134d94ef1a3305ef486020b57be6408f97ed952c9c560e3fe04188d",
    licenses: {
      "references/LICENSE.md":
        "8ceaab71b527eb5db43810b74afc618ee36556197d2d51c45fd00aac483988c1",
    },
  },
  {
    name: "prompt-engineering-patterns",
    source: "wshobson/agents",
    skillPath:
      "plugins/llm-application-dev/skills/prompt-engineering-patterns/SKILL.md",
    reviewedCommit: "0874a27b17a22e2b7c2e2bcd725768e0803cad06",
    computedHash:
      "6a210b15be01bc6f76a74ec1e46302dee310ddf79d2def63fc9b7c54221fe329",
    licenses: {
      "references/LICENSE.md":
        "8ceaab71b527eb5db43810b74afc618ee36556197d2d51c45fd00aac483988c1",
    },
  },
  {
    name: "bats-testing-patterns",
    source: "wshobson/agents",
    skillPath: "plugins/shell-scripting/skills/bats-testing-patterns/SKILL.md",
    reviewedCommit: "0874a27b17a22e2b7c2e2bcd725768e0803cad06",
    computedHash:
      "d7992dbf589789f1ae446161d86c1cab026b9dfc4acfed5491d552be97338e62",
    licenses: {
      "references/LICENSE.md":
        "8ceaab71b527eb5db43810b74afc618ee36556197d2d51c45fd00aac483988c1",
    },
  },
  {
    name: "design-system-patterns",
    source: "wshobson/agents",
    skillPath: "plugins/ui-design/skills/design-system-patterns/SKILL.md",
    reviewedCommit: "0874a27b17a22e2b7c2e2bcd725768e0803cad06",
    computedHash:
      "618355f0e6c6ba8ca5d231035c9da18302fe6894aedce565743e9181b6c928ee",
    licenses: {
      "references/LICENSE.md":
        "8ceaab71b527eb5db43810b74afc618ee36556197d2d51c45fd00aac483988c1",
    },
  },
  {
    name: "skill-creator",
    source: "anthropics/skills",
    skillPath: "skills/skill-creator/SKILL.md",
    reviewedCommit: "dbd4588f9e1033efb41dad4bef2f7947c8993d44",
    computedHash:
      "dcd4803e61e913e6fc27294184cd3a71f09f5e924ff20c8a9a20173e7b3c2bcf",
    licenses: {
      "LICENSE.txt":
        "bc6b3af2f331cbc7fb0da1344efb2cbe5877a31498b4d70dbc7000f3405a1362",
    },
  },
  {
    name: "systematic-debugging",
    source: "obra/superpowers",
    skillPath: "skills/systematic-debugging/SKILL.md",
    reviewedCommit: "2ce8aa15d05bd57213e6f746f953aafb7ded7a8b",
    computedHash:
      "51c6435d98c83c42c96ba7c35725a0b2c376cd487fb1a4e6bd0ddbe7e33ef202",
    licenses: {
      "references/LICENSE.md":
        "a37e0e9697144819e1d965176ac4ae5bc3fa02d11e7812036bbcadf6dafe2400",
    },
  },
  {
    name: "shadcn-ui",
    source: "google-labs-code/stitch-skills",
    skillPath: "plugins/stitch-build/skills/shadcn-ui/SKILL.md",
    reviewedCommit: "39e9ba2941c68c8ec50c00543680137ff5bf2bea",
    computedHash:
      "2f8e612f38a240a5e5b0d5cb83afdec028ed44699c8450e310908f0c2471c2f2",
    licenses: {
      "references/LICENSE.md":
        "b4133a55232c0996713349891dc55469d46a16ec027c033c9e4108b2149abb42",
    },
  },
  {
    name: "interface-design",
    source: "Dammyjay93/interface-design",
    skillPath: ".claude/skills/interface-design/SKILL.md",
    reviewedCommit: "2f9be3206855bcb2d1d0af262c8bae25cba6658d",
    computedHash:
      "720b31a31276e899fbe3006a33cbfeaceb77a73ba4c27b80d29afd38c8b7b208",
    licenses: {
      "references/LICENSE.md":
        "54c405ef24e71634b73c994133d028e7a96d1906f42615366296d6583dcaba8f",
    },
  },
  {
    name: "use-dom",
    source: "expo/skills",
    skillPath: "plugins/expo/skills/expo-dom/SKILL.md",
    reviewedCommit: "a5c29057480a82ed62a83d3a4cf44218f5678ccb",
    computedHash:
      "f4532edf7c4dcbb8ab094070c93235c7435db5145ddcb08b3d867771ea1cc651",
    licenses: {
      "references/LICENSE.md":
        "49c5f9c7097c9a940ff663a54c27a4c60e379df6cc2b3052df0d37a09a85df93",
    },
  },
  {
    name: "lint-and-validate",
    source: "davila7/claude-code-templates",
    skillPath:
      "cli-tool/components/skills/development/lint-and-validate/SKILL.md",
    reviewedCommit: "5bbe5a76f1feb48cdadee248fd169cf53e053783",
    computedHash:
      "2ade7398d02788f2b52cbc72c5e4313dd7ff9843c7b6748d342577b83ec92d68",
    licenses: {
      "references/LICENSE.md":
        "a55a73d663695ef30cb5c865b777f8205165f512719a4978f2855b2df71dd682",
    },
  },
  {
    name: "typescript-expert",
    source: "davila7/claude-code-templates",
    skillPath:
      "cli-tool/components/skills/development/typescript-expert/SKILL.md",
    reviewedCommit: "5bbe5a76f1feb48cdadee248fd169cf53e053783",
    computedHash:
      "88b62c21b51eae08cd9af282d29d5adb9fa06626af59768cd4e9d739791e5a65",
    licenses: {
      "references/LICENSE-claudekit.md":
        "ad877e194d5f86a095f08f641bf8fd614af314e404b0c20684dd4003d764d481",
      "references/LICENSE.md":
        "a55a73d663695ef30cb5c865b777f8205165f512719a4978f2855b2df71dd682",
    },
  },
  {
    name: "resend",
    source: "resend/resend-skills",
    skillPath: "skills/resend/SKILL.md",
    reviewedCommit: "7135798c12daeed1ac05b0f3be6377188b2f24bd",
    computedHash:
      "206ee6f7a06d40f8eb31466c69775284c5e4b385a349e99a4c8cda02f2941609",
    licenses: {
      "references/UPSTREAM-LICENSE":
        "f71cc2b0a8199ff748415642e1006c760f017d8defbc29237ce43ae1e8fa8197",
    },
  },
  {
    name: "react-email",
    source: "resend/react-email",
    skillPath: "skills/react-email/SKILL.md",
    reviewedCommit: "e1c0044ade09030902730f4bc504ad755fc68ad9",
    computedHash:
      "43a4cbdafb5f03d522f80fec28dce541167c03c0769fa2a94ba469d0179cfc06",
    licenses: {
      "references/UPSTREAM-LICENSE":
        "824a5acd4cf751b349d2f37513b94c682bceddbf6ead1d0225ff0aaa9b7eb2e4",
    },
  },
  {
    name: "agent-email-inbox",
    source: "resend/resend-skills",
    skillPath: "skills/agent-email-inbox/SKILL.md",
    reviewedCommit: "7135798c12daeed1ac05b0f3be6377188b2f24bd",
    computedHash:
      "4e2d8cfafdeacd8a7e4f27f0f1fbf676f3a73f63e688ed366bf7d7e068571680",
    licenses: {
      "references/UPSTREAM-LICENSE":
        "f71cc2b0a8199ff748415642e1006c760f017d8defbc29237ce43ae1e8fa8197",
    },
  },
  {
    name: "email-best-practices",
    source: "resend/resend-skills",
    skillPath: "skills/email-best-practices/SKILL.md",
    reviewedCommit: "b2ae7b1798b70134faf679f35fc05b4331462988",
    computedHash:
      "f1b957138619784e2c22f7ae689bde6e903a8134ee52d626d8846809382ef0c8",
    licenses: {
      "references/UPSTREAM-LICENSE":
        "f71cc2b0a8199ff748415642e1006c760f017d8defbc29237ce43ae1e8fa8197",
    },
  },
  {
    name: "web-design-guidelines",
    source: "vercel-labs/agent-skills",
    skillPath: "skills/web-design-guidelines/SKILL.md",
    reviewedCommit: "5a37a6329fbad3666c3207392a6a7c0110e92efb",
    computedHash:
      "e00cb826cd805a59a39694dc005b3b1264dae306d62e1ddb9df37047e98dda78",
    licenses: {},
  },
  {
    name: "next-cache-components-adoption",
    source: "vercel/next.js",
    skillPath: "skills/next-cache-components-adoption/SKILL.md",
    reviewedCommit: "62f94d4a9a8fc30e79a6295413cfeba462ab75ac",
    computedHash:
      "8cd4f1b295d86013d2f14ebcd52f98c8b3fd734e996a8fc93b6f2478a43c9a76",
    licenses: {
      "references/UPSTREAM-license.md":
        "ee765244e2d59f5234d474f62e0766fa0c8b99af967fdd4c0cb8dcb0c76ea224",
    },
  },
  {
    name: "next-bundle-optimizer",
    source: "vercel/next.js",
    skillPath: "skills/next-bundle-optimizer/SKILL.md",
    reviewedCommit: "62f94d4a9a8fc30e79a6295413cfeba462ab75ac",
    computedHash:
      "a0cba357640fdba9077e529547a512062db50665e456485bc234bf096589edda",
    licenses: {
      "references/UPSTREAM-license.md":
        "ee765244e2d59f5234d474f62e0766fa0c8b99af967fdd4c0cb8dcb0c76ea224",
    },
  },
  {
    name: "next-partial-prefetching-adoption",
    source: "vercel/next.js",
    skillPath: "skills/next-partial-prefetching-adoption/SKILL.md",
    reviewedCommit: "62f94d4a9a8fc30e79a6295413cfeba462ab75ac",
    computedHash:
      "a5e398cf3fe5aa3ad886a96f8dd0ee3067711040cd3e4e9eefce5b89aeadd1cc",
    licenses: {
      "references/UPSTREAM-license.md":
        "ee765244e2d59f5234d474f62e0766fa0c8b99af967fdd4c0cb8dcb0c76ea224",
    },
  },
  {
    name: "next-partial-prefetching-optimizer",
    source: "vercel/next.js",
    skillPath: "skills/next-partial-prefetching-optimizer/SKILL.md",
    reviewedCommit: "62f94d4a9a8fc30e79a6295413cfeba462ab75ac",
    computedHash:
      "173ec2ebaaf7d23d50df7a00de064e7c83dfb5b9c835fd8a6935d713ac2243c8",
    licenses: {
      "references/UPSTREAM-license.md":
        "ee765244e2d59f5234d474f62e0766fa0c8b99af967fdd4c0cb8dcb0c76ea224",
    },
  },
  {
    name: "interaction-design",
    source: "wshobson/agents",
    skillPath: "plugins/ui-design/skills/interaction-design/SKILL.md",
    reviewedCommit: "c96b5f6552dba32e4492307493ee613581430715",
    computedHash:
      "7d680bfa634fee2b22de66a0d900f03d6f22c0d59969255e19f23f0c6d0d6b3b",
    licenses: {
      "references/LICENSE.md":
        "f89abb55d9f073f38f1703e4518f0613c788c6174be7f13b8dfe48a1c076c746",
    },
  },
  {
    name: "wcag-audit-patterns",
    source: "wshobson/agents",
    skillPath:
      "plugins/accessibility-compliance/skills/wcag-audit-patterns/SKILL.md",
    reviewedCommit: "c96b5f6552dba32e4492307493ee613581430715",
    computedHash:
      "ecc7cdd80c5c982405328c2eee6c3c720a0d50c02f45361f6b7ad14c1dd5df32",
    licenses: {
      "references/LICENSE.md":
        "f89abb55d9f073f38f1703e4518f0613c788c6174be7f13b8dfe48a1c076c746",
    },
  },
  {
    name: "screen-reader-testing",
    source: "wshobson/agents",
    skillPath:
      "plugins/accessibility-compliance/skills/screen-reader-testing/SKILL.md",
    reviewedCommit: "c96b5f6552dba32e4492307493ee613581430715",
    computedHash:
      "18aa9444cb8d92c07ec687ef89569ea8810b6d0a3fb8ba0a6a7f23a97ec7f6f1",
    licenses: {
      "references/LICENSE.md":
        "f89abb55d9f073f38f1703e4518f0613c788c6174be7f13b8dfe48a1c076c746",
    },
  },
  {
    name: "migrate-radix-to-base",
    source: "shadcn-ui/ui",
    skillPath: "skills/migrate-radix-to-base/SKILL.md",
    reviewedCommit: "c1ead5c92572ce6e95dc7bb3221feaf2b3aa59a7",
    computedHash:
      "f07414f6cc50ee9c7fd800e5749a026323e6028be8613089ba228a98351f1b86",
    licenses: {
      "references/LICENSE.md":
        "1564074e13439397221ffd522e2e504d56561994a23d371aa5e3ad43e4f5423f",
    },
  },
  {
    name: "brand-guidelines",
    source: "anthropics/skills",
    skillPath: "skills/brand-guidelines/SKILL.md",
    reviewedCommit: "e4bb5d960d87126ff3b3a8af1a104b7db67560ba",
    computedHash:
      "e48840db6ea772ceecdb68b4e50f8cc77e2534b7580aeaf4a6fe6ee7bd845d7d",
    licenses: {
      "LICENSE.txt":
        "bc6b3af2f331cbc7fb0da1344efb2cbe5877a31498b4d70dbc7000f3405a1362",
    },
  },
  {
    name: "canvas-design",
    source: "anthropics/skills",
    skillPath: "skills/canvas-design/SKILL.md",
    reviewedCommit: "e4bb5d960d87126ff3b3a8af1a104b7db67560ba",
    computedHash:
      "1f0341e58d0b1cfcd6b1bb86219ed6702027e6356aec952e6240b7bc85a1fe73",
    licenses: {
      "LICENSE.txt":
        "bc6b3af2f331cbc7fb0da1344efb2cbe5877a31498b4d70dbc7000f3405a1362",
    },
  },
  {
    name: "improve-react",
    source: "millionco/react-doctor",
    skillPath: "skills/improve-react/SKILL.md",
    reviewedCommit: "b6ba66ef427bf81995555e380eeba679f8b5d305",
    computedHash:
      "ee6095448a511e2507528caae7ba91c5dc462464b603196c5b1931d4924a371a",
    licenses: {
      "references/LICENSE.md":
        "aa9b278de35d20d320e40789db8b3e242096ed4a89c5aaf8fbe23a5e55c08ff1",
    },
  },
  {
    name: "ui-design",
    source: "uxpilot-ai/frontend-design-skill",
    skillPath: "skills/ui-design/SKILL.md",
    reviewedCommit: "bb66c42c14385784d196b8b5c833946f082957f0",
    computedHash:
      "57aa63ec536ab95e6f7ed7786c65d738a5d931f718cb7183466503e4688a0bfb",
    licenses: {
      "LICENSE.txt":
        "a5e9f9b1575301c7a7a03508fdaa2e05a918cc17fd21c6e898096a96d6a34f61",
    },
  },
  {
    name: "rad-spacing",
    source: "nolanperk/rad-spacing",
    skillPath: "rad-spacing.md",
    reviewedCommit: "15e911236edca0d6c30d29a24581112ae7635a08",
    computedHash:
      "666f89751d53ada306a6590c62ff01ee4f2bee59b15c9c0df83e2678f372c468",
    licenses: {},
  },
  {
    name: "anti-ai-slop-writing",
    source: "jalaalrd/anti-ai-slop-writing",
    skillPath: "skills/anti-ai-slop-writing/SKILL.md",
    reviewedCommit: "63255f9bbb75a265dc5786a04535cd033f487756",
    computedHash:
      "9ce473319d8de19a601254f5408e1885fd1f04997df490c2671754a233a48a20",
    licenses: {},
  },
  {
    name: "modern-web-guidance",
    source: "GoogleChrome/modern-web-guidance",
    skillPath: "skills/modern-web-guidance/SKILL.md",
    reviewedCommit: "9eb7c2884b645e85d6da1731fcaa96f5146f01a6",
    computedHash:
      "ef232fe57a79d4319fee5c19e8b16d938a58e26f3cb998419c38d74638cde352",
    licenses: {
      "references/LICENSE.md":
        "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
    },
  },
  {
    name: "unslop-ui",
    source: "felipebasurto/unslop-ui",
    skillPath: "skills/unslop-ui/SKILL.md",
    reviewedCommit: "78cf65d311da128c7f0a9ea25f62731056834251",
    computedHash:
      "85d4ffc98bd4b088a387d7fd6d8178fc674aff74db6cd9bea13e0a7187931d59",
    licenses: {
      "references/LICENSE.md":
        "ee0800c063ca6c7ee4a60f08b05715a3f6560bebbdfe271b6574b134cb41a1fa",
    },
  },
  {
    name: "scandinavian-design",
    source: "ericzakariasson/scandinavian-design",
    skillPath: "skills/scandinavian-design/SKILL.md",
    reviewedCommit: "295742307b97fa0fb848f9be2d6e229ca517c736",
    computedHash:
      "3a2ffd5f18c19a7cb39443f800db71f57af06aa13d0bed80cc64053ded64ec9f",
    licenses: {},
  },
  {
    name: "signup",
    source: "coreyhaines31/marketingskills",
    skillPath: "skills/signup/SKILL.md",
    reviewedCommit: "2bf95edb4ebd37198ab7fd18b99ba95c2145ec64",
    computedHash:
      "08f4ef9615989e3f17d9ab8f88758c2c21d3540c8bdc888ac4f1335cc542cc3e",
    licenses: {
      "references/LICENSE.md":
        "b70d71e24e40fce5da8f4b6f9cd862096a048e433db7f3c8cac5e348e6d34591",
    },
  },
  {
    name: "humanizer",
    source: "Aboudjem/humanizer-skill",
    skillPath: "skills/humanizer/SKILL.md",
    reviewedCommit: "ae6ce56474cd68d1eb130f1a4c9984a7befcafc2",
    computedHash:
      "edc9f8d8ca011a7baef2638c88e04c2e7803a596a1e6f4bab771ff211be97b5c",
    licenses: {
      "references/LICENSE.md":
        "192fce177e861e3b0e6888edbd74fcd42b6e05da542d55c62f1cf8070af81528",
    },
  },
  {
    name: "cinematic-shot",
    source: "1weiho/cinematic-shot",
    skillPath: "skills/cinematic-shot/SKILL.md",
    reviewedCommit: "32d5067331dbbf43787406ac9b796388e1c78f71",
    computedHash:
      "3b73b6c53dccc3e0d1f4d7fd916bf09c7fa1f53d5d2943fc0797f8ced167eea8",
    licenses: {
      "references/LICENSE.md":
        "c9d162644eab18fee59327c901e0b94dcc34f5bdc68c513b92c6d938aa96052f",
    },
  },
  {
    name: "clean-ui-shot",
    source: "1weiho/cinematic-shot",
    skillPath: "skills/clean-ui-shot/SKILL.md",
    reviewedCommit: "32d5067331dbbf43787406ac9b796388e1c78f71",
    computedHash:
      "aa0ee0fac8c4ad7b71b316bc07229eda1d3d4b1d48c222420db3f828768fb76d",
    licenses: {
      "references/LICENSE.md":
        "c9d162644eab18fee59327c901e0b94dcc34f5bdc68c513b92c6d938aa96052f",
    },
  },
  {
    name: "minimalist-ui",
    source: "nexu-io/openmotion",
    skillPath: "library/design/skills/minimalist-skill/SKILL.md",
    reviewedCommit: "895ce6ba53627e11e3ecac4376ac0254051c3b8c",
    computedHash:
      "8a365fff1bd8e54d5283c0dcf4d65e3be6c63e8b8c4596cab9d224f220377e3a",
    licenses: {
      LICENSE:
        "4575a543ab88dad12ccea7d97e563d0bce5b448b06072e65d3264497dad326df",
      "references/LICENSE.md":
        "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
    },
  },
  {
    name: "diagram-design",
    source: "cathrynlavery/diagram-design",
    skillPath: "skills/diagram-design/SKILL.md",
    reviewedCommit: "795eec47fd376e5dda0b9e056a49520060cd2f13",
    computedHash:
      "e5cc84e069dec306d80c4dcd15343573a33b72997e9877c98eb93ac516ed3051",
    licenses: {
      "references/LICENSE.md":
        "bb7e12e91fecef43024111123ff784cec6c485585561d8b552557c0173b3ed29",
    },
  },
  {
    name: "browser-testing-with-devtools",
    source: "addyosmani/agent-skills",
    skillPath: "skills/browser-testing-with-devtools/SKILL.md",
    reviewedCommit: "e997ac5b9a74eab332d5e9793bb38a38c8cfdd74",
    computedHash:
      "4d2eceecc4549d78faa293a28c6a662d0c060dffbfa1b8805ee7572fffea1d9a",
    licenses: {
      "references/LICENSE.md":
        "6f202f8bd568cd730dbb2b0d1f8e243bc74c2fa1f64dbce9b2c7ea08bd5c9fd7",
    },
  },
  {
    name: "accessibility-engineering",
    source: "addyosmani/agent-skills",
    skillPath: "skills/accessibility-engineering/SKILL.md",
    reviewedCommit: "e997ac5b9a74eab332d5e9793bb38a38c8cfdd74",
    computedHash:
      "6c9e5775e397995710f95131eda622d2ba79f7939cea10421aa0bd06c41b6a47",
    licenses: {
      "references/LICENSE.md":
        "6f202f8bd568cd730dbb2b0d1f8e243bc74c2fa1f64dbce9b2c7ea08bd5c9fd7",
    },
  },
  {
    name: "web-quality-audit",
    source: "addyosmani/web-quality-skills",
    skillPath: "skills/web-quality-audit/SKILL.md",
    reviewedCommit: "afa8da942115f2961fdbfa80807ea0b232ff6c00",
    computedHash:
      "660e02ead2a84a67c83be7ee98ee778f1ebd9fc25e77be812a1179fc10aadaeb",
    licenses: {
      "references/LICENSE.md":
        "c122223ac43e86421958e18623979942c21b642951e2e3736dcb63eff13587c3",
    },
  },
  {
    name: "creative-director",
    source: "smixs/creative-director-skill",
    skillPath: "SKILL.md",
    reviewedCommit: "ac06eb255371da35d1db0a146dbfcca8c8857543",
    computedHash:
      "14acf7ee4c44313a1b6e6fbc05cd24ba3f9a96b0de9f7a50ad41dacbf1e7287e",
    licenses: {
      "references/LICENSE.md":
        "9ba9550ad48438d0836ddab3da480b3b69ffa0aac7b7878b5a0039e7ab429411",
    },
  },
  {
    name: "design-review",
    source: "garrytan/gstack",
    skillPath: "design-review/SKILL.md",
    reviewedCommit: "dac70abdc0e1a7d0881642478c8e361d0f6a2fca",
    computedHash:
      "c4dcb099aa71128a3c3c1997a9bbbbc6b2995e53ab607d2a1968855066afe220",
    licenses: {
      "references/LICENSE.md":
        "e56fbb5b3d95756f3fa1cfefa24732ec79f18ece1ad08a4e79e00df57e8b198c",
    },
  },
  {
    name: "login-flow",
    source: "nexu-io/openmotion",
    skillPath: "library/design/skills/login-flow/SKILL.md",
    reviewedCommit: "895ce6ba53627e11e3ecac4376ac0254051c3b8c",
    computedHash:
      "5f2a74b781e734246c9193151abd7e26f839dd1956d5896690bbb84d1a37f022",
    licenses: {
      "references/LICENSE.md":
        "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
    },
  },
  {
    name: "reference-design-contract",
    source: "nexu-io/openmotion",
    skillPath: "library/design/skills/reference-design-contract/SKILL.md",
    reviewedCommit: "895ce6ba53627e11e3ecac4376ac0254051c3b8c",
    computedHash:
      "0c355ca7d6c05a2d17a2f11bdb4837c80b081389edbf535f8ad8968455648bc1",
    licenses: {
      "references/LICENSE.md":
        "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30",
    },
  },
  {
    name: "heydamir-unslop",
    source: "heydamir/unslop",
    skillPath: "skills/unslop/SKILL.md",
    reviewedCommit: "7b01aa91a3f0074dadc00d6d4b3d098ab12dcbfd",
    computedHash:
      "a049f4f167ff2d8108ce50c4cb067b002855755ef0f3e2c76ae5424c0bd0b317",
    licenses: {
      "references/LICENSE.md":
        "9ba9550ad48438d0836ddab3da480b3b69ffa0aac7b7878b5a0039e7ab429411",
    },
  },
  {
    name: "swiss-design",
    source: "zeke/swiss-design-skill",
    skillPath: "SKILL.md",
    reviewedCommit: "285009f3dc4ba311f59bb757973274de2c9446c3",
    computedHash:
      "03ea8eef8fe9174eb8f093fd421569518f7ef3a399c5661eb08be93f7d54d98e",
    licenses: {
      "references/LICENSE.md":
        "edeb16e7ab15c9ef740bd80355d8d414c59a17306ac333b8448bf67e8ed69e9f",
    },
  },
] as const;

// Hashes retain the excluded PDF payload without reproducing its contents.
const pdfBaselineHashes = {
  "LICENSE.txt":
    "79f6d8f5b427252fa3b1c11ecdbdb6bf610b944f7530b4de78f770f38741cfaa",
  "SKILL.md":
    "c6ec597784914c8cdce5f2235164f48fbb847a4441a1bf3f74ba69d9bec6662b",
  "forms.md":
    "9530b3f57034792e0242a3abfe8b3c296466329551916f2ff6c5a70db78f7e44",
  "reference.md":
    "5217a563a2758ff6c232ac2151bc53550bd720a39d0a878f7f8f40c0f606c07a",
  "scripts/check_bounding_boxes.py":
    "0ced522402dd7b3c82a0be9518cf4e485fa9cc0467d7beab6ddb04cb36fcc3e1",
  "scripts/check_fillable_fields.py":
    "1fe10b9980a5493c9bbec8c20630c603eaa475b45403751c08f26738736647b8",
  "scripts/convert_pdf_to_images.py":
    "7f58e292a67e18a8ff000d30bad2469389546731f7e8a698cc1d0aed001ea15d",
  "scripts/create_validation_image.py":
    "8fa9fd7962c9f940045b81cf6b991e7c1057c1838e3f9cc6d305007a222ffebf",
  "scripts/extract_form_field_info.py":
    "bb235b36f497bbb1c7c6821cecf527bbba7213520de11219da99f7b13a38c109",
  "scripts/extract_form_structure.py":
    "6814e3fe8f78c2b16d766c132b5a727ff7a31b71d76a7d46bd6e40fe50bc97c5",
  "scripts/fill_fillable_fields.py":
    "d140872c2e92e41b1e05370ae8d270c5b7f5ebdf55d9905f03bc974a9c708ff5",
  "scripts/fill_pdf_form_with_annotations.py":
    "8a56e063a49ed53c0b0e1d312ecf8023af76816ed139486ec3b539873de202fd",
} as const;

function readRepoFile(relativePath: string) {
  return readFileSync(path.join(repoRoot, relativePath), "utf-8");
}

function digest(relativePath: string) {
  return createHash("sha256")
    .update(readFileSync(path.join(repoRoot, relativePath)))
    .digest("hex");
}

function installedSkills(runtimeRoot: string) {
  return readdirSync(path.join(repoRoot, runtimeRoot), { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(path.join(repoRoot, runtimeRoot, entry.name, "SKILL.md")),
    )
    .map((entry) => entry.name)
    .sort();
}

function filesUnder(relativeRoot: string, directory = ""): string[] {
  return readdirSync(path.join(repoRoot, relativeRoot, directory), {
    withFileTypes: true,
  })
    .flatMap((entry) => {
      const relativePath = path.posix.join(directory, entry.name);

      return entry.isDirectory()
        ? filesUnder(relativeRoot, relativePath)
        : [relativePath];
    })
    .sort();
}

const lockEntries = new Map(Object.entries(lock.skills));

// Pinned p3-stack pack (uzairansaruzi/p3-stack); tdd and teach are renamed
// because Core already owns different skills with those names.
const p3StackSkillNames = [
  "architect",
  "arena",
  "automate-me",
  "benchmark-checklist",
  "blast-radius",
  "bro",
  "correct",
  "create-verification-skill",
  "figure-it-out",
  "how",
  "interrogate",
  "maintain-verification-skill",
  "make-bot-ui",
  "no-comments",
  "p3-help",
  "p3-mode",
  "p3-tdd",
  "p3-teach",
  "principle-attack-the-premise",
  "principle-boundary-discipline",
  "principle-build-the-lever",
  "principle-encode-lessons-in-structure",
  "principle-exhaust-the-design-space",
  "principle-experience-first",
  "principle-explain-the-number",
  "principle-fix-root-causes",
  "principle-foundational-thinking",
  "principle-guard-the-context-window",
  "principle-laziness-protocol",
  "principle-make-operations-idempotent",
  "principle-migrate-callers-then-delete-legacy-apis",
  "principle-minimize-reader-load",
  "principle-model-the-domain",
  "principle-never-block-on-the-human",
  "principle-outcome-oriented-execution",
  "principle-prove-it-works",
  "principle-redesign-from-first-principles",
  "principle-separate-before-serializing-shared-state",
  "principle-sequence-verifiable-units",
  "principle-subtract-before-you-add",
  "principle-test-behavior-not-implementation",
  "principle-type-system-discipline",
  "recall",
  "reflect",
  "setup-p3",
  "show-me-your-work",
  "swarm",
  "technical-writing",
  "typescript-best-practices",
  "unslop",
  "why",
] as const;

const decisionSkills = [
  "design-principles",
  "project-goals",
  "empirical-research",
] as const;

const expectedNames = [
  ...decisionSkills,
  ...baselineSkillNames.filter((name) => !retiredSkillNames.has(name)),
  "security-audit",
  "council",
  "delete-comment",
  // vercel-labs/ui skill bundled with the installed @ui-sdk/core release.
  "ui-sdk",
  ...p3StackSkillNames,
  // Anthropic pr-review-toolkit plugin command, adapted as a skill.
  "review-pr",
  // vercel/next.js skills at the tag matching the installed Next.js release.
  "next-bundle-optimizer",
  "next-partial-prefetching-adoption",
  "next-partial-prefetching-optimizer",
  "openspec",
  "oracles",
  "accessibility-engineering",
  "anti-ai-slop-writing",
  "brand-guidelines",
  "break-ui",
  "browser-testing-with-devtools",
  "canvas-design",
  "cinematic-shot",
  "clean-ui-shot",
  "creative-director",
  "design-review",
  "diagram-design",
  "heydamir-unslop",
  "humanizer",
  "implement-spec",
  "improve-react",
  "interaction-design",
  "learn-taste",
  "login-flow",
  "migrate-radix-to-base",
  "minimalist-ui",
  "modern-web-guidance",
  "pr",
  "rad-spacing",
  "reference-design-contract",
  "retro",
  "scandinavian-design",
  "screen-reader-testing",
  "signup",
  "swiss-design",
  "ui-design",
  "ui-sdk-expert-review",
  "ui-sdk-unslop",
  "ui-sdk-write-code",
  "ui-sdk-write-docs",
  "unslop-ui",
  "wcag-audit-patterns",
  "web-quality-audit",
  "claude-api",
  "prompt-audit",
  "harness-audit",
  "cost-optimize",
  "latency-optimize",
  "build-eval",
  "hillclimb",
  "single-agent-loop",
  "session-report",
  "ultracite",
  "chart-integrity",
].sort();

describe("reviewed installed skill inventory", () => {
  it("routes decision skills and planning to live OpenSpec owners", () => {
    const route = "openspec/project.md#decision-guide";

    for (const file of [
      "AGENTS.md",
      "openspec/config.yaml",
      "docs/prds/program-roadmap/delivery-contract.md",
      ...decisionSkills.map((name) => `docs/ai/skills/${name}/SKILL.md`),
    ]) {
      expect(readRepoFile(file), file).toContain(route);
    }

    const guide = readRepoFile("openspec/project.md")
      .split("## Decision guide\n")[1]
      ?.split("\n## ")[0];

    assert(guide);

    const targets = [...guide.matchAll(/^- \[[^\]]+\]\(([^)]+)\)/gm)].map(
      (match) => match[1],
    );

    const requirements = {
      "platform-principles":
        "Deliver complete independently planned capabilities",
      "platform-product-intent":
        "Demonstrate benefit across the whole assisted task",
      "agent-instruction-system":
        "Own independent defect repairs through verification",
    };

    for (const [owner, requirement] of Object.entries(requirements)) {
      const target = targets.find((link) =>
        link?.endsWith(`specs/${owner}/spec.md`),
      );

      assert(target, owner);
      expect(target).toMatch(/^(?:changes\/[a-z0-9-]+\/)?specs\//);
      expect(readRepoFile(`openspec/${target}`).split("\n"), owner).toContain(
        `### Requirement: ${requirement}`,
      );
    }
  });

  it("configures discoverable Core decision skills in the catalog", () => {
    const routing = readRepoFile("docs/ai/rules/agent-skill-routing.md");
    expect(audit.counts.canonical).toBe(
      installedSkills("docs/ai/skills").length,
    );
    expect(audit.counts.runtimePerClient).toBe(expectedNames.length);

    for (const name of decisionSkills) {
      const source = `docs/ai/skills/${name}/SKILL.md`;
      expect(routing).toContain(source);
      expect(readRepoFile(source)).toContain(`name: ${name}\n`);
      expect(readRepoFile(source)).not.toMatch(
        /^(?:disable-model-invocation:\s*true|user-invocable:\s*false)/m,
      );
      const policy = `docs/ai/skills/${name}/agents/openai.yaml`;

      const metadata = existsSync(path.join(repoRoot, policy))
        ? readRepoFile(policy)
        : "";

      expect(metadata).not.toMatch(/allow_implicit_invocation:\s*false/);
      expect(audit.skills.find((skill) => skill.name === name)).toMatchObject({
        ownership: "canonical",
        source: "Asymmetric-al/core",
        sourcePath: source,
        lockHash: null,
      });
    }
  });

  it("accounts for every installed skill without adding unrelated pack skills", () => {
    const { skills } = lock;

    for (const runtimeRoot of runtimeRoots) {
      expect(installedSkills(runtimeRoot), runtimeRoot).toEqual(expectedNames);
    }

    for (const name of installedSkills(".agents/skills")) {
      const canonical = existsSync(
        path.join(repoRoot, "docs/ai/skills", name, "SKILL.md"),
      );

      expect(
        canonical || Object.hasOwn(skills, name) || retainedSnapshots.has(name),
        `unowned installed skill: ${name}`,
      ).toBe(true);
    }
  });

  // A plain (unquoted) YAML scalar cannot contain ": " or end with ":", so
  // either one makes the frontmatter fail to parse and strict clients drop the
  // skill. A trailing " #" comment is valid YAML. A YAML parser is not a root
  // dependency; this checks that one rule.
  it("keeps every skill's plain frontmatter values parseable", () => {
    const broken: string[] = [];

    for (const root of ["docs/ai/skills", ...runtimeRoots]) {
      for (const name of installedSkills(root)) {
        const source = readRepoFile(`${root}/${name}/SKILL.md`);
        const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(source)?.[1];

        if (header === undefined) {
          broken.push(`${root}/${name}: no frontmatter`);
          continue;
        }

        let plain = false;

        for (const line of header.split(/\r?\n/)) {
          const entry = /^([A-Za-z0-9_-]+):(?:[ \t]+(.*))?$/.exec(line);
          let value: string | undefined;

          if (entry) {
            value = entry[2]?.trim();
            plain = !!value && !/^["'>|[{&*!%@`]/.test(value);
          } else if (/^\S/.test(line)) {
            plain = false;
          } else if (plain) {
            value = line.trim();
          }

          const content = value?.replace(/\s#.*$/, "");

          if (
            plain &&
            content &&
            (/:\s/.test(content) || content.endsWith(":"))
          ) {
            broken.push(`${root}/${name}: ${line.slice(0, 80)}`);
          }
        }
      }
    }

    expect(broken).toEqual([]);
  });

  it("keeps retired skills out of every source, mirror, lock and audit", () => {
    const { skills } = lock;

    const audited = new Set(audit.skills.map((skill) => skill.name));

    for (const name of retiredSkillNames) {
      for (const root of ["docs/ai/skills", ...runtimeRoots]) {
        expect(existsSync(path.join(repoRoot, root, name)), root).toBe(false);
      }

      expect(Object.hasOwn(skills, name), name).toBe(false);
      expect(audited.has(name), name).toBe(false);
    }
  });

  it.each(reviewedEcosystemSkills)(
    "keeps the reviewed source, provenance, license, and Core adapter for $name",
    (skill) => {
      const root = `.agents/skills/${skill.name}`;
      const provenance = readRepoFile(`${root}/references/upstream.md`);
      const entrypoint = readRepoFile(`${root}/SKILL.md`);

      expect(lockEntries.get(skill.name)).toMatchObject({
        source: skill.source,
        sourceType: "github",
        skillPath: skill.skillPath,
        computedHash: skill.computedHash,
      });
      expect(provenance).toContain(`reviewed_commit: ${skill.reviewedCommit}`);
      expect(provenance).toContain(`skills_lock_hash: ${skill.computedHash}`);
      expect(provenance).toContain("ownership: ecosystem");
      expect(entrypoint).toContain(`\nname: ${skill.name}\n`);
      expect(entrypoint).toContain("<!-- CORE-OVERLAY-START -->");
      expect(entrypoint).toContain("<!-- CORE-OVERLAY-END -->");

      for (const [licensePath, hash] of Object.entries(skill.licenses)) {
        expect(digest(`${root}/${licensePath}`), licensePath).toBe(hash);
      }
    },
  );

  it("keeps all reviewed ecosystem adapters configured for reinstall recovery", () => {
    expect(overlays.skills.map((skill) => skill.name).sort()).toEqual(
      reviewedEcosystemSkills.map((skill) => skill.name).sort(),
    );

    for (const skill of overlays.skills) {
      expect(skill.overlay).toContain("<!-- CORE-OVERLAY-START -->");
      expect(skill.overlay).toContain("<!-- CORE-OVERLAY-END -->");
    }

    expect(
      guidance.replacements.map((replacement) => replacement.path),
    ).toEqual(
      expect.arrayContaining([
        "api-design-principles/assets/rest-api-template.py",
        "skill-creator/eval-viewer/generate_review.py",
        "use-dom/agents/openai.yaml",
        "interface-design/agents/openai.yaml",
        "lint-and-validate/SKILL.md",
        "typescript-expert/SKILL.md",
      ]),
    );
  });

  it("keeps renamed Expo invocation compatible and product-design exploration explicit", () => {
    const expoSkill = readRepoFile(".agents/skills/use-dom/SKILL.md");

    const expoMetadata = readRepoFile(
      ".agents/skills/use-dom/agents/openai.yaml",
    );

    const interfaceSkill = readRepoFile(
      ".agents/skills/interface-design/SKILL.md",
    );

    const interfaceMetadata = readRepoFile(
      ".agents/skills/interface-design/agents/openai.yaml",
    );

    expect(expoSkill).toContain("\nname: use-dom\n");
    expect(expoMetadata).toContain("$use-dom");
    expect(expoMetadata).not.toContain("$expo-dom");
    expect(existsSync(path.join(repoRoot, ".agents/skills/expo-dom"))).toBe(
      false,
    );
    expect(interfaceSkill).toContain("disable-model-invocation: true");
    expect(interfaceMetadata).toContain("allow_implicit_invocation: false");
  });

  it("retains reviewed helper repairs and configured Core validation", () => {
    expect(
      readRepoFile(
        ".agents/skills/skill-creator/eval-viewer/generate_review.py",
      ),
    ).toContain('json.dumps(embedded).replace("<", "\\\\u003c")');
    expect(
      readRepoFile(
        ".agents/skills/api-design-principles/assets/rest-api-template.py",
      ),
    ).toContain("detail_dict = detail if isinstance(detail, dict) else None");

    const table = readRepoFile(
      ".agents/skills/shadcn-ui/examples/data-table.tsx",
    );

    expect(table).toContain("render={");
    expect(table).toContain("<DropdownMenuGroup>");
    expect(table).not.toContain("asChild");
    const lint = readRepoFile(".agents/skills/lint-and-validate/SKILL.md");
    expect(lint).not.toContain("npm audit");
    expect(lint).not.toContain("--fix");

    const typescript = readRepoFile(
      ".agents/skills/typescript-expert/SKILL.md",
    );

    expect(typescript).not.toContain("bundle:");
    expect(typescript).not.toContain("recommend switching and stop");
    expect(typescript).toContain("bun run typecheck");
  });

  it("resolves vendored Markdown file links within the refreshed skill packages", () => {
    for (const skill of reviewedEcosystemSkills) {
      const root = `.agents/skills/${skill.name}`;
      const absoluteRoot = path.join(repoRoot, root);

      for (const file of filesUnder(root).filter((name) =>
        name.endsWith(".md"),
      )) {
        for (const match of readRepoFile(`${root}/${file}`).matchAll(
          /\]\(([^)]+)\)/g,
        )) {
          const link = match[1];
          assert.isDefined(link);
          const [target] = link.split("#");

          if (!target || target.includes(":") || !target.endsWith(".md")) {
            continue;
          }

          const resolved = path.resolve(
            absoluteRoot,
            path.dirname(file),
            target,
          );

          const relative = path.relative(absoluteRoot, resolved);
          expect(
            path.isAbsolute(relative) ||
              relative === ".." ||
              relative.startsWith(`..${path.sep}`),
            `${root}/${file}: package-escaping link ${target}`,
          ).toBe(false);
          expect(existsSync(resolved), `${root}/${file}: ${target}`).toBe(true);
        }
      }
    }
  });

  it("records every installed skill and its final payload in the source audit", () => {
    expect(audit.schemaVersion).toBe(1);
    expect(audit.baselineCommit).toBe(
      "c4d36cb029121641b8882237632d0d6da434049e",
    );
    expect(audit.skills.map((skill) => skill.name).sort()).toEqual(
      expectedNames,
    );
    expect(new Set(audit.skills.map((skill) => skill.name)).size).toBe(
      audit.skills.length,
    );
    expect(audit.skills.find((skill) => skill.name === "pdf")?.status).toMatch(
      /excluded/i,
    );

    for (const skill of audit.skills) {
      const root = `.agents/skills/${skill.name}`;
      const hash = createHash("sha256");
      let entrypointHash: string | undefined;

      for (const file of filesUnder(root)) {
        const contents = readFileSync(path.join(repoRoot, root, file));

        if (file === "SKILL.md") {
          entrypointHash = createHash("sha256").update(contents).digest("hex");
        }

        hash.update(file);
        hash.update("\0");
        hash.update(contents);
        hash.update("\0");
      }

      expect(skill.entrypointHash, skill.name).toBe(entrypointHash);
      expect(skill.treeHash, skill.name).toBe(hash.digest("hex"));
    }
  });

  // The audit's `lockHash` is the hash `skills-lock.json` tracks for the skill
  // (its hashMeaning: "Existing Skills CLI/tracked import hash"), so the two
  // move together, and a skill with no lock entry records none.
  it("keeps every audit lockHash equal to the skill's lock computedHash", () => {
    const { skills } = lock;

    const disagreements = audit.skills
      .filter(
        (skill) =>
          skill.lockHash !==
          (lockEntries.get(skill.name)?.computedHash ?? null),
      )
      .map((skill) => skill.name);

    expect(disagreements).toEqual([]);
    expect(audit.counts.lockEntries).toBe(Object.keys(skills).length);
    expect(Object.keys(skills).sort()).toEqual(
      audit.skills
        .filter((skill) => skill.lockHash !== null)
        .map((skill) => skill.name)
        .sort(),
    );
  });

  it("keeps the idempotency skill's upstream file hash separate from its CLI lock hash", () => {
    const name = "idempotency-handling";
    const skill = audit.skills.find((entry) => entry.name === name);
    assert.isDefined(skill);

    const metadata = readRepoFile(
      `docs/ai/skills/${name}/references/upstream.md`,
    ).split(/\r?\n/u);

    expect(lockEntries.get(name)).toMatchObject({
      source: skill.source,
      sourceType: "github",
      skillPath: skill.sourcePath,
    });
    expect(metadata).toContain(`skills_lock_hash: ${skill.lockHash}`);
    expect(metadata).toContain(
      `upstream_skill_md_sha256: ${skill.rawSkillHash}`,
    );
    expect(metadata).toContain(`reviewed_commit: ${skill.examinedRef}`);
  });

  it("distinguishes reviewed ReUI bundle identity from removed-source availability evidence", () => {
    const reui = audit.skills.find((skill) => skill.name === "reui");
    assert.isDefined(reui);

    expect(reui.sourceIdentity).toEqual({
      kind: "hosted-bundle",
      url: manifest.source,
      version: manifest.version,
      bundleSha256: manifest.bundleSha256,
    });
    expect(reui.sourcePath).toBe("SKILL.md");
    expect(reui.rawSkillHash).toBe(manifest.files["SKILL.md"].sha256);
    expect(reui.rawSkillHash).not.toBe(reui.entrypointHash);

    const evidence = reui.reviewEvidence.find(
      (entry) => entry.kind === "reviewed-hosted-bundle",
    );

    expect(evidence).toHaveProperty("sourceIdentity", reui.sourceIdentity);

    for (const [file, metadata] of Object.entries(manifest.files)) {
      expect(evidence).toHaveProperty(
        ["sourceFileHashes", file],
        metadata.sha256,
      );
    }

    for (const name of [
      "redesign-existing-projects",
      "resolving-merge-conflicts",
    ]) {
      const skill = audit.skills.find((entry) => entry.name === name);

      assert.isDefined(skill);
      expect(skill.status).toBe("retained-snapshot");
      const entries = [...skill.reviewEvidence];

      expect(entries.map((entry) => entry.kind)).not.toContain(
        "reviewed-source-import-record",
      );

      const availability = entries.find(
        (entry) => entry.kind === "removed-source-availability-check",
      );

      expect(availability).toHaveProperty("examinedRef", skill.examinedRef);

      const provenance = readRepoFile(
        `docs/ai/skills/${name}/references/upstream.md`,
      );

      expect(provenance).toContain("Do not reinstall");
      expect(provenance).not.toContain("npx skills add");
    }
  });

  it("leaves every excluded PDF payload byte unchanged in all runtime trees", () => {
    const expectedFiles = Object.keys(pdfBaselineHashes).sort();

    for (const runtimeRoot of runtimeRoots) {
      const root = `${runtimeRoot}/pdf`;
      expect(filesUnder(root), root).toEqual(expectedFiles);

      for (const [file, expectedHash] of Object.entries(pdfBaselineHashes)) {
        const relativePath = `${root}/${file}`;
        expect(lstatSync(path.join(repoRoot, relativePath)).isFile()).toBe(
          true,
        );
        expect(digest(relativePath), relativePath).toBe(expectedHash);
      }
    }
  });
});
